import type { MonthForecast } from "@/lib/bills/expected";
import { FREQUENCY_LABELS } from "@/lib/recurring/schedule";
import { deleteExpectedBill } from "@/app/(dashboard)/subscriptions/actions";

const STATUS = {
  paid: { label: "Paid", className: "text-emerald-700" },
  due: { label: "Expected", className: "text-slate-600" },
  late: { label: "Not seen yet", className: "text-amber-700" },
} as const;

// This month's expected bills, paid or still to come, and where the bank
// accounts should end the month.
export function BillsThisMonth({
  forecast,
  format,
  canWrite,
}: {
  forecast: MonthForecast;
  format: (n: number) => string;
  canWrite: boolean;
}) {
  return (
    <section aria-labelledby="bills-this-month" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="bills-this-month" className="text-sm font-semibold text-slate-900">
        Bills this month
      </h2>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-slate-500">Paid</dt>
          <dd className="font-semibold text-slate-900">{format(forecast.paidTotal)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Still to pay</dt>
          <dd className="font-semibold text-slate-900">{format(forecast.unpaidTotal)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">In bank accounts now</dt>
          <dd className="font-semibold text-slate-900">{format(forecast.cashNow)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Projected at month end</dt>
          <dd className={`font-semibold ${forecast.projected < 0 ? "text-rose-600" : "text-slate-900"}`}>{format(forecast.projected)}</dd>
        </div>
      </dl>
      {forecast.bills.length === 0 ? (
        <p className="mt-3 text-xs text-slate-500">
          No expected bills. On Recurring Charges, choose &ldquo;Expect this bill&rdquo; for charges that come every month.
        </p>
      ) : (
        <table className="mt-4 w-full text-sm">
          <caption className="sr-only">Expected bills this month</caption>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 font-medium">Bill</th>
              <th className="py-2 font-medium">Due</th>
              <th className="py-2 text-right font-medium">Amount</th>
              <th className="py-2 font-medium">Status</th>
              {canWrite && <th className="py-2"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {forecast.bills.map((d) => (
              <tr key={`${d.bill.id}-${d.due}`} className="border-b border-slate-100 last:border-0">
                <td className="py-2 text-slate-900">
                  {d.bill.name}
                  <span className="block text-xs text-slate-500">{FREQUENCY_LABELS[d.bill.frequency]}</span>
                </td>
                <td className="py-2 text-slate-600">{d.due}</td>
                <td className="py-2 text-right text-slate-900">{format(d.amount)}</td>
                <td className={`py-2 ${STATUS[d.status].className}`}>
                  {STATUS[d.status].label}
                  {d.paid && <span className="block text-xs text-slate-500">{d.paid.date}</span>}
                </td>
                {canWrite && (
                  <td className="py-2 text-right">
                    <form action={deleteExpectedBill.bind(null, d.bill.id)}>
                      <button type="submit" aria-label={`Stop expecting ${d.bill.name}`} className="text-xs text-slate-500 underline hover:text-slate-900">
                        Stop expecting
                      </button>
                    </form>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
