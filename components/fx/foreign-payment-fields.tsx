"use client";

import { formatAccountLabel } from "@/lib/accounts/format";
import { toDocumentCurrency } from "@/lib/fx/document-currency";

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm read-only:bg-slate-50";

export interface ForeignPayment {
  foreignAmount: string;
  rate: string;
  fxAccountId: string;
}

export interface FxAccountOption {
  id: string;
  account_number: string;
  name: string;
}

// The extra fields for paying an invoice or bill kept in another currency:
// how much of that currency, the rate on the day (not when a bank
// transaction gives what came in or went out), and where the realized gain
// or loss goes.
export function ForeignPaymentFields({
  currency,
  documentRate,
  remaining,
  value,
  onChange,
  fxAccounts,
  hasBankTransaction,
  showAccountCodes,
}: {
  currency: string;
  documentRate: number;
  remaining: number;
  value: ForeignPayment;
  onChange: (value: ForeignPayment) => void;
  fxAccounts: FxAccountOption[];
  hasBankTransaction: boolean;
  showAccountCodes: boolean;
}) {
  const left = toDocumentCurrency(remaining, documentRate);
  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium text-slate-700">In {currency}</legend>
      <p className="text-xs text-slate-500">
        {left.toFixed(2)} {currency} left to pay, booked at {documentRate}.
      </p>
      <label className="flex flex-col gap-1 text-xs text-slate-600">
        Amount in {currency}
        <input
          type="number"
          step="0.01"
          min="0"
          value={value.foreignAmount}
          onChange={(e) => onChange({ ...value, foreignAmount: e.target.value })}
          required
          className={input}
        />
      </label>
      {!hasBankTransaction && (
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Exchange rate on the day (book currency per {currency})
          <input
            type="number"
            step="any"
            min="0"
            value={value.rate}
            onChange={(e) => onChange({ ...value, rate: e.target.value })}
            required
            className={input}
          />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs text-slate-600">
        Exchange gain or loss to
        <select value={value.fxAccountId} onChange={(e) => onChange({ ...value, fxAccountId: e.target.value })} className={input}>
          <option value="">Choose… (needed if the rate moved)</option>
          {fxAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {formatAccountLabel(a, showAccountCodes)}
            </option>
          ))}
        </select>
      </label>
    </fieldset>
  );
}

// The account most likely meant for exchange gains and losses.
export function guessFxAccount(accounts: { id: string; name: string }[]): string {
  return accounts.find((a) => /exchange|currency|\bfx\b/i.test(a.name))?.id ?? "";
}

export const emptyForeignPayment = (fxAccounts: { id: string; name: string }[]): ForeignPayment => ({
  foreignAmount: "",
  rate: "",
  fxAccountId: guessFxAccount(fxAccounts),
});

// The payment request's foreign part, for an invoice or bill in another currency.
export function foreignPaymentBody(value: ForeignPayment, hasBankTransaction: boolean) {
  return {
    foreign_amount: Number(value.foreignAmount),
    exchange_rate: hasBankTransaction ? null : Number(value.rate),
    fx_account_id: value.fxAccountId || null,
  };
}
