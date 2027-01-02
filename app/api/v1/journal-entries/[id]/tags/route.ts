import { ENTRY_COLUMNS } from "@/lib/api/columns";
import { apiRoute, badRequest, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";
import { setEntryTags } from "@/lib/tags";

const MAX_TAGS = 50;

// PUT /api/v1/journal-entries/:id/tags { tag_ids }: the entry's tags become
// exactly these.
export const PUT = apiRoute(async ({ caller, params, json }) => {
  if (!isUuid(params.id)) throw badRequest("Not an entry id");
  const { tag_ids: tagIds } = await json();
  if (!Array.isArray(tagIds) || tagIds.length > MAX_TAGS || !tagIds.every(isUuid)) throw badRequest(`tag_ids is a list of up to ${MAX_TAGS} tags' ids`);
  const { data: entry, error } = await caller.supabase.from("journal_entries").select("organization_id").eq("id", params.id).single();
  if (error) throw fromDatabase(error);
  // As the database will compare them.
  const wanted = [...new Set(tagIds.map((id) => id.toLowerCase()))];
  const problem = await setEntryTags(caller.supabase, entry.organization_id as string, params.id, wanted);
  if (problem) throw fromDatabase(problem);

  const { data, error: readError } = await caller.supabase.from("journal_entries").select(ENTRY_COLUMNS).eq("id", params.id).single();
  if (readError) throw fromDatabase(readError);
  const now = (data as unknown as { journal_entry_tags: { tag_id: string }[] }).journal_entry_tags;
  // Someone who may only read can't take tags off, and isn't told so.
  if (now.some((t) => !wanted.includes(t.tag_id))) throw forbidden();
  return { data };
});
