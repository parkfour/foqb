import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, forbidden, fromDatabase, isDate, isUuid, listResult } from "@/lib/api/v1";
import { recordPayment } from "@/lib/ar/record-payment";
import { voidBillById, voidInvoiceById } from "@/lib/ar/void-document";

// Invoices and bills over the API: what's the same for both.

const TYPES = {
  invoice: {
    table: "invoices",
    label: "Invoice",
    party: "customer_id",
    date: "invoice_date",
    account: "deposit_account_id",
    columns:
      "id, customer_id, invoice_number, invoice_date, due_date, status, tax_rate, tax_amount, currency, exchange_rate, journal_entry_id, invoice_lines(item_id, account_id, description, quantity, unit_price, amount), invoice_payments(id, payment_date, amount, foreign_amount, exchange_rate, deposit_account_id, bank_transaction_id)",
  },
  bill: {
    table: "bills",
    label: "Bill",
    party: "vendor_id",
    date: "bill_date",
    account: "payment_account_id",
    columns:
      "id, vendor_id, bill_number, bill_date, due_date, status, currency, exchange_rate, journal_entry_id, bill_lines(item_id, account_id, description, quantity, unit_price, amount), bill_payments(id, payment_date, amount, foreign_amount, exchange_rate, payment_account_id, bank_transaction_id)",
  },
} as const;
type Kind = keyof typeof TYPES;
type Row = Record<string, unknown>;

// With its total and what's left to pay, in the book's currency as its lines
// are. Nothing is owed on a void one.
export function withBalance(kind: Kind, row: Row): Row {
  const sum = (rows: unknown) => ((rows ?? []) as { amount: number | string }[]).reduce((s, r) => s + Number(r.amount), 0);
  const cents = (n: number) => Math.round(n * 100) / 100;
  const total = cents(sum(row[`${kind}_lines`]) + Number(row.tax_amount ?? 0));
  return { ...row, total, balance_due: row.status === "void" ? 0 : cents(total - sum(row[`${kind}_payments`])) };
}

// GET ?organization_id=[&status=][&customer_id= or &vendor_id=]
export const listDocuments = (kind: Kind) =>
  apiRoute(async (ctx) => {
    const type = TYPES[kind];
    const page = ctx.page();
    let query = ctx.caller.supabase
      .from(type.table)
      .select(type.columns, { count: "exact" })
      .eq("organization_id", ctx.orgId())
      .order(type.date, { ascending: false })
      .order("id")
      .range(page.offset, page.offset + page.limit - 1);
    const status = ctx.query("status");
    if (status) query = query.eq("status", status);
    const party = ctx.query(type.party);
    if (party) {
      if (!isUuid(party)) throw badRequest(`${type.party} is an id`);
      query = query.eq(type.party, party);
    }
    const { data, error, count } = await query;
    if (error) throw fromDatabase(error);
    return listResult(((data ?? []) as unknown as Row[]).map((row) => withBalance(kind, row)), count, page);
  });

export const readDocument = (kind: Kind) =>
  apiRoute(async ({ caller, params }) => {
    const type = TYPES[kind];
    if (!isUuid(params.id)) throw badRequest(`Not ${kind === "invoice" ? "an invoice" : "a bill"} id`);
    const { data, error } = await caller.supabase.from(type.table).select(type.columns).eq("id", params.id).maybeSingle();
    if (error) throw fromDatabase(error);
    if (!data) throw new ApiError(404, "not_found", `${type.label} not found`);
    return { data: withBalance(kind, data as unknown as Row) };
  });

// A refusal from the database. Its functions say "not found" to someone who
// can read the document but not change it.
function refused(kind: Kind, message: string): ApiError {
  return message === `${TYPES[kind].label} not found` ? forbidden() : fromDatabase({ message });
}

// POST { payment_date, amount, deposit_account_id or payment_account_id }, or
// { payment_date, bank_transaction_id } to match one in the feed, which
// brings its own amount and account.
export const payDocument = (kind: Kind) =>
  apiRoute(async ({ caller, params, json }) => {
    const type = TYPES[kind];
    if (!isUuid(params.id)) throw badRequest(`Not ${kind === "invoice" ? "an invoice" : "a bill"} id`);
    const body = await json();
    const { data: document, error } = await caller.supabase.from(type.table).select("currency").eq("id", params.id).maybeSingle();
    if (error) throw fromDatabase(error);
    if (!document) throw new ApiError(404, "not_found", `${type.label} not found`);
    // One that doesn't apply is refused, not dropped.
    const fields = ["payment_date", type.account, "bank_transaction_id", ...(document.currency ? ["foreign_amount", "exchange_rate", "fx_account_id"] : ["amount"])];
    const extra = Object.keys(body).find((field) => !fields.includes(field));
    if (extra) throw badRequest(`${extra} doesn't apply to this ${kind}; the fields are ${fields.join(", ")}`);
    if (!isDate(body.payment_date)) throw badRequest("payment_date is a date, YYYY-MM-DD");
    const id = (field: string) => {
      const value = body[field] ?? null;
      if (value !== null && !isUuid(value)) throw badRequest(`${field} is an id`);
      return value;
    };
    const positive = (field: string) => {
      const value = body[field] ?? null;
      if (value !== null && !(typeof value === "number" && Number.isFinite(value) && value > 0)) throw badRequest(`${field} is a number above zero`);
      return value;
    };
    const cents = (field: string) => {
      const value = positive(field);
      if (value !== null && Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw badRequest(`${field} has at most two decimals`);
      return value;
    };
    const amount = cents("amount");
    const bankTransaction = id("bank_transaction_id");
    const account = id(type.account);
    // Taken from the bank transaction; given too, they might disagree.
    if (bankTransaction && (amount !== null || account)) {
      throw badRequest(`With bank_transaction_id, leave out amount and ${type.account}: they're the bank transaction's`);
    }

    const result = await recordPayment(caller.supabase, caller.userId, kind, params.id, {
      payment_date: body.payment_date,
      amount,
      account_id: account,
      bank_transaction_id: bankTransaction,
      foreign_amount: cents("foreign_amount"),
      exchange_rate: positive("exchange_rate"),
      fx_account_id: id("fx_account_id"),
    });
    if ("error" in result) {
      throw result.httpStatus === 403 ? forbidden() : refused(kind, result.error);
    }
    return { data: { id: result.id, [`${kind}_id`]: params.id, [`${kind}_status`]: result.status }, status: 201 };
  });

// POST: voids it and its payments.
export const voidDocument = (kind: Kind) =>
  apiRoute(async ({ caller, params }) => {
    const type = TYPES[kind];
    if (!isUuid(params.id)) throw badRequest(`Not ${kind === "invoice" ? "an invoice" : "a bill"} id`);
    const { data, error } = await caller.supabase.from(type.table).select("status").eq("id", params.id).maybeSingle();
    if (error) throw fromDatabase(error);
    if (!data) throw new ApiError(404, "not_found", `${type.label} not found`);
    if (data.status === "void") throw new ApiError(409, "already_void", `This ${kind} is already void`);

    const result: { error: string | null; warning?: string } = await (kind === "invoice" ? voidInvoiceById : voidBillById)(caller.supabase, params.id);
    if (result.error) throw refused(kind, result.error);
    return { data: { id: params.id, status: "void" }, ...(result.warning ? { meta: { warning: result.warning } } : {}) };
  });
