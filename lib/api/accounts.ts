import type { ApiCaller } from "@/lib/api/auth";
import type { MemberRole } from "@/lib/org/current";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "@/lib/api/auth";
import { badRequest, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";
import { instanceTimezone } from "@/lib/org/book-clock";
import { localDate } from "@/lib/time/book-time";

// bank_balance is what the bank last said, for a linked account.
export const ACCOUNT_COLUMNS = "id, account_number, name, type, currency, is_active, bank_balance, bank_balance_at";

interface AccountRow {
  id: string;
  organization_id?: string;
}

// The caller's role in a book, or null if they aren't in it.
export async function roleInBook({ supabase, userId }: Pick<ApiCaller, "supabase" | "userId">, orgId: string): Promise<MemberRole | null> {
  const { data, error } = await supabase.from("organization_members").select("role").eq("organization_id", orgId).eq("user_id", userId).maybeSingle();
  if (error) throw fromDatabase(error);
  return (data?.role as MemberRole | undefined) ?? null;
}

// Today in the book's timezone. 403 for a book that isn't theirs.
export async function todayInBook(supabase: SupabaseClient, orgId: string): Promise<string> {
  const { data, error } = await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw forbidden();
  return localDate((data.timezone as string | null) ?? instanceTimezone());
}

// Each account with its balance as of a date, in the book's currency, the
// way the trial balance has it: above zero is the usual side (money held,
// owed, earned or spent).
export async function withBalances<T extends AccountRow>(
  supabase: SupabaseClient,
  orgId: string,
  asOf: string,
  accounts: T[],
): Promise<(T & { balance: number })[]> {
  if (accounts.length === 0) return [];
  const { data, error } = await supabase
    .rpc("get_trial_balance", { p_org_id: orgId, p_as_of_date: asOf })
    .in("account_id", accounts.map((a) => a.id));
  if (error) throw fromDatabase(error);
  const balances = new Map(((data ?? []) as { account_id: string; balance: number | string }[]).map((b) => [b.account_id, Number(b.balance)]));
  return accounts.map((a) => ({ ...a, balance: balances.get(a.id) ?? 0 }));
}

export async function readAccount(supabase: SupabaseClient, id: string): Promise<AccountRow & { organization_id: string }> {
  if (!isUuid(id)) throw badRequest("Not an account id");
  const { data, error } = await supabase.from("accounts").select(`${ACCOUNT_COLUMNS}, organization_id`).eq("id", id).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw new ApiError(404, "not_found", "Account not found");
  return data as unknown as AccountRow & { organization_id: string };
}
