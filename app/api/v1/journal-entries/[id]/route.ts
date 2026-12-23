import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";
import { ENTRY_COLUMNS } from "@/lib/api/columns";

// GET /api/v1/journal-entries/:id
export const GET = apiRoute(async ({ caller, params }) => {
  if (!isUuid(params.id)) throw badRequest("Not an entry id");
  const { data, error } = await caller.supabase.from("journal_entries").select(ENTRY_COLUMNS).eq("id", params.id).single();
  if (error) throw fromDatabase(error);
  return { data };
});
