import { ApiError } from "@/lib/api/auth";
import { apiRoute, fromDatabase, listResult } from "@/lib/api/v1";
import { createInvoice, type InvoiceInput } from "@/lib/ar/create-invoice";

// GET /api/v1/invoices?organization_id=&status=
export const GET = apiRoute(async (ctx) => {
  const page = ctx.page();
  let query = ctx.caller.supabase
    .from("invoices")
    .select(
      "id, customer_id, invoice_number, invoice_date, due_date, status, tax_rate, tax_amount, currency, exchange_rate, journal_entry_id, invoice_lines(item_id, account_id, description, quantity, unit_price, amount), invoice_payments(id, payment_date, amount, foreign_amount, exchange_rate)",
      { count: "exact" },
    )
    .eq("organization_id", ctx.orgId())
    .order("invoice_date", { ascending: false })
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  const status = ctx.query("status");
  if (status) query = query.eq("status", status);
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});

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
