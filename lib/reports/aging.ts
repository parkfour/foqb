import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { readAllRows } from "@/lib/supabase/read-all";

export type AgingBucket = "current" | "1-30" | "31-60" | "61-90" | "90+";

export interface AgingRow {
  id: string;
  number: string;
  partyId: string | null;
  partyName: string;
  dueDate: string;
  remaining: number;
  daysOverdue: number;
  bucket: AgingBucket;
  // An unapplied credit memo: remaining is negative (it lowers what's owed).
  isCredit?: boolean;
}

export const AGING_BUCKETS: AgingBucket[] = ["current", "1-30", "31-60", "61-90", "90+"];

function bucketFor(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "1-30";
  if (daysOverdue <= 60) return "31-60";
  if (daysOverdue <= 90) return "61-90";
  return "90+";
}

function daysBetween(asOf: string, dueDate: string): number {
  const msPerDay = 1000 * 60 * 60 * 24;
  return Math.round((new Date(asOf).getTime() - new Date(dueDate).getTime()) / msPerDay);
}

interface RawDocument {
  id: string;
  number: string;
  date: string;
  due_date: string | null;
  tax_amount?: number;
  party: { id: string; name: string } | null;
  lines: { amount: number }[];
  payments: { amount: number }[];
}

function toAgingRows(documents: RawDocument[], asOf: string): AgingRow[] {
  return documents
    .map((doc) => {
      const total =
        doc.lines.reduce((sum, l) => sum + Number(l.amount), 0) + Number(doc.tax_amount ?? 0);
      const paid = doc.payments.reduce((sum, p) => sum + Math.abs(Number(p.amount)), 0);
      const remaining = Math.round((total - paid) * 100) / 100;
      const dueDate = doc.due_date ?? doc.date;
      const daysOverdue = daysBetween(asOf, dueDate);

      return {
        id: doc.id,
        number: doc.number,
        partyId: doc.party?.id ?? null,
        partyName: doc.party?.name ?? "—",
        dueDate,
        remaining,
        daysOverdue,
        bucket: bucketFor(daysOverdue),
      };
    })
    .filter((row) => row.remaining > 0)
    .sort((a, b) => b.daysOverdue - a.daysOverdue);
}

export async function fetchArAging(orgId: string, asOf: string, client?: SupabaseClient): Promise<AgingRow[]> {
  const supabase = client ?? (await createClient());
  const data = await readAllRows<RawDocument>((from, to) =>
    supabase
      .from("invoices")
      .select(
        "id, number:invoice_number, date:invoice_date, due_date, tax_amount, party:customers(id, name), lines:invoice_lines(amount), payments:invoice_payments(amount)",
      )
      .eq("organization_id", orgId)
      .in("status", ["open", "partial"])
      .lte("invoice_date", asOf)
      .order("id")
      .range(from, to) as never,
  );

  const credits = await fetchUnappliedCreditRows(supabase, orgId, asOf);
  return [...toAgingRows(data, asOf), ...credits].sort(
    (a, b) => b.daysOverdue - a.daysOverdue,
  );
}

interface RawMemo {
  id: string;
  memo_number: string;
  memo_date: string;
  total: number;
  party: { id: string; name: string } | null;
  invoice_payments: { id: string }[];
}

// Credit memos not yet applied to an invoice already lower Accounts
// Receivable, so they're in the aging too, as negative rows aged from the
// memo's date. (An applied memo is a payment on its invoice.)
async function fetchUnappliedCreditRows(supabase: SupabaseClient, orgId: string, asOf: string): Promise<AgingRow[]> {
  const data = await readAllRows<RawMemo>((from, to) =>
    supabase
      .from("credit_memos")
      .select("id, memo_number, memo_date, total, party:customers(id, name), invoice_payments(id)")
      .eq("organization_id", orgId)
      .lte("memo_date", asOf)
      .order("id")
      .range(from, to) as never,
  );
  return data
    .filter((m) => m.invoice_payments.length === 0 && Number(m.total) > 0)
    .map((m) => {
      const daysOverdue = daysBetween(asOf, m.memo_date);
      return {
        id: m.id,
        number: m.memo_number,
        partyId: m.party?.id ?? null,
        partyName: m.party?.name ?? "—",
        dueDate: m.memo_date,
        remaining: -Math.round(Number(m.total) * 100) / 100,
        daysOverdue,
        bucket: bucketFor(daysOverdue),
        isCredit: true,
      };
    });
}

export async function fetchApAging(orgId: string, asOf: string, client?: SupabaseClient): Promise<AgingRow[]> {
  const supabase = client ?? (await createClient());
  const data = await readAllRows<RawDocument>((from, to) =>
    supabase
      .from("bills")
      .select(
        "id, number:bill_number, date:bill_date, due_date, party:vendors(id, name), lines:bill_lines(amount), payments:bill_payments(amount)",
      )
      .eq("organization_id", orgId)
      .in("status", ["open", "partial"])
      .lte("bill_date", asOf)
      .order("id")
      .range(from, to) as never,
  );

  return toAgingRows(data, asOf);
}

export interface PartyDocumentRow {
  id: string;
  number: string;
  date: string;
  dueDate: string;
  status: "open" | "partial" | "paid" | "void";
  total: number;
  paid: number;
  remaining: number;
  daysOverdue: number;
  bucket: AgingBucket;
}

interface RawPartyDocument extends RawDocument {
  status: "open" | "partial" | "paid" | "void";
}

// Unlike toAgingRows (org-wide aging report, only outstanding balances),
// this keeps every document regardless of status/remaining — a customer or
// vendor status page shows full history, not just what's still owed. A
// void document is treated as owing nothing (it was cancelled) even though
// its lines/payments are still shown for the record.
function toPartyRows(documents: RawPartyDocument[], asOf: string): PartyDocumentRow[] {
  return documents
    .map((doc) => {
      const total =
        doc.lines.reduce((sum, l) => sum + Number(l.amount), 0) + Number(doc.tax_amount ?? 0);
      const paid = doc.payments.reduce((sum, p) => sum + Math.abs(Number(p.amount)), 0);
      const remaining = doc.status === "void" ? 0 : Math.round((total - paid) * 100) / 100;
      const dueDate = doc.due_date ?? doc.date;
      const daysOverdue = daysBetween(asOf, dueDate);

      return {
        id: doc.id,
        number: doc.number,
        date: doc.date,
        dueDate,
        status: doc.status,
        total: Math.round(total * 100) / 100,
        paid: Math.round(paid * 100) / 100,
        remaining,
        daysOverdue,
        bucket: bucketFor(daysOverdue),
      };
    })
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

export async function fetchCustomerInvoices(
  orgId: string,
  customerId: string,
  asOf: string,
): Promise<PartyDocumentRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("invoices")
    .select(
      "id, number:invoice_number, date:invoice_date, due_date, status, tax_amount, party:customers(id, name), lines:invoice_lines(amount), payments:invoice_payments(amount)",
    )
    .eq("organization_id", orgId)
    .eq("customer_id", customerId);

  if (error) throw error;
  return toPartyRows((data as unknown as RawPartyDocument[]) ?? [], asOf);
}

export async function fetchVendorBills(
  orgId: string,
  vendorId: string,
  asOf: string,
): Promise<PartyDocumentRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("bills")
    .select(
      "id, number:bill_number, date:bill_date, due_date, status, party:vendors(id, name), lines:bill_lines(amount), payments:bill_payments(amount)",
    )
    .eq("organization_id", orgId)
    .eq("vendor_id", vendorId);

  if (error) throw error;
  return toPartyRows((data as unknown as RawPartyDocument[]) ?? [], asOf);
}
