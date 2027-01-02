"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId, getCurrentUserRole, canWrite } from "@/lib/org/current";
import { copyPreviousBudget, setAllBudgetRollover, setBudgetRollover, upsertMonthlyBudget } from "@/lib/budget/engine";

export async function updateBudgetCategoryAction(
  accountId: string,
  yearMonth: string,
  budgetedAmount: number,
  notes?: string | null,
): Promise<{ success: boolean; error?: string }> {
  try {
    const orgId = await getCurrentOrgId();
    if (!orgId) {
      return { success: false, error: "No active organization" };
    }

    const role = await getCurrentUserRole(orgId);
    if (!canWrite(role)) {
      return { success: false, error: "Read-only access" };
    }

    const supabase = await createClient();
    await upsertMonthlyBudget(
      supabase,
      orgId,
      accountId,
      yearMonth,
      budgetedAmount,
      notes,
    );

    revalidatePath("/budget");
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to update budget";
    return { success: false, error: message };
  }
}

export async function copyPreviousMonthAction(
  targetYearMonth: string,
): Promise<{ success: boolean; count?: number; error?: string }> {
  try {
    const orgId = await getCurrentOrgId();
    if (!orgId) {
      return { success: false, error: "No active organization" };
    }

    const role = await getCurrentUserRole(orgId);
    if (!canWrite(role)) {
      return { success: false, error: "Read-only access" };
    }

    const count = await copyPreviousBudget(await createClient(), orgId, targetYearMonth);
    if (count === 0) return { success: false, error: "No budget entries found in the previous month." };

    revalidatePath("/budget");
    return { success: true, count };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to copy budget";
    return { success: false, error: message };
  }
}

export async function setBudgetRolloverAction(
  accountId: string,
  rollover: boolean,
): Promise<{ success: boolean; error?: string }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { success: false, error: "No active organization" };
  if (!canWrite(await getCurrentUserRole(orgId))) return { success: false, error: "Read-only access" };
  try {
    await setBudgetRollover(await createClient(), orgId, accountId, rollover);
    revalidatePath("/budget");
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : "Couldn't change rollover" };
  }
}

export async function setAllBudgetRolloverAction(rollover: boolean): Promise<{ success: boolean; error?: string }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { success: false, error: "No active organization" };
  if (!canWrite(await getCurrentUserRole(orgId))) return { success: false, error: "Read-only access" };
  try {
    await setAllBudgetRollover(await createClient(), orgId, rollover);
    revalidatePath("/budget");
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : "Couldn't change rollover" };
  }
}

// Moves budgeted money from one envelope (expense account) to another for
// a month, both or neither (move_budget_amount).
export async function moveBudgetAmountAction(
  _prev: { error: string | null; done?: boolean },
  formData: FormData,
): Promise<{ error: string | null; done?: boolean }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "No active organization" };
  if (!canWrite(await getCurrentUserRole(orgId))) return { error: "Read-only access" };
  const yearMonth = String(formData.get("year_month") ?? "");
  const from = String(formData.get("from") ?? "");
  const to = String(formData.get("to") ?? "");
  const amount = Math.round(Number(String(formData.get("amount") ?? "").replace(/[$,\s]/g, "")) * 100) / 100;
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) return { error: "Choose a month" };
  if (!from || !to) return { error: "Choose both envelopes" };
  if (from === to) return { error: "Choose two different envelopes" };
  if (!(amount > 0)) return { error: "Enter an amount above zero" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("move_budget_amount", {
    p_org_id: orgId,
    p_year_month: yearMonth,
    p_from: from,
    p_to: to,
    p_amount: amount,
  });
  if (error) return { error: error.message };
  revalidatePath("/budget");
  return { error: null, done: true };
}
