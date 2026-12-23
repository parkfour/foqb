import { apiRoute, badRequest } from "@/lib/api/v1";
import { getMonthlyBudgetReport } from "@/lib/budget/engine";

// GET /api/v1/budgets/2026-03?organization_id=: each budgeted category's
// budget, what was carried over, spent and left.
export const GET = apiRoute(async (ctx) => {
  const month = ctx.params.yearMonth;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest("The month is YYYY-MM");
  return { data: await getMonthlyBudgetReport(ctx.caller.supabase, ctx.orgId(), month) };
});
