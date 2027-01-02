import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/api/v1";
import { createAdminClient } from "@/lib/supabase/admin";
import { invoiceNotes } from "@/lib/plugins/server-loader";

// An invoice as it's shown and printed: on its page, and in the PDF the
// server makes.
export interface InvoiceView {
  organizationId: string;
  organizationName: string;
  organizationLogoDataUrl: string | null;
  // The book's: every amount here is in it.
  currency: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  status: "open" | "partial" | "paid" | "void";
  customer: { name: string; email: string | null; billing_address: string | null } | null;
  lines: { description: string | null; quantity: number; unit_price: number; amount: number }[];
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  taxes: { name: string; rate: number; amount: number }[];
  total: number;
  remaining: number;
  notes: string[];
  foreign: { currency: string; rate: number } | null;
}

interface RawInvoice {
  organization_id: string;
  customer_id: string | null;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  status: InvoiceView["status"];
  tax_rate: number;
  tax_amount: number;
  currency: string | null;
  exchange_rate: number | null;
  organizations: { name: string; logo_data_url: string | null; currency: string } | null;
  customers: InvoiceView["customer"];
  invoice_lines: InvoiceView["lines"];
  invoice_payments: { amount: number }[];
  invoice_taxes: { name: string; rate: number; amount: number }[];
}

const cents = (n: number) => Math.round(n * 100) / 100;

// Null when the user can't see it (or, given a book, when it's in another).
export async function loadInvoiceView(supabase: SupabaseClient, id: string, orgId?: string): Promise<InvoiceView | null> {
  if (!isUuid(id)) return null;
  const found = supabase
    .from("invoices")
    .select(
      "organization_id, customer_id, invoice_number, invoice_date, due_date, status, tax_rate, tax_amount, currency, exchange_rate, organizations(name, logo_data_url, currency), customers(name, email, billing_address), invoice_lines(description, quantity, unit_price, amount), invoice_payments(amount), invoice_taxes(name, rate, amount)",
    )
    .eq("id", id);
  const { data, error } = await (orgId ? found.eq("organization_id", orgId) : found).maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const invoice = data as unknown as RawInvoice;
  const subtotal = cents(invoice.invoice_lines.reduce((sum, l) => sum + Number(l.amount), 0));
  const taxAmount = Number(invoice.tax_amount);
  const total = cents(subtotal + taxAmount);
  const paid = invoice.invoice_payments.reduce((sum, p) => sum + Number(p.amount), 0);
  return {
    organizationId: invoice.organization_id,
    organizationName: invoice.organizations?.name ?? "Your Organization",
    organizationLogoDataUrl: invoice.organizations?.logo_data_url ?? null,
    currency: invoice.organizations?.currency ?? "USD",
    invoiceNumber: invoice.invoice_number,
    invoiceDate: invoice.invoice_date,
    dueDate: invoice.due_date,
    status: invoice.status,
    customer: invoice.customers,
    lines: invoice.invoice_lines,
    subtotal,
    taxRate: Number(invoice.tax_rate),
    taxAmount,
    taxes: invoice.invoice_taxes.map((t) => ({ name: t.name, rate: Number(t.rate), amount: Number(t.amount) })),
    total,
    remaining: cents(total - paid),
    // Read after RLS let this member see the invoice.
    notes: await invoiceNotes(createAdminClient(), { id, organizationId: invoice.organization_id, customerId: invoice.customer_id }),
    foreign: invoice.currency && invoice.exchange_rate ? { currency: invoice.currency, rate: Number(invoice.exchange_rate) } : null,
  };
}
