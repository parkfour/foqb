// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ApiError } from "@/lib/api/auth";
import { badRequest, fromDatabase, isUuid } from "@/lib/api/v1";
import { formatMoney } from "@/lib/money";
import type { PluginApiRequest, PluginApiRoute } from "@/lib/plugins/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { InvoiceView } from "@/lib/ar/invoice-view";
import { mailProblem, sendInvoice } from "./send";

const MAX_LISTED = 100;
const text = { type: "string" };

// As the invoice page words it, unless the request does.
function defaultMessage({ customer, invoiceNumber, remaining, currency, dueDate }: InvoiceView): string {
  return [
    `Hello${customer ? ` ${customer.name}` : ""},`,
    "",
    `Attached is invoice ${invoiceNumber}: ${formatMoney(remaining, currency)} due${dueDate ? ` by ${dueDate}` : ""}.`,
    "",
    "Thank you.",
  ].join("\n");
}

async function send({ supabase, organizationId, params, json }: PluginApiRequest) {
  if (!isUuid(params.id)) throw badRequest("Not an invoice id");
  const body = await json();
  const given = (field: "to" | "subject" | "message"): string | undefined => {
    const value = body[field] ?? undefined;
    if (value !== undefined && typeof value !== "string") throw badRequest(`${field} is text`);
    return value;
  };
  // Loaded when asked: they bring the PDF maker, and import the plugins.
  const [{ loadInvoiceView }, { invoicePdf, UndrawableTextError }] = await Promise.all([import("@/lib/ar/invoice-view"), import("@/lib/pdf/invoice-pdf")]);
  const invoice = await loadInvoiceView(supabase, params.id, organizationId);
  if (!invoice) throw new ApiError(404, "not_found", "Invoice not found");

  const mail = {
    to: (given("to") ?? invoice.customer?.email ?? "").trim(),
    subject: (given("subject") ?? `Invoice ${invoice.invoiceNumber}`).trim(),
    message: given("message") ?? defaultMessage(invoice),
  };
  const problem = mail.to ? mailProblem(mail) : "The customer has no email address; send one in to";
  if (problem) throw badRequest(problem);
  const refused = await sendInvoice(
    supabase,
    createAdminClient(),
    { id: params.id, organizationId, number: invoice.invoiceNumber, status: invoice.status },
    mail,
    () =>
      invoicePdf(invoice).catch((e: unknown) => {
        throw e instanceof UndrawableTextError ? new ApiError(422, "unsupported_text", e.message) : e;
      }),
  );
  if (refused) throw new ApiError(refused.status, refused.code, refused.error);
  return { data: { invoice_id: params.id, sent_to: mail.to, subject: mail.subject } };
}

async function list({ supabase, organizationId, params }: PluginApiRequest) {
  if (!isUuid(params.id)) throw badRequest("Not an invoice id");
  const { data: invoice, error: invoiceError } = await supabase.from("invoices").select("id").eq("id", params.id).eq("organization_id", organizationId).maybeSingle();
  if (invoiceError) throw fromDatabase(invoiceError);
  if (!invoice) throw new ApiError(404, "not_found", "Invoice not found");
  const { data, error } = await supabase
    .from("invoice_emails")
    .select("sent_to, subject, sent_at")
    .eq("invoice_id", params.id)
    .order("sent_at", { ascending: false })
    .limit(MAX_LISTED);
  if (error) throw fromDatabase(error);
  return { data: data ?? [] };
}

export const emailInvoicesApi: PluginApiRoute[] = [
  { method: "GET", path: "invoices/{id}/emails", summary: "When an invoice was emailed, and to whom, latest first", run: list },
  {
    method: "POST",
    path: "invoices/{id}/emails",
    summary: "Email an invoice's PDF through the book's own mail server: to the customer, with the usual wording, unless given",
    body: { to: { ...text, format: "email" }, subject: { ...text, maxLength: 200 }, message: { ...text, maxLength: 10_000 } },
    run: send,
  },
];
