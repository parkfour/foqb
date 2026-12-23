import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { RecurringEntryForm } from "@/components/recurring/recurring-entry-form";
import { PostNowButton } from "@/components/recurring/post-now-button";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole } from "@/lib/org/current";
import { bookToday } from "@/lib/org/book-clock";
import { getBookCurrency } from "@/lib/org/book-currency";
import { formatMoney } from "@/lib/money";
import { FREQUENCY_LABELS, type Frequency } from "@/lib/recurring/schedule";
import type { RecurringEntryInput } from "@/lib/recurring/journal-entry";
import { deleteRecurringEntry, setRecurringEntryActive } from "./actions";

const DESCRIPTION = "Entries that repeat (rent, a paycheck's split, a monthly transfer), posted on schedule or left as drafts.";

interface Template {
  id: string;
  name: string;
  memo: string | null;
  frequency: Frequency;
  next_date: string;
  end_date: string | null;
  auto_post: boolean;
  is_active: boolean;
  recurring_journal_entry_lines: { account_id: string; description: string | null; debit: number; credit: number }[];
}

export default async function RecurringEntriesPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return (
      <div>
        <PageHeader title="Recurring Entries" description={DESCRIPTION} />
        <p className="text-sm text-slate-500">Create an organization first.</p>
      </div>
    );
  }
  const supabase = await createClient();
  const [{ edit }, role, today, currency, { data: templates, error }, { data: accounts }] = await Promise.all([
    searchParams,
    getCurrentUserRole(orgId),
    bookToday(orgId),
    getBookCurrency(orgId),
    supabase
      .from("recurring_journal_entries")
      .select("id, name, memo, frequency, next_date, end_date, auto_post, is_active, recurring_journal_entry_lines(account_id, description, debit, credit)")
      .eq("organization_id", orgId)
      .order("next_date"),
    supabase.from("accounts").select("id, account_number, name").eq("organization_id", orgId).eq("is_active", true).order("account_number"),
  ]);
  if (error) throw error;
  const userCanWrite = canWrite(role);
  const accountOptions = ((accounts ?? []) as { id: string; account_number: string; name: string }[]).map((a) => ({
    id: a.id,
    label: `${a.account_number} ${a.name}`,
  }));
  const list = (templates ?? []) as Template[];
  const editing = list.find((t) => t.id === edit);
  const initial: RecurringEntryInput | undefined = editing && {
    id: editing.id,
    name: editing.name,
    memo: editing.memo ?? "",
    frequency: editing.frequency,
    next_date: editing.next_date,
    end_date: editing.end_date,
    auto_post: editing.auto_post,
    lines: editing.recurring_journal_entry_lines.map((l) => ({
      account_id: l.account_id,
      description: l.description ?? "",
      debit: Number(l.debit),
      credit: Number(l.credit),
    })),
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Recurring Entries" description={DESCRIPTION} />
      {userCanWrite && <RecurringEntryForm key={initial?.id ?? "new"} accounts={accountOptions} today={today} initial={initial} />}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <caption className="sr-only">Recurring entries</caption>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-5 py-3 font-medium">Name</th>
              <th className="px-5 py-3 font-medium">How often</th>
              <th className="px-5 py-3 font-medium">Next</th>
              <th className="px-5 py-3 text-right font-medium">Amount</th>
              <th className="px-5 py-3 font-medium">When due</th>
              {userCanWrite && <th className="px-5 py-3 font-medium"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-5 py-6 text-center text-slate-500">No recurring entries yet.</td>
              </tr>
            ) : (
              list.map((t) => (
                <tr key={t.id} className={`border-b border-slate-100 last:border-0 ${t.is_active ? "" : "text-slate-400"}`}>
                  <td className="px-5 py-3">{t.name}</td>
                  <td className="px-5 py-3">{FREQUENCY_LABELS[t.frequency]}</td>
                  <td className="px-5 py-3">
                    {t.is_active ? t.next_date : "Stopped"}
                    {t.end_date ? <span className="block text-xs text-slate-500">until {t.end_date}</span> : null}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {formatMoney(t.recurring_journal_entry_lines.reduce((s, l) => s + Number(l.debit), 0), currency)}
                  </td>
                  <td className="px-5 py-3">{t.auto_post ? "Posted" : "Draft to review"}</td>
                  {userCanWrite && (
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap gap-3 text-xs">
                        {t.is_active && <PostNowButton id={t.id} name={t.name} />}
                        <Link href={`/journal/recurring?edit=${t.id}`} className="text-slate-600 underline hover:text-slate-900">
                          Edit
                        </Link>
                        <form action={setRecurringEntryActive.bind(null, t.id, !t.is_active)}>
                          <button type="submit" className="text-slate-600 underline hover:text-slate-900">
                            {t.is_active ? "Stop" : "Restart"}
                          </button>
                        </form>
                        <form action={deleteRecurringEntry.bind(null, t.id)}>
                          <button type="submit" className="text-rose-700 underline hover:text-rose-900">
                            Delete
                          </button>
                        </form>
                      </div>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
