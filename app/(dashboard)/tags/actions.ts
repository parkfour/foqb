"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import type { ActionState } from "@/app/(dashboard)/actions";

const COLOR = /^#[0-9a-f]{6}$/i;

function cleanName(raw: FormDataEntryValue | string | null): string | null {
  const name = String(raw ?? "").trim();
  return name && name.length <= 50 ? name : null;
}

function revalidateTagged() {
  for (const path of ["/tags", "/rules", "/journal", "/register", "/transactions", "/reports", "/cash-flow"]) revalidatePath(path);
}

function friendly(message: string): string {
  return /duplicate key|tags_org_lower_name/.test(message) ? "There's already a tag with that name" : message;
}

export async function createTag(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orgId = await getCurrentOrgId();
  const name = cleanName(formData.get("name"));
  const color = (formData.get("color") as string) || null;
  if (!orgId) return { error: "Choose a book first" };
  if (!name) return { error: "Give the tag a name (up to 50 characters)" };
  if (color && !COLOR.test(color)) return { error: "Pick a color" };
  const supabase = await createClient();
  const { error } = await supabase.from("tags").insert({ organization_id: orgId, name, color });
  if (error) return { error: friendly(error.message) };
  revalidateTagged();
  return { error: null };
}

export async function updateTag(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = formData.get("id") as string;
  const name = cleanName(formData.get("name"));
  const color = (formData.get("color") as string) || null;
  if (!id || !name) return { error: "Give the tag a name (up to 50 characters)" };
  if (color && !COLOR.test(color)) return { error: "Pick a color" };
  const supabase = await createClient();
  const { error } = await supabase.from("tags").update({ name, color }).eq("id", id);
  if (error) return { error: friendly(error.message) };
  revalidateTagged();
  return { error: null };
}

// Takes the tag off every entry too.
export async function deleteTag(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("tags").delete().eq("id", id);
  revalidateTagged();
}

// An entry's tags, set to exactly these. A new name in newTag is made first.
export async function setEntryTagsAction(
  entryId: string,
  tagIds: string[],
  newTag?: string,
): Promise<{ error: string | null; tagIds?: string[] }> {
  const supabase = await createClient();
  const { data: entry } = await supabase.from("journal_entries").select("organization_id").eq("id", entryId).maybeSingle();
  if (!entry) return { error: "Entry not found" };
  const orgId = entry.organization_id as string;

  const wanted = new Set(tagIds);
  if (newTag !== undefined) {
    const name = cleanName(newTag);
    if (!name) return { error: "A tag's name is up to 50 characters" };
    const { data: existing } = await supabase.from("tags").select("id").eq("organization_id", orgId).ilike("name", name.replace(/[\\%_]/g, (c) => `\\${c}`)).maybeSingle();
    if (existing) wanted.add(existing.id as string);
    else {
      const { data: made, error } = await supabase.from("tags").insert({ organization_id: orgId, name }).select("id").single();
      if (error || !made) return { error: friendly(error?.message ?? "Couldn't make the tag") };
      wanted.add(made.id as string);
    }
  }

  const { data: current, error: readError } = await supabase.from("journal_entry_tags").select("tag_id").eq("journal_entry_id", entryId);
  if (readError) return { error: readError.message };
  const have = new Set((current ?? []).map((t) => t.tag_id as string));
  const add = [...wanted].filter((id) => !have.has(id));
  const remove = [...have].filter((id) => !wanted.has(id));

  if (add.length > 0) {
    const { error } = await supabase
      .from("journal_entry_tags")
      .insert(add.map((tag_id) => ({ organization_id: orgId, journal_entry_id: entryId, tag_id })));
    if (error) return { error: error.message };
  }
  if (remove.length > 0) {
    const { error } = await supabase.from("journal_entry_tags").delete().eq("journal_entry_id", entryId).in("tag_id", remove);
    if (error) return { error: error.message };
  }
  revalidateTagged();
  return { error: null, tagIds: [...wanted] };
}
