"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import { applyMemo, postCreditMemo, type CreditMemoInput } from "@/lib/ar/credit-memos";

export async function createCreditMemo(input: CreditMemoInput): Promise<{ error: string | null }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "No book selected" };
  if (!input.customerId || !input.memoNumber.trim() || !input.memoDate) {
    return { error: "Customer, number and date are required" };
  }

  const result = await postCreditMemo(await createClient(), orgId, { ...input, memoNumber: input.memoNumber.trim() });
  if ("error" in result) return { error: result.error };
  revalidatePath("/customers/credit-memos");
  revalidatePath("/customers/invoices");
  return { error: null };
}

export async function applyCreditMemo(formData: FormData): Promise<void> {
  const memoId = formData.get("memoId") as string;
  const invoiceId = formData.get("invoiceId") as string;
  const orgId = await getCurrentOrgId();
  if (!memoId || !invoiceId || !orgId) return;

  const result = await applyMemo(await createClient(), orgId, memoId, invoiceId);
  if ("error" in result) throw new Error(result.error);
  revalidatePath("/customers/credit-memos");
  revalidatePath("/customers/invoices");
}
