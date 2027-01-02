// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SupabaseClient } from "@supabase/supabase-js";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { isEmailAddress, loadMailServer, sendMail } from "./mailer";

// Sending an invoice, for its page and the API. Callers check who's asking.

// Per organization, per hour.
const SEND_LIMIT = 50;

export interface InvoiceMail {
  to: string;
  subject: string;
  message: string;
}

// Why it wasn't sent; status and code are what the API answers with.
export interface SendProblem {
  error: string;
  status: number;
  code: string;
}

export function failure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, 300);
}

export async function organizationName(supabase: SupabaseClient, organizationId: string): Promise<string> {
  const { data } = await supabase.from("organizations").select("name").eq("id", organizationId).maybeSingle();
  return (data?.name as string | undefined) ?? "FOQB";
}

export function mailProblem({ to, subject, message }: InvoiceMail): string | null {
  if (!isEmailAddress(to)) return "Enter the recipient's email address.";
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return "Enter a subject (one line).";
  if (message.length > 10_000) return "The message is too long.";
  return null;
}

// Sends the PDF through the book's own server, then records it. Null once sent.
export async function sendInvoice(
  supabase: SupabaseClient,
  admin: SupabaseClient,
  invoice: { id: string; organizationId: string; number: string; status: string },
  { to, subject, message }: InvoiceMail,
  pdf: () => Promise<Buffer>,
): Promise<SendProblem | null> {
  const { organizationId } = invoice;
  if (invoice.status === "void") return { error: "This invoice is void.", status: 409, code: "conflict" };
  if (!(await checkRateLimit("invoice-email", organizationId, SEND_LIMIT, 3600))) {
    return { error: "This organization has sent too many emails this hour; try again later.", status: 429, code: "rate_limited" };
  }

  const content = await pdf();
  try {
    const server = await loadMailServer(admin, organizationId);
    if (!server) return { error: "Email isn't set up for this organization. An owner can set it up in Settings.", status: 409, code: "not_set_up" };
    await sendMail(server, {
      fromName: await organizationName(supabase, organizationId),
      to,
      subject,
      text: message,
      attachment: { filename: `Invoice-${invoice.number}.pdf`, content },
    });
  } catch (err) {
    return { error: `Couldn't send: ${failure(err)}`, status: 502, code: "mail_failed" };
  }

  const { error } = await supabase
    .from("invoice_emails")
    .insert({ organization_id: organizationId, invoice_id: invoice.id, sent_to: to, subject });
  if (error) console.error("Sent an invoice email but couldn't record it", error);
  return null;
}
