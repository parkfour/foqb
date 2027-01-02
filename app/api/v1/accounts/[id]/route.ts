import { readAccount, todayInBook, withBalances } from "@/lib/api/accounts";
import { apiRoute, badRequest, isDate } from "@/lib/api/v1";

// GET /api/v1/accounts/:id[?as_of=]: one account, with its balance.
export const GET = apiRoute(async ({ caller, params, query }) => {
  const { organization_id: orgId, ...account } = await readAccount(caller.supabase, params.id);
  const asOf = query("as_of") ?? (await todayInBook(caller.supabase, orgId));
  if (!isDate(asOf)) throw badRequest("as_of is a date, YYYY-MM-DD");
  return { data: (await withBalances(caller.supabase, orgId, asOf, [account]))[0] };
});
