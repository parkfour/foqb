"use client";

import { useActionState } from "react";
import { addPiggyBankEvent, createPiggyBank } from "@/app/(dashboard)/piggy-banks/actions";
import type { ActionState } from "@/app/(dashboard)/actions";

const initialState: ActionState = { error: null };
const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";
const button =
  "min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50";

export function NewPiggyBankForm({ accounts }: { accounts: { id: string; label: string }[] }) {
  const [state, formAction, pending] = useActionState(createPiggyBank, initialState);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1 text-xs text-slate-600">
        Goal
        <input name="name" required maxLength={100} placeholder="Emergency fund" className={input} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-600">
        Kept in
        <select name="account_id" required className={input} defaultValue="">
          <option value="" disabled>
            Choose an account
          </option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-600">
        Target (optional)
        <input name="target_amount" inputMode="decimal" placeholder="5,000" className={`${input} w-28`} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-600">
        By (optional)
        <input name="target_date" type="date" className={input} />
      </label>
      <button type="submit" disabled={pending} className={button}>
        Add goal
      </button>
      {state.error && <p role="alert" className="w-full text-sm text-red-600">{state.error}</p>}
    </form>
  );
}

export function PiggyBankEventForm({ goalId, goalName, today }: { goalId: string; goalName: string; today: string }) {
  const [state, formAction, pending] = useActionState(addPiggyBankEvent, initialState);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="piggy_bank_id" value={goalId} />
      <select name="direction" aria-label={`Set aside for or take out of ${goalName}`} className={input} defaultValue="in">
        <option value="in">Set aside</option>
        <option value="out">Take out</option>
      </select>
      <input name="amount" required inputMode="decimal" placeholder="Amount" aria-label={`Amount for ${goalName}`} className={`${input} w-28`} />
      <input name="event_date" type="date" defaultValue={today} aria-label={`Date for ${goalName}`} className={input} />
      <button type="submit" disabled={pending} className={button}>
        Save
      </button>
      {state.error && <p role="alert" className="w-full text-sm text-red-600">{state.error}</p>}
    </form>
  );
}
