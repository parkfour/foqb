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
