"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewRulesAction, saveRuleAction, type RuleInput } from "@/app/(dashboard)/rules/actions";
import type { PastRowResult } from "@/lib/rules/apply";
import { ACTION_LABELS, FIELD_LABELS, OPERATOR_LABELS, type NameMaps } from "@/lib/rules/describe";
import {
  ACTION_TYPES,
  FIELD_OPERATORS,
  TRIGGER_FIELDS,
  listValues,
  type ActionType,
  type RuleAction,
  type RuleTrigger,
  type SplitShare,
  type TriggerField,
} from "@/lib/rules/types";
import { RulePreview } from "./rule-preview";

export interface Option {
  id: string;
  label: string;
}

export interface RuleEditorProps {
  groups: Option[];
  accounts: Option[];
  bankAccounts: Option[];
  classes: Option[];
  tags: Option[];
  names: NameMaps;
  currency: string;
  initial?: RuleInput;
}

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";
const smallButton = "min-h-9 rounded-md px-2 text-sm text-slate-500 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";

const blankTrigger = (): RuleTrigger => ({ field: "description", operator: "contains", value: "", negate: false });
const blankAction = (): RuleAction => ({ action_type: "set_category", payload: {} });

function Select({
  label,
  value,
  onChange,
  options,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={input}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TriggerValue({ trigger, onChange, props }: { trigger: RuleTrigger; onChange: (v: string) => void; props: RuleEditorProps }) {
  const label = `${FIELD_LABELS[trigger.field]} value`;
  switch (trigger.field) {
    case "bank_account_id":
      return trigger.operator === "in" ? (
        <select
          multiple
          aria-label={label}
          value={listValues(trigger.value)}
          onChange={(e) => onChange([...e.target.selectedOptions].map((o) => o.value).join(","))}
          className={`${input} min-h-20`}
        >
          {props.bankAccounts.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      ) : (
        <Select label={label} value={trigger.value} onChange={onChange} options={props.bankAccounts} placeholder="Choose…" />
      );
    case "has_tag":
      return <Select label={label} value={trigger.value} onChange={onChange} options={props.tags} placeholder="Choose a tag…" />;
    case "transaction_type":
      return (
        <Select
          label={label}
          value={trigger.value}
          onChange={onChange}
          options={[{ id: "debit", label: "money out" }, { id: "credit", label: "money in" }]}
          placeholder="Choose…"
        />
      );
    case "date":
      return <input type="date" aria-label={label} value={trigger.value} onChange={(e) => onChange(e.target.value)} className={input} />;
    case "amount":
      return <input type="number" min="0" step="0.01" inputMode="decimal" aria-label={label} value={trigger.value} onChange={(e) => onChange(e.target.value)} className={input} />;
    default:
      return (
        <input
          aria-label={label}
          value={trigger.value}
          maxLength={500}
          placeholder={trigger.operator === "in" ? "a, b, c" : ""}
          onChange={(e) => onChange(e.target.value)}
          className={input}
        />
      );
  }
}

function SplitsEditor({
  splits,
  kind,
  onChange,
  accounts,
}: {
  splits: SplitShare[];
  kind: "percent" | "amount";
  onChange: (splits: SplitShare[]) => void;
  accounts: Option[];
}) {
  const set = (i: number, patch: Partial<SplitShare>) => onChange(splits.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="flex flex-col gap-2">
      {splits.map((s, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Select label={`Share ${i + 1} account`} value={s.account_id} onChange={(v) => set(i, { account_id: v })} options={accounts} placeholder="Account…" />
          <input
            type="number"
            min="0"
            step="0.01"
            inputMode="decimal"
            aria-label={`Share ${i + 1} ${kind === "percent" ? "percentage" : "amount"}`}
            value={kind === "percent" ? (s.percent ?? "") : (s.amount ?? "")}
            onChange={(e) => set(i, { [kind]: e.target.value === "" ? undefined : Number(e.target.value) })}
            className={`${input} w-28`}
          />
          <span className="text-sm text-slate-500">{kind === "percent" ? "%" : ""}</span>
          <button type="button" className={smallButton} onClick={() => onChange(splits.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className={`${smallButton} self-start`} onClick={() => onChange([...splits, { account_id: "" }])}>
        + Add a share
      </button>
    </div>
  );
}

function ActionPayload({ action, onChange, props }: { action: RuleAction; onChange: (a: RuleAction) => void; props: RuleEditorProps }) {
  const p = action.payload;
  const set = (patch: RuleAction["payload"]) => onChange({ ...action, payload: { ...p, ...patch } });
  switch (action.action_type) {
    case "set_category":
      return <Select label="Category" value={p.account_id ?? ""} onChange={(v) => set({ account_id: v })} options={props.accounts} placeholder="Account…" />;
    case "convert_to_transfer":
      return <Select label="Transfer account" value={p.account_id ?? ""} onChange={(v) => set({ account_id: v })} options={props.bankAccounts} placeholder="Account…" />;
    case "set_class":
      return <Select label="Class" value={p.class_id ?? ""} onChange={(v) => set({ class_id: v })} options={props.classes} placeholder="Class…" />;
    case "add_tag":
    case "remove_tag":
      return <Select label="Tag" value={p.tag_id ?? ""} onChange={(v) => set({ tag_id: v })} options={props.tags} placeholder="Tag…" />;
    case "set_memo":
      return <input aria-label="Memo" value={p.memo ?? ""} maxLength={500} onChange={(e) => set({ memo: e.target.value })} className={input} />;
    case "append_memo":
      return <input aria-label="Text to add" value={p.text ?? ""} maxLength={500} onChange={(e) => set({ text: e.target.value })} className={input} />;
    case "split_percent":
      return <SplitsEditor kind="percent" splits={p.splits ?? []} onChange={(splits) => set({ splits })} accounts={props.accounts} />;
    case "split_fixed":
      return (
        <div className="flex flex-col gap-2">
          <SplitsEditor kind="amount" splits={p.splits ?? []} onChange={(splits) => set({ splits })} accounts={props.accounts} />
          <Select
            label="Account for the rest"
            value={p.remainder_account_id ?? ""}
            onChange={(v) => set({ remainder_account_id: v || undefined })}
            options={props.accounts}
            placeholder="The rest: to the category"
          />
        </div>
      );
    default:
      return null;
  }
}

export function RuleEditor(props: RuleEditorProps) {
  const router = useRouter();
  const [rule, setRule] = useState<RuleInput>(
    props.initial ?? {
      group_id: props.groups[0]?.id ?? "",
      name: "",
      priority: 10,
      is_active: true,
      strict: true,
      stop_processing: false,
      triggers: [blankTrigger()],
      actions: [blankAction()],
    },
  );
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PastRowResult[] | null>(null);
  const [pending, startTransition] = useTransition();

  const setTrigger = (i: number, t: RuleTrigger) => setRule({ ...rule, triggers: rule.triggers.map((x, j) => (j === i ? t : x)) });
  const setAction = (i: number, a: RuleAction) => setRule({ ...rule, actions: rule.actions.map((x, j) => (j === i ? a : x)) });

  const save = () =>
    startTransition(async () => {
      const result = await saveRuleAction(rule);
      setError(result.error);
      if (!result.error) {
        setPreview(null);
        router.push("/rules");
        if (!rule.id) setRule({ ...rule, name: "", triggers: [blankTrigger()], actions: [blankAction()] });
      }
    });

  const test = () =>
    startTransition(async () => {
      const result = await previewRulesAction({ draft: rule }, { includeCategorized: true });
      setError(result.error);
      setPreview(result.rows ?? null);
    });

  return (
    <section aria-labelledby="rule-editor-heading" className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="rule-editor-heading" className="mb-3 text-sm font-semibold text-slate-900">
        {rule.id ? "Edit rule" : "New rule"}
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input aria-label="Rule name" placeholder="Rule name" value={rule.name} maxLength={100} onChange={(e) => setRule({ ...rule, name: e.target.value })} className={input} />
        <Select label="Group" value={rule.group_id} onChange={(v) => setRule({ ...rule, group_id: v })} options={props.groups} />
        <label className="flex items-center gap-2 text-sm text-slate-700">
          Priority
          <input type="number" step="1" aria-label="Priority" value={rule.priority} onChange={(e) => setRule({ ...rule, priority: Number(e.target.value) || 0 })} className={`${input} w-24`} />
        </label>
        <select aria-label="Which conditions must match" value={rule.strict ? "all" : "any"} onChange={(e) => setRule({ ...rule, strict: e.target.value === "all" })} className={input}>
          <option value="all">All conditions must match</option>
          <option value="any">Any condition can match</option>
        </select>
      </div>

      <fieldset className="mt-4">
        <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">When</legend>
        <div className="flex flex-col gap-2">
          {rule.triggers.map((t, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select
                aria-label={`Condition ${i + 1} field`}
                value={t.field}
                onChange={(e) => {
                  const field = e.target.value as TriggerField;
                  setTrigger(i, { ...t, field, operator: FIELD_OPERATORS[field][0], value: "" });
                }}
                className={input}
              >
                {TRIGGER_FIELDS.map((f) => (
                  <option key={f} value={f}>{FIELD_LABELS[f]}</option>
                ))}
              </select>
              {FIELD_OPERATORS[t.field].length > 1 && (
                <select aria-label={`Condition ${i + 1} test`} value={t.operator} onChange={(e) => setTrigger(i, { ...t, operator: e.target.value as RuleTrigger["operator"] })} className={input}>
                  {FIELD_OPERATORS[t.field].map((op) => (
                    <option key={op} value={op}>{OPERATOR_LABELS[op]}</option>
                  ))}
                </select>
              )}
              <TriggerValue trigger={t} onChange={(value) => setTrigger(i, { ...t, value })} props={props} />
              <label className="flex min-h-9 items-center gap-1 text-sm text-slate-600">
                <input type="checkbox" checked={t.negate} onChange={(e) => setTrigger(i, { ...t, negate: e.target.checked })} />
                Not
              </label>
              {rule.triggers.length > 1 && (
                <button type="button" className={smallButton} onClick={() => setRule({ ...rule, triggers: rule.triggers.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              )}
            </div>
          ))}
          <button type="button" className={`${smallButton} self-start`} onClick={() => setRule({ ...rule, triggers: [...rule.triggers, blankTrigger()] })}>
            + Add a condition
          </button>
        </div>
      </fieldset>

      <fieldset className="mt-4">
        <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Then</legend>
        <div className="flex flex-col gap-3">
          {rule.actions.map((a, i) => (
            <div key={i} className="flex flex-wrap items-start gap-2">
              <select aria-label={`Action ${i + 1}`} value={a.action_type} onChange={(e) => setAction(i, { action_type: e.target.value as ActionType, payload: {} })} className={input}>
                {ACTION_TYPES.map((type) => (
                  <option key={type} value={type}>{ACTION_LABELS[type]}</option>
                ))}
              </select>
              <ActionPayload action={a} onChange={(next) => setAction(i, next)} props={props} />
              {rule.actions.length > 1 && (
                <button type="button" className={smallButton} onClick={() => setRule({ ...rule, actions: rule.actions.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              )}
            </div>
          ))}
          <button type="button" className={`${smallButton} self-start`} onClick={() => setRule({ ...rule, actions: [...rule.actions, blankAction()] })}>
            + Add an action
          </button>
        </div>
      </fieldset>

      <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={rule.stop_processing} onChange={(e) => setRule({ ...rule, stop_processing: e.target.checked })} />
        When this rule matches, skip the group&apos;s later rules
      </label>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="min-h-10 rounded-md bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50"
        >
          {pending ? "Working…" : "Save rule"}
        </button>
        <button
          type="button"
          onClick={test}
          disabled={pending}
          className="min-h-10 rounded-md border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50"
        >
          Test rule
        </button>
        {rule.id && (
          <button type="button" className={smallButton} onClick={() => router.push("/rules")}>
            Cancel
          </button>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-600">{error}</p>
        )}
      </div>

      {preview && (
        <div className="mt-4 flex flex-col gap-2" aria-live="polite">
          <p className="text-sm text-slate-600">
            Test only, nothing was changed: {preview.length} transaction{preview.length === 1 ? "" : "s"} in the feed would change.
          </p>
          <RulePreview rows={preview} names={props.names} currency={props.currency} />
        </div>
      )}
    </section>
  );
}
