import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";

// POST /api/v1/bank-transactions/:id/ignore: set an unreconciled bank
// transaction aside without booking it (e.g. a duplicate).
export const POST = apiRoute(async ({ caller, params }) => {
  if (!isUuid(params.id)) throw badRequest("Not a bank transaction id");
  const { data, error } = await caller.supabase
    .from("bank_transactions")
    .update({ status: "ignored" })
    .eq("id", params.id)
    .eq("status", "unreconciled")
    .select("id, status")
    .maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) {
    const { data: row } = await caller.supabase.from("bank_transactions").select("status").eq("id", params.id).maybeSingle();
    if (!row) throw new ApiError(404, "not_found", "Bank transaction not found");
    if (row.status === "unreconciled") throw forbidden();
    throw new ApiError(409, "not_unreconciled", "Only an uncategorized transaction can be ignored");
  }
  return { data };
});
