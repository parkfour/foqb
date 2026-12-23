import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, fromDatabase } from "@/lib/api/v1";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/v1/reports/income-statement?organization_id=&start=&end=[&tag_id=]
// GET /api/v1/reports/balance-sheet?organization_id=&as_of=
// GET /api/v1/reports/trial-balance?organization_id=&as_of=
export const GET = apiRoute(async (ctx) => {
  const orgId = ctx.orgId();
  const date = (name: string) => {
    const value = ctx.query(name);
    if (!value || !DATE.test(value)) throw badRequest(`${name} is a date, YYYY-MM-DD`);
    return value;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await ctx.caller.supabase.rpc(fn, args);
    if (error) throw fromDatabase(error);
    return { data: data ?? [] };
  };
  switch (ctx.params.name) {
    case "income-statement": {
      const range = { p_org_id: orgId, p_start_date: date("start"), p_end_date: date("end") };
      const tag = ctx.query("tag_id");
      return tag ? rpc("get_income_statement_for_tag", { ...range, p_tag_id: tag }) : rpc("get_income_statement", range);
    }
    case "balance-sheet":
      return rpc("get_balance_sheet", { p_org_id: orgId, p_as_of_date: date("as_of") });
    case "trial-balance":
      return rpc("get_trial_balance", { p_org_id: orgId, p_as_of_date: date("as_of") });
    default:
      throw new ApiError(404, "not_found", "Reports: income-statement, balance-sheet, trial-balance");
  }
});
