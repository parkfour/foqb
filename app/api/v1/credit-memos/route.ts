import { todayInBook } from "@/lib/api/accounts";
import { fieldsOf, linesOf, listSalesDocuments, readSalesDocument } from "@/lib/api/sales-documents";
import { apiRoute, forbidden, fromDatabase } from "@/lib/api/v1";
import { postCreditMemo } from "@/lib/ar/credit-memos";

// GET /api/v1/credit-memos?organization_id=[&customer_id=]
export const GET = apiRoute((ctx) => listSalesDocuments("creditMemo", ctx));

// POST /api/v1/credit-memos { organization_id, customer_id, memo_number,
// memo_date, reason?, lines[] of account_id, amount, description?,
// invoice_id? to apply it to }
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const organizationId = ctx.orgId(body);
  const field = fieldsOf(body);
  const input = {
    customerId: field.id("customer_id"),
    memoNumber: field.number("memo_number"),
    memoDate: field.date("memo_date"),
    reason: field.text("reason"),
    invoiceId: field.idOrNull("invoice_id"),
    lines: linesOf(body).map((line) => {
      const of = fieldsOf(line);
      return { accountId: of.id("account_id"), description: of.text("description"), amount: of.cents("amount") };
    }),
  };
  const { supabase } = ctx.caller;
  // Refused for a book that isn't theirs, before it's searched for accounts.
  await todayInBook(supabase, organizationId);
  const result = await postCreditMemo(supabase, organizationId, input);
  if ("error" in result) {
    throw result.error === "Not a member of this organization" ? forbidden() : fromDatabase({ message: result.error });
  }
  return { data: await readSalesDocument("creditMemo", supabase, result.id), status: 201 };
});
