// Runs a book's rules over one bank transaction, without touching the
// database: groups by priority, then their rules by priority; a rule
// matches when all (strict) or any of its triggers do, and its actions
// change the plan in order. The plan is applied by lib/rules/apply.ts.

import { listValues, type Rule, type RuleGroup, type RuleTrigger, type SplitShare } from "./types";

export interface RuleTransaction {
  id: string;
  date: string; // YYYY-MM-DD
  description: string;
  // This app's sign: negative = money out.
  amount: number;
  bankAccountId: string;
  currency: string;
  // The entry's memo (the description, for a row not booked yet).
  memo: string;
  tagIds: string[];
}

// Whether a regex trigger's pattern matches a text: answered by Postgres
// (rule_regex_matches) before the run, for the description and the memo as
// they were before any rule ran.
export type RegexMatcher = (pattern: string, text: string) => boolean;

export interface CategoryLine {
  account_id: string;
  amount: number; // positive, in the bank account's currency
  class_id: string | null;
}

export interface RulePlan {
  matchedRules: { id: string; name: string }[];
  ignore: boolean;
  // Null: no category chosen; the row's own (if any) stays.
  lines: CategoryLine[] | null;
  transfer: boolean;
  memo: string;
  memoChanged: boolean;
  tagIds: string[];
  addedTagIds: string[];
  removedTagIds: string[];
  warnings: string[];
}

const cents = (n: number) => Math.round(n * 100) / 100;

function textMatches(t: RuleTrigger, text: string, regex: RegexMatcher): boolean {
  const haystack = text.toLowerCase();
  const needle = t.value.toLowerCase();
  switch (t.operator) {
    case "contains":
      return haystack.includes(needle);
    case "starts_with":
      return haystack.startsWith(needle);
    case "ends_with":
      return haystack.endsWith(needle);
    case "exact":
      return haystack === needle;
    case "in":
      return listValues(needle).includes(haystack.trim());
    case "regex":
      return regex(t.value, text);
    default:
      return false;
  }
}

function compare(op: string, actual: number | string, expected: number | string): boolean {
  switch (op) {
    case "eq":
      return actual === expected;
    case "gt":
      return actual > expected;
    case "gte":
      return actual >= expected;
    case "lt":
      return actual < expected;
    case "lte":
      return actual <= expected;
    default:
      return false;
  }
}

export function triggerMatches(
  t: RuleTrigger,
  tx: RuleTransaction,
  state: { memo: string; tagIds: string[] },
  regex: RegexMatcher,
): boolean {
  let result: boolean;
  switch (t.field) {
    case "description":
      result = textMatches(t, tx.description, regex);
      break;
    case "memo":
      result = textMatches(t, state.memo, regex);
      break;
    case "amount":
      result = compare(t.operator, cents(Math.abs(tx.amount)), cents(Number(t.value)));
      break;
    case "transaction_type":
      result = (tx.amount < 0 ? "debit" : tx.amount > 0 ? "credit" : "") === t.value;
      break;
    case "date":
      result = compare(t.operator, tx.date, t.value.trim());
      break;
    case "day_of_month": {
      const day = Number(tx.date.slice(8, 10));
      result = t.operator === "in" ? listValues(t.value).map(Number).includes(day) : compare(t.operator, day, Number(t.value));
      break;
    }
    case "bank_account_id":
      result = listValues(t.value).includes(tx.bankAccountId);
      break;
    case "currency":
      result = listValues(t.value.toUpperCase()).includes(tx.currency.toUpperCase());
      break;
    case "has_tag":
      result = state.tagIds.includes(t.value.trim());
      break;
    default:
      result = false;
  }
  return t.negate ? !result : result;
}

function ruleMatches(rule: Rule, tx: RuleTransaction, state: { memo: string; tagIds: string[] }, regex: RegexMatcher) {
  if (rule.triggers.length === 0) return false;
  const test = (t: RuleTrigger) => triggerMatches(t, tx, state, regex);
  return rule.strict ? rule.triggers.every(test) : rule.triggers.some(test);
}

// Percentage shares of a total, rounded to the cent, the last share taking
// what rounding leaves so they add up exactly.
export function percentShares(total: number, splits: SplitShare[]): CategoryLine[] {
  let given = 0;
  return splits.map((s, i) => {
    const amount = i === splits.length - 1 ? cents(total - given) : cents((total * Number(s.percent)) / 100);
    given = cents(given + amount);
    return { account_id: s.account_id, amount, class_id: s.class_id ?? null };
  });
}

const byPriority = <T extends { priority: number; created_at?: string; id: string }>(a: T, b: T) =>
  a.priority - b.priority || (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id);

export function evaluateRules(groups: RuleGroup[], tx: RuleTransaction, regex: RegexMatcher): RulePlan {
  const total = cents(Math.abs(tx.amount));
  const plan: RulePlan = {
    matchedRules: [],
    ignore: false,
    lines: null,
    transfer: false,
    memo: tx.memo,
    memoChanged: false,
    tagIds: [...tx.tagIds],
    addedTagIds: [],
    removedTagIds: [],
    warnings: [],
  };
  let classId: string | null = null;

  for (const group of [...groups].filter((g) => g.is_active).sort(byPriority)) {
    let groupMatched = false;
    for (const rule of [...group.rules].filter((r) => r.is_active).sort(byPriority)) {
      if (!ruleMatches(rule, tx, plan, regex)) continue;
      groupMatched = true;
      plan.matchedRules.push({ id: rule.id, name: rule.name });

      for (const action of rule.actions) {
        const p = action.payload ?? {};
        switch (action.action_type) {
          case "set_category":
          case "convert_to_transfer":
            plan.lines = [{ account_id: p.account_id!, amount: total, class_id: classId }];
            plan.transfer = action.action_type === "convert_to_transfer";
            break;
          case "set_class":
            classId = p.class_id ?? null;
            plan.lines = plan.lines?.map((l) => ({ ...l, class_id: l.class_id ?? classId })) ?? null;
            break;
          case "set_memo":
            plan.memo = p.memo ?? plan.memo;
            plan.memoChanged = true;
            break;
          case "append_memo":
            plan.memo = `${plan.memo} ${p.text ?? ""}`.trim();
            plan.memoChanged = true;
            break;
          case "add_tag":
            if (p.tag_id && !plan.tagIds.includes(p.tag_id)) plan.tagIds.push(p.tag_id);
            break;
          case "remove_tag":
            plan.tagIds = plan.tagIds.filter((id) => id !== p.tag_id);
            break;
          case "ignore":
            plan.ignore = true;
            break;
          case "split_percent":
            plan.lines = percentShares(total, p.splits ?? []).map((l) => ({ ...l, class_id: l.class_id ?? classId }));
            plan.transfer = false;
            break;
          case "split_fixed": {
            const fixed = (p.splits ?? []).map((s) => ({
              account_id: s.account_id,
              amount: cents(Number(s.amount)),
              class_id: s.class_id ?? classId,
            }));
            const rest = cents(total - fixed.reduce((sum, l) => sum + l.amount, 0));
            const restAccount = p.remainder_account_id ?? (plan.lines?.length === 1 ? plan.lines[0].account_id : null);
            if (rest < 0) {
              plan.warnings.push(`"${rule.name}": the fixed shares come to more than the transaction`);
            } else if (rest > 0 && !restAccount) {
              plan.warnings.push(`"${rule.name}": no account for the ${rest.toFixed(2)} the fixed shares leave over`);
            } else {
              plan.lines = rest > 0 ? [...fixed, { account_id: restAccount!, amount: rest, class_id: classId }] : fixed;
              plan.transfer = false;
            }
            break;
          }
        }
      }
      if (rule.stop_processing) break;
    }
    if (groupMatched && group.stop_processing) break;
  }

  plan.addedTagIds = plan.tagIds.filter((id) => !tx.tagIds.includes(id));
  plan.removedTagIds = tx.tagIds.filter((id) => !plan.tagIds.includes(id));
  return plan;
}

// Whether a plan would change anything.
export function planChangesSomething(plan: RulePlan): boolean {
  return (
    plan.ignore ||
    plan.lines !== null ||
    plan.memoChanged ||
    plan.addedTagIds.length > 0 ||
    plan.removedTagIds.length > 0
  );
}

// Every regex trigger's pattern, for rule_regex_matches.
export function regexPatterns(groups: RuleGroup[]): string[] {
  const patterns = new Set<string>();
  for (const g of groups) {
    for (const r of g.rules) {
      for (const t of r.triggers) if (t.operator === "regex") patterns.add(t.value);
    }
  }
  return [...patterns];
}
