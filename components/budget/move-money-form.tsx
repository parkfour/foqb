"use client";

import { useActionState } from "react";
import { moveBudgetAmountAction } from "@/app/(dashboard)/budget/actions";

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";
const button =
  "min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50";

export function MoveMoneyForm({ yearMonth, envelopes }: { yearMonth: string; envelopes: { id: string; label: string; budgeted: number }[] }) {
  const [state, formAction, pending] = useActionState(moveBudgetAmountAction, { error: null });
  const funded = envelopes.filter((e) => e.budgeted > 0);
  if (funded.length === 0 || envelopes.length < 2) return null;
  return (
    <section aria-labelledby="move-money" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="move-money" className="text-sm font-semibold text-slate-900">
        Move money between envelopes
      </h2>
      <form action={formAction} className="mt-3 flex flex-wrap items-end gap-2">
        <input type="hidden" name="year_month" value={yearMonth} />
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          From
          <select name="from" required defaultValue="" className={input}>
            <option value="" disabled>
              Choose…
            </option>
            {funded.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          To
          <select name="to" required defaultValue="" className={input}>
            <option value="" disabled>
              Choose…
            </option>
            {envelopes.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Amount
          <input name="amount" required inputMode="decimal" className={`${input} w-28`} />
        </label>
        <button type="submit" disabled={pending} className={button}>
          Move
        </button>
        {state.error && <p role="alert" className="w-full text-sm text-red-600">{state.error}</p>}
        {state.done && !state.error && <p role="status" className="w-full text-sm text-emerald-700">Moved.</p>}
      </form>
    </section>
  );
}
