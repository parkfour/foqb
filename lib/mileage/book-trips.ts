import type { SupabaseClient } from "@supabase/supabase-js";
import { mileageAmount } from "@/lib/mileage/rates";
import { readAllRows } from "@/lib/supabase/read-all";

interface Trip {
  id: string;
  miles: number;
  rate: number;
  trip_date: string;
  journal_entry_id: string | null;
  journal_entries: { status: string } | null;
}

export interface TripBooking {
  organizationId: string;
  year: number;
  expenseAccountId: string;
  creditAccountId: string;
}

// Ids go in the address of the request, which has a length limit.
const LINK_CHUNK = 50;

// Books every trip in the year not already in a posted entry, as one entry
// dated the last of them: the expense debited, whoever paid (the owner,
// usually) credited.
export async function bookMileageTrips(
  supabase: SupabaseClient,
  { organizationId, year, expenseAccountId, creditAccountId }: TripBooking,
): Promise<{ error: string; conflict?: boolean } | { entryId: string; trips: number; miles: number; amount: number }> {
  const { data: accounts, error: accountsError } = await supabase
    .from("accounts")
    .select("id, type")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .is("currency", null)
    .in("id", [expenseAccountId, creditAccountId]);
  if (accountsError) return { error: accountsError.message };
  const typeOf = (id: string) => accounts?.find((a) => a.id === id)?.type as string | undefined;
  if (typeOf(expenseAccountId) !== "expense") return { error: "The mileage goes to an active expense account" };
  if (!["liability", "equity"].includes(typeOf(creditAccountId) ?? "")) {
    return { error: "Whoever paid is an active equity or liability account in the book's currency" };
  }

  let all: Trip[];
  try {
    all = await readAllRows<Trip>((from, to) =>
      supabase
        .from("mileage_trips")
        .select("id, miles, rate, trip_date, journal_entry_id, journal_entries(status)")
        .eq("organization_id", organizationId)
        .gte("trip_date", `${year}-01-01`)
        .lte("trip_date", `${year}-12-31`)
        .order("trip_date")
        .order("id")
        .range(from, to) as never,
    );
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't read the trips" };
  }
  const trips = all.filter((t) => t.journal_entries?.status !== "posted");
  if (trips.length === 0) return { error: "Every trip this year is already booked", conflict: true };

  const amount = Math.round(trips.reduce((s, t) => s + mileageAmount(Number(t.miles), Number(t.rate)), 0) * 100) / 100;
  const miles = Math.round(trips.reduce((s, t) => s + Number(t.miles), 0) * 10) / 10;
  const { data: entryId, error: postError } = await supabase.rpc("post_journal_entry", {
    p_org_id: organizationId,
    p_entry_date: trips[trips.length - 1].trip_date,
    p_memo: `Mileage: ${miles} miles at the standard rate`,
    p_lines: [
      { account_id: expenseAccountId, debit: amount, credit: 0 },
      { account_id: creditAccountId, debit: 0, credit: amount },
    ],
  });
  if (postError) return { error: postError.message };

  const problem = await linkTrips(supabase, trips, entryId as string);
  if (problem) {
    // Trips that did get linked are to a void entry, so they count as unbooked.
    const { error: undoError } = await supabase.from("journal_entries").update({ status: "void" }).eq("id", entryId);
    return { error: undoError ? `${problem} Void the entry it made (${entryId}) first: ${undoError.message}` : problem, conflict: true };
  }
  return { entryId: entryId as string, trips: trips.length, miles, amount };
}

// Each trip still as it was read, or someone else just booked, changed or
// deleted one and the total is wrong.
async function linkTrips(supabase: SupabaseClient, trips: Trip[], entryId: string): Promise<string | null> {
  const old = [...new Set(trips.flatMap((t) => t.journal_entry_id ?? []))];
  for (const was of [null, ...old]) {
    const same = trips.filter((t) => t.journal_entry_id === was);
    for (let i = 0; i < same.length; i += LINK_CHUNK) {
      const chunk = same.slice(i, i + LINK_CHUNK);
      const update = supabase.from("mileage_trips").update({ journal_entry_id: entryId }).in("id", chunk.map((t) => t.id));
      const { data, error } = await (was === null ? update.is("journal_entry_id", null) : update.eq("journal_entry_id", was)).select("id, miles, rate");
      if (error) return error.message;
      const now = new Map((data ?? []).map((t) => [t.id as string, mileageAmount(Number(t.miles), Number(t.rate))]));
      if (chunk.some((t) => now.get(t.id) !== mileageAmount(Number(t.miles), Number(t.rate)))) {
        return "The trips were just changed by someone else; try again.";
      }
    }
  }
  return null;
}
