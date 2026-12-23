import { describe, expect, it } from "vitest";
import { evaluateRules, percentShares, planChangesSomething, type RuleTransaction } from "@/lib/rules/engine";
import { validateRule, type Rule, type RuleGroup, type RuleTrigger } from "@/lib/rules/types";

const FOOD = "00000000-0000-4000-8000-000000000001";
const FUN = "00000000-0000-4000-8000-000000000002";
const CHECKING = "00000000-0000-4000-8000-000000000003";
const SAVINGS = "00000000-0000-4000-8000-000000000004";
const TAG = "00000000-0000-4000-8000-000000000005";
const CLASS = "00000000-0000-4000-8000-000000000006";

const noRegex = () => false;

function tx(overrides: Partial<RuleTransaction> = {}): RuleTransaction {
  return {
    id: "bt-1",
    date: "2026-03-15",
    description: "COSTCO WHOLESALE #123",
    amount: -100,
    bankAccountId: CHECKING,
    currency: "USD",
    memo: "COSTCO WHOLESALE #123",
    tagIds: [],
    ...overrides,
  };
}

let n = 0;
function rule(overrides: Partial<Rule> = {}): Rule {
  n += 1;
  return {
    id: `rule-${n}`,
    name: `Rule ${n}`,
    priority: 10,
    is_active: true,
    strict: true,
    stop_processing: false,
    triggers: [{ field: "description", operator: "contains", value: "costco", negate: false }],
    actions: [{ action_type: "set_category", payload: { account_id: FOOD } }],
    ...overrides,
  };
}

function group(rules: Rule[], overrides: Partial<RuleGroup> = {}): RuleGroup {
  n += 1;
  return { id: `group-${n}`, name: `Group ${n}`, priority: 10, is_active: true, stop_processing: false, rules, ...overrides };
}

const trig = (field: RuleTrigger["field"], operator: RuleTrigger["operator"], value: string, negate = false): RuleTrigger => ({
  field,
  operator,
  value,
  negate,
});

const matches = (t: RuleTrigger, overrides: Partial<RuleTransaction> = {}) =>
  evaluateRules([group([rule({ triggers: [t] })])], tx(overrides), noRegex).matchedRules.length === 1;

describe("rule triggers", () => {
  it("matches text case-insensitively by contains, starts_with, ends_with, exact and in", () => {
    expect(matches(trig("description", "contains", "Wholesale"))).toBe(true);
    expect(matches(trig("description", "starts_with", "costco"))).toBe(true);
    expect(matches(trig("description", "ends_with", "#123"))).toBe(true);
    expect(matches(trig("description", "exact", "costco wholesale #123"))).toBe(true);
    expect(matches(trig("description", "exact", "costco"))).toBe(false);
    expect(matches(trig("description", "in", "target, costco wholesale #123"))).toBe(true);
    expect(matches(trig("memo", "contains", "kitchen"), { memo: "Kitchen remodel" })).toBe(true);
  });

  it("asks the regex matcher for regex triggers", () => {
    const seen: [string, string][] = [];
    const plan = evaluateRules([group([rule({ triggers: [trig("description", "regex", "^cost")] })])], tx(), (p, t) => {
      seen.push([p, t]);
      return true;
    });
    expect(seen).toEqual([["^cost", "COSTCO WHOLESALE #123"]]);
    expect(plan.matchedRules).toHaveLength(1);
  });

  it("compares amounts by size, and money in or out by sign", () => {
    expect(matches(trig("amount", "eq", "100"))).toBe(true);
    expect(matches(trig("amount", "gt", "99.99"))).toBe(true);
    expect(matches(trig("amount", "lt", "100"))).toBe(false);
    expect(matches(trig("amount", "lte", "100"))).toBe(true);
    expect(matches(trig("transaction_type", "eq", "debit"))).toBe(true);
    expect(matches(trig("transaction_type", "eq", "credit"))).toBe(false);
    expect(matches(trig("transaction_type", "eq", "credit"), { amount: 5 })).toBe(true);
  });

  it("matches dates, days of the month, accounts, currencies and tags", () => {
    expect(matches(trig("date", "gte", "2026-03-01"))).toBe(true);
    expect(matches(trig("date", "lt", "2026-03-15"))).toBe(false);
    expect(matches(trig("day_of_month", "in", "1, 15"))).toBe(true);
    expect(matches(trig("day_of_month", "gt", "20"))).toBe(false);
    expect(matches(trig("bank_account_id", "in", `${SAVINGS},${CHECKING}`))).toBe(true);
    expect(matches(trig("bank_account_id", "eq", SAVINGS))).toBe(false);
    expect(matches(trig("currency", "in", "eur, usd"))).toBe(true);
    expect(matches(trig("has_tag", "eq", TAG))).toBe(false);
    expect(matches(trig("has_tag", "eq", TAG), { tagIds: [TAG] })).toBe(true);
  });

  it("negates a trigger", () => {
    expect(matches(trig("description", "contains", "target", true))).toBe(true);
    expect(matches(trig("description", "contains", "costco", true))).toBe(false);
  });

  it("needs every trigger of a strict rule and any one of a loose rule", () => {
    const triggers = [trig("description", "contains", "costco"), trig("amount", "gt", "500")];
    expect(evaluateRules([group([rule({ triggers })])], tx(), noRegex).matchedRules).toHaveLength(0);
    expect(evaluateRules([group([rule({ triggers, strict: false })])], tx(), noRegex).matchedRules).toHaveLength(1);
  });

  it("never matches a rule without triggers", () => {
    expect(evaluateRules([group([rule({ triggers: [] })])], tx(), noRegex).matchedRules).toHaveLength(0);
  });
});

describe("rule order and stopping", () => {
  it("runs groups and rules by priority; a later rule's category wins unless one stops the run", () => {
    const first = rule({ priority: 1 });
    const second = rule({ priority: 2, actions: [{ action_type: "set_category", payload: { account_id: FUN } }] });
    expect(evaluateRules([group([second, first])], tx(), noRegex).lines).toEqual([{ account_id: FUN, amount: 100, class_id: null }]);

    const stopping = { ...first, stop_processing: true };
    const plan = evaluateRules([group([second, stopping])], tx(), noRegex);
    expect(plan.lines).toEqual([{ account_id: FOOD, amount: 100, class_id: null }]);
    expect(plan.matchedRules.map((r) => r.id)).toEqual([stopping.id]);
  });

  it("skips later groups after a matching group that stops processing, and skips inactive ones", () => {
    const early = group([rule()], { priority: 1, stop_processing: true });
    const late = group([rule({ actions: [{ action_type: "add_tag", payload: { tag_id: TAG } }] })], { priority: 2 });
    expect(evaluateRules([late, early], tx(), noRegex).tagIds).toEqual([]);
    expect(evaluateRules([late, { ...early, is_active: false }], tx(), noRegex).tagIds).toEqual([TAG]);
    expect(evaluateRules([group([rule({ is_active: false })])], tx(), noRegex).matchedRules).toEqual([]);
  });

  it("lets a later rule see the tags an earlier one added", () => {
    const tagger = rule({ priority: 1, actions: [{ action_type: "add_tag", payload: { tag_id: TAG } }] });
    const tagged = rule({ priority: 2, triggers: [trig("has_tag", "eq", TAG)], actions: [{ action_type: "ignore", payload: {} }] });
    const plan = evaluateRules([group([tagged, tagger])], tx(), noRegex);
    expect(plan.ignore).toBe(true);
    expect(plan.addedTagIds).toEqual([TAG]);
  });
});

describe("rule actions", () => {
  it("sets a class on the category, memos, and tags", () => {
    const plan = evaluateRules(
      [
        group([
          rule({
            actions: [
              { action_type: "set_class", payload: { class_id: CLASS } },
              { action_type: "set_category", payload: { account_id: FOOD } },
              { action_type: "set_memo", payload: { memo: "Groceries" } },
              { action_type: "append_memo", payload: { text: "(bulk)" } },
              { action_type: "add_tag", payload: { tag_id: TAG } },
            ],
          }),
        ]),
      ],
      tx(),
      noRegex,
    );
    expect(plan.lines).toEqual([{ account_id: FOOD, amount: 100, class_id: CLASS }]);
    expect(plan.memo).toBe("Groceries (bulk)");
    expect(plan.addedTagIds).toEqual([TAG]);
    expect(planChangesSomething(plan)).toBe(true);
  });

  it("removes a tag the transaction had", () => {
    const plan = evaluateRules([group([rule({ actions: [{ action_type: "remove_tag", payload: { tag_id: TAG } }] })])], tx({ tagIds: [TAG] }), noRegex);
    expect(plan.removedTagIds).toEqual([TAG]);
  });

  it("splits by percentage to the cent", () => {
    expect(percentShares(100, [{ account_id: FOOD, percent: 33.33 }, { account_id: FUN, percent: 66.67 }])).toEqual([
      { account_id: FOOD, amount: 33.33, class_id: null },
      { account_id: FUN, amount: 66.67, class_id: null },
    ]);
    const thirds = percentShares(10, [
      { account_id: FOOD, percent: 33.34 },
      { account_id: FUN, percent: 33.33 },
      { account_id: FOOD, percent: 33.33 },
    ]);
    expect(thirds.map((l) => l.amount)).toEqual([3.33, 3.33, 3.34]);
  });

  it("splits fixed shares with the rest to the category or the named account", () => {
    const fixed = (payload: Record<string, unknown>, first = true) =>
      evaluateRules(
        [
          group([
            rule({
              actions: [
                ...(first ? [{ action_type: "set_category" as const, payload: { account_id: FOOD } }] : []),
                { action_type: "split_fixed" as const, payload },
              ],
            }),
          ]),
        ],
        tx(),
        noRegex,
      );
    expect(fixed({ splits: [{ account_id: FUN, amount: 30 }] }).lines).toEqual([
      { account_id: FUN, amount: 30, class_id: null },
      { account_id: FOOD, amount: 70, class_id: null },
    ]);
    expect(fixed({ splits: [{ account_id: FUN, amount: 30 }], remainder_account_id: SAVINGS }, false).lines?.[1]).toEqual({
      account_id: SAVINGS,
      amount: 70,
      class_id: null,
    });
    const tooMuch = fixed({ splits: [{ account_id: FUN, amount: 130 }] });
    expect(tooMuch.lines).toEqual([{ account_id: FOOD, amount: 100, class_id: null }]);
    expect(tooMuch.warnings[0]).toMatch(/more than the transaction/);
    expect(fixed({ splits: [{ account_id: FUN, amount: 30 }] }, false).warnings[0]).toMatch(/no account/);
  });

  it("marks a transfer and an ignore", () => {
    const plan = evaluateRules([group([rule({ actions: [{ action_type: "convert_to_transfer", payload: { account_id: SAVINGS } }] })])], tx(), noRegex);
    expect(plan.transfer).toBe(true);
    expect(plan.lines?.[0].account_id).toBe(SAVINGS);
    expect(planChangesSomething(evaluateRules([group([rule({ triggers: [trig("amount", "gt", "1000")] })])], tx(), noRegex))).toBe(false);
  });
});

describe("validateRule", () => {
  const base = { name: "R", triggers: [trig("description", "contains", "x")], actions: [{ action_type: "ignore" as const, payload: {} }] };

  it("accepts a whole rule", () => {
    expect(validateRule(base)).toBeNull();
  });

  it("needs a name, a trigger and an action", () => {
    expect(validateRule({ ...base, name: " " })).toMatch(/name/);
    expect(validateRule({ ...base, triggers: [] })).toMatch(/condition/);
    expect(validateRule({ ...base, actions: [] })).toMatch(/action/);
  });

  it("refuses operators a field doesn't take and bad values", () => {
    expect(validateRule({ ...base, triggers: [trig("amount", "contains", "5")] })).toMatch(/doesn't apply/);
    expect(validateRule({ ...base, triggers: [trig("amount", "gt", "five")] })).toMatch(/number/);
    expect(validateRule({ ...base, triggers: [trig("date", "eq", "3/1/2026")] })).toMatch(/YYYY-MM-DD/);
    expect(validateRule({ ...base, triggers: [trig("day_of_month", "in", "1,32")] })).toMatch(/1 to 31/);
    expect(validateRule({ ...base, triggers: [trig("bank_account_id", "eq", "checking")] })).toMatch(/bank account/);
    expect(validateRule({ ...base, triggers: [trig("description", "contains", "x".repeat(501))] })).toMatch(/500/);
  });

  it("checks split shares", () => {
    const split = (payload: Record<string, unknown>, action_type: "split_percent" | "split_fixed" = "split_percent") =>
      validateRule({ ...base, actions: [{ action_type, payload }] });
    expect(split({ splits: [{ account_id: FOOD, percent: 60 }, { account_id: FUN, percent: 30 }] })).toMatch(/add up to 90/);
    expect(split({ splits: [{ account_id: FOOD, percent: 100 }] })).toMatch(/two or more/);
    expect(split({ splits: [{ account_id: FOOD, percent: 50 }, { account_id: FUN, percent: 50 }] })).toBeNull();
    expect(split({ splits: [{ account_id: FOOD, amount: 0 }] }, "split_fixed")).toMatch(/above zero/);
    expect(validateRule({ ...base, actions: [{ action_type: "set_category", payload: {} }] })).toMatch(/account/);
  });
});
