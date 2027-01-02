"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import { invoiceUnbilledTime } from "@/lib/ar/invoice-time";

type State = { error: string | null };

export async function addTimeEntry(_prev: State, formData: FormData): Promise<State> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "No book selected" };
  const value = (name: string) => ((formData.get(name) as string) ?? "").trim() || null;
  const hours = Number(formData.get("hours"));
  const workDate = value("workDate");
  const rate = value("rate");
  if (!workDate || !(hours > 0 && hours <= 24)) return { error: "A date and between 0 and 24 hours are required" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { error } = await supabase.from("time_entries").insert({
    organization_id: orgId,
    user_id: user?.id ?? null,
    work_date: workDate,
    hours,
    customer_id: value("customerId"),
    item_id: value("itemId"),
    description: value("description"),
    billable: formData.get("billable") === "on",
    rate: rate === null ? null : Number(rate),
  });
  if (error) return { error: error.message };
  revalidatePath("/time");
  return { error: null };
}

export async function deleteTimeEntry(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("time_entries").delete().eq("id", id);
  revalidatePath("/time");
}

// One invoice for a customer's unbilled billable hours.
export async function invoiceTime(_prev: State, formData: FormData): Promise<State> {
  const orgId = await getCurrentOrgId();
  const customerId = formData.get("customerId") as string;
  const invoiceNumber = ((formData.get("invoiceNumber") as string) ?? "").trim();
  const invoiceDate = formData.get("invoiceDate") as string;
  if (!orgId || !customerId) return { error: "No customer" };
  if (!invoiceNumber || !invoiceDate) return { error: "Invoice number and date are required" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const result = await invoiceUnbilledTime(supabase, user?.id ?? null, { organizationId: orgId, customerId, invoiceNumber, invoiceDate, dueDate: null });
  if ("error" in result) return { error: result.error };
  revalidatePath("/time");
  revalidatePath("/customers/invoices");
  return { error: null };
}
