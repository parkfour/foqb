import { todayInBook } from "@/lib/api/accounts";
import { checkBudgetAccounts, monthOf, parseCategories, saveCategories } from "@/lib/api/budgets";
import { apiRoute } from "@/lib/api/v1";
import { getMonthlyBudgetReport } from "@/lib/budget/engine";

// GET /api/v1/budgets/2026-03?organization_id=: each budgeted category's
// budget, what was carried over, spent and left.
export const GET = apiRoute(async (ctx) => ({
  data: await getMonthlyBudgetReport(ctx.caller.supabase, ctx.orgId(), monthOf(ctx.params)),
}));

// PATCH /api/v1/budgets/2026-03 { organization_id, categories[] of
// account_id with budgeted_amount, notes?, rollover? }: the others stay as
// they are. rollover is the account's, for every month.
export const PATCH = apiRoute(async (ctx) => {
  const month = monthOf(ctx.params);
  const body = await ctx.json();
  const orgId = ctx.orgId(body);
  const categories = parseCategories(body.categories);
  const { supabase } = ctx.caller;
  await todayInBook(supabase, orgId);
  await checkBudgetAccounts(supabase, orgId, categories.map((c) => c.account_id));
  await saveCategories(supabase, orgId, month, categories);
  return { data: await getMonthlyBudgetReport(supabase, orgId, month) };
});
