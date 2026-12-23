import { formatAccountingMoney, formatMoney } from "@/lib/money";
import type { PastRowResult } from "@/lib/rules/apply";
import type { NameMaps } from "@/lib/rules/describe";

// What the rules would do to each row (Test Rule, Apply to past).
export function RulePreview({ rows, names, currency }: { rows: PastRowResult[]; names: NameMaps; currency: string }) {
  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">No transactions would change.</p>;
  }
  const account = (id: string) => names.accounts[id] ?? "(missing)";
  const lines = (ls: { account_id: string; amount: number }[]) =>
    ls.length === 0 ? "Uncategorized" : ls.map((l) => (ls.length > 1 ? `${account(l.account_id)} ${formatMoney(l.amount, currency)}` : account(l.account_id))).join(", ");

  return (
    <div className="overflow-x-auto rounded-md border border-slate-200">
      <table className="w-full text-sm">
        <caption className="sr-only">Transactions the rules would change</caption>
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
            <th scope="col" className="px-3 py-2 font-medium">Date</th>
            <th scope="col" className="px-3 py-2 font-medium">Description</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Amount</th>
            <th scope="col" className="px-3 py-2 font-medium">Now</th>
            <th scope="col" className="px-3 py-2 font-medium">Would become</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const changes: string[] = [];
            if (row.plan.ignore) changes.push("Ignored");
            if (row.plan.lines) changes.push(`${row.plan.transfer ? "Transfer: " : ""}${lines(row.plan.lines)}`);
            if (row.plan.memoChanged) changes.push(`Memo “${row.plan.memo}”`);
            for (const id of row.plan.addedTagIds) changes.push(`+ ${names.tags[id] ?? "tag"}`);
            for (const id of row.plan.removedTagIds) changes.push(`− ${names.tags[id] ?? "tag"}`);
            return (
              <tr key={row.id} className="border-b border-slate-100 align-top last:border-0">
                <td className="whitespace-nowrap px-3 py-2 text-slate-600">{row.date}</td>
                <td className="px-3 py-2 text-slate-900">{row.description}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-slate-700">
                  {formatAccountingMoney(row.amount, currency)}
                </td>
                <td className="px-3 py-2 text-slate-600">{row.status === "unreconciled" ? "Uncategorized" : lines(row.currentLines)}</td>
                <td className="px-3 py-2">
                  <span className={row.skipped ? "text-slate-400 line-through" : "text-slate-900"}>{changes.join(" · ")}</span>
                  {row.skipped && <span className="block text-xs text-amber-700">Skipped: {row.skipped}</span>}
                  {row.plan.warnings.map((w) => (
                    <span key={w} className="block text-xs text-amber-700">{w}</span>
                  ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
