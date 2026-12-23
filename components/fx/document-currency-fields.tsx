"use client";

import { useState } from "react";
import { useBookCurrency } from "@/components/providers/book-currency-provider";

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm";

export interface DocumentCurrencyDraft {
  currency: string;
  rate: string;
}

// An invoice or bill in another currency: the code and the rate on the
// document's date (looked up from the Exchange Rates plugin, or typed).
// The amounts stay in the book's currency.
export function DocumentCurrencyFields({
  value,
  onChange,
  date,
}: {
  value: DocumentCurrencyDraft;
  onChange: (value: DocumentCurrencyDraft) => void;
  date: string;
}) {
  const book = useBookCurrency();
  const [note, setNote] = useState<string | null>(null);
  const code = value.currency.trim().toUpperCase();
  const foreign = /^[A-Z]{3}$/.test(code) && code !== book;

  async function lookUp() {
    setNote(null);
    const res = await fetch(`/api/fx/rate?from=${code}&date=${date}`);
    const body = (await res.json().catch(() => ({}))) as { rate?: number; asOf?: string; source?: string; error?: string };
    if (res.ok && body.rate) {
      onChange({ ...value, rate: String(body.rate) });
      setNote(`${body.source ?? "Rate"} for ${body.asOf}`);
    } else setNote(body.error ?? "No rate found; enter it yourself");
  }

  return (
    <details className="text-sm" open={Boolean(value.currency)}>
      <summary className="cursor-pointer text-slate-600">In another currency</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Currency
          <input
            value={value.currency}
            onChange={(e) => onChange({ ...value, currency: e.target.value.toUpperCase() })}
            maxLength={3}
            placeholder={book === "EUR" ? "USD" : "EUR"}
            className={`${input} w-20 uppercase`}
          />
        </label>
        {foreign && (
          <>
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              {book} per {code}
              <input
                type="number"
                step="any"
                min="0"
                value={value.rate}
                onChange={(e) => onChange({ ...value, rate: e.target.value })}
                required
                className={`${input} w-28`}
              />
            </label>
            <button type="button" onClick={lookUp} className="min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50">
              Look up the rate
            </button>
          </>
        )}
      </div>
      {foreign && (
        <p className="mt-1 text-xs text-slate-500">
          Enter the amounts in {book}; the document also shows them in {code} at this rate, and a payment in {code} books the
          exchange gain or loss.
        </p>
      )}
      {note && <p className="mt-1 text-xs text-slate-500" role="status">{note}</p>}
    </details>
  );
}

export function documentCurrencyBody(value: DocumentCurrencyDraft): { currency?: string; exchange_rate?: number } {
  const code = value.currency.trim().toUpperCase();
  return code ? { currency: code, exchange_rate: Number(value.rate) } : {};
}
