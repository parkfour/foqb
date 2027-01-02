// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SupabaseClient } from "@supabase/supabase-js";
import { getPluginData } from "@/lib/plugins/data";
import { readAllRows } from "@/lib/supabase/read-all";
import type { ReverseChargeCustomers, VatSettings } from "./actions";
import { vatSummary, type VatSummary } from "./summary";

const PLUGIN = "eu-vat";

interface RawInvoice {
  id: string;
  customer_id: string;
  tax_rate: number;
  tax_amount: number;
  invoice_lines: { amount: number }[];
  invoice_taxes: { name: string; rate: number; amount: number }[];
}

// A period's VAT, for the page, the report and the API.
export async function vatReport(supabase: SupabaseClient, orgId: string, start: string, end: string): Promise<VatSummary> {
  const [settings, reverseCharge, invoices] = await Promise.all([
    getPluginData<VatSettings>(supabase, orgId, PLUGIN, "settings"),
    getPluginData<ReverseChargeCustomers>(supabase, orgId, PLUGIN, "reverse-charge"),
    readAllRows<RawInvoice>((from, to) =>
      supabase
        .from("invoices")
        .select("id, customer_id, tax_rate, tax_amount, invoice_lines(amount), invoice_taxes(name, rate, amount)")
        .eq("organization_id", orgId)
        .neq("status", "void")
        .gte("invoice_date", start)
        .lte("invoice_date", end)
        .order("id")
        .range(from, to),
    ),
  ]);

  let inputVat = 0;
  const inputAccountId = settings?.inputAccountId;
  if (inputAccountId) {
    const lines = await readAllRows<{ debit: number; credit: number }>((from, to) =>
      supabase
        .from("journal_lines")
        .select("debit, credit, journal_entries!inner(organization_id, entry_date, status)")
        .eq("account_id", inputAccountId)
        .eq("journal_entries.organization_id", orgId)
        .eq("journal_entries.status", "posted")
        .gte("journal_entries.entry_date", start)
        .lte("journal_entries.entry_date", end)
        .order("id")
        .range(from, to),
    );
    inputVat = lines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
  }

  const rows = invoices.map((i) => ({
    id: i.id,
    customer_id: i.customer_id,
    subtotal: i.invoice_lines.reduce((s, l) => s + Number(l.amount), 0),
    // A single rate typed on the invoice has no named rows.
    taxes:
      i.invoice_taxes.length > 0 || !(Number(i.tax_amount) > 0)
        ? i.invoice_taxes
        : [{ name: `${Number(i.tax_rate)}%`, rate: Number(i.tax_rate), amount: Number(i.tax_amount) }],
  }));
  return vatSummary(rows, new Set(Object.keys(reverseCharge ?? {})), inputVat);
}
