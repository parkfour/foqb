import type { SupabaseClient } from "@supabase/supabase-js";

// Savings goals (piggy_banks): money in an asset account set aside for
// something. Only earmarks: the saved amount is the sum of the goal's
// events, and nothing is posted to the books.

export interface PiggyBankEvent {
  id: string;
  amount: number;
  event_date: string;
  notes: string | null;
}

export interface PiggyBank {
  id: string;
  account_id: string;
  name: string;
  target_amount: number | null;
  target_date: string | null;
  notes: string | null;
  is_active: boolean;
  saved: number;
  events: PiggyBankEvent[];
}

export async function fetchPiggyBanks(supabase: SupabaseClient, orgId: string): Promise<PiggyBank[]> {
  const { data, error } = await supabase
    .from("piggy_banks")
    .select("id, account_id, name, target_amount, target_date, notes, is_active, piggy_bank_events(id, amount, event_date, notes)")
    .eq("organization_id", orgId)
    .order("name");
  if (error) throw error;
  return ((data ?? []) as (Omit<PiggyBank, "saved" | "events"> & { piggy_bank_events: PiggyBankEvent[] })[]).map(
    ({ piggy_bank_events, ...goal }) => {
      const events = [...piggy_bank_events]
        .map((e) => ({ ...e, amount: Number(e.amount) }))
        .sort((a, b) => b.event_date.localeCompare(a.event_date));
      return {
        ...goal,
        target_amount: goal.target_amount === null ? null : Number(goal.target_amount),
        saved: Math.round(events.reduce((s, e) => s + e.amount, 0) * 100) / 100,
        events,
      };
    },
  );
}

// How much is set aside in each account.
export function setAsideByAccount(goals: PiggyBank[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const g of goals) totals.set(g.account_id, Math.round(((totals.get(g.account_id) ?? 0) + g.saved) * 100) / 100);
  return totals;
}
