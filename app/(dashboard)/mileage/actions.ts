"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import { bookMileageTrips } from "@/lib/mileage/book-trips";

type State = { error: string | null };

export async function addTrip(_prev: State, formData: FormData): Promise<State> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "No book selected" };
  const text = (name: string) => ((formData.get(name) as string) ?? "").trim() || null;
  const miles = Number(formData.get("miles"));
  const rate = Number(formData.get("rate"));
  const tripDate = text("tripDate");
  const purpose = text("purpose");
  if (!tripDate || !purpose || !(miles > 0) || !(rate >= 0)) {
    return { error: "Date, miles, rate and the business purpose are required" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { error } = await supabase.from("mileage_trips").insert({
    organization_id: orgId,
    trip_date: tripDate,
    miles,
    rate,
    purpose,
    start_place: text("startPlace"),
    end_place: text("endPlace"),
    vehicle: text("vehicle"),
    created_by: user?.id ?? null,
  });
  if (error) return { error: error.message };
  revalidatePath("/mileage");
  return { error: null };
}

export async function deleteTrip(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("mileage_trips").delete().eq("id", id);
  revalidatePath("/mileage");
}

export async function bookTrips(_prev: State, formData: FormData): Promise<State> {
  const orgId = await getCurrentOrgId();
  const year = Number(formData.get("year"));
  const expenseAccountId = formData.get("expenseAccountId") as string;
  const creditAccountId = formData.get("creditAccountId") as string;
  if (!orgId || !year) return { error: "No book selected" };
  if (!expenseAccountId || !creditAccountId) return { error: "Choose both accounts" };

  const result = await bookMileageTrips(await createClient(), { organizationId: orgId, year, expenseAccountId, creditAccountId });
  if ("error" in result) return { error: result.error };
  revalidatePath("/mileage");
  return { error: null };
}
