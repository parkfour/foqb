// The rule engine against the database: loading a book's rules, answering
// regex triggers in Postgres, and carrying a plan out on a bank
// transaction (new from an import, or one already in the feed: Test Rule
// previews, Apply to past transactions writes).

import type { SupabaseClient } from "@supabase/supabase-js";
import { buildSplitJournalLines } from "@/lib/transactions/split";
import { readAllRows } from "@/lib/supabase/read-all";
import {
  evaluateRules,
  planChangesSomething,
  regexPatterns,
  type CategoryLine,
  type RegexMatcher,
  type RulePlan,
  type RuleTransaction,
} from "./engine";
import type { Rule, RuleAction, RuleGroup, RuleTrigger } from "./types";

const RULE_COLUMNS =
  "id, name, priority, is_active, stop_processing, created_at, rules(id, name, priority, is_active, strict, stop_processing, created_at, rule_triggers(position, field, operator, value, negate), rule_actions(position, action_type, payload))";

interface RuleRow extends Omit<Rule, "triggers" | "actions"> {
  rule_triggers: (RuleTrigger & { position: number })[];
  rule_actions: (RuleAction & { position: number })[];
}
interface GroupRow extends Omit<RuleGroup, "rules"> {
  rules: RuleRow[];
}

const byPosition = (a: { position: number }, b: { position: number }) => a.position - b.position;

export function toRuleGroups(rows: GroupRow[]): RuleGroup[] {
  return rows.map(({ rules, ...group }) => ({
    ...group,
    rules: (rules ?? []).map(({ rule_triggers, rule_actions, ...rule }) => ({
      ...rule,
      triggers: [...(rule_triggers ?? [])].sort(byPosition).map(({ field, operator, value, negate }) => ({ field, operator, value, negate })),
      actions: [...(rule_actions ?? [])].sort(byPosition).map(({ action_type, payload }) => ({ action_type, payload: payload ?? {} })),
    })),
  }));
}

export async function loadRuleGroups(supabase: SupabaseClient, organizationId: string): Promise<RuleGroup[]> {
  const { data, error } = await supabase.from("rule_groups").select(RULE_COLUMNS).eq("organization_id", organizationId);
  if (error) throw new Error(`Couldn't read the rules: ${error.message}`);
  return toRuleGroups((data ?? []) as unknown as GroupRow[]);
}

// Asks Postgres once which of these texts each regex trigger matches.
export async function buildRegexMatcher(
  supabase: SupabaseClient,
  groups: RuleGroup[],
  texts: string[],
): Promise<RegexMatcher> {
  const patterns = regexPatterns(groups);
  const unique = [...new Set(texts)];
  if (patterns.length === 0 || unique.length === 0) return () => false;
  const { data, error } = await supabase.rpc("rule_regex_matches", { p_patterns: patterns, p_texts: unique });
  if (error) throw new Error(`Couldn't test the rules' patterns: ${error.message}`);
  const hits = new Set(
    ((data ?? []) as { pattern_index: number; text_index: number }[]).map(
      (h) => `${h.pattern_index - 1}\u0000${h.text_index - 1}`,
    ),
  );
  return (pattern, text) => hits.has(`${patterns.indexOf(pattern)}\u0000${unique.indexOf(text)}`);
}

function needsCurrency(groups: RuleGroup[]): boolean {
  return groups.some((g) => g.rules.some((r) => r.triggers.some((t) => t.field === "currency")));
}

// The currency each bank account's transactions are in.
async function accountCurrencies(
  supabase: SupabaseClient,
  organizationId: string,
  groups: RuleGroup[],
): Promise<(accountId: string) => string> {
  if (!needsCurrency(groups)) return () => "";
  const [{ data: org }, { data: accounts }] = await Promise.all([
    supabase.from("organizations").select("currency").eq("id", organizationId).maybeSingle(),
    supabase.from("accounts").select("id, currency").eq("organization_id", organizationId),
  ]);
  const book = (org?.currency as string | undefined) ?? "USD";
  const byId = new Map(((accounts ?? []) as { id: string; currency: string | null }[]).map((a) => [a.id, a.currency ?? book]));
  return (id) => byId.get(id) ?? book;
}

async function setEntryTags(
  supabase: SupabaseClient,
  organizationId: string,
  entryId: string,
  add: string[],
  remove: string[],
): Promise<void> {
  if (add.length > 0) {
    const { error } = await supabase
      .from("journal_entry_tags")
      .upsert(
        add.map((tag_id) => ({ organization_id: organizationId, journal_entry_id: entryId, tag_id })),
        { onConflict: "journal_entry_id,tag_id", ignoreDuplicates: true },
      );
    if (error) throw new Error(`Couldn't tag the entry: ${error.message}`);
  }
  if (remove.length > 0) {
    const { error } = await supabase
      .from("journal_entry_tags")
      .delete()
      .eq("journal_entry_id", entryId)
      .in("tag_id", remove);
    if (error) throw new Error(`Couldn't untag the entry: ${error.message}`);
  }
}

interface NewRow {
  id: string;
  date: string;
  name: string;
  amount: number;
}

// Books a row that isn't booked yet as the plan says. True if it was
// booked or ignored.
async function carryOutOnUnbooked(
  supabase: SupabaseClient,
  organizationId: string,
  bankAccountId: string,
  row: NewRow,
  plan: RulePlan,
): Promise<boolean> {
  if (plan.ignore) {
    const { error } = await supabase
      .from("bank_transactions")
      .update({ status: "ignored" })
      .eq("id", row.id)
      .eq("status", "unreconciled");
    if (error) throw new Error(error.message);
    return true;
  }
  if (!plan.lines) return false;

  const { data: entryId, error } = await supabase.rpc("post_journal_entry", {
    p_org_id: organizationId,
    p_entry_date: row.date,
    p_memo: plan.memo,
    p_lines: buildSplitJournalLines(bankAccountId, row.amount, plan.memo, plan.lines),
    p_bank_transaction_id: row.id,
  });
  if (error) throw new Error(error.message);
  if (entryId && plan.addedTagIds.length > 0) {
    await setEntryTags(supabase, organizationId, entryId as string, plan.addedTagIds, []);
  }
  return true;
}

// A new feed or statement row through the book's rules. True if a rule
// booked or ignored it; left uncategorized when none did or booking
// failed (logged, as the import goes on).
export async function applyRulesToNewRow(
  supabase: SupabaseClient,
  organizationId: string,
  bankAccountId: string,
  row: NewRow,
): Promise<boolean> {
  try {
    // ponytail: rules are read once per row; cache per import if a large feed makes this slow.
    const groups = await loadRuleGroups(supabase, organizationId);
    if (groups.length === 0) return false;
    const [regex, currencyOf] = await Promise.all([
      buildRegexMatcher(supabase, groups, [row.name]),
      accountCurrencies(supabase, organizationId, groups),
    ]);
    const plan = evaluateRules(
      groups,
      {
        id: row.id,
        date: row.date,
        description: row.name,
        amount: row.amount,
        bankAccountId,
        currency: currencyOf(bankAccountId),
        memo: row.name,
        tagIds: [],
      },
      regex,
    );
    for (const warning of plan.warnings) console.warn("Rule on %s: %s", row.id, warning);
    return await carryOutOnUnbooked(supabase, organizationId, bankAccountId, row, plan);
  } catch (err) {
    console.error("The rules couldn't book %s; left uncategorized", row.id, err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Past transactions: Test Rule (preview) and Apply to past transactions.
// ---------------------------------------------------------------------------

export interface PastFilter {
  start?: string | null;
  end?: string | null;
  bankAccountId?: string | null;
  // Also re-run on rows already categorized.
  includeCategorized?: boolean;
}

export interface PastRowResult {
  id: string;
  date: string;
  description: string;
  amount: number;
  status: "unreconciled" | "matched";
  currentLines: CategoryLine[];
  plan: RulePlan;
  // Why it can't be changed, if it can't.
  skipped: string | null;
}

interface PastRow {
  id: string;
  date: string;
  name: string;
  amount: number;
  status: "unreconciled" | "matched";
  account_id: string;
  journal_entry_id: string | null;
  journal_entries: {
    memo: string | null;
    journal_entry_tags: { tag_id: string }[];
    journal_lines: { account_id: string; debit: number; credit: number; class_id: string | null }[];
  } | null;
}

export const PAST_ROW_LIMIT = 5000;

const sameLines = (a: CategoryLine[], b: CategoryLine[]) => {
  const key = (l: CategoryLine) => `${l.account_id}|${Math.round(l.amount * 100)}|${l.class_id ?? ""}`;
  return a.length === b.length && a.map(key).sort().join() === b.map(key).sort().join();
};

async function readPastRows(supabase: SupabaseClient, organizationId: string, filter: PastFilter): Promise<PastRow[]> {
  return readAllRows<PastRow>((from, to) => {
    let query = supabase
      .from("bank_transactions")
      .select(
        "id, date, name, amount, status, account_id, journal_entry_id, journal_entries(memo, journal_entry_tags(tag_id), journal_lines(account_id, debit, credit, class_id))",
      )
      .eq("organization_id", organizationId)
      .in("status", filter.includeCategorized ? ["unreconciled", "matched"] : ["unreconciled"])
      .not("account_id", "is", null);
    if (filter.start) query = query.gte("date", filter.start);
    if (filter.end) query = query.lte("date", filter.end);
    if (filter.bankAccountId) query = query.eq("account_id", filter.bankAccountId);
    return query.order("date", { ascending: false }).order("id").range(from, to) as unknown as PromiseLike<{
      data: PastRow[] | null;
      error: { message: string } | null;
    }>;
  }, PAST_ROW_LIMIT).then((rows) => rows.slice(0, PAST_ROW_LIMIT));
}

// What the rules would do to the feed's rows, changing nothing. Only rows
// a rule would change are returned.
export async function previewRules(
  supabase: SupabaseClient,
  organizationId: string,
  groups: RuleGroup[],
  filter: PastFilter,
): Promise<PastRowResult[]> {
  const [rows, { data: org }, currencyOf] = await Promise.all([
    readPastRows(supabase, organizationId, filter),
    supabase.from("organizations").select("period_lock_date").eq("id", organizationId).maybeSingle(),
    accountCurrencies(supabase, organizationId, groups),
  ]);
  const lockDate = (org?.period_lock_date as string | null) ?? null;
  const regex = await buildRegexMatcher(
    supabase,
    groups,
    rows.flatMap((r) => [r.name, r.journal_entries?.memo ?? r.name]),
  );

  const results: PastRowResult[] = [];
  for (const row of rows) {
    const amount = Number(row.amount);
    const entry = row.journal_entries;
    const currentLines: CategoryLine[] = (entry?.journal_lines ?? [])
      .filter((l) => l.account_id !== row.account_id)
      .map((l) => ({ account_id: l.account_id, amount: Number(l.debit) + Number(l.credit), class_id: l.class_id }));
    const tx: RuleTransaction = {
      id: row.id,
      date: row.date,
      description: row.name,
      amount,
      bankAccountId: row.account_id,
      currency: currencyOf(row.account_id),
      memo: entry?.memo ?? row.name,
      tagIds: (entry?.journal_entry_tags ?? []).map((t) => t.tag_id),
    };
    const plan = evaluateRules(groups, tx, regex);
    if (row.status === "matched") {
      // Nothing to re-book when the lines come out as they are.
      if (plan.lines && sameLines(plan.lines, currentLines)) plan.lines = null;
      if (plan.memoChanged && plan.memo === tx.memo) plan.memoChanged = false;
    }
    if (!planChangesSomething(plan)) continue;

    let skipped: string | null = null;
    if (lockDate && row.date <= lockDate) skipped = "In a locked period";
    else if (row.status === "matched" && plan.ignore) skipped = "Already categorized — re-open it to ignore it";
    else if (row.status === "unreconciled" && !plan.ignore && !plan.lines) {
      skipped = "No category from the rules, so there's no entry to change";
    }
    results.push({ id: row.id, date: row.date, description: row.name, amount, status: row.status, currentLines, plan, skipped });
  }
  return results;
}

export interface ApplyResult {
  changed: number;
  skipped: { id: string; description: string; reason: string }[];
}

// Carries the preview out. A categorized row is re-booked
// (rebook_bank_transaction: refused for payments, transfers, locked
// periods) only when its lines or memo change; tags are changed on its entry.
export async function applyRulesToPast(
  supabase: SupabaseClient,
  organizationId: string,
  groups: RuleGroup[],
  filter: PastFilter,
): Promise<ApplyResult> {
  const preview = await previewRules(supabase, organizationId, groups, filter);
  const result: ApplyResult = { changed: 0, skipped: [] };

  for (const row of preview) {
    if (row.skipped) {
      result.skipped.push({ id: row.id, description: row.description, reason: row.skipped });
      continue;
    }
    try {
      if (row.status === "unreconciled") {
        const { data: bt } = await supabase.from("bank_transactions").select("account_id").eq("id", row.id).maybeSingle();
        await carryOutOnUnbooked(supabase, organizationId, bt?.account_id as string, { id: row.id, date: row.date, name: row.description, amount: row.amount }, row.plan);
      } else {
        const { data: bt } = await supabase.from("bank_transactions").select("journal_entry_id").eq("id", row.id).maybeSingle();
        let entryId = bt?.journal_entry_id as string;
        if (row.plan.lines || row.plan.memoChanged) {
          const { data, error } = await supabase.rpc("rebook_bank_transaction", {
            p_bank_transaction_id: row.id,
            p_lines: row.plan.lines ?? row.currentLines,
            p_memo: row.plan.memoChanged ? row.plan.memo : null,
          });
          if (error) throw new Error(error.message);
          entryId = data as string;
        }
        await setEntryTags(supabase, organizationId, entryId, row.plan.addedTagIds, row.plan.removedTagIds);
      }
      result.changed += 1;
    } catch (err) {
      result.skipped.push({ id: row.id, description: row.description, reason: err instanceof Error ? err.message : "Couldn't change it" });
    }
  }
  return result;
}
