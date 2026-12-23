"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveRecurringEntry } from "@/app/(dashboard)/journal/recurring/actions";
import type { RecurringEntryInput, RecurringLineInput } from "@/lib/recurring/journal-entry";
import { FREQUENCIES, FREQUENCY_LABELS, type Frequency } from "@/lib/recurring/schedule";

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";
const button =
  "min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50";

const blankLine = (): RecurringLineInput => ({ account_id: "", description: "", debit: 0, credit: 0 });

export function RecurringEntryForm({
  accounts,
  today,
  initial,
}: {
  accounts: { id: string; label: string }[];
  today: string;
  initial?: RecurringEntryInput;
}) {
  const router = useRouter();
  const [entry, setEntry] = useState<RecurringEntryInput>(
    initial ?? {
      name: "",
      memo: "",
      frequency: "monthly",
      next_date: today,
      end_date: null,
      auto_post: true,
      lines: [blankLine(), blankLine()],
    },
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const set = (patch: Partial<RecurringEntryInput>) => setEntry((e) => ({ ...e, ...patch }));
  const setLine = (i: number, patch: Partial<RecurringLineInput>) =>
    setEntry((e) => ({ ...e, lines: e.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const debits = entry.lines.reduce((s, l) => s + (l.debit || 0), 0);
  const credits = entry.lines.reduce((s, l) => s + (l.credit || 0), 0);

  function save() {
    setError(null);
    startTransition(async () => {
      const result = await saveRecurringEntry(entry);
      if (result.error) setError(result.error);
      else if (initial) router.push("/journal/recurring");
      else {
        setEntry((e) => ({ ...e, name: "", memo: "", lines: [blankLine(), blankLine()] }));
        router.refresh();
      }
    });
  }

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h2 className="text-sm font-semibold text-slate-900">{initial ? "Edit recurring entry" : "New recurring entry"}</h2>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Name
          <input value={entry.name} onChange={(e) => set({ name: e.target.value })} required maxLength={100} placeholder="Rent" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          How often
          <select value={entry.frequency} onChange={(e) => set({ frequency: e.target.value as Frequency })} className={input}>
            {FREQUENCIES.map((f) => (
              <option key={f} value={f}>
                {FREQUENCY_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Next date
          <input type="date" value={entry.next_date} onChange={(e) => set({ next_date: e.target.value })} required className={input} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Ends (optional)
          <input type="date" value={entry.end_date ?? ""} onChange={(e) => set({ end_date: e.target.value || null })} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Memo (optional)
          <input value={entry.memo} onChange={(e) => set({ memo: e.target.value })} className={input} />
        </label>
        <label className="flex min-h-10 items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={entry.auto_post} onChange={(e) => set({ auto_post: e.target.checked })} />
          Post it when due (otherwise left as a draft)
        </label>
      </div>
      <table className="w-full text-sm">
        <caption className="sr-only">Lines</caption>
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
            <th className="py-1 font-medium">Account</th>
            <th className="py-1 font-medium">Description</th>
            <th className="py-1 text-right font-medium">Debit</th>
            <th className="py-1 text-right font-medium">Credit</th>
          </tr>
        </thead>
        <tbody>
          {entry.lines.map((line, i) => (
            <tr key={i}>
              <td className="py-1 pr-2">
                <select value={line.account_id} onChange={(e) => setLine(i, { account_id: e.target.value })} aria-label={`Line ${i + 1} account`} className={`${input} w-full`}>
                  <option value="">Choose…</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </td>
              <td className="py-1 pr-2">
                <input value={line.description} onChange={(e) => setLine(i, { description: e.target.value })} aria-label={`Line ${i + 1} description`} className={`${input} w-full`} />
              </td>
              <td className="py-1 pr-2">
                <input type="number" min="0" step="0.01" value={line.debit || ""} onChange={(e) => setLine(i, { debit: Number(e.target.value) || 0 })} aria-label={`Line ${i + 1} debit`} className={`${input} w-28 text-right`} />
              </td>
              <td className="py-1">
                <input type="number" min="0" step="0.01" value={line.credit || ""} onChange={(e) => setLine(i, { credit: Number(e.target.value) || 0 })} aria-label={`Line ${i + 1} credit`} className={`${input} w-28 text-right`} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="text-xs text-slate-600">
            <td className="pt-2" colSpan={2}>
              <button type="button" onClick={() => set({ lines: [...entry.lines, blankLine()] })} className="underline hover:text-slate-900">
                + Add a line
              </button>
            </td>
            <td className="pt-2 text-right">{debits.toFixed(2)}</td>
            <td className="pt-2 text-right">{credits.toFixed(2)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={button}>
          {initial ? "Save changes" : "Save recurring entry"}
        </button>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      </div>
    </form>
  );
}
