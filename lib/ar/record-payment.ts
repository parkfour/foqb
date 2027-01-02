import type { SupabaseClient } from "@supabase/supabase-js";
import { emitHook } from "@/lib/plugins/hooks";
import { ensureServerPluginsLoaded } from "@/lib/plugins/server-loader";
import { findAccountsPayableAccount, findAccountsReceivableAccount } from "@/lib/org/control-accounts";

export interface PaymentInput {
  payment_date: string;
  amount?: number | null;
  // Where an invoice's payment went, or a bill's came from.
  account_id?: string | null;
  bank_transaction_id?: string | null;
  // An invoice or bill in another currency: the amount in it, the rate on
  // the day, and where the exchange gain or loss goes.
  foreign_amount?: number | null;
  exchange_rate?: number | null;
  fx_account_id?: string | null;
}

export type PaymentResult = { id: string; status: string } | { error: string; httpStatus: number };

// Records a payment on an invoice or a bill: the app's payment forms and
// the API.
//
// Balance check, bank-transaction matching (which uses the bank
// transaction's own amount and account, not client-supplied values),
// posting and the document's status update all happen in one transaction
// with its row locked — see 20260101000036_record_payments.sql. One in
// another currency also books the realized exchange gain or loss
// (20260101000104_multicurrency_polish.sql).
export async function recordPayment(
  supabase: SupabaseClient,
  userId: string,
  kind: "invoice" | "bill",
  documentId: string,
  input: PaymentInput,
): Promise<PaymentResult> {
  const isInvoice = kind === "invoice";
  const { data: document } = await supabase
    .from(isInvoice ? "invoices" : "bills")
    .select("id, organization_id, currency")
    .eq("id", documentId)
    .maybeSingle();
  if (!document) return { error: `${isInvoice ? "Invoice" : "Bill"} not found`, httpStatus: 404 };
  const orgId = document.organization_id as string;

  const { data: membership } = await supabase
    .from("organization_members")
    .select("id")
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!membership) return { error: "Forbidden", httpStatus: 403 };

  const control = await (isInvoice ? findAccountsReceivableAccount : findAccountsPayableAccount)(supabase, orgId);
  if ("error" in control) return { error: control.error, httpStatus: 400 };

  const { data, error } = await supabase.rpc(`record_${document.currency ? "foreign_" : ""}${kind}_payment`, {
    [`p_${kind}_id`]: documentId,
    p_payment_date: input.payment_date,
    [isInvoice ? "p_deposit_account_id" : "p_payment_account_id"]: input.account_id ?? null,
    [isInvoice ? "p_ar_account_id" : "p_ap_account_id"]: control.id,
    p_bank_transaction_id: input.bank_transaction_id ?? null,
    ...(document.currency
      ? {
          p_foreign_amount: input.foreign_amount ?? null,
          p_exchange_rate: input.exchange_rate ?? null,
          p_fx_account_id: input.fx_account_id ?? null,
        }
      : { p_amount: input.amount ?? null }),
  });
  if (error) return { error: error.message, httpStatus: 400 };

  const { id, status } = data as { id: string; status: string };
  ensureServerPluginsLoaded();
  if (isInvoice) await emitHook("invoice_payment:recorded", { paymentId: id, invoiceId: documentId, invoiceStatus: status, orgId });
  else await emitHook("bill_payment:recorded", { paymentId: id, billId: documentId, billStatus: status, orgId });
  return { id, status };
}
