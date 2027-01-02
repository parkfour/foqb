import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";

// POST /api/v1/bank-transactions/:id/reopen: return a categorized or ignored
// bank transaction to unreconciled (voiding its entry; refused if tied to a
// reconciliation, payment, or locked period).
export const POST = apiRoute(async ({ caller, params }) => {
  if (!isUuid(params.id)) throw badRequest("Not a bank transaction id");
  const { data: row, error: readError } = await caller.supabase
    .from("bank_transactions")
    .select("status")
    .eq("id", params.id)
    .maybeSingle();
  if (readError) throw fromDatabase(readError);
  if (!row) throw new ApiError(404, "not_found", "Bank transaction not found");
  if (row.status === "unreconciled") throw new ApiError(409, "not_booked", "This transaction is already uncategorized");

  const { error } = await caller.supabase.rpc("reopen_bank_transaction", {
    p_bank_transaction_id: params.id,
  });
  // It was there to be re-opened, so the function not finding it means the
  // caller can read the row but not change it.
  if (error && /^Only a categorized or ignored/.test(error.message)) throw forbidden();
  if (error) throw fromDatabase(error);
  return { data: { id: params.id, status: "unreconciled" } };
});
