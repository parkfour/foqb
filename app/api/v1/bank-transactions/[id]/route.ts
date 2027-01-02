import { ApiError } from "@/lib/api/auth";
import { BANK_TRANSACTION_COLUMNS } from "@/lib/api/columns";
import { apiRoute, badRequest, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";
import type { SupabaseClient } from "@supabase/supabase-js";

async function read(supabase: SupabaseClient, id: string): Promise<{ id: string; status: string }> {
  if (!isUuid(id)) throw badRequest("Not a bank transaction id");
  const { data, error } = await supabase.from("bank_transactions").select(BANK_TRANSACTION_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw new ApiError(404, "not_found", "Bank transaction not found");
  return data;
}

// GET /api/v1/bank-transactions/:id
export const GET = apiRoute(async ({ caller, params }) => ({ data: await read(caller.supabase, params.id) }));

// DELETE /api/v1/bank-transactions/:id: an ignored one only, as in the app.
// It has no entry, and ignoring it first is the confirmation.
export const DELETE = apiRoute(async ({ caller, params }) => {
  const row = await read(caller.supabase, params.id);
  if (row.status !== "ignored") throw new ApiError(409, "not_ignored", "Ignore the transaction before deleting it");
  const { data, error } = await caller.supabase
    .from("bank_transactions")
    .delete()
    .eq("id", row.id)
    .eq("status", "ignored")
    .select("id")
    .maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw forbidden();
  return { data: { id: row.id, deleted: true } };
});
