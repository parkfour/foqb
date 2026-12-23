import { PageHeader } from "@/components/ui/page-header";
import { NewPiggyBankForm, PiggyBankEventForm } from "@/components/piggy-banks/piggy-bank-forms";
import { GoalProgress } from "@/components/piggy-banks/savings-goals-card";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole } from "@/lib/org/current";
import { bookToday } from "@/lib/org/book-clock";
import { getBookCurrency } from "@/lib/org/book-currency";
import { formatMoney } from "@/lib/money";
import { fetchBalanceSheet } from "@/lib/reports";
import { fetchPiggyBanks, setAsideByAccount } from "@/lib/piggy-banks";
import { deletePiggyBank, setPiggyBankActive } from "./actions";

const DESCRIPTION = "Money set aside in your accounts for something: an earmark, not a transfer.";

export default async function PiggyBanksPage() {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return (
      <div>
        <PageHeader title="Savings Goals" description={DESCRIPTION} />
        <p className="text-sm text-slate-500">Create an organization first.</p>
      </div>
    );
  }
  const supabase = await createClient();
  const today = await bookToday(orgId);
  const [goals, role, currency, { data: accounts }, sheet] = await Promise.all([
    fetchPiggyBanks(supabase, orgId),
    getCurrentUserRole(orgId),
    getBookCurrency(orgId),
    supabase
      .from("accounts")
      .select("id, account_number, name")
      .eq("organization_id", orgId)
      .eq("type", "asset")
      .eq("is_active", true)
      .order("account_number"),
    fetchBalanceSheet(orgId, today),
  ]);
  const userCanWrite = canWrite(role);
  const format = (n: number) => formatMoney(n, currency);
  const accountList = (accounts ?? []) as { id: string; account_number: string; name: string }[];
  const label = new Map(accountList.map((a) => [a.id, `${a.account_number} ${a.name}`]));
  const balance = new Map(sheet.filter((r) => r.account_id).map((r) => [r.account_id as string, Number(r.balance)]));
  const setAside = setAsideByAccount(goals);
  const accountIds = [...new Set(goals.map((g) => g.account_id))];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Savings Goals" description={DESCRIPTION} />
      {userCanWrite && <NewPiggyBankForm accounts={accountList.map((a) => ({ id: a.id, label: `${a.account_number} ${a.name}` }))} />}
      {goals.length === 0 && <p className="text-sm text-slate-500">No savings goals yet.</p>}
      {accountIds.map((accountId) => {
        const left = (balance.get(accountId) ?? 0) - (setAside.get(accountId) ?? 0);
        return (
          <section key={accountId} className="rounded-lg border border-slate-200 bg-white shadow-sm" aria-label={label.get(accountId) ?? "Account"}>
            <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 px-5 py-3">
              <h2 className="text-sm font-semibold text-slate-900">{label.get(accountId) ?? "Account"}</h2>
              <p className="text-xs text-slate-500">
                Balance {format(balance.get(accountId) ?? 0)} · set aside {format(setAside.get(accountId) ?? 0)} ·{" "}
                <span className={left < 0 ? "font-medium text-rose-600" : ""}>free {format(left)}</span>
              </p>
            </header>
            <ul className="divide-y divide-slate-100">
              {goals
                .filter((g) => g.account_id === accountId)
                .map((g) => (
                  <li key={g.id} className={`flex flex-col gap-3 px-5 py-4 ${g.is_active ? "" : "opacity-60"}`}>
                    <GoalProgress goal={g} format={format} />
                    {userCanWrite && g.is_active && <PiggyBankEventForm goalId={g.id} goalName={g.name} today={today} />}
                    {g.events.length > 0 && (
                      <details className="text-xs text-slate-600">
                        <summary className="cursor-pointer">History ({g.events.length})</summary>
                        <ul className="mt-2 flex flex-col gap-1">
                          {g.events.map((e) => (
                            <li key={e.id}>
                              {e.event_date}: {e.amount > 0 ? "set aside" : "took out"} {format(Math.abs(e.amount))}
                              {e.notes ? ` · ${e.notes}` : ""}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {userCanWrite && (
                      <div className="flex gap-3 text-xs">
                        <form action={setPiggyBankActive.bind(null, g.id, !g.is_active)}>
                          <button type="submit" className="text-slate-600 underline hover:text-slate-900">
                            {g.is_active ? "Close goal" : "Reopen goal"}
                          </button>
                        </form>
                        <form action={deletePiggyBank.bind(null, g.id)}>
                          <button type="submit" className="text-rose-700 underline hover:text-rose-900">
                            Delete
                          </button>
                        </form>
                      </div>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
