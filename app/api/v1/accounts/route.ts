import { apiRoute, fromDatabase, listResult } from "@/lib/api/v1";

// GET /api/v1/accounts?organization_id=: the chart of accounts.
export const GET = apiRoute(async (ctx) => {
  const page = ctx.page();
  let query = ctx.caller.supabase
    .from("accounts")
    .select("id, account_number, name, type, currency, is_active", { count: "exact" })
    .eq("organization_id", ctx.orgId())
    .order("account_number")
    .range(page.offset, page.offset + page.limit - 1);
  const type = ctx.query("type");
  if (type) query = query.eq("type", type);
  const { data, error, count } = await query;
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});
