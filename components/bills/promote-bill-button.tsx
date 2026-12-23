"use client";

import { useState, useTransition } from "react";
import { promoteToExpectedBill } from "@/app/(dashboard)/subscriptions/actions";
import type { RecurringCharge } from "@/lib/subscriptions/detect";

export function PromoteBillButton({ charge }: { charge: Pick<RecurringCharge, "merchant" | "cadence" | "typical" | "next"> }) {
  const [state, setState] = useState<{ done: boolean; error: string | null }>({ done: false, error: null });
  const [pending, startTransition] = useTransition();
  if (state.done) return <span className="text-xs text-emerald-700">Expected</span>;
  return (
    <span className="inline-flex flex-col items-start">
      <button
        type="button"
        disabled={pending}
        aria-label={`Expect ${charge.merchant} as a bill`}
        onClick={() =>
          startTransition(async () => {
            const { error } = await promoteToExpectedBill(charge);
            setState({ done: !error, error });
          })
        }
        className="text-xs text-slate-600 underline hover:text-slate-900 disabled:opacity-50"
      >
        Expect this bill
      </button>
      {state.error && <span role="alert" className="text-xs text-red-600">{state.error}</span>}
    </span>
  );
}
