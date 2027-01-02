import type { SupabaseClient } from "@supabase/supabase-js";
import { badRequest, forbidden, fromDatabase, isCents, isUuid } from "@/lib/api/v1";

// Changing budgets over the API.

const MAX_CATEGORIES = 200;
const MAX_AMOUNT = 1e12;
const LOOKUP_CHUNK = 50;

export function monthOf(params: Record<string, string>): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(params.yearMonth)) throw badRequest("The month is YYYY-MM");
  return params.yearMonth;
}

interface Category {
  account_id: string;
  budgeted_amount?: number;
  notes?: string | null;
  rollover?: boolean;
}

export function parseCategories(value: unknown): Category[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CATEGORIES) throw badRequest(`categories is a list of 1 to ${MAX_CATEGORIES}`);
  const seen = new Set<string>();
  return value.map((item: unknown, i) => {
    const at = `categories[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw badRequest(`${at} is an object`);
    const { account_id, budgeted_amount: amount, notes, rollover, ...rest } = item as Record<string, unknown>;
    const extra = Object.keys(rest)[0];
    if (extra) throw badRequest(`${at}.${extra} can't be set; the fields are account_id, budgeted_amount, notes, rollover`);
    if (!isUuid(account_id)) throw badRequest(`${at}.account_id is an account's id`);
    const id = account_id.toLowerCase();
    if (seen.has(id)) throw badRequest(`${at}.account_id is there twice`);
    seen.add(id);
    if (amount !== undefined && (typeof amount !== "number" || !(amount >= 0 && amount < MAX_AMOUNT) || !isCents(amount))) {
      throw badRequest(`${at}.budgeted_amount is a number, zero or more, with at most two decimals`);
    }
    if (notes !== undefined && notes !== null && (typeof notes !== "string" || notes.length > 5000)) throw badRequest(`${at}.notes is text, up to 5000 characters`);
    if (notes !== undefined && amount === undefined) throw badRequest(`${at}.notes goes with a budgeted_amount`);
    if (rollover !== undefined && typeof rollover !== "boolean") throw badRequest(`${at}.rollover is true or false`);
    if (amount === undefined && rollover === undefined) throw badRequest(`${at} needs a budgeted_amount or rollover`);
    return {
      account_id: id,
      ...(amount === undefined ? {} : { budgeted_amount: amount }),
      ...(notes === undefined ? {} : { notes }),
      ...(rollover === undefined ? {} : { rollover }),
    };
  });
}

// Only expense accounts in use have a budget: the month's report shows no others.
export async function checkBudgetAccounts(supabase: SupabaseClient, orgId: string, ids: string[]): Promise<void> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    const { data, error } = await supabase
      .from("accounts")
      .select("id")
      .eq("organization_id", orgId)
      .eq("type", "expense")
      .eq("is_active", true)
      .in("id", ids.slice(i, i + LOOKUP_CHUNK));
    if (error) throw fromDatabase(error);
    for (const a of data ?? []) found.add(a.id as string);
  }
  const missing = ids.find((id) => !found.has(id));
  if (missing) throw badRequest(`${missing} isn't an active expense account in this book`);
}

export async function saveCategories(supabase: SupabaseClient, orgId: string, yearMonth: string, categories: Category[]): Promise<void> {
  const row = ({ account_id, budgeted_amount, notes }: Category) => ({
    organization_id: orgId,
    account_id,
    year_month: yearMonth,
    budgeted_amount,
    updated_at: new Date().toISOString(),
    ...(notes === undefined ? {} : { notes: notes?.trim() || null }),
  });
  const budgeted = categories.filter((c) => c.budgeted_amount !== undefined);
  // Apart, so notes left out stay as they are.
  for (const group of [budgeted.filter((c) => c.notes === undefined), budgeted.filter((c) => c.notes !== undefined)]) {
    if (group.length === 0) continue;
    const { error } = await supabase.from("monthly_budgets").upsert(group.map(row), { onConflict: "organization_id,account_id,year_month" });
    if (error) throw fromDatabase(error);
  }
  for (const rollover of [true, false]) {
    const ids = categories.filter((c) => c.rollover === rollover).map((c) => c.account_id);
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
      const { data, error } = await supabase
        .from("accounts")
        .update({ budget_rollover: rollover })
        .eq("organization_id", orgId)
        .in("id", ids.slice(i, i + LOOKUP_CHUNK))
        .select("id");
      if (error) throw fromDatabase(error);
      if (!data?.length) throw forbidden();
    }
  }
}
