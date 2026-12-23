import { ApiError } from "@/lib/api/auth";
import { apiRoute, fromDatabase, listResult } from "@/lib/api/v1";
import { createBill, type BillInput } from "@/lib/ar/create-bill";

// GET /api/v1/bills?organization_id=&status=
export const GET = apiRoute(async (ctx) => {
  const page = ctx.page();
  let query = ctx.caller.supabase
    .from("bills")
    .select(
      "id, vendor_id, bill_number, bill_date, due_date, status, currency, exchange_rate, journal_entry_id, bill_lines(item_id, account_id, description, quantity, unit_price, amount), bill_payments(id, payment_date, amount, foreign_amount, exchange_rate)",
      { count: "exact" },
    )
    .eq("organization_id", ctx.orgId())
    .order("bill_date", { ascending: false })
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  const status = ctx.query("status");
  if (status) query = query.eq("status", status);
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});

// POST /api/v1/bills { organization_id, vendor_id, bill_number, bill_date,
// due_date?, lines[], class_id?, currency?, exchange_rate? }
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const input = { ...body, organization_id: ctx.orgId(body) } as unknown as BillInput;
  if (!Array.isArray(input.lines)) throw new ApiError(400, "invalid_request", "lines is a list");
  const result = await createBill(ctx.caller.supabase, input, ctx.caller.userId);
  if ("error" in result) throw new ApiError(result.status >= 500 ? 500 : result.status, result.status >= 500 ? "internal" : "rejected", result.error);
  return { data: { id: result.id, journal_entry_id: result.journalEntryId }, status: 201 };
});
