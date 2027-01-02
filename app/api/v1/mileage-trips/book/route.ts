import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";
import { bookMileageTrips } from "@/lib/mileage/book-trips";

// POST /api/v1/mileage-trips/book { organization_id, year,
// expense_account_id, credit_account_id }: one entry for the year's
// unbooked trips.
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const organizationId = ctx.orgId(body);
  const { year, expense_account_id: expense, credit_account_id: credit } = body;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 1900 || year > 9999) throw badRequest("year is a year, like 2026");
  if (!isUuid(expense)) throw badRequest("expense_account_id is an account's id");
  if (!isUuid(credit)) throw badRequest("credit_account_id is an account's id");
  const result = await bookMileageTrips(ctx.caller.supabase, { organizationId, year, expenseAccountId: expense, creditAccountId: credit });
  if ("error" in result) {
    if (result.conflict) throw new ApiError(409, "conflict", result.error);
    throw fromDatabase({ message: result.error });
  }
  return { data: { journal_entry_id: result.entryId, trips: result.trips, miles: result.miles, amount: result.amount }, status: 201 };
});
