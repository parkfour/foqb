import { ACCOUNT_COLUMNS, todayInBook, withBalances } from "@/lib/api/accounts";
import { apiRoute, badRequest, fromDatabase, isDate, listResult } from "@/lib/api/v1";

// GET /api/v1/accounts?organization_id=[&type=][&is_active=][&as_of=]: the
// chart of accounts, with balances as of a day (the book's today).
export const GET = apiRoute(async (ctx) => {
  const { supabase } = ctx.caller;
  const orgId = ctx.orgId();
  const page = ctx.page();
  const asOf = ctx.query("as_of") ?? (await todayInBook(supabase, orgId));
  if (!isDate(asOf)) throw badRequest("as_of is a date, YYYY-MM-DD");
  let query = supabase
    .from("accounts")
    .select(ACCOUNT_COLUMNS, { count: "exact" })
    .eq("organization_id", orgId)
    .order("account_number")
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  const type = ctx.query("type");
  if (type) query = query.eq("type", type);
  const active = ctx.query("is_active");
  if (active !== null) {
    if (active !== "true" && active !== "false") throw badRequest("is_active is true or false");
    query = query.eq("is_active", active === "true");
  }
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  return listResult(await withBalances(supabase, orgId, asOf, data ?? []), count, page);
});
