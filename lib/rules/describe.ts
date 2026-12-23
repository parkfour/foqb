// Rules in words, for the Rules page and its previews.

import { listValues, type ActionType, type RuleAction, type RuleTrigger, type TriggerField, type TriggerOperator } from "./types";

export interface NameMaps {
  accounts: Record<string, string>;
  classes: Record<string, string>;
  tags: Record<string, string>;
}

export const FIELD_LABELS: Record<TriggerField, string> = {
  description: "Description",
  memo: "Memo",
  amount: "Amount",
  transaction_type: "Money in or out",
  bank_account_id: "Bank account",
  date: "Date",
  day_of_month: "Day of the month",
  currency: "Currency",
  has_tag: "Has tag",
};

export const OPERATOR_LABELS: Record<TriggerOperator, string> = {
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  exact: "is exactly",
  regex: "matches the pattern",
  in: "is one of",
  eq: "is",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
};

export const ACTION_LABELS: Record<ActionType, string> = {
  set_category: "Categorize as",
  set_class: "Set class",
  set_memo: "Set memo",
  append_memo: "Add to memo",
  add_tag: "Add tag",
  remove_tag: "Remove tag",
  split_percent: "Split by percentage",
  split_fixed: "Split fixed amounts",
  ignore: "Ignore",
  convert_to_transfer: "Transfer to",
};

const missing = "(missing)";

function triggerValue(t: RuleTrigger, names: NameMaps): string {
  switch (t.field) {
    case "bank_account_id":
      return listValues(t.value).map((id) => names.accounts[id] ?? missing).join(", ");
    case "has_tag":
      return names.tags[t.value] ?? missing;
    case "transaction_type":
      return t.value === "debit" ? "money out" : "money in";
    default:
      return t.operator === "regex" || ["description", "memo"].includes(t.field) ? `“${t.value}”` : t.value;
  }
}

export function describeTrigger(t: RuleTrigger, names: NameMaps): string {
  if (t.field === "has_tag") return `${t.negate ? "Doesn't have" : "Has"} tag ${triggerValue(t, names)}`;
  if (t.field === "transaction_type") return `${t.negate ? "Not " : ""}${triggerValue(t, names)}`;
  return `${FIELD_LABELS[t.field]} ${t.negate ? "doesn't satisfy: " : ""}${OPERATOR_LABELS[t.operator]} ${triggerValue(t, names)}`;
}

export function describeAction(a: RuleAction, names: NameMaps): string {
  const p = a.payload ?? {};
  const account = (id?: string) => (id ? (names.accounts[id] ?? missing) : missing);
  switch (a.action_type) {
    case "set_category":
    case "convert_to_transfer":
      return `${ACTION_LABELS[a.action_type]} ${account(p.account_id)}`;
    case "set_class":
      return `Set class ${p.class_id ? (names.classes[p.class_id] ?? missing) : missing}`;
    case "add_tag":
    case "remove_tag":
      return `${ACTION_LABELS[a.action_type]} ${p.tag_id ? (names.tags[p.tag_id] ?? missing) : missing}`;
    case "set_memo":
      return `Set memo to “${p.memo ?? ""}”`;
    case "append_memo":
      return `Add “${p.text ?? ""}” to the memo`;
    case "ignore":
      return "Ignore it";
    case "split_percent":
      return `Split ${(p.splits ?? []).map((s) => `${s.percent}% ${account(s.account_id)}`).join(", ")}`;
    case "split_fixed": {
      const shares = (p.splits ?? []).map((s) => `${Number(s.amount).toFixed(2)} ${account(s.account_id)}`).join(", ");
      return `Split ${shares}, the rest to ${p.remainder_account_id ? account(p.remainder_account_id) : "the category"}`;
    }
  }
}
