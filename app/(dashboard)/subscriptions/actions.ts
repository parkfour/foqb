"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole } from "@/lib/org/current";
import { merchantKey, type RecurringCharge } from "@/lib/subscriptions/detect";
import { FREQUENCIES } from "@/lib/recurring/schedule";

// How far a bill's amount may stray from what Recurring Charges found.
const AMOUNT_SLACK = 0.2;

function revalidate() {
  for (const path of ["/subscriptions", "/budget", "/cash-flow"]) revalidatePath(path);
}

// A recurring charge becomes an expected bill: the merchant's key words to
// match, its usual amount give or take a fifth, due on its next date.
export async function promoteToExpectedBill(charge: Pick<RecurringCharge, "merchant" | "cadence" | "typical" | "next">): Promise<{ error: string | null }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  if (!canWrite(await getCurrentUserRole(orgId))) return { error: "You can view this book but not change it" };
  const matchText = merchantKey(charge.merchant);
  if (!matchText || !FREQUENCIES.includes(charge.cadence) || !/^\d{4}-\d{2}-\d{2}$/.test(charge.next) || !(charge.typical > 0)) {
    return { error: "That charge can't be expected" };
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  const supabase = await createClient();
  const { error } = await supabase.from("expected_bills").insert({
    organization_id: orgId,
    name: charge.merchant.slice(0, 100),
    match_text: matchText,
    min_amount: round(charge.typical * (1 - AMOUNT_SLACK)),
    max_amount: round(charge.typical * (1 + AMOUNT_SLACK)),
    frequency: charge.cadence,
    anchor_date: charge.next,
  });
  if (error) return { error: error.message };
  revalidate();
  return { error: null };
}

export async function deleteExpectedBill(id: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("expected_bills").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidate();
}
