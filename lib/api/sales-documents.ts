import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "@/lib/api/auth";
import { badRequest, forbidden, fromDatabase, isCents, isDate, isUuid, listResult, type ApiContext, type ApiResult } from "@/lib/api/v1";
import type { EstimateProblem } from "@/lib/ar/estimate-documents";
import { estimateSubtotal } from "@/lib/ar/estimates";

// Estimates and credit memos over the API: reading them and checking what's
// sent. What they do is in lib/ar.

type Row = Record<string, unknown>;

const ESTIMATE = {
  table: "estimates",
  label: "Estimate",
  date: "estimate_date",
  columns:
    "id, customer_id, estimate_number, estimate_date, expiry_date, status, tax_rate, tax_rate_ids, invoice_id, estimate_lines(item_id, account_id, description, quantity, unit_price)",
  shape: (row: Row): Row => ({
    ...row,
    subtotal: Math.round(estimateSubtotal(row.estimate_lines as { quantity: number; unit_price: number }[]) * 100) / 100,
  }),
};
const CREDIT_MEMO = {
  table: "credit_memos",
  label: "Credit memo",
  date: "memo_date",
  columns: "id, customer_id, memo_number, memo_date, reason, total, journal_entry_id, credit_memo_lines(account_id, description, amount), invoice_payments(invoice_id)",
  shape: ({ invoice_payments, ...row }: Row): Row => ({
    ...row,
    // One to one in the database (a memo is applied once), so either shape.
    applied_to_invoice_id: [invoice_payments as { invoice_id: string } | { invoice_id: string }[] | null].flat()[0]?.invoice_id ?? null,
  }),
};
export const SALES_DOCUMENTS = { estimate: ESTIMATE, creditMemo: CREDIT_MEMO };
type Kind = keyof typeof SALES_DOCUMENTS;

// ?organization_id=[&customer_id=][&status= for estimates]
export async function listSalesDocuments(kind: Kind, ctx: ApiContext): Promise<ApiResult> {
  const type = SALES_DOCUMENTS[kind];
  const page = ctx.page();
  let query = ctx.caller.supabase
    .from(type.table)
    .select(type.columns, { count: "exact" })
    .eq("organization_id", ctx.orgId())
    .order(type.date, { ascending: false })
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  const customer = ctx.query("customer_id");
  if (customer) {
    if (!isUuid(customer)) throw badRequest("customer_id is an id");
    query = query.eq("customer_id", customer);
  }
  const status = ctx.query("status");
  if (status && kind === "estimate") query = query.eq("status", status);
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  return listResult(((data ?? []) as unknown as Row[]).map(type.shape), count, page);
}

export async function readSalesDocument(kind: Kind, supabase: SupabaseClient, id: string): Promise<Row> {
  const type = SALES_DOCUMENTS[kind];
  if (!isUuid(id)) throw badRequest(`Not ${kind === "estimate" ? "an estimate" : "a credit memo"} id`);
  const { data, error } = await supabase.from(type.table).select(type.columns).eq("id", id).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw new ApiError(404, "not_found", `${type.label} not found`);
  return type.shape(data as unknown as Row);
}

export function estimateError(problem: EstimateProblem): ApiError {
  if (problem.reason === "missing") return new ApiError(404, "not_found", problem.error);
  if (problem.reason === "denied") return forbidden();
  if (problem.reason === "conflict") return new ApiError(409, "conflict", problem.error);
  if ((problem.status ?? 0) >= 500) return new ApiError(500, "internal", problem.error);
  return fromDatabase({ message: problem.error, code: problem.code });
}

// Checks for the fields of a request.
export const fieldsOf = (body: Row) => ({
  date: (field: string): string => {
    const value = body[field];
    if (!isDate(value)) throw badRequest(`${field} is a date, YYYY-MM-DD`);
    return value;
  },
  dateOrNull: (field: string): string | null => {
    const value = body[field] ?? null;
    if (value !== null && !isDate(value)) throw badRequest(`${field} is a date, YYYY-MM-DD`);
    return value;
  },
  id: (field: string): string => {
    const value = body[field];
    if (!isUuid(value)) throw badRequest(`${field} is an id`);
    return value;
  },
  idOrNull: (field: string): string | null => {
    const value = body[field] ?? null;
    if (value !== null && !isUuid(value)) throw badRequest(`${field} is an id`);
    return value;
  },
  // A document's number: up to 50 characters, as the database keeps it.
  number: (field: string): string => {
    const value = body[field];
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || text.length > 50) throw badRequest(`${field}: 1 to 50 characters`);
    return text;
  },
  text: (field: string): string => {
    const value = body[field] ?? "";
    if (typeof value !== "string" || value.length > 5000) throw badRequest(`${field} is text, up to 5000 characters`);
    return value.trim();
  },
  // Above zero, to the cent.
  cents: (field: string): number => {
    const value = body[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || !isCents(value)) {
      throw badRequest(`${field} is a number above zero with at most two decimals`);
    }
    return value;
  },
});

export function linesOf(body: Row): Row[] {
  const { lines } = body;
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 500) throw badRequest("lines is a list of 1 to 500");
  if (lines.some((l) => !l || typeof l !== "object" || Array.isArray(l))) throw badRequest("Each line is an object");
  return lines as Row[];
}
