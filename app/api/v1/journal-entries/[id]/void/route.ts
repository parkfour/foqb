import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";

// POST /api/v1/journal-entries/:id/void: voids a posted entry (it stays,
// marked void; nothing is deleted). An entry booked from the bank feed is
// re-opened instead (bank-transactions/:id/reopen), so its bank row goes back to the feed.
export const POST = apiRoute(async ({ caller, params }) => {
  if (!isUuid(params.id)) throw badRequest("Not an entry id");
  const { data: banked } = await caller.supabase.from("bank_transactions").select("id").eq("journal_entry_id", params.id).limit(1);
  if ((banked ?? []).length > 0) {
    throw new ApiError(409, "booked_from_bank_feed", "This entry was booked from the bank feed; re-open its bank transaction instead");
  }
  const { data, error } = await caller.supabase
    .from("journal_entries")
    .update({ status: "void" })
    .eq("id", params.id)
    .eq("status", "posted")
    .select("id, status")
    .maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw new ApiError(409, "not_posted", "Only a posted entry you can change can be voided");
  return { data };
});
