import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";
import { fetchPiggyBanks } from "@/lib/piggy-banks";

// GET /api/v1/piggy-banks?organization_id=: savings goals, each with what's
// saved and its history.
export const GET = apiRoute(async (ctx) => ({ data: await fetchPiggyBanks(ctx.caller.supabase, ctx.orgId()) }));

// POST /api/v1/piggy-banks { organization_id, account_id, name, target_amount?, target_date? }
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) throw badRequest("name: 1 to 100 characters");
  if (!isUuid(body.account_id)) throw badRequest("account_id is an asset account's id");
  const target = body.target_amount === undefined || body.target_amount === null ? null : Number(body.target_amount);
  if (target !== null && !(target > 0)) throw badRequest("target_amount is above zero");
  const date = body.target_date ?? null;
  if (date !== null && (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))) throw badRequest("target_date is YYYY-MM-DD");
  const { data, error } = await ctx.caller.supabase
    .from("piggy_banks")
    .insert({ organization_id: ctx.orgId(body), account_id: body.account_id, name, target_amount: target, target_date: date })
    .select("id, account_id, name, target_amount, target_date, is_active")
    .single();
  if (error) throw fromDatabase(error);
  return { data, status: 201 };
});
