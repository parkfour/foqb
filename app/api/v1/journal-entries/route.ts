import { ENTRY_COLUMNS } from "@/lib/api/columns";
import { apiRoute, badRequest, fromDatabase, isUuid, listResult } from "@/lib/api/v1";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/v1/journal-entries?organization_id=&from=&to=&status=&tag_id=
export const GET = apiRoute(async (ctx) => {
  const page = ctx.page();
  const tag = ctx.query("tag_id");
  let query = ctx.caller.supabase
    .from("journal_entries")
    .select(tag ? `${ENTRY_COLUMNS}, tagged:journal_entry_tags!inner(tag_id)` : ENTRY_COLUMNS, { count: "exact" })
    .eq("organization_id", ctx.orgId())
    .order("entry_date", { ascending: false })
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  for (const [param, apply] of [
    ["from", (v: string) => (query = query.gte("entry_date", v))],
    ["to", (v: string) => (query = query.lte("entry_date", v))],
  ] as const) {
    const value = ctx.query(param);
    if (value && !DATE.test(value)) throw badRequest(`${param} is a date, YYYY-MM-DD`);
    if (value) apply(value);
  }
  const status = ctx.query("status");
  if (status) query = query.eq("status", status);
  if (tag) {
    if (!isUuid(tag)) throw badRequest("tag_id is a tag's id");
    query = query.eq("tagged.tag_id", tag);
  }
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  // The filter's own embed isn't part of the answer.
  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map((entry) => {
    const copy = { ...entry };
    delete copy.tagged;
    return copy;
  });
  return listResult(rows, count, page);
});

interface LineInput {
  account_id?: unknown;
  debit?: unknown;
  credit?: unknown;
  description?: unknown;
  class_id?: unknown;
  foreign_currency?: unknown;
  foreign_amount?: unknown;
  exchange_rate?: unknown;
}

// POST /api/v1/journal-entries { organization_id, entry_date, memo, lines[] }:
// posts a balanced entry (post_journal_entry checks it again and the
// book's locked period).
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const orgId = ctx.orgId(body);
  const date = body.entry_date;
  if (typeof date !== "string" || !DATE.test(date)) throw badRequest("entry_date is a date, YYYY-MM-DD");
  if (!Array.isArray(body.lines) || body.lines.length < 2) throw badRequest("lines: at least two");
  const lines = (body.lines as LineInput[]).map((l, i) => {
    const debit = Number(l.debit ?? 0);
    const credit = Number(l.credit ?? 0);
    if (!isUuid(l.account_id)) throw badRequest(`lines[${i}].account_id is an account's id`);
    if (!(debit >= 0 && credit >= 0) || (debit > 0) === (credit > 0)) throw badRequest(`lines[${i}]: a debit or a credit, above zero`);
    return {
      account_id: l.account_id,
      debit,
      credit,
      description: typeof l.description === "string" ? l.description : null,
      class_id: isUuid(l.class_id) ? l.class_id : null,
      ...(l.foreign_amount !== undefined ? { foreign_amount: Number(l.foreign_amount) } : {}),
      ...(l.exchange_rate !== undefined ? { exchange_rate: Number(l.exchange_rate) } : {}),
      ...(typeof l.foreign_currency === "string" ? { foreign_currency: l.foreign_currency } : {}),
    };
  });
  const cents = (n: number) => Math.round(n * 100);
  const debits = lines.reduce((s, l) => s + cents(l.debit), 0);
  if (debits !== lines.reduce((s, l) => s + cents(l.credit), 0)) throw badRequest("Debits and credits must be equal");

  const { data: id, error } = await ctx.caller.supabase.rpc("post_journal_entry", {
    p_org_id: orgId,
    p_entry_date: date,
    p_memo: typeof body.memo === "string" ? body.memo : null,
    p_lines: lines,
  });
  if (error) throw fromDatabase(error);
  const { data, error: readError } = await ctx.caller.supabase.from("journal_entries").select(ENTRY_COLUMNS).eq("id", id).single();
  if (readError) throw fromDatabase(readError);
  return { data, status: 201 };
});
