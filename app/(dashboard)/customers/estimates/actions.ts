"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import { ANSWERS, answerEstimate, invoiceEstimate, type EstimateAnswer } from "@/lib/ar/estimate-documents";

// Accept, decline, or reopen an estimate that hasn't been invoiced. One
// that can't be changed now is shown as it is.
export async function setEstimateStatus(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  const status = formData.get("status") as EstimateAnswer;
  const orgId = await getCurrentOrgId();
  if (!id || !orgId || !ANSWERS.includes(status)) return;
  await answerEstimate(await createClient(), id, status, orgId);
  revalidatePath(`/customers/estimates/${id}`);
  revalidatePath("/customers/estimates");
}

// Turns an estimate into an invoice dated today (the book's today, given by
// the form).
export async function convertEstimateToInvoice(
  _prev: { error: string | null },
  formData: FormData,
): Promise<{ error: string | null }> {
  const id = formData.get("id") as string;
  const invoiceNumber = (formData.get("invoiceNumber") as string)?.trim();
  const invoiceDate = formData.get("invoiceDate") as string;
  const orgId = await getCurrentOrgId();
  if (!id || !orgId) return { error: "No estimate" };
  if (!invoiceNumber || !invoiceDate) return { error: "Invoice number and date are required" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sign in again" };

  const result = await invoiceEstimate(supabase, user.id, id, {
    invoiceNumber,
    invoiceDate,
    dueDate: (formData.get("dueDate") as string) || null,
    classId: (formData.get("classId") as string) || null,
  }, orgId);
  if ("error" in result) return { error: result.error };
  revalidatePath("/customers/estimates");
  revalidatePath("/customers/invoices");
  redirect(`/customers/invoices/${result.id}`);
}
