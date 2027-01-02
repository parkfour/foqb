import { estimateError, fieldsOf, linesOf, listSalesDocuments } from "@/lib/api/sales-documents";
import { apiRoute, badRequest, fromDatabase, isUuid } from "@/lib/api/v1";
import { createEstimate } from "@/lib/ar/estimate-documents";

// GET /api/v1/estimates?organization_id=[&status=][&customer_id=]
export const GET = apiRoute((ctx) => listSalesDocuments("estimate", ctx));

// POST /api/v1/estimates { organization_id, customer_id, estimate_number,
// estimate_date, expiry_date?, tax_rate?, tax_rate_ids?, lines[] }: posts
// nothing to the books.
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const organizationId = ctx.orgId(body);
  const field = fieldsOf(body);
  const taxRate = body.tax_rate ?? 0;
  if (typeof taxRate !== "number" || !(taxRate >= 0 && taxRate < 100)) throw badRequest("tax_rate is a percent, zero or more");
  const taxRateIds = body.tax_rate_ids ?? [];
  if (!Array.isArray(taxRateIds) || !taxRateIds.every(isUuid)) throw badRequest("tax_rate_ids is a list of sales tax rate ids");
  const input = {
    organization_id: organizationId,
    customer_id: field.id("customer_id"),
    estimate_number: field.number("estimate_number"),
    estimate_date: field.date("estimate_date"),
    expiry_date: field.dateOrNull("expiry_date"),
    tax_rate: taxRate,
    tax_rate_ids: [...new Set(taxRateIds)],
    lines: linesOf(body).map((line) => {
      const of = fieldsOf(line);
      return { item_id: of.idOrNull("item_id"), account_id: of.id("account_id"), description: of.text("description"), quantity: of.cents("quantity"), unit_price: of.cents("unit_price") };
    }),
  };
  if (input.tax_rate_ids.length > 0) {
    // Found out now rather than when it's invoiced.
    const { data, error } = await ctx.caller.supabase
      .from("sales_tax_rates").select("id").eq("organization_id", organizationId).eq("is_active", true).in("id", input.tax_rate_ids);
    if (error) throw fromDatabase(error);
    if (data.length !== input.tax_rate_ids.length) throw badRequest("One of the tax_rate_ids isn't a sales tax rate in use in this book");
  }
  const result = await createEstimate(ctx.caller.supabase, input);
  if ("error" in result) throw estimateError(result);
  return { data: { id: result.id }, status: 201 };
});
