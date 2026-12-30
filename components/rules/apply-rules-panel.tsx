"use client";

import { useActionState, useState, useTransition } from "react";
import { applyRulesAction, createRuleGroup, previewRulesAction } from "@/app/(dashboard)/rules/actions";
import type { ActionState } from "@/app/(dashboard)/actions";
import type { ApplyResult, PastFilter, PastRowResult } from "@/lib/rules/apply";
import type { NameMaps } from "@/lib/rules/describe";
import { RulePreview } from "./rule-preview";
import type { Option } from "./rule-editor";

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";
const button =
  "min-h-10 rounded-md border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50";

// Runs the book's rules (or one) over transactions already in the feed:
// first a preview, then the same filter applied.
export function ApplyRulesPanel({
  rules,
  bankAccounts,
  names,
  currency,
}: {
  rules: Option[];
  bankAccounts: Option[];
  names: NameMaps;
  currency: string;
}) {
  const [ruleId, setRuleId] = useState("");
  const [filter, setFilter] = useState<PastFilter>({ start: "", end: "", bankAccountId: "", includeCategorized: false });
  const [preview, setPreview] = useState<PastRowResult[] | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const clean = (): PastFilter => ({
    start: filter.start || null,
    end: filter.end || null,
    bankAccountId: filter.bankAccountId || null,
    includeCategorized: filter.includeCategorized,
  });
  const change = (patch: Partial<PastFilter>) => {
    setFilter({ ...filter, ...patch });
    setPreview(null);
    setResult(null);
  };

  const runPreview = () =>
    startTransition(async () => {
      const r = await previewRulesAction({ ruleId: ruleId || undefined }, clean());
      setError(r.error);
      setPreview(r.rows ?? null);
      setResult(null);
    });
  const runApply = () =>
    startTransition(async () => {
      const r = await applyRulesAction({ ruleId: ruleId || undefined }, clean());
      setError(r.error);
      setResult(r.result ?? null);
      setPreview(null);
    });
  const willChange = preview?.filter((r) => !r.skipped).length ?? 0;

  return (
    <section aria-labelledby="apply-rules-heading" className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="apply-rules-heading" className="text-sm font-semibold text-slate-900">Apply to past transactions</h2>
      <p className="mb-3 mt-1 text-sm text-slate-600">
        Runs the rules over transactions already in the feed. Rows in a locked period, matched to a payment or part of a
        transfer are left as they are.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Which rules" value={ruleId} onChange={(e) => { setRuleId(e.target.value); setPreview(null); setResult(null); }} className={`${input} max-w-full sm:max-w-xs`}>
          <option value="">All active rules</option>
          {rules.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          From
          <input type="date" aria-label="From" value={filter.start ?? ""} onChange={(e) => change({ start: e.target.value })} className={input} />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          To
          <input type="date" aria-label="To" value={filter.end ?? ""} onChange={(e) => change({ end: e.target.value })} className={input} />
        </label>
        <select aria-label="Bank account" value={filter.bankAccountId ?? ""} onChange={(e) => change({ bankAccountId: e.target.value })} className={`${input} max-w-full sm:max-w-xs`}>
          <option value="">Every bank account</option>
          {bankAccounts.map((a) => (
            <option key={a.id} value={a.id}>{a.label}</option>
          ))}
        </select>
        <label className="flex min-h-10 items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={filter.includeCategorized} onChange={(e) => change({ includeCategorized: e.target.checked })} />
          Also re-categorize categorized ones
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" onClick={runPreview} disabled={pending} className={button}>
          {pending ? "Working…" : "Preview"}
        </button>
        {preview && willChange > 0 && (
          <button
            type="button"
            onClick={runApply}
            disabled={pending}
            className="min-h-10 rounded-md bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50"
          >
            Change {willChange} transaction{willChange === 1 ? "" : "s"}
          </button>
        )}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      </div>
      <div aria-live="polite" className="mt-3 flex flex-col gap-2">
        {preview && <RulePreview rows={preview} names={names} currency={currency} />}
        {result && (
          <div className="text-sm text-slate-700">
            <p>Changed {result.changed} transaction{result.changed === 1 ? "" : "s"}.</p>
            {result.skipped.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-amber-800">
                {result.skipped.map((s) => (
                  <li key={s.id}>
                    {s.description}: {s.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

const initialState: ActionState = { error: null };

export function NewRuleGroupForm() {
  const [state, formAction, isPending] = useActionState(createRuleGroup, initialState);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-3">
      <input name="name" required maxLength={100} placeholder="New group name" aria-label="New group name" className={input} />
      <label className="flex items-center gap-2 text-sm text-slate-700">
        Priority
        <input name="priority" type="number" step="1" defaultValue={10} aria-label="Group priority" className={`${input} w-24`} />
      </label>
      <label className="flex min-h-10 items-center gap-2 text-sm text-slate-700">
        <input name="stopProcessing" type="checkbox" />
        A match here skips later groups
      </label>
      <button type="submit" disabled={isPending} className={button}>
        Add group
      </button>
      {state.error && <p role="alert" className="text-sm text-red-600">{state.error}</p>}
    </form>
  );
}
