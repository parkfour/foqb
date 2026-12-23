import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/time/book-time";
import { occurrencesBetween, type Frequency } from "@/lib/recurring/schedule";
import { fetchBalanceSheet } from "@/lib/reports";
import { merchantKey } from "@/lib/subscriptions/detect";

// Bills expected each month (expected_bills), and whether the bank feed
// shows each one paid: money out from the bill's account (or any), with
// the bill's text in the description, an amount in its range, within a
// week of the date it's due.

export interface ExpectedBill {
  id: string;
  name: string;
  match_text: string;
  min_amount: number;
  max_amount: number;
  frequency: Frequency;
  anchor_date: string;
  account_id: string | null;
}

export interface FeedPayment {
  id: string;
  date: string;
  name: string;
  amount: number; // negative: money out
  account_id: string;
}

export interface BillDue {
  bill: ExpectedBill;
  due: string;
  status: "paid" | "due" | "late";
  paid: FeedPayment | null;
  // What it's expected to take: the payment, or the middle of the range.
  amount: number;
}

export const MATCH_WINDOW_DAYS = 7;

const typical = (b: ExpectedBill) => Math.round(((Number(b.min_amount) + Number(b.max_amount)) / 2) * 100) / 100;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

export function billsDue(bills: ExpectedBill[], payments: FeedPayment[], from: string, to: string, today: string): BillDue[] {
  const used = new Set<string>();
  const dues = bills
    .flatMap((bill) => occurrencesBetween(bill.anchor_date, bill.frequency, from, to).map((due) => ({ bill, due })))
    .sort((a, b) => a.due.localeCompare(b.due) || a.bill.name.localeCompare(b.bill.name));

  return dues.map(({ bill, due }) => {
    const text = bill.match_text.toLowerCase();
    const candidates = payments
      .filter(
        (p) =>
          !used.has(p.id) &&
          p.amount < 0 &&
          -p.amount >= Number(bill.min_amount) &&
          -p.amount <= Number(bill.max_amount) &&
          (p.name.toLowerCase().includes(text) || merchantKey(p.name).includes(text)) &&
          (!bill.account_id || p.account_id === bill.account_id) &&
          Math.abs(dayNumber(p.date) - dayNumber(due)) <= MATCH_WINDOW_DAYS,
      )
      .sort((a, b) => Math.abs(dayNumber(a.date) - dayNumber(due)) - Math.abs(dayNumber(b.date) - dayNumber(due)));
    const paid = candidates[0] ?? null;
    if (paid) used.add(paid.id);
    return {
      bill,
      due,
      paid,
      amount: paid ? -paid.amount : typical(bill),
      status: paid ? "paid" : due < today ? "late" : "due",
    } satisfies BillDue;
  });
}

export interface MonthForecast {
  bills: BillDue[];
  paidTotal: number;
  unpaidTotal: number;
  cashNow: number;
  projected: number;
}

// The month's bills and a month-end projection: the money in bank-linked
// asset accounts today, less the bills still to be paid this month.
// ponytail: income and recurring entries still to come aren't counted;
// add them to the projection if it reads too low.
export async function monthForecast(supabase: SupabaseClient, orgId: string, today: string): Promise<MonthForecast> {
  const from = `${today.slice(0, 7)}-01`;
  const to = addDays(`${nextMonth(today.slice(0, 7))}-01`, -1);
  const [{ data: bills, error }, { data: payments, error: feedError }, { data: linked }, sheet] = await Promise.all([
    supabase
      .from("expected_bills")
      .select("id, name, match_text, min_amount, max_amount, frequency, anchor_date, account_id")
      .eq("organization_id", orgId)
      .eq("is_active", true),
    supabase
      .from("bank_transactions")
      .select("id, date, name, amount, account_id")
      .eq("organization_id", orgId)
      .lt("amount", 0)
      .neq("status", "ignored")
      .gte("date", addDays(from, -MATCH_WINDOW_DAYS))
      .lte("date", addDays(to, MATCH_WINDOW_DAYS))
      .limit(5000),
    supabase.from("accounts").select("id, has_bank_feed").eq("organization_id", orgId).eq("type", "asset"),
    fetchBalanceSheet(orgId, today),
  ]);
  if (error) throw error;
  if (feedError) throw feedError;

  const due = billsDue((bills ?? []) as ExpectedBill[], (payments ?? []) as FeedPayment[], from, to, today);
  const bankLinked = new Set(((linked ?? []) as { id: string; has_bank_feed: boolean }[]).filter((a) => a.has_bank_feed).map((a) => a.id));
  const cashNow = sheet.filter((r) => r.account_id && bankLinked.has(r.account_id)).reduce((s, r) => s + Number(r.balance), 0);
  const paidTotal = due.filter((d) => d.status === "paid").reduce((s, d) => s + d.amount, 0);
  const unpaidTotal = due.filter((d) => d.status !== "paid").reduce((s, d) => s + d.amount, 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { bills: due, paidTotal: round(paidTotal), unpaidTotal: round(unpaidTotal), cashNow: round(cashNow), projected: round(cashNow - unpaidTotal) };
}

function nextMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split("-").map(Number);
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
}
