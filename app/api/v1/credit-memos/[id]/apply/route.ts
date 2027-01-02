import { ApiError } from "@/lib/api/auth";
import { fieldsOf, readSalesDocument } from "@/lib/api/sales-documents";
import { apiRoute, badRequest, forbidden, fromDatabase } from "@/lib/api/v1";
import { applyMemo } from "@/lib/ar/credit-memos";

// POST /api/v1/credit-memos/:id/apply { invoice_id }: the whole memo, to one
// of the same customer's invoices that still owes at least that much.
export const POST = apiRoute(async ({ caller, params, json }) => {
  const invoiceId = fieldsOf(await json()).id("invoice_id");
  const memo = await readSalesDocument("creditMemo", caller.supabase, params.id);
  const alreadyApplied = new ApiError(409, "already_applied", "This credit memo has already been applied");
  if (memo.applied_to_invoice_id) throw alreadyApplied;
  const [{ data: book }, { data: invoice }] = await Promise.all([
    caller.supabase.from("credit_memos").select("organization_id").eq("id", params.id).single(),
    caller.supabase.from("invoices").select("organization_id").eq("id", invoiceId).maybeSingle(),
  ]);
  if (!book || invoice?.organization_id !== book.organization_id) throw badRequest("invoice_id isn't an invoice in the memo's book");
  const result = await applyMemo(caller.supabase, book.organization_id as string, params.id, invoiceId);
  if ("error" in result) {
    // Someone else applied it meanwhile.
    if (result.code === "23505" || result.error === alreadyApplied.message) throw alreadyApplied;
    if (/^Invoice is already/.test(result.error)) throw new ApiError(409, "conflict", result.error);
    // The function can't see the invoice of someone who may only read it.
    throw result.error === "Invoice not found" ? forbidden() : fromDatabase({ message: result.error });
  }
  return { data: { id: params.id, invoice_id: invoiceId, invoice_status: result.status } };
});
