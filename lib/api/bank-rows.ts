import { ApiError } from "@/lib/api/auth";
import { BANK_TRANSACTION_COLUMNS } from "@/lib/api/columns";
import { badRequest, fromDatabase, isCents, isDate, isUuid, type ApiContext, type ApiResult } from "@/lib/api/v1";
import { addBankTransactions, type NewBankTransaction } from "@/lib/bank/add-transactions";

const MAX_ROWS = 200;
const MAX_TEXT = 255;
const MAX_AMOUNT = 9_999_999_999.99; // numeric(12, 2)
// Ids to a query: they go in its address.
const LOOKUP_CHUNK = 50;
// An account whose bank reported its balance this recently is connected.
const CONNECTED_DAYS = 3;

function parseRow(value: unknown, i: number): NewBankTransaction {
  const row = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const at = `transactions[${i}]`;
  const text = (field: "external_id" | "name") => {
    const v = row[field];
    if (typeof v !== "string" || !v.trim() || v.length > MAX_TEXT) throw badRequest(`${at}.${field}: 1 to ${MAX_TEXT} characters`);
    return v.trim();
  };
  const { date, amount } = row;
  if (!isDate(date)) throw badRequest(`${at}.date is a date, YYYY-MM-DD`);
  if (typeof amount !== "number" || !(Math.abs(amount) <= MAX_AMOUNT)) throw badRequest(`${at}.amount is a number, below zero for money out`);
  if (!isCents(amount)) throw badRequest(`${at}.amount has at most two decimals`);
  return { external_id: text("external_id"), date, name: text("name"), amount };
}

function parseRows(value: unknown): NewBankTransaction[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ROWS) throw badRequest(`transactions: 1 to ${MAX_ROWS} of them`);
  const rows = value.map(parseRow);
  const seen = new Set<string>();
  for (const { external_id } of rows) {
    if (seen.has(external_id)) throw badRequest(`external_id ${external_id} is there twice; each transaction has its own`);
    seen.add(external_id);
  }
  return rows;
}

// POST /api/v1/bank-transactions { organization_id, account_id,
// transactions: [{ external_id, date, name, amount }] }
export async function addBankRows(ctx: ApiContext): Promise<ApiResult> {
  const { supabase } = ctx.caller;
  const body = await ctx.json();
  const orgId = ctx.orgId(body);
  const accountId = body.account_id;
  if (!isUuid(accountId)) throw badRequest("account_id is an account's id");
  const rows = parseRows(body.transactions);

  const { data: account, error } = await supabase
    .from("accounts")
    .select("type, is_active, external_account_id, bank_balance_at")
    .eq("id", accountId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw fromDatabase(error);
  if (!account) throw new ApiError(404, "not_found", "Account not found in this book");
  if (!account.is_active || (account.type !== "asset" && account.type !== "liability")) {
    throw badRequest("Bank transactions go in an active asset or liability account");
  }

  // A connection that stopped working, or was removed, stops refreshing it.
  const synced = account.external_account_id && account.bank_balance_at ? Date.parse(account.bank_balance_at as string) : 0;
  if (Date.now() - synced < CONNECTED_DAYS * 86_400_000) {
    throw new ApiError(
      409,
      "bank_connected",
      `A bank connection fills this account, so its transactions would be there twice. Once disconnected, it takes them ${CONNECTED_DAYS} days after the last sync`,
    );
  }

  const result = await addBankTransactions(supabase, orgId, accountId, rows);
  if ("error" in result) throw fromDatabase(result.error);

  // As they are now: some booked by the rules, some there from before.
  const ids = [...result.ids.values()];
  const saved = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    const { data, error: readError } = await supabase
      .from("bank_transactions")
      .select(BANK_TRANSACTION_COLUMNS)
      .in("id", ids.slice(i, i + LOOKUP_CHUNK));
    if (readError) throw fromDatabase(readError);
    for (const row of data ?? []) saved.set(row.id as string, row);
  }
  return {
    data: rows.flatMap(({ external_id }) => {
      const row = saved.get(result.ids.get(external_id) ?? "");
      return row ? [{ ...row, external_id, added: result.added.has(row.id as string) }] : [];
    }),
    meta: { added: result.added.size, already_there: rows.length - result.added.size },
    status: 201,
  };
}
