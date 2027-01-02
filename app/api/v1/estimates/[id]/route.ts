import { estimateError, readSalesDocument } from "@/lib/api/sales-documents";
import { apiRoute, badRequest } from "@/lib/api/v1";
import { ANSWERS, answerEstimate, type EstimateAnswer } from "@/lib/ar/estimate-documents";

export const GET = apiRoute(async ({ caller, params }) => ({ data: await readSalesDocument("estimate", caller.supabase, params.id) }));

// PATCH /api/v1/estimates/:id { status: open, accepted or declined }
export const PATCH = apiRoute(async ({ caller, params, json }) => {
  const { status, ...rest } = await json();
  if (Object.keys(rest).length > 0 || !ANSWERS.includes(status as EstimateAnswer)) {
    throw badRequest("Only status can be changed: open, accepted or declined");
  }
  await readSalesDocument("estimate", caller.supabase, params.id);
  const problem = await answerEstimate(caller.supabase, params.id, status as EstimateAnswer);
  if (problem) throw estimateError(problem);
  return { data: await readSalesDocument("estimate", caller.supabase, params.id) };
});
