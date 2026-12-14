"use client";

import Link, { useLinkStatus } from "next/link";
import { DASHBOARD_PERIODS, type DashboardPeriod } from "@/lib/time/book-time";

// Shows on the chosen period's link while its page loads.
function PendingIndicator() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <span className="ml-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-current" aria-hidden="true" />;
}

// A 2x2 grid on a phone, one row from sm up.
export function PeriodNav({ period }: { period: DashboardPeriod }) {
  return (
    <nav
      aria-labelledby="period-label"
      className="grid w-full grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm sm:inline-flex sm:w-auto"
    >
      {(Object.keys(DASHBOARD_PERIODS) as DashboardPeriod[]).map((p) => (
        <Link
          key={p}
          href={p === "month" ? "/" : `/?period=${p}`}
          aria-current={p === period ? "page" : undefined}
          className={`inline-flex min-h-11 items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium sm:min-h-9 ${
            p === period ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          }`}
        >
          {DASHBOARD_PERIODS[p]}
          <PendingIndicator />
        </Link>
      ))}
    </nav>
  );
}
