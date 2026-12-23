"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import { bookToday } from "@/lib/org/book-clock";
import type { ActionState } from "@/app/(dashboard)/actions";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function revalidateGoals() {
  for (const path of ["/piggy-banks", "/budget", "/"]) revalidatePath(path);
}

function money(raw: FormDataEntryValue | null): number | null {
  const text = String(raw ?? "").replace(/[$,\s]/g, "");
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

function friendly(message: string): string {
  if (/asset account/.test(message)) return "Keep a savings goal in an asset account";
  if (/more than the goal has saved/.test(message)) return "That's more than the goal has saved";
  return message;
}

export async function createPiggyBank(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  const name = String(formData.get("name") ?? "").trim();
  const accountId = String(formData.get("account_id") ?? "");
  const target = money(formData.get("target_amount"));
  const targetDate = String(formData.get("target_date") ?? "") || null;
  if (!name || name.length > 100) return { error: "Give the goal a name (up to 100 characters)" };
  if (!accountId) return { error: "Choose the account the money is in" };
  if (target !== null && !(target > 0)) return { error: "The target must be an amount above zero" };
  if (targetDate && !DATE.test(targetDate)) return { error: "Choose a target date" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("piggy_banks")
    .insert({ organization_id: orgId, account_id: accountId, name, target_amount: target, target_date: targetDate });
  if (error) return { error: friendly(error.message) };
  revalidateGoals();
  return { error: null };
}

// Sets money aside for a goal (direction "in") or takes it back out.
export async function addPiggyBankEvent(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  const amount = money(formData.get("amount"));
  if (amount === null || !(amount > 0)) return { error: "Enter an amount above zero" };
  const direction = formData.get("direction") === "out" ? -1 : 1;
  const date = String(formData.get("event_date") ?? "") || (await bookToday(orgId));
  if (!DATE.test(date)) return { error: "Choose a date" };
  const supabase = await createClient();
  const { error } = await supabase.from("piggy_bank_events").insert({
    organization_id: orgId,
    piggy_bank_id: String(formData.get("piggy_bank_id") ?? ""),
    amount: direction * amount,
    event_date: date,
    notes: String(formData.get("notes") ?? "").trim() || null,
  });
  if (error) return { error: friendly(error.message) };
  revalidateGoals();
  return { error: null };
}

export async function setPiggyBankActive(id: string, isActive: boolean): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("piggy_banks").update({ is_active: isActive }).eq("id", id);
  if (error) throw new Error(error.message);
  revalidateGoals();
}

export async function deletePiggyBank(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("piggy_banks").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidateGoals();
}
