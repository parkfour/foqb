// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ApiError } from "@/lib/api/auth";
import { badRequest, fromDatabase, isUuid, snakeCase } from "@/lib/api/v1";
import type { PluginApiRequest, PluginApiRoute, ServerPluginParts } from "@/lib/plugins/types";
import { bookWaitingPayments, categorizeNotePayment, listNotes, noteForm1098 } from "./notes";

const noteNotFound = () => new ApiError(404, "not_found", "That note isn't in this book");

function noteId({ params }: PluginApiRequest): string {
  if (!isUuid(params.id)) throw badRequest("Not a note id");
  return params.id;
}

// Owners and accountants only, as on the page: these are about borrowers.
// Taxpayer ids leave as their last 4; the whole ones stay on the page.
const api: PluginApiRoute[] = [
  {
    method: "GET",
    path: "notes",
    summary: "The mortgage notes the book holds, and what's owed on each",
    access: "writer",
    run: async ({ supabase, organizationId }) => ({ data: snakeCase(await listNotes(supabase, organizationId)) }),
  },
  {
    method: "GET",
    path: "notes/{id}/form-1098",
    summary: "A note's Form 1098 figures for a year, with the last 4 digits of the taxpayer ids",
    access: "writer",
    query: { year: { type: "integer" } },
    run: async (request) => {
      const year = Number(request.query("year"));
      if (!Number.isInteger(year) || year < 1900 || year > 2200) throw badRequest("year is a year, like 2026");
      const report = await noteForm1098(request.supabase, request.organizationId, noteId(request), year);
      if (!report) throw noteNotFound();
      const last4 = ({ tin, ...party }: { name: string | null; address: string | null; tin: string | null }) => ({ ...party, tinLast4: tin?.slice(-4) ?? null });
      return { data: snakeCase({ ...report, borrower: last4(report.borrower), lender: last4(report.lender) }) };
    },
  },
  {
    method: "POST",
    path: "notes/{id}/book-payments",
    summary: "Book the borrower's payments waiting in the bank feed, split into interest, escrow and principal",
    run: async (request) => {
      const { supabase, organizationId } = request;
      const id = noteId(request);
      const { data, error } = await supabase.from("mortgage_notes").select("id").eq("id", id).eq("organization_id", organizationId).maybeSingle();
      if (error) throw fromDatabase(error);
      if (!data) throw noteNotFound();
      return { data: { booked: await bookWaitingPayments(supabase, organizationId, id) } };
    },
  },
];

export const mortgageNotesServer: ServerPluginParts = {
  categorizers: [categorizeNotePayment],
  api,
};
