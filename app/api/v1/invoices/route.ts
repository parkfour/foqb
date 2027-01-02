import { ApiError } from "@/lib/api/auth";
import { listDocuments } from "@/lib/api/documents";
import { apiRoute } from "@/lib/api/v1";
import { createInvoice, type InvoiceInput } from "@/lib/ar/create-invoice";

// GET /api/v1/invoices?organization_id=&status=&customer_id=
export const GET = listDocuments("invoice");

// POST /api/v1/invoices { organization_id, customer_id, invoice_number,
// invoice_date, due_date?, tax_rate?, tax_rate_ids?, lines[], class_id?,
// currency?, exchange_rate? }: the same as the app's New Invoice.
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const input = { ...body, organization_id: ctx.orgId(body) } as unknown as InvoiceInput;
  if (!Array.isArray(input.lines)) throw new ApiError(400, "invalid_request", "lines is a list");
  const result = await createInvoice(ctx.caller.supabase, input, ctx.caller.userId);
  if ("error" in result) throw new ApiError(result.status >= 500 ? 500 : result.status, result.status >= 500 ? "internal" : "rejected", result.error);
  return { data: { id: result.id, journal_entry_id: result.journalEntryId }, status: 201 };
});
