import { addBankRows } from "@/lib/api/bank-rows";
import { BANK_TRANSACTION_COLUMNS } from "@/lib/api/columns";
import { apiRoute, badRequest, fromDatabase, isUuid, listResult } from "@/lib/api/v1";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["unreconciled", "matched", "ignored"];

// GET /api/v1/bank-transactions?organization_id=&status=&account_id=&from=&to=
export const GET = apiRoute(async (ctx) => {
  const page = ctx.page();
  let query = ctx.caller.supabase
    .from("bank_transactions")
    .select(BANK_TRANSACTION_COLUMNS, { count: "exact" })
    .eq("organization_id", ctx.orgId())
    .order("date", { ascending: false })
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  const status = ctx.query("status");
  if (status) {
    if (!STATUSES.includes(status)) throw badRequest(`status is one of ${STATUSES.join(", ")}`);
    query = query.eq("status", status);
  }
  const account = ctx.query("account_id");
  if (account) {
    if (!isUuid(account)) throw badRequest("account_id is an account's id");
    query = query.eq("account_id", account);
  }
  const from = ctx.query("from");
  const to = ctx.query("to");
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw badRequest("from and to are dates, YYYY-MM-DD");
  if (from) query = query.gte("date", from);
  if (to) query = query.lte("date", to);
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});

// POST /api/v1/bank-transactions: add some to an account, for a book whose
// bank isn't connected (lib/api/bank-rows.ts).
export const POST = apiRoute(addBankRows);
