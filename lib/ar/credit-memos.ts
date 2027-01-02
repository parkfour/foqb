import type { SupabaseClient } from "@supabase/supabase-js";
import { findAccountsReceivableAccount } from "@/lib/org/control-accounts";
import { emitHook } from "@/lib/plugins/hooks";
import { ensureServerPluginsLoaded } from "@/lib/plugins/server-loader";

// Credit memos, the same for the page and the API.

export interface CreditMemoInput {
  customerId: string;
  memoNumber: string;
  memoDate: string;
  reason: string;
  invoiceId: string | null;
  lines: { accountId: string; description: string; amount: number }[];
}

// An applied memo is a payment to plugins too (invoice_payment:recorded
// fires on every path that records one).
async function emitApplied(supabase: SupabaseClient, orgId: string, memoId: string): Promise<string | null> {
  const { data } = await supabase
    .from("invoice_payments")
    .select("id, invoice_id, invoices(status)")
    .eq("credit_memo_id", memoId)
    .maybeSingle();
  const payment = data as unknown as { id: string; invoice_id: string; invoices: { status: string } | null } | null;
  if (!payment) return null;
  ensureServerPluginsLoaded();
  await emitHook("invoice_payment:recorded", {
    paymentId: payment.id,
    invoiceId: payment.invoice_id,
    invoiceStatus: payment.invoices?.status ?? "partial",
    orgId,
  });
  return payment.invoice_id;
}

// Posts the memo (and applies it, when an invoice is picked) in one
// database call, create_credit_memo.
export async function postCreditMemo(supabase: SupabaseClient, orgId: string, input: CreditMemoInput): Promise<{ error: string } | { id: string }> {
  const ar = await findAccountsReceivableAccount(supabase, orgId);
  if ("error" in ar) return { error: ar.error };

  const { data, error } = await supabase.rpc("create_credit_memo", {
    p_org_id: orgId,
    p_customer_id: input.customerId,
    p_memo_number: input.memoNumber,
    p_memo_date: input.memoDate,
    p_reason: input.reason,
    p_lines: input.lines.map((l) => ({ account_id: l.accountId, description: l.description, amount: l.amount })),
    p_ar_account_id: ar.id,
    p_invoice_id: input.invoiceId,
  });
  if (error) return { error: error.message };
  const id = data as string;

  const appliedTo = input.invoiceId ? await emitApplied(supabase, orgId, id) : null;
  ensureServerPluginsLoaded();
  await emitHook("credit_memo:created", {
    creditMemoId: id,
    memoNumber: input.memoNumber,
    customerId: input.customerId,
    total: Math.round(input.lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100,
    appliedToInvoiceId: appliedTo,
    orgId,
  });
  return { id };
}

// The whole memo, to one of the same customer's invoices.
export async function applyMemo(supabase: SupabaseClient, orgId: string, memoId: string, invoiceId: string): Promise<{ error: string; code?: string } | { status: string }> {
  const { data, error } = await supabase.rpc("apply_credit_memo", { p_credit_memo_id: memoId, p_invoice_id: invoiceId });
  if (error) return { error: error.message, code: error.code };
  await emitApplied(supabase, orgId, memoId);
  return { status: (data as { status: string }).status };
}
