import { availablePlugins } from "@/plugins";
import { serverPluginParts } from "@/plugins/server";
import { roleInBook, todayInBook } from "@/lib/api/accounts";
import { ApiError } from "@/lib/api/auth";
import { forbidden, fromDatabase, type ApiContext, type ApiResult } from "@/lib/api/v1";
import { getOrgEnabledPluginIds } from "@/lib/plugins/settings";
import type { FOQBPlugin, PluginApiRoute, ServerPluginParts } from "@/lib/plugins/types";

// The endpoints plugins add, under /api/v1/plugins/<plugin id>/. FOQB
// checks the token, its scope and rate, that the book is the caller's, that
// the plugin is on in it, and the caller's role, before the plugin runs.

type Parts = Record<string, ServerPluginParts>;

const accessOf = (route: PluginApiRoute) => route.access ?? (route.method === "GET" ? "member" : "writer");

// Which of the routes a path is for, and the {name}s in it.
export function matchRoute(routes: PluginApiRoute[], method: string, path: string[]): { route: PluginApiRoute; params: Record<string, string> } | null {
  for (const route of routes) {
    const wanted = route.path.split("/");
    if (route.method !== method || wanted.length !== path.length) continue;
    const params: Record<string, string> = {};
    const fits = wanted.every((part, i) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (name) params[name] = path[i];
      return !!name || part === path[i];
    });
    if (fits) return { route, params };
  }
  return null;
}

export async function pluginRequest(ctx: ApiContext, parts: Parts = serverPluginParts, available: FOQBPlugin[] = availablePlugins): Promise<ApiResult> {
  const { supabase, userId } = ctx.caller;
  const { plugin, path } = ctx.params;
  const orgId = ctx.orgId(ctx.req.method === "GET" ? undefined : await ctx.json());
  await todayInBook(supabase, orgId);
  const role = await roleInBook(ctx.caller, orgId);
  if (!role) throw forbidden();
  // Says the same of a plugin that's off and one that doesn't exist.
  if (!(await getOrgEnabledPluginIds(supabase, orgId, available)).includes(plugin)) {
    throw new ApiError(404, "plugin_off", "That plugin isn't on in this book");
  }
  const match = matchRoute((Object.hasOwn(parts, plugin) && parts[plugin].api) || [], ctx.req.method, path.split("/"));
  if (!match) throw new ApiError(404, "not_found", "That plugin has no such endpoint");
  const access = accessOf(match.route);
  if ((access === "owner" && role !== "owner") || (access === "writer" && role === "viewer")) throw forbidden();
  // A suspended book can still be read by its owner, but not changed, and a
  // plugin may write with the service role, which the database won't stop.
  if (match.route.method !== "GET") {
    const { data: book, error } = await supabase.from("organizations").select("status").eq("id", orgId).single();
    if (error) throw fromDatabase(error);
    if (book.status !== "active") throw forbidden();
  }
  return match.route.run({ supabase, userId, organizationId: orgId, role, params: match.params, query: ctx.query, json: ctx.json });
}

export async function listBookPlugins(ctx: ApiContext, parts: Parts = serverPluginParts, available: FOQBPlugin[] = availablePlugins): Promise<unknown[]> {
  const orgId = ctx.orgId();
  await todayInBook(ctx.caller.supabase, orgId);
  const on = await getOrgEnabledPluginIds(ctx.caller.supabase, orgId, available);
  return available
    .filter((p) => on.includes(p.manifest.id))
    .map(({ manifest: { id, name, version, description } }) => ({
      id,
      name,
      version,
      description,
      endpoints: (parts[id]?.api ?? []).map((r) => ({ method: r.method, path: `/api/v1/plugins/${id}/${r.path}`, summary: r.summary, access: accessOf(r) })),
    }));
}

// The plugins' endpoints as OpenAPI paths, to go with FOQB's own.
export function pluginPaths(parts: Parts): Record<string, Record<string, unknown>> {
  const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
  const org = { type: "string", format: "uuid" };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [id, { api = [] }] of Object.entries(parts)) {
    for (const route of api) {
      const isRead = route.method === "GET";
      const names = [...route.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const operation = {
        summary: route.summary,
        tags: [`Plugin: ${id}`],
        parameters: [
          ...names.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
          ...(isRead ? [{ name: "organization_id", in: "query", required: true, schema: org }] : []),
          ...Object.entries(route.query ?? {}).map(([name, schema]) => ({ name, in: "query", schema })),
          ...(isRead ? [] : [{ name: "Idempotency-Key", in: "header", schema: { type: "string", maxLength: 255 } }]),
        ],
        ...(isRead ? {} : { requestBody: { required: true, ...json({ type: "object", properties: { organization_id: org, ...route.body }, required: ["organization_id"] }) } }),
        responses: {
          "200": { description: "The answer", ...json({ $ref: "#/components/schemas/Data" }) },
          default: { description: "An error", ...json({ $ref: "#/components/schemas/Error" }) },
        },
      };
      const key = `/plugins/${id}/${route.path}`;
      paths[key] = { ...paths[key], [route.method.toLowerCase()]: operation };
    }
  }
  return paths;
}
