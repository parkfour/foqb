import type { NextRequest } from "next/server";
import { apiRoute } from "@/lib/api/v1";
import { pluginRequest } from "@/lib/api/plugins";

// /api/v1/plugins/<plugin id>/…: the endpoints plugins add (`api` in their
// server parts; see docs/PLUGINS.md).
const answer = apiRoute((ctx) => pluginRequest(ctx));
const handler = (req: NextRequest, route: { params: Promise<{ plugin: string; path: string[] }> }) =>
  answer(req, { params: route.params.then(({ plugin, path }) => ({ plugin, path: path.join("/") })) });

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
