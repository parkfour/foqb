import type { SupabaseClient } from "@supabase/supabase-js";

export interface TagOption {
  id: string;
  name: string;
  color: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function fetchTags(supabase: SupabaseClient, organizationId: string): Promise<TagOption[]> {
  const { data } = await supabase.from("tags").select("id, name, color").eq("organization_id", organizationId).order("name");
  return (data ?? []) as TagOption[];
}

// A ?tag= search parameter, if it's one of these tags.
export function tagParam(value: string | undefined, tags: TagOption[]): string | undefined {
  return value && UUID.test(value) && tags.some((t) => t.id === value) ? value : undefined;
}

// The tag ids on an entry as read with journal_entry_tags(tag_id).
export function entryTagIds(entry: { journal_entry_tags?: { tag_id: string }[] | null } | null | undefined): string[] {
  return (entry?.journal_entry_tags ?? []).map((t) => t.tag_id);
}

// An entry's tags, set to exactly these. Null, or what went wrong.
export async function setEntryTags(
  supabase: SupabaseClient,
  orgId: string,
  entryId: string,
  tagIds: string[],
): Promise<{ message: string; code?: string } | null> {
  const wanted = new Set(tagIds);
  const { data: current, error: readError } = await supabase.from("journal_entry_tags").select("tag_id").eq("journal_entry_id", entryId);
  if (readError) return readError;
  const have = new Set((current ?? []).map((t) => t.tag_id as string));
  const add = [...wanted].filter((id) => !have.has(id));
  const remove = [...have].filter((id) => !wanted.has(id));

  if (add.length > 0) {
    const { error } = await supabase
      .from("journal_entry_tags")
      .insert(add.map((tag_id) => ({ organization_id: orgId, journal_entry_id: entryId, tag_id })));
    if (error) return error;
  }
  if (remove.length > 0) {
    const { error } = await supabase.from("journal_entry_tags").delete().eq("journal_entry_id", entryId).in("tag_id", remove);
    if (error) return error;
  }
  return null;
}
