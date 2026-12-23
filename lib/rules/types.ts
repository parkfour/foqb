// The rule engine's shapes (tables in 20260101000102_tags_and_rule_engine.sql)
// and the checks a rule must pass before it's saved.

export const TRIGGER_FIELDS = [
  "description",
  "memo",
  "amount",
  "transaction_type",
  "bank_account_id",
  "date",
  "day_of_month",
  "currency",
  "has_tag",
] as const;
export type TriggerField = (typeof TRIGGER_FIELDS)[number];

export const TRIGGER_OPERATORS = [
  "contains",
  "starts_with",
  "ends_with",
  "exact",
  "regex",
  "eq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
] as const;
export type TriggerOperator = (typeof TRIGGER_OPERATORS)[number];

// Which operators each field takes; the database checks the same.
export const FIELD_OPERATORS: Record<TriggerField, readonly TriggerOperator[]> = {
  description: ["contains", "starts_with", "ends_with", "exact", "regex", "in"],
  memo: ["contains", "starts_with", "ends_with", "exact", "regex", "in"],
  amount: ["eq", "gt", "gte", "lt", "lte"],
  date: ["eq", "gt", "gte", "lt", "lte"],
  day_of_month: ["eq", "gt", "gte", "lt", "lte", "in"],
  bank_account_id: ["eq", "in"],
  currency: ["eq", "in"],
  transaction_type: ["eq"],
  has_tag: ["eq"],
};

export const ACTION_TYPES = [
  "set_category",
  "set_class",
  "set_memo",
  "append_memo",
  "add_tag",
  "remove_tag",
  "split_percent",
  "split_fixed",
  "ignore",
  "convert_to_transfer",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export interface RuleTrigger {
  field: TriggerField;
  operator: TriggerOperator;
  value: string;
  negate: boolean;
}

export interface SplitShare {
  account_id: string;
  percent?: number;
  amount?: number;
  class_id?: string | null;
}

export interface RuleActionPayload {
  account_id?: string;
  class_id?: string;
  tag_id?: string;
  memo?: string;
  text?: string;
  splits?: SplitShare[];
  // split_fixed: who gets what the fixed shares leave over; the category
  // already set if not given.
  remainder_account_id?: string;
}

export interface RuleAction {
  action_type: ActionType;
  payload: RuleActionPayload;
}

export interface Rule {
  id: string;
  name: string;
  priority: number;
  is_active: boolean;
  strict: boolean;
  stop_processing: boolean;
  created_at?: string;
  triggers: RuleTrigger[];
  actions: RuleAction[];
}

export interface RuleGroup {
  id: string;
  name: string;
  priority: number;
  is_active: boolean;
  stop_processing: boolean;
  created_at?: string;
  rules: Rule[];
}

export const MAX_TRIGGER_VALUE = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function listValues(value: string): string[] {
  return value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function triggerError(t: RuleTrigger): string | null {
  if (!TRIGGER_FIELDS.includes(t.field)) return `Unknown condition "${t.field}"`;
  if (!FIELD_OPERATORS[t.field].includes(t.operator)) return `"${t.operator}" doesn't apply to ${t.field}`;
  const value = t.value.trim();
  if (!value) return "Every condition needs a value";
  if (value.length > MAX_TRIGGER_VALUE) return `A condition's value can be up to ${MAX_TRIGGER_VALUE} characters`;
  switch (t.field) {
    case "amount":
      return Number.isFinite(Number(value)) && Number(value) >= 0 ? null : "An amount condition needs a number of zero or more";
    case "date":
      return ISO_DATE.test(value) ? null : "A date condition needs a date (YYYY-MM-DD)";
    case "day_of_month": {
      const days = t.operator === "in" ? listValues(value) : [value];
      return days.every((d) => /^\d+$/.test(d) && Number(d) >= 1 && Number(d) <= 31)
        ? null
        : "A day of the month is 1 to 31";
    }
    case "transaction_type":
      return value === "debit" || value === "credit" ? null : "Money in or money out?";
    case "bank_account_id":
      return listValues(value).every((v) => UUID.test(v)) ? null : "Choose a bank account";
    case "has_tag":
      return UUID.test(value) ? null : "Choose a tag";
    case "currency":
      return listValues(value).every((v) => /^[A-Za-z]{3}$/.test(v)) ? null : "A currency is a three-letter code";
    default:
      return null;
  }
}

function actionError(a: RuleAction): string | null {
  const p = a.payload ?? {};
  switch (a.action_type) {
    case "set_category":
    case "convert_to_transfer":
      return p.account_id && UUID.test(p.account_id) ? null : "Choose the account";
    case "set_class":
      return p.class_id && UUID.test(p.class_id) ? null : "Choose the class";
    case "add_tag":
    case "remove_tag":
      return p.tag_id && UUID.test(p.tag_id) ? null : "Choose the tag";
    case "set_memo":
      return typeof p.memo === "string" && p.memo.trim() ? null : "Enter the memo";
    case "append_memo":
      return typeof p.text === "string" && p.text.trim() ? null : "Enter the text to add";
    case "ignore":
      return null;
    case "split_percent": {
      const splits = p.splits ?? [];
      if (splits.length < 2) return "A split needs two or more accounts";
      if (!splits.every((s) => s.account_id && UUID.test(s.account_id) && Number(s.percent) > 0)) {
        return "Every share needs an account and a percentage above zero";
      }
      const total = Math.round(splits.reduce((sum, s) => sum + Number(s.percent), 0) * 1000) / 1000;
      return total === 100 ? null : `The percentages add up to ${total}, not 100`;
    }
    case "split_fixed": {
      const splits = p.splits ?? [];
      if (splits.length < 1) return "A split needs at least one fixed share";
      if (!splits.every((s) => s.account_id && UUID.test(s.account_id) && Number(s.amount) > 0)) {
        return "Every share needs an account and an amount above zero";
      }
      if (p.remainder_account_id && !UUID.test(p.remainder_account_id)) return "Choose the account for the rest";
      return null;
    }
    default:
      return `Unknown action "${a.action_type}"`;
  }
}

// What's wrong with a rule before it's saved, or null.
export function validateRule(rule: Pick<Rule, "name" | "triggers" | "actions">): string | null {
  if (!rule.name.trim()) return "Give the rule a name";
  if (rule.name.trim().length > 100) return "A rule's name can be up to 100 characters";
  if (rule.triggers.length === 0) return "Add at least one condition";
  if (rule.actions.length === 0) return "Add at least one action";
  for (const t of rule.triggers) {
    const error = triggerError(t);
    if (error) return error;
  }
  for (const a of rule.actions) {
    const error = actionError(a);
    if (error) return error;
  }
  return null;
}
