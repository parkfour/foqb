// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken } from "@/lib/crypto/token-encryption";
import { createPaymentLink, deactivatePaymentLink } from "./stripe";

// An invoice's payment link, for its page and the API. Callers check who's
// asking: the keys are read with the service role (admin), the invoice
// with the user's own access.

export interface InvoiceLink {
  url: string;
  amount: number;
  status: string;
}

// Why there's no link; status and code are what the API answers with.
export interface LinkProblem {
  error: string;
  status: number;
  code: string;
}

export async function readInvoiceLink(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  invoiceId: string,
): Promise<{ isSetUp: boolean; link: InvoiceLink | null }> {
  const [{ data: settings }, { data: link }] = await Promise.all([
    admin.from("organization_stripe_settings").select("organization_id").eq("organization_id", orgId).maybeSingle(),
    supabase
      .from("invoice_payment_links")
      .select("url, amount, status")
      .eq("organization_id", orgId)
      .eq("invoice_id", invoiceId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  return { isSetUp: !!settings, link: link ? { url: link.url as string, amount: Number(link.amount), status: link.status as string } : null };
}

const sum = (rows: { amount: number | string }[] | null) => (rows ?? []).reduce((s, r) => s + Number(r.amount), 0);

// A link for what's still owed on the invoice. An open one for the same
// amount is reused; one for an old amount is closed and replaced.
export async function makeInvoiceLink(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  invoiceId: string,
): Promise<{ url: string; amount: number } | LinkProblem> {
  const { data: invoice } = await supabase
    .from("invoices")
    .select("invoice_number, status, tax_amount, invoice_lines(amount), invoice_payments(amount)")
    .eq("id", invoiceId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (!invoice) return { error: "Invoice not found", status: 404, code: "not_found" };
  if (invoice.status === "paid" || invoice.status === "void") return { error: `The invoice is ${invoice.status}`, status: 409, code: "conflict" };
  const remaining = Math.round((sum(invoice.invoice_lines) + Number(invoice.tax_amount) - sum(invoice.invoice_payments)) * 100) / 100;
  if (remaining <= 0) return { error: "Nothing is owed on this invoice", status: 409, code: "conflict" };

  const { data: settings } = await admin.from("organization_stripe_settings").select("secret_key").eq("organization_id", orgId).maybeSingle();
  if (!settings) return { error: "Stripe isn't set up for this book (Settings → Stripe)", status: 409, code: "not_set_up" };

  const { data: open } = await admin
    .from("invoice_payment_links")
    .select("url, amount, stripe_payment_link_id")
    .eq("invoice_id", invoiceId)
    .eq("status", "open");
  const same = (open ?? []).find((l) => Number(l.amount) === remaining);
  if (same) return { url: same.url as string, amount: remaining };

  const failed = (error: string): LinkProblem => ({ error, status: 502, code: "stripe_failed" });
  try {
    const secretKey = decryptToken(settings.secret_key as string);
    // Best-effort: a link left on at Stripe is still recorded once paid.
    for (const stale of open ?? []) {
      await deactivatePaymentLink(secretKey, stale.stripe_payment_link_id as string).catch(() => {});
    }
    const { data: org, error: orgError } = await supabase.from("organizations").select("currency").eq("id", orgId).single();
    if (orgError) return failed("Couldn't read the book's currency");
    const link = await createPaymentLink(secretKey, {
      name: `Invoice ${invoice.invoice_number}`,
      amount: remaining,
      currency: org.currency as string,
      invoiceId,
    });
    if ((open ?? []).length > 0) {
      await admin.from("invoice_payment_links").update({ status: "closed" }).eq("invoice_id", invoiceId).eq("status", "open");
    }
    const { error } = await admin.from("invoice_payment_links").insert({
      organization_id: orgId,
      invoice_id: invoiceId,
      stripe_payment_link_id: link.id,
      url: link.url,
      amount: remaining,
    });
    return error ? failed("Stripe made the link, but it couldn't be saved") : { url: link.url, amount: remaining };
  } catch (err) {
    return failed(err instanceof Error ? err.message.slice(0, 300) : "Couldn't reach Stripe");
  }
}
