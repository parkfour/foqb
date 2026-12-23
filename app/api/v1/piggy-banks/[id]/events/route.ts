import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";

// POST /api/v1/piggy-banks/:id/events { amount, event_date, notes? }:
// sets money aside (positive) or takes it out (negative). A goal can't go
// below zero.
export const POST = apiRoute(async (ctx) => {
  if (!isUuid(ctx.params.id)) throw badRequest("Not a savings goal's id");
  const body = await ctx.json();
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount === 0) throw badRequest("amount is a number, not zero");
  if (typeof body.event_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.event_date)) throw badRequest("event_date is YYYY-MM-DD");
  const { data: goal, error: goalError } = await ctx.caller.supabase
    .from("piggy_banks")
    .select("organization_id")
    .eq("id", ctx.params.id)
    .single();
  if (goalError) throw fromDatabase(goalError);
  const { data, error } = await ctx.caller.supabase
    .from("piggy_bank_events")
    .insert({
      organization_id: goal.organization_id,
      piggy_bank_id: ctx.params.id,
      amount: Math.round(amount * 100) / 100,
      event_date: body.event_date,
      notes: typeof body.notes === "string" ? body.notes : null,
    })
    .select("id, amount, event_date, notes")
    .single();
  if (error) throw fromDatabase(error);
  return { data, status: 201 };
});
