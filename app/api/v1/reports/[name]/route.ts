import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, forbidden, fromDatabase, isUuid } from "@/lib/api/v1";
import { calculateHouseholdNetWorth, fetchNetWorthHistory, withTodaysPoint } from "@/lib/net-worth/engine";
import { instanceTimezone } from "@/lib/org/book-clock";
import { localDate } from "@/lib/time/book-time";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// A real day, not just the shape of one (2026-02-30).
const isDate = (value: string) => {
  const parsed = DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  return parsed !== null && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
};
const round = (n: number) => Math.round(n * 100) / 100;

interface IncomeRow {
  account_id: string;
  account_number: string;
  name: string;
  type: "revenue" | "expense";
  amount: number | string;
}

// GET /api/v1/reports/income-statement?organization_id=&start=&end=[&tag_id=]
// GET /api/v1/reports/balance-sheet?organization_id=&as_of=
// GET /api/v1/reports/trial-balance?organization_id=&as_of=
// GET /api/v1/reports/net-worth?organization_id=[&as_of=][&history=true]
// GET /api/v1/reports/income-summary?organization_id=&start=&end=[&tag_id=]: the
//   income statement totalled, as the household Cash Flow page shows it.
//   Not the Statement of Cash Flows.
export const GET = apiRoute(async (ctx) => {
  const orgId = ctx.orgId();
  const date = (name: string) => {
    const value = ctx.query(name);
    if (!value || !isDate(value)) throw badRequest(`${name} is a date, YYYY-MM-DD`);
    return value;
  };
  const optionalTag = () => {
    const tag = ctx.query("tag_id");
    if (tag && !isUuid(tag)) throw badRequest("tag_id is a tag's id");
    return tag;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await ctx.caller.supabase.rpc(fn, args);
    if (error) throw fromDatabase(error);
    return { data: data ?? [] };
  };
  switch (ctx.params.name) {
    case "income-statement": {
      const range = { p_org_id: orgId, p_start_date: date("start"), p_end_date: date("end") };
      const tag = optionalTag();
      return tag ? rpc("get_income_statement_for_tag", { ...range, p_tag_id: tag }) : rpc("get_income_statement", range);
    }
    case "balance-sheet":
      return rpc("get_balance_sheet", { p_org_id: orgId, p_as_of_date: date("as_of") });
    case "trial-balance":
      return rpc("get_trial_balance", { p_org_id: orgId, p_as_of_date: date("as_of") });
    case "net-worth": {
      const { data: org, error: orgError } = await ctx.caller.supabase
        .from("organizations")
        .select("timezone")
        .eq("id", orgId)
        .maybeSingle();
      if (orgError) throw fromDatabase(orgError);
      if (!org) throw forbidden();
      const today = localDate((org as { timezone: string | null }).timezone ?? instanceTimezone());
      const asOf = ctx.query("as_of") ? date("as_of") : today;
      if (asOf > today) throw badRequest("as_of can't be after today");

      const client = ctx.caller.supabase as Parameters<typeof calculateHouseholdNetWorth>[2];
      const includeHistory = ctx.query("history") === "true";
      const [snapshot, rawHistory] = await Promise.all([
        // Reading it here changes nothing: a read token can't write.
        calculateHouseholdNetWorth(orgId, asOf, client, { saveSnapshot: false }),
        includeHistory ? fetchNetWorthHistory(orgId, asOf, client) : Promise.resolve(null),
      ]);
      const history = rawHistory ? withTodaysPoint(rawHistory, snapshot) : undefined;
      return {
        data: {
          organization_id: snapshot.organizationId,
          date: snapshot.date,
          total_assets: snapshot.totalAssets,
          total_liabilities: snapshot.totalLiabilities,
          net_worth: snapshot.netWorth,
          breakdown: snapshot.breakdown,
          items: snapshot.items ?? [],
          ...(history ? { history } : {}),
        },
      };
    }
    case "income-summary": {
      const start = date("start");
      const end = date("end");
      const tag = optionalTag();
      const range = { p_org_id: orgId, p_start_date: start, p_end_date: end };
      const { data, error } = tag
        ? await ctx.caller.supabase.rpc("get_income_statement_for_tag", { ...range, p_tag_id: tag })
        : await ctx.caller.supabase.rpc("get_income_statement", range);
      if (error) throw fromDatabase(error);
      const rows = ((data ?? []) as IncomeRow[]).map((r) => ({
        account_id: r.account_id,
        account_number: r.account_number,
        name: r.name,
        type: r.type,
        amount: round(Number(r.amount)),
      }));
      const income = round(rows.filter((r) => r.type === "revenue").reduce((sum, r) => sum + r.amount, 0));
      const expenses = round(rows.filter((r) => r.type === "expense").reduce((sum, r) => sum + r.amount, 0));
      return {
        data: {
          start,
          end,
          income,
          expenses,
          net: round(income - expenses),
          categories: rows,
        },
      };
    }
    default:
      throw new ApiError(
        404,
        "not_found",
        "Reports: income-statement, balance-sheet, trial-balance, net-worth, income-summary",
      );
  }
});
