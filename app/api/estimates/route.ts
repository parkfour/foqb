import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createEstimate, type EstimateInput } from "@/lib/ar/estimate-documents";

export async function POST(req: NextRequest) {
  const body = (await req.json()) as Partial<EstimateInput>;
  const { organization_id, customer_id, estimate_number, estimate_date, expiry_date, lines } = body;

  if (!organization_id || !customer_id || !estimate_number || !estimate_date || !Array.isArray(lines) || lines.length === 0) {
    return NextResponse.json(
      { error: "customer, estimate number, estimate date, and at least one line are required" },
      { status: 400 },
    );
  }
  if (lines.some((l) => !l.account_id || !(Number(l.quantity) * Number(l.unit_price) > 0))) {
    return NextResponse.json({ error: "Every line needs an account and a positive amount" }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Row-level security allows only the book's writers to insert.
  const result = await createEstimate(supabase, {
    organization_id,
    customer_id,
    estimate_number,
    estimate_date,
    expiry_date: expiry_date || null,
    tax_rate: Number(body.tax_rate) || 0,
    tax_rate_ids: Array.isArray(body.tax_rate_ids) ? body.tax_rate_ids : [],
    lines,
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ success: true, id: result.id });
}
