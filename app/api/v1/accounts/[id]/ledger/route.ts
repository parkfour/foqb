import { readAccount, todayInBook } from "@/lib/api/accounts";
import { apiRoute, badRequest, fromDatabase, isDate, listResult } from "@/lib/api/v1";

// GET /api/v1/accounts/:id/ledger[?start=][&end=]: what was posted to an
// account, newest first, through the book's today unless end says later.
export const GET = apiRoute(async (ctx) => {
  const { supabase } = ctx.caller;
  const page = ctx.page();
  const account = await readAccount(supabase, ctx.params.id);
  const start = ctx.query("start");
  const end = ctx.query("end") ?? (await todayInBook(supabase, account.organization_id));
  if ((start !== null && !isDate(start)) || !isDate(end)) throw badRequest("start and end are dates, YYYY-MM-DD");
  const { data, error, count } = await supabase
    .rpc(
      "get_account_ledger",
      { p_org_id: account.organization_id, p_account_id: account.id, p_start_date: start, p_end_date: end },
      { count: "exact" },
    )
    // An entry can have several lines on the account: every column, so that
    // pages don't repeat or skip one.
    .order("entry_date", { ascending: false })
    .order("entry_id")
    .order("debit", { ascending: false })
    .order("credit", { ascending: false })
    .order("description")
    .range(page.offset, page.offset + page.limit - 1);
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});
