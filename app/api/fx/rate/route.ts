import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentOrgId } from "@/lib/org/current";
import { getOrgEnabledPluginIds } from "@/lib/plugins/settings";
import { rateOn } from "@/lib/fx/rates";

// GET /api/fx/rate?from=EUR&date=2026-03-02: the rate into the current
// book's currency on that day, from the cache or the book's exchange-rate
// plugin. 404 when there's none, so the person types it in.
export async function GET(req: NextRequest) {
  const from = (req.nextUrl.searchParams.get("from") ?? "").toUpperCase();
  const date = req.nextUrl.searchParams.get("date") ?? "";
  if (!/^[A-Z]{3}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "A currency code and a date are needed" }, { status: 400 });
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const orgId = await getCurrentOrgId();
  if (!orgId) return NextResponse.json({ error: "Choose a book first" }, { status: 400 });

  const [{ data: org }, pluginIds] = await Promise.all([
    supabase.from("organizations").select("currency").eq("id", orgId).maybeSingle(),
    getOrgEnabledPluginIds(supabase, orgId),
  ]);
  if (!org) return NextResponse.json({ error: "Not one of your books" }, { status: 403 });
  const quote = await rateOn(supabase, createAdminClient(), from, (org as { currency: string }).currency, date, pluginIds);
  if (!quote) return NextResponse.json({ error: `No ${from} rate for ${date}; enter it yourself` }, { status: 404 });
  return NextResponse.json(quote);
}
