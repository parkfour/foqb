import { todayInBook } from "@/lib/api/accounts";
import { checkBudgetAccounts, monthOf } from "@/lib/api/budgets";
import { apiRoute, badRequest, forbidden, fromDatabase, isCents, isUuid } from "@/lib/api/v1";
import { getMonthlyBudgetReport } from "@/lib/budget/engine";

// POST /api/v1/budgets/2026-03/move { organization_id, from_account_id,
// to_account_id, amount }: budgeted money from one category to another.
export const POST = apiRoute(async (ctx) => {
  const month = monthOf(ctx.params);
  const body = await ctx.json();
  const orgId = ctx.orgId(body);
  const { from_account_id: from, to_account_id: to, amount } = body;
  if (!isUuid(from) || !isUuid(to)) throw badRequest("from_account_id and to_account_id are accounts' ids");
  if (from.toLowerCase() === to.toLowerCase()) throw badRequest("Choose two different categories");
  if (typeof amount !== "number" || !(amount > 0) || !isCents(amount)) throw badRequest("amount is a number above zero with at most two decimals");
  const { supabase } = ctx.caller;
  await todayInBook(supabase, orgId);
  await checkBudgetAccounts(supabase, orgId, [from.toLowerCase(), to.toLowerCase()]);
  const { error } = await supabase.rpc("move_budget_amount", { p_org_id: orgId, p_year_month: month, p_from: from, p_to: to, p_amount: amount });
  if (error) throw error.message === "You can't change this book's budget" ? forbidden() : fromDatabase(error);
  return { data: await getMonthlyBudgetReport(supabase, orgId, month) };
});
