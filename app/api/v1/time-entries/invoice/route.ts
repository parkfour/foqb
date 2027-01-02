import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, fromDatabase, isDate, isUuid } from "@/lib/api/v1";
import { invoiceUnbilledTime } from "@/lib/ar/invoice-time";

// POST /api/v1/time-entries/invoice { organization_id, customer_id,
// invoice_number, invoice_date, due_date? }: one invoice for the customer's
// unbilled billable hours.
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const organizationId = ctx.orgId(body);
  const { customer_id: customerId, invoice_date: invoiceDate } = body;
  const invoiceNumber = typeof body.invoice_number === "string" ? body.invoice_number.trim() : "";
  const dueDate = body.due_date ?? null;
  if (!isUuid(customerId)) throw badRequest("customer_id is a customer's id");
  if (!invoiceNumber || invoiceNumber.length > 50) throw badRequest("invoice_number: 1 to 50 characters");
  if (!isDate(invoiceDate)) throw badRequest("invoice_date is a date, YYYY-MM-DD");
  if (dueDate !== null && !isDate(dueDate)) throw badRequest("due_date is a date, YYYY-MM-DD");
  const result = await invoiceUnbilledTime(ctx.caller.supabase, ctx.caller.userId, { organizationId, customerId, invoiceNumber, invoiceDate, dueDate });
  if ("error" in result) {
    if (result.status === 409) throw new ApiError(409, "conflict", result.error);
    if (result.status >= 500) throw new ApiError(500, "internal", result.error);
    throw fromDatabase({ message: result.error });
  }
  return { data: { id: result.id, journal_entry_id: result.journalEntryId, time_entries: result.entries }, status: 201 };
});
