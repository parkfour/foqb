import { NextResponse } from "next/server";
import { openApiDocument } from "@/lib/api/openapi";
import { pluginPaths } from "@/lib/api/plugins";
import { enabledPluginIds } from "@/lib/plugins/loader";
import { serverPluginParts } from "@/plugins/server";
import { localServerParts } from "@/plugins/local-server.generated";

// GET /api/v1/openapi.json: the API's description, with the endpoints of
// the plugins this instance runs. No token needed, so a private plugin's
// (plugins/local) are left out; GET /plugins lists them to a book's members.
export function GET() {
  const running = enabledPluginIds();
  const shown = Object.fromEntries(Object.entries(serverPluginParts).filter(([id]) => running.includes(id) && !(id in localServerParts)));
  return NextResponse.json({ ...openApiDocument, paths: { ...openApiDocument.paths, ...pluginPaths(shown) } });
}
