import type { SupabaseClient } from "@supabase/supabase-js";
import { createInvoice } from "@/lib/ar/create-invoice";
import { isUnbilled, timeInvoiceLines, type UnbilledEntry } from "@/lib/ar/time";
import { voidInvoiceById } from "@/lib/ar/void-document";
import { readAllRows } from "@/lib/supabase/read-all";

export interface TimeInvoice {
  organizationId: string;
  customerId: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
}

type Entry = UnbilledEntry & { invoice_id: string | null };

const LINK_CHUNK = 50;

// One invoice for a customer's unbilled billable hours.
export async function invoiceUnbilledTime(
  supabase: SupabaseClient,
  userId: string | null,
  input: TimeInvoice,
): Promise<{ error: string; status: number } | { id: string; journalEntryId: string; entries: number }> {
  let all: Entry[];
  try {
    all = await readAllRows<Entry>((from, to) =>
      supabase
        .from("time_entries")
        .select("id, work_date, hours, description, rate, item_id, invoice_id, items(name, income_account_id, sale_price), invoices(status)")
        .eq("organization_id", input.organizationId)
        .eq("customer_id", input.customerId)
        .eq("billable", true)
        .order("work_date")
        .order("id")
        .range(from, to) as never,
    );
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't read the hours", status: 400 };
  }

  const unbilled = all.filter(isUnbilled);
  const { lines, billed } = timeInvoiceLines(unbilled);
  if (lines.length === 0) return { error: "No unbilled hours with an item and a rate", status: 409 };

  const result = await createInvoice(
    supabase,
    {
      organization_id: input.organizationId,
      customer_id: input.customerId,
      invoice_number: input.invoiceNumber,
      invoice_date: input.invoiceDate,
      due_date: input.dueDate,
      tax_rate: 0,
      lines,
    },
    userId,
  );
  if ("error" in result) return result;

  const problem = await linkEntries(supabase, input.customerId, unbilled.filter((e) => billed.includes(e.id)), result.id);
  if (problem) {
    // Hours that did get linked are on a void invoice, so they count as unbilled.
    const undone = await voidInvoiceById(supabase, result.id);
    return { error: undone.error ? `${problem} Void invoice ${input.invoiceNumber} first: ${undone.error}` : problem, status: 409 };
  }
  return { id: result.id, journalEntryId: result.journalEntryId, entries: billed.length };
}

// Each entry still as it was read, or someone else just billed, changed or
// deleted one and the invoice is wrong.
async function linkEntries(supabase: SupabaseClient, customerId: string, entries: Entry[], invoiceId: string): Promise<string | null> {
  const old = [...new Set(entries.flatMap((e) => e.invoice_id ?? []))];
  for (const was of [null, ...old]) {
    const same = entries.filter((e) => e.invoice_id === was);
    for (let i = 0; i < same.length; i += LINK_CHUNK) {
      const chunk = same.slice(i, i + LINK_CHUNK);
      const update = supabase
        .from("time_entries")
        .update({ invoice_id: invoiceId })
        .in("id", chunk.map((e) => e.id))
        .eq("customer_id", customerId)
        .eq("billable", true);
      const { data, error } = await (was === null ? update.is("invoice_id", null) : update.eq("invoice_id", was)).select("id, hours, rate, item_id");
      if (error) return error.message;
      const now = new Map((data ?? []).map((e) => [e.id as string, e]));
      const unchanged = (e: Entry) => {
        const row = now.get(e.id);
        return row && Number(row.hours) === Number(e.hours) && row.rate === e.rate && row.item_id === e.item_id;
      };
      if (!chunk.every(unchanged)) return "The hours were just billed or changed by someone else; try again.";
    }
  }
  return null;
}
