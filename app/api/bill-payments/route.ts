import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { recordPayment } from "@/lib/ar/record-payment";

interface BillPaymentRequestBody {
  bill_id: string;
  payment_date: string;
  amount: number;
  payment_account_id: string;
  bank_transaction_id: string | null;
  // A bill in another currency: the amount in it, the rate on the day, and
  // where the exchange gain or loss goes.
  foreign_amount?: number;
  exchange_rate?: number;
  fx_account_id?: string | null;
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as Partial<BillPaymentRequestBody>;
  const { bill_id, payment_date, bank_transaction_id } = body;
  const { amount, payment_account_id } = body;

  if (!bill_id || !payment_date) {
    return NextResponse.json({ error: "bill and payment date are required" }, { status: 400 });
  }

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await recordPayment(supabase, user.id, "bill", bill_id, {
    payment_date,
    amount,
    account_id: payment_account_id,
    bank_transaction_id,
    foreign_amount: body.foreign_amount,
    exchange_rate: body.exchange_rate,
    fx_account_id: body.fx_account_id,
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.httpStatus });
  return NextResponse.json({ success: true, id: result.id, status: result.status });
}
