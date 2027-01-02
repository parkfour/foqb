import type { SupabaseClient } from "@supabase/supabase-js";
import { revertAverageCosts } from "@/lib/ar/stock";
import { emitHook } from "@/lib/plugins/hooks";
import { ensureServerPluginsLoaded } from "@/lib/plugins/server-loader";

// Voids an invoice or bill, with any payments on it: void_invoice and
// void_bill reverse their entries and send their bank transactions back to
// the feed. `warning` is for one that was voided, but not quite cleanly.

export async function voidInvoiceById(supabase: SupabaseClient, id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc("void_invoice", { p_invoice_id: id });
  if (error) return { error: error.message };

  const { data: voided } = await supabase.from("invoices").select("invoice_number, organization_id").eq("id", id).maybeSingle();
  if (voided) {
    ensureServerPluginsLoaded();
    await emitHook("invoice:voided", { invoiceId: id, invoiceNumber: voided.invoice_number as string, orgId: voided.organization_id as string });
  }
  return { error: null };
}

// Items bought on the bill get their average cost back.
export async function voidBillById(supabase: SupabaseClient, id: string): Promise<{ error: string | null; warning?: string }> {
  const { error } = await supabase.rpc("void_bill", { p_bill_id: id });
  if (error) return { error: error.message };

  const { data: voided } = await supabase.from("bills").select("bill_number, organization_id, journal_entry_id").eq("id", id).maybeSingle();
  const costError = voided?.journal_entry_id ? await revertAverageCosts(supabase, voided.journal_entry_id as string) : null;
  if (voided) {
    ensureServerPluginsLoaded();
    await emitHook("bill:voided", { billId: id, billNumber: voided.bill_number as string, orgId: voided.organization_id as string });
  }
  return { error: null, ...(costError ? { warning: `The bill was voided, but its items' average cost wasn't put back: ${costError}` } : {}) };
}
