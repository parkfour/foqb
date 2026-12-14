"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { useBookCurrency } from "@/components/providers/book-currency-provider";
import { formatAccountingMoney } from "@/lib/money";

function noopSubscribe() {
  return () => {};
}

// Always false during SSR and the first client render (hydration), true on
// every render after — the sanctioned way to gate client-only content
// without the setState-in-an-effect cascading-render pattern.
function useHasMounted(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

export interface MonthComparison {
  month: string;
  thisYearIncome: number;
  thisYearExpense: number;
  lastYearIncome: number;
  lastYearExpense: number;
}

function niceAxisMax(rawMax: number): number {
  const roughStep = rawMax / 4;
  if (roughStep <= 1) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;
  const niceNormalized = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return niceNormalized * magnitude * 4;
}

function formatAxisLabel(value: number, currency: string): string {
  const compact = Math.abs(value) >= 1000;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    maximumFractionDigits: compact ? 1 : 0,
  }).format(value);
}

const SERIES = [
  { key: "thisYearIncome", label: "This Year Income", color: "#047857", patternId: null, year: "this" },
  { key: "thisYearExpense", label: "This Year Expense", color: "#0f172a", patternId: null, year: "this" },
  { key: "lastYearIncome", label: "Last Year Income", color: "#059669", patternId: "yoy-hatch-income", year: "last" },
  { key: "lastYearExpense", label: "Last Year Expense", color: "#475569", patternId: "yoy-hatch-expense", year: "last" },
] as const;

function BarChart({
  data,
  showLastYear,
  thisYear,
  lastYear,
}: {
  data: MonthComparison[];
  showLastYear: boolean;
  thisYear: number;
  lastYear: number;
}) {
  const activeSeries = showLastYear ? SERIES : SERIES.filter((s) => s.year === "this");
  const currency = useBookCurrency();
  const formatCurrency = (value: number) => formatAccountingMoney(value, currency);
  // React's SSR hoists any <title> element it finds anywhere in the tree as
  // document-head metadata, including this one nested deep inside an SVG
  // <rect> for a native hover tooltip — not the document title it looks
  // like from the tag name alone. That strips its text server-side (a real,
  // verified bug: every one of these renders empty in the SSR HTML), which
  // then mismatches the client's real content and forces React to re-render
  // the whole subtree. Rendering it only after mount makes the server and
  // the first client pass agree (neither renders it), and adds the tooltip
  // moments later as an ordinary post-hydration update instead.
  const mounted = useHasMounted();

  // Drawn at the width it's shown, so its 11px labels stay 11px on a phone
  // instead of shrinking with the drawing. 800 until measured (server render).
  const [width, setWidth] = useState(800);
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const height = 280;
  const paddingLeft = 72;
  const paddingBottom = 24;
  const chartWidth = width - paddingLeft - 8;
  const chartHeight = height - paddingBottom - 8;

  const rawMax = Math.max(0, ...data.flatMap((row) => activeSeries.map((s) => row[s.key])));
  if (rawMax === 0) {
    return (
      <p className="py-10 text-center text-sm text-slate-500">
        No income or expense activity recorded for these years yet.
      </p>
    );
  }

  // Round up to 4 equal 1/2/5 intervals so axis ticks are clean round numbers.
  const maxValue = niceAxisMax(rawMax);
  const monthBandWidth = chartWidth / data.length;
  const barWidth = (monthBandWidth * 0.7) / activeSeries.length;
  const groupGap = monthBandWidth * 0.15;
  // Too narrow for "Jan": "J".
  const monthLabel = (month: string) => (monthBandWidth < 28 ? month[0] : month);

  function yFor(value: number): number {
    return chartHeight - (value / maxValue) * chartHeight;
  }

  const totals = data.reduce(
    (acc, row) => ({
      thisYearIncome: acc.thisYearIncome + row.thisYearIncome,
      thisYearExpense: acc.thisYearExpense + row.thisYearExpense,
      lastYearIncome: acc.lastYearIncome + row.lastYearIncome,
      lastYearExpense: acc.lastYearExpense + row.lastYearExpense,
    }),
    { thisYearIncome: 0, thisYearExpense: 0, lastYearIncome: 0, lastYearExpense: 0 },
  );
  const chartSummary = `Year-over-year income and expense chart. ${thisYear}: ${formatCurrency(totals.thisYearIncome)} income, ${formatCurrency(totals.thisYearExpense)} expense.${showLastYear ? ` ${lastYear}: ${formatCurrency(totals.lastYearIncome)} income, ${formatCurrency(totals.lastYearExpense)} expense.` : ""} Switch to Table view for monthly details.`;

  return (
    <div ref={measure} className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={chartSummary} className="w-full">
        <defs>
          <pattern id="yoy-hatch-income" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="#d1fae5" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="#059669" strokeWidth="2.5" />
          </pattern>
          <pattern id="yoy-hatch-expense" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="#e2e8f0" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="#475569" strokeWidth="2.5" />
          </pattern>
        </defs>
        <g transform={`translate(${paddingLeft}, 8)`}>
          {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
            <g key={fraction}>
              <line
                x1={0}
                x2={chartWidth}
                y1={chartHeight * (1 - fraction)}
                y2={chartHeight * (1 - fraction)}
                stroke="#e2e8f0"
                strokeWidth={1}
              />
              <text x={-8} y={chartHeight * (1 - fraction)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill="#64748b">
                {formatAxisLabel(maxValue * fraction, currency)}
              </text>
            </g>
          ))}

          {data.map((row, monthIndex) => {
            const groupX = monthIndex * monthBandWidth + groupGap / 2;
            return (
              <g key={row.month}>
                {activeSeries.map((series, seriesIndex) => {
                  const value = row[series.key];
                  const barHeight = chartHeight - yFor(value);
                  return (
                    <rect
                      key={series.key}
                      x={groupX + seriesIndex * barWidth}
                      y={yFor(value)}
                      width={Math.max(barWidth - 1, 0)}
                      height={Math.max(barHeight, 0)}
                      fill={series.patternId ? `url(#${series.patternId})` : series.color}
                      stroke={series.patternId ? series.color : undefined}
                      strokeWidth={series.patternId ? 1 : undefined}
                    >
                      {mounted && (
                        <title>
                          {row.month} {series.label}: {formatCurrency(value)}
                        </title>
                      )}
                    </rect>
                  );
                })}
                <text
                  x={monthIndex * monthBandWidth + monthBandWidth / 2}
                  y={chartHeight + 16}
                  textAnchor="middle"
                  fontSize={11}
                  fill="#64748b"
                >
                  {monthLabel(row.month)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      <div className="flex flex-wrap gap-4">
        {activeSeries.map((series) => (
          <div key={series.key} className="flex items-center gap-1.5 text-xs text-slate-600">
            <span
              className="h-2.5 w-2.5 rounded-sm"
              style={
                series.patternId
                  ? {
                      backgroundImage: `repeating-linear-gradient(45deg, ${series.color} 0 2px, transparent 2px 4px)`,
                      border: `1px solid ${series.color}`,
                    }
                  : { backgroundColor: series.color }
              }
            />
            {series.label}
          </div>
        ))}
      </div>
    </div>
  );
}

type Totals = Pick<MonthComparison, "thisYearIncome" | "thisYearExpense" | "lastYearIncome" | "lastYearExpense">;

const NUM = "px-3 py-2 text-right tabular-nums";

function TableCells({ row, showLastYear, format }: { row: Totals; showLastYear: boolean; format: (n: number) => string }) {
  return (
    <>
      <td className={NUM}>{format(row.thisYearIncome)}</td>
      <td className={NUM}>{format(row.thisYearExpense)}</td>
      <td className={NUM}>{format(row.thisYearIncome - row.thisYearExpense)}</td>
      {showLastYear && (
        <>
          <td className={NUM}>{format(row.lastYearIncome)}</td>
          <td className={NUM}>{format(row.lastYearExpense)}</td>
          <td className={NUM}>{format(row.lastYearIncome - row.lastYearExpense)}</td>
        </>
      )}
    </>
  );
}

// Months with nothing in either year are left out; a totals row closes it.
function ComparisonTable({ data, showLastYear }: { data: MonthComparison[]; showLastYear: boolean }) {
  const currency = useBookCurrency();
  const formatCurrency = (value: number) => formatAccountingMoney(value, currency);
  const rows = data.filter(
    (row) => row.thisYearIncome !== 0 || row.thisYearExpense !== 0 || row.lastYearIncome !== 0 || row.lastYearExpense !== 0,
  );
  if (rows.length === 0) {
    return <p className="py-10 text-center text-sm text-slate-500">No income or expense activity recorded for these years yet.</p>;
  }
  const totals = rows.reduce<Totals>(
    (acc, row) => ({
      thisYearIncome: acc.thisYearIncome + row.thisYearIncome,
      thisYearExpense: acc.thisYearExpense + row.thisYearExpense,
      lastYearIncome: acc.lastYearIncome + row.lastYearIncome,
      lastYearExpense: acc.lastYearExpense + row.lastYearExpense,
    }),
    { thisYearIncome: 0, thisYearExpense: 0, lastYearIncome: 0, lastYearExpense: 0 },
  );
  const headings = ["This Year Income", "This Year Expense", "This Year Net"].concat(
    showLastYear ? ["Last Year Income", "Last Year Expense", "Last Year Net"] : [],
  );

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <th className="sticky left-0 bg-white px-3 py-2 text-left font-medium">Month</th>
            {headings.map((h) => (
              <th key={h} className="px-3 py-2 text-right font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-slate-600">
          {rows.map((row) => (
            <tr key={row.month} className="border-b border-slate-100 last:border-0">
              <td className="sticky left-0 bg-white px-3 py-2 font-medium text-slate-900">{row.month}</td>
              <TableCells row={row} showLastYear={showLastYear} format={formatCurrency} />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
            <td className="sticky left-0 bg-slate-50 px-3 py-2">Total</td>
            <TableCells row={totals} showLastYear={showLastYear} format={formatCurrency} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function YoyComparison({
  data,
  thisYear,
  lastYear,
}: {
  data: MonthComparison[];
  thisYear: number;
  lastYear: number;
}) {
  const [view, setView] = useState<"graph" | "table">("graph");
  const showLastYear = data.some((row) => row.lastYearIncome !== 0 || row.lastYearExpense !== 0);

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">
          {showLastYear ? `${thisYear} vs ${lastYear}: Income & Expenses` : `${thisYear}: Income & Expenses`}
        </h2>
        <div className="inline-flex rounded-md border border-slate-300 bg-slate-50 p-0.5" role="group" aria-label="Chart view">
          <button
            type="button"
            onClick={() => setView("graph")}
            aria-pressed={view === "graph"}
            className={`min-h-11 rounded px-3 py-1 text-xs font-medium transition-colors sm:min-h-8 sm:px-2.5 ${
              view === "graph" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Graph
          </button>
          <button
            type="button"
            onClick={() => setView("table")}
            aria-pressed={view === "table"}
            className={`min-h-11 rounded px-3 py-1 text-xs font-medium transition-colors sm:min-h-8 sm:px-2.5 ${
              view === "table" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Table
          </button>
        </div>
      </div>
      <div className="mt-4">
        {view === "graph" ? (
          <BarChart data={data} showLastYear={showLastYear} thisYear={thisYear} lastYear={lastYear} />
        ) : (
          <ComparisonTable data={data} showLastYear={showLastYear} />
        )}
      </div>
    </div>
  );
}
