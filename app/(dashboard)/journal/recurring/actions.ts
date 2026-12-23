"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole } from "@/lib/org/current";
import { generateJournalEntryFromTemplate } from "@/lib/recurring/generate";
import { validateRecurringEntry, type RecurringEntryInput } from "@/lib/recurring/journal-entry";

function revalidate() {
  revalidatePath("/journal/recurring");
  revalidatePath("/journal");
}

async function writer(): Promise<{ orgId: string } | { error: string }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  if (!canWrite(await getCurrentUserRole(orgId))) return { error: "You can view this book but not change it" };
  return { orgId };
}

export async function saveRecurringEntry(input: RecurringEntryInput): Promise<{ error: string | null }> {
  const who = await writer();
  if ("error" in who) return who;
  const problem = validateRecurringEntry(input);
  if (problem) return { error: problem };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_recurring_journal_entry", {
    p_org_id: who.orgId,
    p_entry: {
      ...input,
      name: input.name.trim(),
      memo: input.memo.trim() || null,
      lines: input.lines.filter((l) => l.account_id),
    },
  });
  if (error) return { error: error.message };
  revalidate();
  return { error: null };
}

export async function setRecurringEntryActive(id: string, isActive: boolean): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("recurring_journal_entries").update({ is_active: isActive }).eq("id", id);
  if (error) throw new Error(error.message);
  revalidate();
}

export async function deleteRecurringEntry(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("recurring_journal_entries").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidate();
}

export async function postRecurringEntryNow(id: string): Promise<{ error: string | null }> {
  const who = await writer();
  if ("error" in who) return who;
  const result = await generateJournalEntryFromTemplate(who.orgId, id);
  if ("error" in result) return { error: result.error };
  revalidate();
  return { error: null };
}
