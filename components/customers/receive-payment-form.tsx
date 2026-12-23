"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { formatAccountLabel } from "@/lib/accounts/format";
import { useBookToday } from "@/components/providers/book-clock-provider";
import { TimezoneChangeNotice } from "@/components/ui/timezone-change-notice";
import { useMoney } from "@/components/providers/book-currency-provider";
import {
  ForeignPaymentFields,
  emptyForeignPayment,
  foreignPaymentBody,
  type FxAccountOption,
} from "@/components/fx/foreign-payment-fields";

interface CustomerOption {
  id: string;
  name: string;
}

interface InvoiceOption {
  // Kept in another currency: its code and the rate it was booked at.
  currency?: string | null;
  exchangeRate?: number | null;
  id: string;
  invoiceNumber: string;
  customerId: string;
  remaining: number;
}

interface AccountOption {
  id: string;
  account_number: string;
  name: string;
}

interface BankTransactionOption {
  id: string;
  date: string;
  name: string | null;
  amount: number;
}

export function ReceivePaymentForm({
  customers,
  invoices,
  accounts,
  bankTransactions,
  showAccountCodes = true,
  fxAccounts = [],
}: {
  customers: CustomerOption[];
  invoices: InvoiceOption[];
  accounts: AccountOption[];
  bankTransactions: BankTransactionOption[];
  showAccountCodes?: boolean;
  // Revenue and expense accounts, for a foreign payment's exchange gain or loss.
  fxAccounts?: FxAccountOption[];
}) {
  const formatCurrency = useMoney();
  const router = useRouter();
  const [customerId, setCustomerId] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [bankTransactionId, setBankTransactionId] = useState("");
  const [amount, setAmount] = useState("");
  const [depositAccountId, setDepositAccountId] = useState("");
  const today = useBookToday();
  const [paymentDate, setPaymentDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [foreign, setForeign] = useState(() => emptyForeignPayment(fxAccounts));

  const customerInvoices = useMemo(
    () => invoices.filter((invoice) => invoice.customerId === customerId),
    [invoices, customerId],
  );
  const selectedInvoice = customerInvoices.find((invoice) => invoice.id === invoiceId);
  const matchedTransaction = bankTransactions.find((tx) => tx.id === bankTransactionId);

  function selectBankTransaction(id: string) {
    setBankTransactionId(id);
    const tx = bankTransactions.find((t) => t.id === id);
    setAmount(tx ? String(tx.amount) : "");
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const isForeign = Boolean(selectedInvoice?.currency);
    if (!invoiceId || (!amount && !isForeign) || (!bankTransactionId && !depositAccountId)) {
      setError("Invoice, amount, and a deposit account or matched bank transaction are required");
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await fetch("/api/invoice-payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoice_id: invoiceId,
          payment_date: paymentDate,
          amount: Number(amount),
          deposit_account_id: depositAccountId || null,
          bank_transaction_id: bankTransactionId || null,
          ...(isForeign ? foreignPaymentBody(foreign, Boolean(bankTransactionId)) : {}),
        }),
      });

      if (!response.ok) {
        const responseBody = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(responseBody.error ?? "Failed to record payment");
      }

      router.push("/customers");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-lg font-semibold text-slate-900">Receive Payment</h1>
      <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3">
        <TimezoneChangeNotice from={paymentDate} />
        <select
          value={customerId}
          onChange={(e) => {
            setCustomerId(e.target.value);
            setInvoiceId("");
          }}
          required
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        >
          <option value="">Customer…</option>
          {customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.name}
            </option>
          ))}
        </select>

        <select
          value={invoiceId}
          onChange={(e) => setInvoiceId(e.target.value)}
          required
          disabled={!customerId}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
        >
          <option value="">
            {customerId ? "Open invoice…" : "Select a customer first"}
          </option>
          {customerInvoices.map((invoice) => (
            <option key={invoice.id} value={invoice.id}>
              {invoice.invoiceNumber} — {formatCurrency(invoice.remaining)} remaining
            </option>
          ))}
        </select>

        {selectedInvoice && (
          <p className="text-sm text-slate-500">
            Remaining balance: {formatCurrency(selectedInvoice.remaining)}
          </p>
        )}

        {bankTransactions.length > 0 && (
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium text-slate-700">
              Match to a bank deposit (optional)
            </label>
            <select
              value={bankTransactionId}
              onChange={(e) => selectBankTransaction(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">None — enter manually</option>
              {bankTransactions.map((tx) => (
                <option key={tx.id} value={tx.id}>
                  {tx.date} — {tx.name ?? "Deposit"} — {formatCurrency(tx.amount)}
                </option>
              ))}
            </select>
            {matchedTransaction && (
              <p className="text-xs text-slate-500">
                Uses this transaction&apos;s own amount and bank account — avoids recording the
                same deposit twice.
              </p>
            )}
          </div>
        )}

        {selectedInvoice?.currency && selectedInvoice.exchangeRate ? (
          <ForeignPaymentFields
            currency={selectedInvoice.currency}
            documentRate={selectedInvoice.exchangeRate}
            remaining={selectedInvoice.remaining}
            value={foreign}
            onChange={setForeign}
            fxAccounts={fxAccounts}
            hasBankTransaction={Boolean(bankTransactionId)}
            showAccountCodes={showAccountCodes}
          />
        ) : (
          <input
            type="number"
            step="0.01"
            min="0"
            placeholder="Amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
            readOnly={Boolean(bankTransactionId)}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm read-only:bg-slate-50"
          />
        )}

        {!bankTransactionId && (
          <select
            value={depositAccountId}
            onChange={(e) => setDepositAccountId(e.target.value)}
            required
            className="rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="">Deposit to…</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {formatAccountLabel(account, showAccountCodes)}
              </option>
            ))}
          </select>
        )}

        <input
          type="date"
          value={paymentDate}
          onChange={(e) => setPaymentDate(e.target.value)}
          required
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        />

        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {isSubmitting ? "Saving…" : "Receive Payment"}
        </button>

        {error && <p className="text-sm text-red-600">{error}</p>}
      </form>
    </div>
  );
}
