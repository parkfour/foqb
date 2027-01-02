// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

"use server";

import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { canWrite, getCurrentUserRole } from "@/lib/org/current";
import { encryptToken } from "@/lib/crypto/token-encryption";
import { makeInvoiceLink, readInvoiceLink, type InvoiceLink } from "./links";
import { isStripeSecretKey } from "./stripe";

export type ActionResult = { error: string } | { ok: true; message?: string };

export interface StripeSetup {
  isOwner: boolean;
  configured: boolean;
  hasWebhookSecret: boolean;
  depositAccountId: string | null;
  depositAccounts: { id: string; name: string }[];
  webhookUrl: string;
}

// What the Settings section shows. The keys never leave the server.
export async function getStripeSetup(organizationId: string): Promise<StripeSetup | null> {
  const role = await getCurrentUserRole(organizationId);
  if (!role) return null;
  const supabase = await createClient();
  const [{ data: row }, { data: accounts }, h] = await Promise.all([
    createAdminClient()
      .from("organization_stripe_settings")
      .select("deposit_account_id, webhook_secret")
      .eq("organization_id", organizationId)
      .maybeSingle(),
    supabase
      .from("accounts")
      .select("id, name")
      .eq("organization_id", organizationId)
      .eq("type", "asset")
      .eq("is_active", true)
      .is("currency", null)
      .order("name"),
    headers(),
  ]);
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "your-foqb-address";
  const proto = h.get("x-forwarded-proto") ?? "https";
  return {
    isOwner: role === "owner",
    configured: !!row,
    hasWebhookSecret: !!row?.webhook_secret,
    depositAccountId: (row?.deposit_account_id as string | undefined) ?? null,
    depositAccounts: (accounts as { id: string; name: string }[] | null) ?? [],
    webhookUrl: `${proto}://${host}/api/stripe/webhook/${organizationId}`,
  };
}

export async function saveStripeSettings(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const organizationId = formData.get("organizationId") as string;
  const secretKey = ((formData.get("secretKey") as string) ?? "").trim();
  const webhookSecret = ((formData.get("webhookSecret") as string) ?? "").trim();
  const depositAccountId = formData.get("depositAccountId") as string;
  if ((await getCurrentUserRole(organizationId)) !== "owner") return { error: "Only an owner can set up Stripe" };
  if (!depositAccountId) return { error: "Choose the account Stripe payments go into" };
  if (secretKey && !isStripeSecretKey(secretKey)) return { error: "That isn't a Stripe secret or restricted key (sk_… or rk_…)" };
  if (webhookSecret && !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret)) return { error: "A webhook signing secret starts with whsec_" };

  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("organization_stripe_settings")
    .select("secret_key")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!existing && !secretKey) return { error: "Paste the Stripe secret key" };

  // The account must be one of this book's assets (the trigger checks the book too).
  const { data: account } = await (await createClient())
    .from("accounts")
    .select("id")
    .is("currency", null)
    .eq("id", depositAccountId)
    .eq("organization_id", organizationId)
    .eq("type", "asset")
    .maybeSingle();
  if (!account) return { error: "Choose one of this book's asset accounts" };

  const { error } = await admin.from("organization_stripe_settings").upsert({
    organization_id: organizationId,
    // A blank field keeps what was saved.
    secret_key: secretKey ? encryptToken(secretKey) : (existing!.secret_key as string),
    ...(webhookSecret ? { webhook_secret: encryptToken(webhookSecret) } : {}),
    deposit_account_id: depositAccountId,
    updated_at: new Date().toISOString(),
  });
  if (error) return { error: "Couldn't save the Stripe settings" };
  return { ok: true, message: "Saved." };
}

export async function removeStripeSettings(organizationId: string): Promise<ActionResult> {
  if ((await getCurrentUserRole(organizationId)) !== "owner") return { error: "Only an owner can remove Stripe" };
  await createAdminClient().from("organization_stripe_settings").delete().eq("organization_id", organizationId);
  return { ok: true, message: "Removed." };
}

export interface InvoiceLinkStatus {
  canCreate: boolean;
  link: InvoiceLink | null;
}

export async function getInvoiceLinkStatus(invoiceId: string): Promise<InvoiceLinkStatus> {
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices").select("organization_id").eq("id", invoiceId).maybeSingle();
  if (!invoice) return { canCreate: false, link: null };
  const orgId = invoice.organization_id as string;
  const [role, { isSetUp, link }] = await Promise.all([getCurrentUserRole(orgId), readInvoiceLink(supabase, createAdminClient(), orgId, invoiceId)]);
  return { canCreate: canWrite(role) && isSetUp, link };
}

export async function createInvoicePaymentLink(invoiceId: string): Promise<ActionResult & { url?: string }> {
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices").select("organization_id").eq("id", invoiceId).maybeSingle();
  if (!invoice) return { error: "Invoice not found" };
  const orgId = invoice.organization_id as string;
  if (!canWrite(await getCurrentUserRole(orgId))) return { error: "Only an owner or accountant can make payment links" };
  const made = await makeInvoiceLink(supabase, createAdminClient(), orgId, invoiceId);
  return "error" in made ? { error: made.error } : { ok: true, url: made.url };
}
