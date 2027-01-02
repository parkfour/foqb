// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ApiError } from "@/lib/api/auth";
import { badRequest, isUuid } from "@/lib/api/v1";
import { createAdminClient } from "@/lib/supabase/admin";
import type { PluginApiRequest, ServerPluginParts } from "@/lib/plugins/types";
import { makeInvoiceLink, readInvoiceLink } from "./links";

async function invoiceId({ supabase, organizationId, params }: PluginApiRequest): Promise<string> {
  if (!isUuid(params.id)) throw badRequest("Not an invoice id");
  const { data } = await supabase.from("invoices").select("id").eq("id", params.id).eq("organization_id", organizationId).maybeSingle();
  if (!data) throw new ApiError(404, "not_found", "Invoice not found");
  return params.id;
}

export const stripePaymentsServer: ServerPluginParts = {
  api: [
    {
      method: "GET",
      path: "invoices/{id}/payment-link",
      summary: "An invoice's latest Stripe payment link (or null), and whether the book has Stripe set up",
      run: async (request) => {
        const { isSetUp, link } = await readInvoiceLink(request.supabase, createAdminClient(), request.organizationId, await invoiceId(request));
        return { data: { is_set_up: isSetUp, link } };
      },
    },
    {
      method: "POST",
      path: "invoices/{id}/payment-link",
      summary: "A Stripe payment link for what's owed on an invoice: the open one if there is one for that amount, or a new one",
      run: async (request) => {
        const made = await makeInvoiceLink(request.supabase, createAdminClient(), request.organizationId, await invoiceId(request));
        if ("error" in made) throw new ApiError(made.status, made.code, made.error);
        return { data: { ...made, status: "open" } };
      },
    },
  ],
};
