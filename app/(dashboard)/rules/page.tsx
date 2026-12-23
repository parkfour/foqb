import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { ReadOnlyNotice } from "@/components/ui/read-only-notice";
import { RuleEditor, type Option } from "@/components/rules/rule-editor";
import { ApplyRulesPanel, NewRuleGroupForm } from "@/components/rules/apply-rules-panel";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole, getUseAccountCodes } from "@/lib/org/current";
import { getBookCurrency } from "@/lib/org/book-currency";
import { formatAccountLabel } from "@/lib/accounts/format";
import { loadRuleGroups } from "@/lib/rules/apply";
import { describeAction, describeTrigger, type NameMaps } from "@/lib/rules/describe";
import { deleteRule, deleteRuleGroup, toggleRuleActive, toggleRuleGroup } from "./actions";

const DESCRIPTION = "Conditions and actions that categorize, split, tag and ignore bank transactions as they come in.";

interface AccountRow {
  id: string;
  account_number: string;
  name: string;
  type: string;
}

const linkButton = "min-h-9 text-sm text-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 rounded";

function Flag({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${on ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
      {label}
    </span>
  );
}

export default async function RulesPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return (
      <div>
        <PageHeader title="Rules" description={DESCRIPTION} />
        <p className="text-sm text-slate-500">Create an organization first.</p>
      </div>
    );
  }

  const supabase = await createClient();
  const [{ edit }, groups, { data: accountsData }, { data: classesData }, { data: tagsData }, role, showAccountCodes, currency] =
    await Promise.all([
      searchParams,
      loadRuleGroups(supabase, orgId),
      supabase.from("accounts").select("id, account_number, name, type").eq("organization_id", orgId).eq("is_active", true).order("account_number"),
      supabase.from("classes").select("id, name").eq("organization_id", orgId).eq("is_active", true).order("name"),
      supabase.from("tags").select("id, name").eq("organization_id", orgId).order("name"),
      getCurrentUserRole(orgId),
      getUseAccountCodes(orgId),
      getBookCurrency(orgId),
    ]);

  const accounts = (accountsData ?? []) as AccountRow[];
  const accountOptions: Option[] = accounts.map((a) => ({ id: a.id, label: formatAccountLabel(a, showAccountCodes) }));
  const bankAccounts = accountOptions.filter((_, i) => accounts[i].type === "asset" || accounts[i].type === "liability");
  const classes: Option[] = ((classesData ?? []) as { id: string; name: string }[]).map((c) => ({ id: c.id, label: c.name }));
  const tags: Option[] = ((tagsData ?? []) as { id: string; name: string }[]).map((t) => ({ id: t.id, label: t.name }));
  const names: NameMaps = {
    accounts: Object.fromEntries(accountOptions.map((o) => [o.id, o.label])),
    classes: Object.fromEntries(classes.map((o) => [o.id, o.label])),
    tags: Object.fromEntries(tags.map((o) => [o.id, o.label])),
  };
  const sortedGroups = [...groups].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  const groupOptions: Option[] = sortedGroups.map((g) => ({ id: g.id, label: g.name }));
  const allRules = sortedGroups.flatMap((g) => [...g.rules].sort((a, b) => a.priority - b.priority).map((r) => ({ ...r, group_id: g.id })));
  const editing = allRules.find((r) => r.id === edit);
  const userCanWrite = canWrite(role);
  const editorProps = { groups: groupOptions, accounts: accountOptions, bankAccounts, classes, tags, names, currency };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Rules" description={DESCRIPTION} />
      <p className="text-sm text-slate-600">
        Groups run in priority order (lowest first), and so do the rules in each. Every matching rule&apos;s actions apply, a
        later one&apos;s category winning, unless a rule or its group says to stop. Tags are managed on{" "}
        <Link href="/tags" className="underline hover:text-slate-900">Tags</Link>.
      </p>

      {!userCanWrite ? (
        <ReadOnlyNotice />
      ) : groupOptions.length === 0 ? (
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">Start with a group</h2>
          <NewRuleGroupForm />
        </section>
      ) : (
        <RuleEditor
          key={editing?.id ?? "new"}
          {...editorProps}
          initial={
            editing && {
              id: editing.id,
              group_id: editing.group_id,
              name: editing.name,
              priority: editing.priority,
              is_active: editing.is_active,
              strict: editing.strict,
              stop_processing: editing.stop_processing,
              triggers: editing.triggers,
              actions: editing.actions,
            }
          }
        />
      )}

      {sortedGroups.map((group) => (
        <section key={group.id} aria-label={`Rule group ${group.name}`} className="rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`text-sm font-semibold ${group.is_active ? "text-slate-900" : "text-slate-400"}`}>{group.name}</h2>
              <span className="text-xs text-slate-500">priority {group.priority}</span>
              <Flag on={group.is_active} label={group.is_active ? "active" : "inactive"} />
              {group.stop_processing && <Flag on label="stops later groups" />}
            </div>
            {userCanWrite && (
              <div className="flex flex-wrap items-center gap-3">
                {(["is_active", "stop_processing"] as const).map((field) => (
                  <form key={field} action={toggleRuleGroup}>
                    <input type="hidden" name="id" value={group.id} />
                    <input type="hidden" name="field" value={field} />
                    <input type="hidden" name="value" value={String(group[field])} />
                    <button type="submit" className={linkButton}>
                      {field === "is_active" ? (group.is_active ? "Turn off" : "Turn on") : group.stop_processing ? "Don't stop later groups" : "Stop later groups"}
                    </button>
                  </form>
                ))}
                <form action={deleteRuleGroup}>
                  <input type="hidden" name="id" value={group.id} />
                  <button type="submit" className={`${linkButton} hover:text-red-600`} aria-label={`Delete group ${group.name} and its rules`}>
                    Delete
                  </button>
                </form>
              </div>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Rules in {group.name}</caption>
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-5 py-3 font-medium">Priority</th>
                  <th scope="col" className="px-5 py-3 font-medium">Rule</th>
                  <th scope="col" className="px-5 py-3 font-medium">When</th>
                  <th scope="col" className="px-5 py-3 font-medium">Then</th>
                  <th scope="col" className="px-5 py-3 font-medium">Status</th>
                  <th scope="col" className="px-5 py-3 font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {group.rules.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-6 text-center text-slate-500">No rules in this group yet.</td>
                  </tr>
                ) : (
                  [...group.rules]
                    .sort((a, b) => a.priority - b.priority)
                    .map((rule) => (
                      <tr key={rule.id} className="border-b border-slate-100 align-top last:border-0">
                        <td className="px-5 py-3 text-slate-600">{rule.priority}</td>
                        <td className="px-5 py-3 text-slate-900">
                          {rule.name}
                          {rule.stop_processing && <span className="block text-xs text-slate-500">stops the group</span>}
                        </td>
                        <td className="px-5 py-3 text-slate-600">
                          {rule.triggers.map((t, i) => (
                            <span key={i} className="block">
                              {i > 0 && <span className="text-xs uppercase text-slate-400">{rule.strict ? "and " : "or "}</span>}
                              {describeTrigger(t, names)}
                            </span>
                          ))}
                        </td>
                        <td className="px-5 py-3 text-slate-600">
                          {rule.actions.map((a, i) => (
                            <span key={i} className="block">{describeAction(a, names)}</span>
                          ))}
                        </td>
                        <td className="px-5 py-3">
                          <Flag on={rule.is_active} label={rule.is_active ? "active" : "inactive"} />
                        </td>
                        <td className="px-5 py-3 text-right">
                          {userCanWrite && (
                            <div className="flex items-center justify-end gap-3">
                              <Link href={`/rules?edit=${rule.id}`} className={linkButton}>
                                Edit
                              </Link>
                              <form action={toggleRuleActive}>
                                <input type="hidden" name="id" value={rule.id} />
                                <input type="hidden" name="isActive" value={String(rule.is_active)} />
                                <button type="submit" className={linkButton}>{rule.is_active ? "Disable" : "Enable"}</button>
                              </form>
                              <form action={deleteRule}>
                                <input type="hidden" name="id" value={rule.id} />
                                <button type="submit" className={`${linkButton} hover:text-red-600`} aria-label={`Delete rule ${rule.name}`}>
                                  Delete
                                </button>
                              </form>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {userCanWrite && groupOptions.length > 0 && (
        <>
          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="mb-3 text-sm font-semibold text-slate-900">Add a group</h2>
            <NewRuleGroupForm />
          </section>
          <ApplyRulesPanel
            rules={allRules.map((r) => ({ id: r.id, label: r.name }))}
            bankAccounts={bankAccounts}
            names={names}
            currency={currency}
          />
        </>
      )}
    </div>
  );
}
