import { todayInBook } from "@/lib/api/accounts";
import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, fromDatabase, isDate, isUuid, snakeCase } from "@/lib/api/v1";
import { AGING_BUCKETS, fetchApAging, fetchArAging } from "@/lib/reports/aging";
import { fetchIncomeStatementByClass } from "@/lib/reports/by-class";
import { fetchCashFlowStatement } from "@/lib/reports/cash-flow";
import { fetch1099, nec1099Threshold } from "@/lib/reports/form-1099";
import { fetchSalesTax } from "@/lib/reports/sales-tax";
import { calculateHouseholdNetWorth, fetchNetWorthHistory, withTodaysPoint } from "@/lib/net-worth/engine";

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
// GET /api/v1/reports/cash-flow-statement, /income-statement-by-class and
//   /sales-tax?organization_id=&start=&end=
// GET /api/v1/reports/ar-aging and /ap-aging?organization_id=[&as_of=]: what
//   is unpaid now, aged as of the date.
// GET /api/v1/reports/form-1099?organization_id=&year=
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
      const today = await todayInBook(ctx.caller.supabase, orgId);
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
    case "income-statement-by-class":
    case "cash-flow-statement":
    case "sales-tax": {
      const range = [orgId, date("start"), date("end"), ctx.caller.supabase] as const;
      await todayInBook(ctx.caller.supabase, orgId);
      if (ctx.params.name === "sales-tax") return { data: snakeCase(await fetchSalesTax(...range)) };
      if (ctx.params.name === "cash-flow-statement") return { data: snakeCase(await fetchCashFlowStatement(...range)) };
      return { data: await fetchIncomeStatementByClass(...range) };
    }
    case "ar-aging":
    case "ap-aging": {
      const today = await todayInBook(ctx.caller.supabase, orgId);
      const asOf = ctx.query("as_of") ? date("as_of") : today;
      const rows = await (ctx.params.name === "ar-aging" ? fetchArAging : fetchApAging)(orgId, asOf, ctx.caller.supabase);
      const buckets = AGING_BUCKETS.map((bucket) => ({ bucket, remaining: round(rows.filter((r) => r.bucket === bucket).reduce((s, r) => s + r.remaining, 0)) }));
      return {
        data: {
          as_of: asOf,
          total: round(rows.reduce((s, r) => s + r.remaining, 0)),
          buckets,
          rows: snakeCase(rows.map((r) => ({ ...r, isCredit: r.isCredit ?? false }))),
        },
      };
    }
    case "form-1099": {
      const year = Number(ctx.query("year"));
      if (!Number.isInteger(year) || year < 1900 || year > 9999) throw badRequest("year is a year, like 2026");
      await todayInBook(ctx.caller.supabase, orgId);
      return { data: { year, threshold: nec1099Threshold(year), vendors: snakeCase(await fetch1099(orgId, year, ctx.caller.supabase)) } };
    }
    default:
      throw new ApiError(
        404,
        "not_found",
        "Reports: income-statement, income-statement-by-class, balance-sheet, trial-balance, cash-flow-statement, net-worth, income-summary, ar-aging, ap-aging, sales-tax, form-1099",
      );
  }
});
