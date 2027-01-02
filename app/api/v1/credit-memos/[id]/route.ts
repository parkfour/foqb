import { readSalesDocument } from "@/lib/api/sales-documents";
import { apiRoute } from "@/lib/api/v1";

export const GET = apiRoute(async ({ caller, params }) => ({ data: await readSalesDocument("creditMemo", caller.supabase, params.id) }));
