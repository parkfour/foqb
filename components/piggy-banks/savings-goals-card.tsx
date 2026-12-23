import Link from "next/link";
import type { PiggyBank } from "@/lib/piggy-banks";

// A short list of active savings goals and how far along each is, for the
// Net Worth and Budget pages.
export function SavingsGoalsCard({ goals, format }: { goals: PiggyBank[]; format: (n: number) => string }) {
  const active = goals.filter((g) => g.is_active);
  if (active.length === 0) return null;
  const total = active.reduce((s, g) => s + g.saved, 0);
  return (
    <section aria-labelledby="savings-goals" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="savings-goals" className="text-sm font-semibold text-slate-900">
          <Link href="/piggy-banks" className="hover:underline">
            Savings goals
          </Link>
        </h2>
        <p className="text-xs text-slate-500">{format(total)} set aside (still in your accounts)</p>
      </div>
      <ul className="mt-3 flex flex-col gap-3">
        {active.map((g) => (
          <li key={g.id}>
            <GoalProgress goal={g} format={format} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function GoalProgress({ goal, format }: { goal: PiggyBank; format: (n: number) => string }) {
  const pct = goal.target_amount ? Math.min(100, Math.round((goal.saved / goal.target_amount) * 100)) : null;
  return (
    <div>
      <div className="flex justify-between gap-2 text-sm">
        <span className="text-slate-800">{goal.name}</span>
        <span className="text-slate-600">
          {format(goal.saved)}
          {goal.target_amount ? ` of ${format(goal.target_amount)}` : ""}
          {goal.target_date ? ` by ${goal.target_date}` : ""}
        </span>
      </div>
      {pct !== null && (
        <div
          role="progressbar"
          aria-label={`${goal.name} progress`}
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-1 h-2 rounded-full bg-slate-100"
        >
          <div className="h-2 rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}
