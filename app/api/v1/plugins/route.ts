import { apiRoute } from "@/lib/api/v1";
import { listBookPlugins } from "@/lib/api/plugins";

// GET /api/v1/plugins?organization_id=: the plugins on in the book, and
// the endpoints each adds.
export const GET = apiRoute(async (ctx) => ({ data: await listBookPlugins(ctx) }));
