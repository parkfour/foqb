import { ApiError } from "@/lib/api/auth";
import { listDocuments } from "@/lib/api/documents";
import { apiRoute } from "@/lib/api/v1";
import { createBill, type BillInput } from "@/lib/ar/create-bill";

// GET /api/v1/bills?organization_id=&status=&vendor_id=
export const GET = listDocuments("bill");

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
