import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId, getCurrentUserRole, canWrite } from "@/lib/org/current";
import { getMonthlyBudgetReport, getToAssign } from "@/lib/budget/engine";
import { BudgetManager } from "@/components/budget/budget-manager";
import { bookToday } from "@/lib/org/book-clock";
import { addDays } from "@/lib/time/book-time";
import { TimezoneChangeNotice } from "@/components/ui/timezone-change-notice";
import { MoveMoneyForm } from "@/components/budget/move-money-form";
import { BillsThisMonth } from "@/components/bills/bills-this-month";
import { SavingsGoalsCard } from "@/components/piggy-banks/savings-goals-card";
import { monthForecast } from "@/lib/bills/expected";
import { fetchPiggyBanks } from "@/lib/piggy-banks";
import { getBookCurrency } from "@/lib/org/book-currency";
import { formatMoney } from "@/lib/money";

interface BudgetPageProps {
  searchParams: Promise<{ month?: string }>;
}

function nextMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split("-").map(Number);
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
}

export default async function BudgetPage({ searchParams }: BudgetPageProps) {
  const orgId = await getCurrentOrgId();

  if (!orgId) {
    redirect("/");
  }

  const supabase = await createClient();
  const role = await getCurrentUserRole(orgId);
  const userCanWrite = canWrite(role);

  const { month } = await searchParams;
  const today = await bookToday(orgId);
  const defaultMonth = today.slice(0, 7);
  const targetMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : defaultMonth;

  const [report, assign, goals, currency, forecast] = await Promise.all([
    getMonthlyBudgetReport(supabase, orgId, targetMonth),
    getToAssign(supabase, orgId, targetMonth),
    fetchPiggyBanks(supabase, orgId),
    getBookCurrency(orgId),
    // The bills and month-end projection are for the month it is now.
    targetMonth === defaultMonth ? monthForecast(supabase, orgId, today) : Promise.resolve(null),
  ]);
  const format = (n: number) => formatMoney(n, currency);

  return (
    <div className="p-6 md:p-8 max-w-6xl mx-auto">
      <TimezoneChangeNotice from={`${targetMonth}-01`} to={addDays(`${nextMonth(targetMonth)}-01`, -1)} />
      <BudgetManager report={report} canWrite={userCanWrite} toAssign={assign} />
      <div className="mt-6 flex flex-col gap-6">
        {userCanWrite && (
          <MoveMoneyForm
            yearMonth={targetMonth}
            envelopes={report.categories.map((c) => ({
              id: c.accountId,
              label: `${c.accountNumber} ${c.accountName}`,
              budgeted: c.budgetedAmount,
            }))}
          />
        )}
        {forecast && <BillsThisMonth forecast={forecast} format={format} canWrite={userCanWrite} />}
        <SavingsGoalsCard goals={goals} format={format} />
      </div>
    </div>
  );
}
