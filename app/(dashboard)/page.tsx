import Link from "next/link";
import { getAuthUser } from "@/lib/auth/current-user";
import { createClient } from "@/lib/supabase/server";
import { fetchIncomeStatement, fetchBalanceSheet } from "@/lib/reports";
import { canWrite, getCurrentOrgId, getCurrentUserRole, getWorkspaceType } from "@/lib/org/current";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { CreateOrRestoreOrg } from "@/components/onboarding/create-or-restore-org";
import { YoyComparison, type MonthComparison } from "@/components/dashboard/yoy-comparison";
import { EmptyBook } from "@/components/dashboard/empty-book";
import { PeriodNav } from "@/components/dashboard/period-nav";
import { PersonalWealthDashboard } from "@/components/dashboard/personal-wealth-dashboard";
import { formatMoney } from "@/lib/money";
import { SavingsGoalsCard } from "@/components/piggy-banks/savings-goals-card";
import { fetchPiggyBanks } from "@/lib/piggy-banks";
import { calculateHouseholdNetWorth, fetchNetWorthHistory, withTodaysPoint } from "@/lib/net-worth/engine";
import { calculateUserBusinessEquity } from "@/lib/org/equity-rollup";
import { exchangeRate } from "@/lib/plugins/server-loader";
import { ungatedPluginIds } from "@/lib/plugins/acknowledgements";
import { getOrgEnabledPluginIds } from "@/lib/plugins/settings";
import { bookToday, getBookClock } from "@/lib/org/book-clock";
import { DASHBOARD_PERIODS, formatTimestamp, periodRange, type DashboardPeriod } from "@/lib/time/book-time";
import { TimezoneChangeNotice } from "@/components/ui/timezone-change-notice";
import { registerHref } from "@/lib/reports/entry-links";
import { formatAccountingMoney } from "@/lib/money";
import { getBookCurrency } from "@/lib/org/book-currency";

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

// Plain calendar dates: day 0 of the next month is this month's last day.
function monthRange(year: number, monthIndex: number): { start: string; end: string } {
  const start = new Date(Date.UTC(year, monthIndex, 1));
  const end = new Date(Date.UTC(year, monthIndex + 1, 0));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

// 24 parallel RPC calls (12 months x 2 years) against the already-tested
// get_income_statement RPC — no dedicated monthly-rollup function exists
// yet. Fine at 0.1/small-org scale; upgrade path is a rollup RPC if this
// becomes a bottleneck.
async function fetchYoyComparison(orgId: string, today: string): Promise<{
  data: MonthComparison[];
  thisYear: number;
  lastYear: number;
}> {
  const thisYear = Number(today.slice(0, 4));
  const lastYear = thisYear - 1;

  const monthlyTotals = async (year: number) =>
    Promise.all(
      MONTH_LABELS.map(async (_, monthIndex) => {
        const { start, end } = monthRange(year, monthIndex);
        const rows = await fetchIncomeStatement(orgId, start, end);
        const income = rows.filter((r) => r.type === "revenue").reduce((s, r) => s + r.amount, 0);
        const expense = rows.filter((r) => r.type === "expense").reduce((s, r) => s + r.amount, 0);
        return { income, expense };
      }),
    );

  const [thisYearTotals, lastYearTotals] = await Promise.all([
    monthlyTotals(thisYear),
    monthlyTotals(lastYear),
  ]);

  const data: MonthComparison[] = MONTH_LABELS.map((month, i) => ({
    month,
    thisYearIncome: thisYearTotals[i].income,
    thisYearExpense: thisYearTotals[i].expense,
    lastYearIncome: lastYearTotals[i].income,
    lastYearExpense: lastYearTotals[i].expense,
  }));

  return { data, thisYear, lastYear };
}

// "Dec 13" (or "Dec 13, 2025" when from another year): book dates are plain
// calendar dates, so format them in UTC.
function shortDay(date: string, includeYear = false): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(includeYear ? { year: "numeric" } : {}),
  });
}

interface RecentTransaction {
  id: string;
  date: string;
  name: string | null;
  amount: number;
  status: "unreconciled" | "matched" | "ignored";
  account_id: string | null;
}

const STATUS_BADGE: Record<RecentTransaction["status"], { label: string; className: string }> = {
  matched: { label: "Matched", className: "bg-emerald-100 text-emerald-800" },
  unreconciled: { label: "Needs review", className: "bg-amber-100 text-amber-800" },
  ignored: { label: "Ignored", className: "bg-slate-100 text-slate-700" },
};

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const orgId = await getCurrentOrgId();
  const currency = await getBookCurrency(orgId);
  const formatCurrency = (value: number) => formatAccountingMoney(value, currency);

  if (!orgId) {
    return <CreateOrRestoreOrg />;
  }

  const [workspaceType, role] = await Promise.all([getWorkspaceType(orgId), getCurrentUserRole(orgId)]);
  const pluginSections = (
    <PluginSlot
      name="dashboard.sections"
      context={{ organizationId: orgId, workspaceType, canWrite: canWrite(role) }}
      className="flex flex-col gap-6"
    />
  );

  if (workspaceType === "household") {
    const supabase = await createClient();
    const [user, today, pluginIds] = await Promise.all([
      getAuthUser(),
      bookToday(orgId),
      getOrgEnabledPluginIds(supabase, orgId).catch(() => ungatedPluginIds()),
    ]);
    // Rates from the plugins this household runs (Settings → Plugins).
    const rateFor = (from: string, to: string) => exchangeRate(from, to, pluginIds);
    const [netWorthData, history, businessEquityRollup, goals] = await Promise.all([
      calculateHouseholdNetWorth(orgId, today, supabase),
      fetchNetWorthHistory(orgId, today, supabase),
      user?.id ? calculateUserBusinessEquity(user.id, supabase, currency, rateFor) : Promise.resolve({ businesses: [], totalBusinessEquity: 0 }),
      fetchPiggyBanks(supabase, orgId),
    ]);

    return (
      <>
      <TimezoneChangeNotice from={today} />
      <PersonalWealthDashboard
        data={netWorthData}
        history={withTodaysPoint(history, netWorthData)}
        businessEquity={{
          total: businessEquityRollup.totalBusinessEquity,
          businesses: businessEquityRollup.businesses.map((b) => ({
            id: b.organizationId,
            name: b.organizationName,
            equity: b.counted,
            currency: b.currency,
            ownEquity: b.bookEquity,
            suspended: b.suspended,
            ...(b.afterClose ? { afterClose: b.afterClose } : {}),
            ...(b.quote ? { quote: b.quote } : {}),
          })),
        }}
      />
      <div className="mt-6">
        <SavingsGoalsCard goals={goals} format={(n) => formatMoney(n, currency)} />
      </div>
      <div className="mt-6">{pluginSections}</div>
      </>
    );
  }

  const requested = (await searchParams).period;
  const period: DashboardPeriod = requested && Object.hasOwn(DASHBOARD_PERIODS, requested) ? (requested as DashboardPeriod) : "month";
  const today = await bookToday(orgId);
  const { start, end } = periodRange(today, period);

  const [incomeStatement, balanceSheet, yoyComparison] = await Promise.all([
    fetchIncomeStatement(orgId, start, end),
    fetchBalanceSheet(orgId, today),
    fetchYoyComparison(orgId, today),
  ]);

  const revenue = incomeStatement
    .filter((row) => row.type === "revenue")
    .reduce((sum, row) => sum + row.amount, 0);
  const expenses = incomeStatement
    .filter((row) => row.type === "expense")
    .reduce((sum, row) => sum + row.amount, 0);
  const netIncome = revenue - expenses;

  const totalAssets = balanceSheet
    .filter((row) => row.type === "asset")
    .reduce((sum, row) => sum + row.balance, 0);

  const supabase = await createClient();

  const [unreconciledResult, recentResult, firstEntryResult, lastSyncResult, lastRecResult, bookClock] = await Promise.all([
    supabase
      .from("bank_transactions")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("status", "unreconciled"),
    supabase
      .from("bank_transactions")
      .select("id, date, name, amount, status, account_id")
      .eq("organization_id", orgId)
      .order("date", { ascending: false })
      .limit(5),
    supabase.from("journal_entries").select("id").eq("organization_id", orgId).limit(1),
    supabase
      .from("enrollments")
      .select("last_synced_at")
      .eq("organization_id", orgId)
      .not("last_synced_at", "is", null)
      .order("last_synced_at", { ascending: false })
      .limit(1),
    supabase
      .from("bank_reconciliations")
      .select("statement_date")
      .eq("organization_id", orgId)
      .eq("status", "completed")
      .order("statement_date", { ascending: false })
      .limit(1),
    getBookClock(orgId),
  ]);
  // Like the report RPCs above: a failed query goes to the error page
  // instead of passing for an empty book (0 to review, no transactions).
  if (unreconciledResult.error) throw unreconciledResult.error;
  if (recentResult.error) throw recentResult.error;
  if (firstEntryResult.error) throw firstEntryResult.error;
  const lastSyncedAt = (lastSyncResult.data?.[0] as { last_synced_at?: string | null } | undefined)?.last_synced_at ?? null;
  const lastReconciledDate =
    (lastRecResult.data?.[0] as { statement_date?: string | null } | undefined)?.statement_date ?? null;
  const freshnessParts = [
    lastSyncedAt ? `Bank feed synced ${formatTimestamp(lastSyncedAt, bookClock.timeZone)}` : null,
    lastReconciledDate ? `Reconciled through ${shortDay(lastReconciledDate)}` : null,
  ].filter((part): part is string => Boolean(part));
  const unreconciledCount = unreconciledResult.count;

  const transactions = (recentResult.data as RecentTransaction[] | null) ?? [];

  // Nothing in the feed and nothing booked: next steps, not a page of zeros.
  if (transactions.length === 0 && (firstEntryResult.data ?? []).length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <EmptyBook canWrite={canWrite(role)} />
        {pluginSections}
      </div>
    );
  }

  const isLoss = netIncome < 0;
  const formattedNetIncome = formatCurrency(netIncome);

  // Each card opens what it adds up.
  const incomeStatementHref = `/reports?report=income-statement&start=${start}&end=${end}`;
  const pendingCount = unreconciledCount ?? 0;
  const periodDates = `${shortDay(start)} – ${shortDay(end)}`;
  const cards = [
    {
      label: "Total Assets",
      period: `As of ${shortDay(today)}`,
      value: formatCurrency(totalAssets),
      href: `/reports?report=balance-sheet&asOf=${today}`,
    },
    { label: "Net Income", period: periodDates, value: formattedNetIncome, isNegative: isLoss, href: incomeStatementHref },
    { label: "Total Expenses", period: periodDates, value: formatCurrency(expenses), href: `${incomeStatementHref}#expenses` },
    {
      label: "Needs Review",
      period: "Bank transactions",
      value: String(pendingCount),
      href: "/transactions?status=unreconciled",
      needsAttention: pendingCount > 0,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Dashboard</h1>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <span id="period-label" className="text-xs font-medium text-slate-600">
          Period for Net Income and Total Expenses
        </span>
        <PeriodNav period={period} />
      </div>
      <TimezoneChangeNotice from={start} to={end} />
      {freshnessParts.length > 0 && (
        <p className="text-xs text-slate-500">{freshnessParts.join(" · ")}</p>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => (
          <Link
            key={card.label}
            href={card.href}
            className={`rounded-lg border p-5 shadow-sm transition-colors ${
              card.needsAttention
                ? "border-amber-300 bg-amber-50/50 hover:border-amber-400 hover:bg-amber-50"
                : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
            }`}
          >
            <p className="text-sm font-medium text-slate-600">{card.label}</p>
            <p className="mt-0.5 text-xs text-slate-500">{card.period}</p>
            <p className={`mt-2 text-2xl font-semibold tabular-nums ${card.isNegative ? "text-red-700" : "text-slate-900"}`}>
              {card.value}
            </p>
            {card.needsAttention && <p className="mt-2 text-xs font-medium text-amber-800">Review now →</p>}
          </Link>
        ))}
      </div>

      <YoyComparison
        data={yoyComparison.data}
        thisYear={yoyComparison.thisYear}
        lastYear={yoyComparison.lastYear}
      />

      <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Recent Transactions</h2>
          <Link href="/transactions" className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline">
            View all
          </Link>
        </div>
        <div className="divide-y divide-slate-100 sm:hidden">
          {transactions.length === 0 ? (
            <p className="px-5 py-6 text-center text-sm text-slate-500">No transactions yet.</p>
          ) : (
            transactions.map((tx) => (
              <div key={tx.id} className="flex flex-col gap-1.5 px-5 py-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <span className="font-medium text-slate-900">
                    {tx.account_id ? (
                      <Link href={registerHref(tx.account_id, tx.id)} className="underline decoration-slate-300 underline-offset-2 hover:decoration-slate-900">
                        {tx.name ?? "—"}
                      </Link>
                    ) : (
                      (tx.name ?? "—")
                    )}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums text-slate-900">
                    {formatCurrency(tx.amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
                  <span>{shortDay(tx.date, tx.date.slice(0, 4) !== today.slice(0, 4))}</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE[tx.status].className}`}
                  >
                    {STATUS_BADGE[tx.status].label}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-5 py-3 font-medium">Date</th>
                <th className="px-5 py-3 font-medium">Description</th>
                <th className="px-5 py-3 text-right font-medium">Amount</th>
                <th className="px-5 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-6 text-center text-slate-500">
                    No transactions yet.
                  </td>
                </tr>
              ) : (
                transactions.map((tx) => (
                  <tr key={tx.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-5 py-3 text-slate-600">
                      {shortDay(tx.date, tx.date.slice(0, 4) !== today.slice(0, 4))}
                    </td>
                    <td className="px-5 py-3 text-slate-900">
                      {tx.account_id ? (
                        <Link
                          href={registerHref(tx.account_id, tx.id)}
                          className="underline decoration-slate-300 underline-offset-2 hover:decoration-slate-900"
                        >
                          {tx.name ?? "—"}
                        </Link>
                      ) : (
                        (tx.name ?? "—")
                      )}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-slate-900">{formatCurrency(tx.amount)}</td>
                    <td className="px-5 py-3">
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-medium ${STATUS_BADGE[tx.status].className}`}
                      >
                        {STATUS_BADGE[tx.status].label}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {pluginSections}
    </div>
  );
}
