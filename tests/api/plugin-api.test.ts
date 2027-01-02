import { describe, expect, it, vi } from "vitest";

vi.mock("@/plugins/local-server.generated", () => ({
  localServerParts: { secret: { api: [{ method: "GET", path: "things", summary: "Private", run: async () => ({ data: 1 }) }] } },
}));

import { matchRoute, pluginPaths } from "@/lib/api/plugins";
import { GET as openApi } from "@/app/api/v1/openapi.json/route";
import { serverPluginParts } from "@/plugins/server";
import type { PluginApiRoute } from "@/lib/plugins/types";

const route = (method: PluginApiRoute["method"], path: string): PluginApiRoute => ({ method, path, summary: path, run: async () => ({ data: null }) });

describe("plugin endpoints", () => {
  it("finds the route by method and path, with what's in the path", () => {
    const routes = [route("GET", "notes"), route("GET", "notes/{id}"), route("POST", "notes/{id}/book")];
    expect(matchRoute(routes, "GET", ["notes"])?.route.path).toBe("notes");
    expect(matchRoute(routes, "GET", ["notes", "7"])).toMatchObject({ route: { path: "notes/{id}" }, params: { id: "7" } });
    expect(matchRoute(routes, "POST", ["notes", "7", "book"])?.params).toEqual({ id: "7" });
    for (const [method, path] of [["POST", ["notes"]], ["GET", ["notes", "7", "book"]], ["GET", ["other"]], ["GET", []]] as const) {
      expect(matchRoute(routes, method, [...path])).toBeNull();
    }
  });

  it("is described in the OpenAPI document, except a private plugin's", async () => {
    const { paths } = await openApi().json();
    expect(paths["/accounts"]).toBeDefined();
    expect(Object.keys(paths["/plugins/stripe-payments/invoices/{id}/payment-link"])).toEqual(["get", "post"]);
    expect(serverPluginParts.secret.api).toHaveLength(1);
    expect(JSON.stringify(paths)).not.toContain("secret/things");

    vi.stubEnv("FOQB_PLUGINS", "eu-vat");
    expect(Object.keys((await openApi().json()).paths).filter((p) => p.startsWith("/plugins/"))).toEqual(["/plugins/eu-vat/summary"]);
    vi.unstubAllEnvs();
  });

  it("gives each route a method and path of its own, with no stray slash", () => {
    for (const [id, { api = [] }] of Object.entries(serverPluginParts)) {
      const keys = api.map((r) => `${r.method} ${r.path.replace(/\{\w+\}/g, "{}")}`);
      expect(new Set(keys).size, id).toBe(keys.length);
      for (const r of api) expect(r.path).toMatch(/^[\w{}-]+(\/[\w{}-]+)*$/);
    }
    expect(pluginPaths({ a: {} })).toEqual({});
  });
});
