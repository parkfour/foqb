import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createInvoice, type InvoiceInput } from "@/lib/ar/create-invoice";
import { estimateSubtotal } from "@/lib/ar/estimates";
import { emitHook } from "@/lib/plugins/hooks";
import { ensureServerPluginsLoaded } from "@/lib/plugins/server-loader";

// Making an estimate, answering it, and turning it into an invoice: the same
// for the pages and the API. Row-level security decides who may.

export interface EstimateInput {
  organization_id: string;
  customer_id: string;
  estimate_number: string;
  estimate_date: string;
  expiry_date: string | null;
  tax_rate: number;
  tax_rate_ids: string[];
  lines: InvoiceInput["lines"];
}

// "missing": not there to read. "denied": theirs to read, not to change.
// "conflict": not in a state for that.
export type EstimateProblem = { error: string; reason: "missing" | "denied" | "conflict" | "rejected"; code?: string; status?: number };

export const ANSWERS = ["open", "accepted", "declined"] as const;
export type EstimateAnswer = (typeof ANSWERS)[number];

export async function createEstimate(supabase: SupabaseClient, input: EstimateInput): Promise<EstimateProblem | { id: string }> {
  const id = randomUUID();
  const { lines, ...estimate } = input;
  const taxRateIds = [...new Set(input.tax_rate_ids)];
  const { error } = await supabase.from("estimates").insert({ id, ...estimate, tax_rate_ids: taxRateIds });
  if (error) return { error: error.message, code: error.code, reason: "rejected" };

  const { error: linesError } = await supabase.from("estimate_lines").insert(
    lines.map((l) => ({
      organization_id: input.organization_id,
      estimate_id: id,
      item_id: l.item_id ?? null,
      account_id: l.account_id,
      description: l.description ?? "",
      quantity: l.quantity,
      unit_price: l.unit_price,
    })),
  );
  if (linesError) {
    await supabase.from("estimates").delete().eq("id", id);
    return { error: linesError.message, code: linesError.code, reason: "rejected" };
  }

  ensureServerPluginsLoaded();
  await emitHook("estimate:created", {
    estimateId: id,
    estimateNumber: input.estimate_number,
    customerId: input.customer_id,
    subtotal: Math.round(estimateSubtotal(lines) * 100) / 100,
    orgId: input.organization_id,
  });
  return { id };
}

interface EstimateRow {
  organization_id: string;
  customer_id: string;
  estimate_number: string;
  status: string;
  tax_rate: number;
  tax_rate_ids: string[];
  estimate_lines: { item_id: string | null; account_id: string; description: string | null; quantity: number; unit_price: number }[];
}

// With a book: only if it's in that one (a page shows one book at a time).
async function readEstimate(supabase: SupabaseClient, id: string, orgId?: string): Promise<EstimateRow | EstimateProblem> {
  const found = supabase
    .from("estimates")
    .select("organization_id, customer_id, estimate_number, status, tax_rate, tax_rate_ids, estimate_lines(item_id, account_id, description, quantity, unit_price)")
    .eq("id", id);
  const { data, error } = await (orgId ? found.eq("organization_id", orgId) : found).maybeSingle();
  if (error) return { error: error.message, reason: "rejected" };
  if (!data) return { error: "Estimate not found", reason: "missing" };
  const estimate = data as EstimateRow;
  return estimate.status === "invoiced" ? { error: "This estimate has already been invoiced", reason: "conflict" } : estimate;
}

// Only from the status it was read at, so two changes at once can't both win.
async function changeStatus(supabase: SupabaseClient, id: string, from: string, to: string): Promise<EstimateProblem | null> {
  const { data, error } = await supabase.from("estimates").update({ status: to }).eq("id", id).eq("status", from).select("id");
  if (error) return { error: error.message, reason: "rejected" };
  if (data?.length) return null;
  const { data: now } = await supabase.from("estimates").select("status").eq("id", id).maybeSingle();
  return now?.status === from
    ? { error: "You can't change this estimate", reason: "denied" }
    : { error: "This estimate was just changed; reload and try again", reason: "conflict" };
}

// Accept, decline, or reopen an estimate that hasn't been invoiced.
export async function answerEstimate(supabase: SupabaseClient, id: string, status: EstimateAnswer, orgId?: string): Promise<EstimateProblem | null> {
  const estimate = await readEstimate(supabase, id, orgId);
  if ("error" in estimate) return estimate;
  const problem = await changeStatus(supabase, id, estimate.status, status);
  if (problem || estimate.status === status) return problem;
  ensureServerPluginsLoaded();
  await emitHook("estimate:status_changed", {
    estimateId: id,
    estimateNumber: estimate.estimate_number,
    status,
    invoiceId: null,
    orgId: estimate.organization_id,
  });
  return null;
}

export interface EstimateInvoice {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  classId: string | null;
}

// Turns an estimate into an invoice: same lines, same named tax rates, and
// the class picked. The estimate is marked invoiced first, so asking twice
// can't make two invoices; it goes back if the invoice fails.
export async function invoiceEstimate(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  { invoiceNumber, invoiceDate, dueDate, classId }: EstimateInvoice,
  orgId?: string,
): Promise<EstimateProblem | { id: string; journalEntryId: string }> {
  const estimate = await readEstimate(supabase, id, orgId);
  if ("error" in estimate) return estimate;
  const problem = await changeStatus(supabase, id, estimate.status, "invoiced");
  if (problem) return problem;
  const putBack = () => supabase.from("estimates").update({ status: estimate.status }).eq("id", id);

  let result: Awaited<ReturnType<typeof createInvoice>>;
  try {
    result = await createInvoice(
      supabase,
      {
        organization_id: estimate.organization_id,
        customer_id: estimate.customer_id,
        invoice_number: invoiceNumber,
        invoice_date: invoiceDate,
        due_date: dueDate,
        class_id: classId,
        tax_rate: Number(estimate.tax_rate),
        ...(estimate.tax_rate_ids.length > 0 ? { tax_rate_ids: estimate.tax_rate_ids } : {}),
        lines: estimate.estimate_lines.map((l) => ({ ...l, description: l.description ?? "" })),
      },
      userId,
    );
  } catch (e) {
    await putBack();
    throw e;
  }
  if ("error" in result) {
    await putBack();
    return { error: result.error, status: result.status, reason: "rejected" };
  }

  const { error: linkError } = await supabase.from("estimates").update({ invoice_id: result.id }).eq("id", id);
  if (linkError) console.error(`Invoice ${result.id} was made, but estimate ${id} doesn't link to it: ${linkError.message}`);
  ensureServerPluginsLoaded();
  await emitHook("estimate:status_changed", {
    estimateId: id,
    estimateNumber: estimate.estimate_number,
    status: "invoiced",
    invoiceId: result.id,
    orgId: estimate.organization_id,
  });
  return { id: result.id, journalEntryId: result.journalEntryId };
}
