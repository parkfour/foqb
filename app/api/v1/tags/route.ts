import { apiRoute, badRequest, fromDatabase, listResult } from "@/lib/api/v1";

// GET /api/v1/tags?organization_id=
export const GET = apiRoute(async (ctx) => {
  const page = ctx.page();
  const { data, error, count } = await ctx.caller.supabase
    .from("tags")
    .select("id, name, color", { count: "exact" })
    .eq("organization_id", ctx.orgId())
    .order("name")
    .range(page.offset, page.offset + page.limit - 1);
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});

// POST /api/v1/tags { organization_id, name, color? }
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 50) throw badRequest("name: 1 to 50 characters");
  const color = body.color ?? null;
  if (color !== null && (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color))) throw badRequest("color is like #336699");
  const { data, error } = await ctx.caller.supabase
    .from("tags")
    .insert({ organization_id: ctx.orgId(body), name, color })
    .select("id, name, color")
    .single();
  if (error) throw fromDatabase(error);
  return { data, status: 201 };
});
