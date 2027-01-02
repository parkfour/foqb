import { todayInBook } from "@/lib/api/accounts";
import { ApiError } from "@/lib/api/auth";
import { monthOf } from "@/lib/api/budgets";
import { apiRoute, fromDatabase } from "@/lib/api/v1";
import { copyPreviousBudget, getMonthlyBudgetReport } from "@/lib/budget/engine";

// POST /api/v1/budgets/2026-03/copy-previous { organization_id }: last
// month's budgets, over any this month has for the same categories.
export const POST = apiRoute(async (ctx) => {
  const month = monthOf(ctx.params);
  const orgId = ctx.orgId(await ctx.json());
  const { supabase } = ctx.caller;
  await todayInBook(supabase, orgId);
  let copied: number;
  try {
    copied = await copyPreviousBudget(supabase, orgId, month);
  } catch (e) {
    throw fromDatabase(e as { code?: string; message: string });
  }
  if (copied === 0) throw new ApiError(409, "conflict", "The month before has no budget to copy");
  return { data: await getMonthlyBudgetReport(supabase, orgId, month), meta: { copied } };
});
