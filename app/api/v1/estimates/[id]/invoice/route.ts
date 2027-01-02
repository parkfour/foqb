import { estimateError, fieldsOf } from "@/lib/api/sales-documents";
import { apiRoute, badRequest, isUuid } from "@/lib/api/v1";
import { invoiceEstimate } from "@/lib/ar/estimate-documents";

// POST /api/v1/estimates/:id/invoice { invoice_number, invoice_date,
// due_date?, class_id? }
export const POST = apiRoute(async ({ caller, params, json }) => {
  if (!isUuid(params.id)) throw badRequest("Not an estimate id");
  const field = fieldsOf(await json());
  const result = await invoiceEstimate(caller.supabase, caller.userId, params.id, {
    invoiceNumber: field.number("invoice_number"),
    invoiceDate: field.date("invoice_date"),
    dueDate: field.dateOrNull("due_date"),
    classId: field.idOrNull("class_id"),
  });
  if ("error" in result) throw estimateError(result);
  return { data: { id: result.id, journal_entry_id: result.journalEntryId }, status: 201 };
});
