import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { Client } from "pg";
import { addMember, asUser, createAccount, createOrg, createUser, newId } from "./helpers";

describe("tags and the rule engine (20260101000102)", () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
  });
  beforeEach(async () => {
    await client.query("BEGIN");
  });
  afterEach(async () => {
    await client.query("ROLLBACK");
  });

  async function refused(sql: string, params: unknown[], pattern: RegExp) {
    await client.query("SAVEPOINT s");
    await expect(client.query(sql, params)).rejects.toThrow(pattern);
    await client.query("ROLLBACK TO SAVEPOINT s");
  }

  async function book() {
    const org = await createOrg(client);
    const owner = await createUser(client, `owner-${newId()}@example.com`);
    await addMember(client, org, owner, "owner");
    const cash = await createAccount(client, org, { type: "asset", name: "Checking" });
    const food = await createAccount(client, org, { type: "expense", name: "Food" });
    const fun = await createAccount(client, org, { type: "expense", name: "Fun" });
    return { org, owner, cash, food, fun };
  }

  it("carries old rules over in their old order, each stopping the run when it matches", async () => {
    const { org, cash, food, fun } = await book();
    await client.query("select import_categorization_rules($1, $2::jsonb)", [
      org,
      JSON.stringify([
        { target_account_id: fun, rule_name: "Any account", match_type: "contains", match_text: "CAFE", priority: 10, transaction_type: "any" },
        { target_account_id: food, bank_account_id: cash, rule_name: "Checking only", match_type: "regex", match_text: "^cafe",
          priority: 10, transaction_type: "debit", min_amount: 5, max_amount: 50 },
        { target_account_id: food, rule_name: "Off", match_type: "regex", match_text: "(", priority: 5, is_active: false },
      ]),
    ]);

    const { rows: rules } = await client.query(
      "select name, priority, strict, stop_processing, is_active from rules where organization_id = $1 order by priority",
      [org],
    );
    expect(rules).toEqual([
      { name: "Off", priority: 10, strict: true, stop_processing: true, is_active: false },
      { name: "Checking only", priority: 20, strict: true, stop_processing: true, is_active: true },
      { name: "Any account", priority: 30, strict: true, stop_processing: true, is_active: true },
    ]);
    const { rows: triggers } = await client.query(
      `select t.field, t.operator, t.value from rule_triggers t join rules r on r.id = t.rule_id
        where r.name = 'Checking only' and r.organization_id = $1 order by t.position`,
      [org],
    );
    expect(triggers).toEqual([
      { field: "description", operator: "regex", value: "^cafe" },
      { field: "bank_account_id", operator: "eq", value: cash },
      { field: "transaction_type", operator: "eq", value: "debit" },
      { field: "amount", operator: "gte", value: "5" },
      { field: "amount", operator: "lte", value: "50" },
    ]);
    const { rows: actions } = await client.query(
      `select a.action_type, a.payload from rule_actions a join rules r on r.id = a.rule_id
        where r.name = 'Any account' and r.organization_id = $1`,
      [org],
    );
    expect(actions).toEqual([{ action_type: "set_category", payload: { account_id: fun } }]);
  });

  it("lets owners write rules and tags, viewers only read, other books see nothing", async () => {
    const { org, owner, food } = await book();
    const viewer = await createUser(client, "rules-viewer@example.com");
    await addMember(client, org, viewer, "viewer");
    const stranger = await createUser(client, "rules-stranger@example.com");
    await addMember(client, await createOrg(client, "Theirs"), stranger, "owner");

    await asUser(client, owner);
    const group = (await client.query("insert into rule_groups (organization_id, name) values ($1, 'G') returning id", [org])).rows[0].id;
    const ruleId = (
      await client.query("select save_rule($1, $2::jsonb) as id", [
        org,
        JSON.stringify({
          group_id: group,
          name: "Groceries",
          triggers: [{ field: "description", operator: "contains", value: "MARKET" }],
          actions: [{ action_type: "set_category", payload: { account_id: food } }],
        }),
      ])
    ).rows[0].id;
    await client.query("insert into tags (organization_id, name) values ($1, 'Trip')", [org]);
    await refused("insert into tags (organization_id, name) values ($1, 'trip')", [org], /duplicate key/);
    await client.query("RESET ROLE");

    await asUser(client, viewer);
    expect((await client.query("select count(*)::int as n from rule_triggers where rule_id = $1", [ruleId])).rows[0].n).toBe(1);
    await refused("insert into tags (organization_id, name) values ($1, 'Mine')", [org], /row-level security/);
    expect((await client.query("delete from rules where id = $1 returning id", [ruleId])).rows).toEqual([]);
    await client.query("RESET ROLE");

    await asUser(client, stranger);
    expect((await client.query("select id from rules where id = $1", [ruleId])).rows).toEqual([]);
    expect((await client.query("select id from tags where organization_id = $1", [org])).rows).toEqual([]);
  });

  it("refuses another book's accounts, tags and entries in rules and entry tags", async () => {
    const { org, food } = await book();
    const other = await createOrg(client, "Other");
    const theirAccount = await createAccount(client, other, { type: "expense" });
    const theirTag = (await client.query("insert into tags (organization_id, name) values ($1, 'X') returning id", [other])).rows[0].id;
    const theirEntry = (
      await client.query("insert into journal_entries (organization_id, entry_date) values ($1, '2026-01-01') returning id", [other])
    ).rows[0].id;
    const group = (await client.query("insert into rule_groups (organization_id, name) values ($1, 'G') returning id", [org])).rows[0].id;
    const rule = (await client.query("insert into rules (organization_id, group_id, name) values ($1, $2, 'R') returning id", [org, group])).rows[0].id;

    await refused(
      "insert into rule_actions (organization_id, rule_id, action_type, payload) values ($1, $2, 'set_category', $3)",
      [org, rule, { account_id: theirAccount }],
      /this book's own/,
    );
    await refused(
      "insert into rule_actions (organization_id, rule_id, action_type, payload) values ($1, $2, 'split_percent', $3)",
      [org, rule, { splits: [{ account_id: food, percent: 50 }, { account_id: theirAccount, percent: 50 }] }],
      /this book's own/,
    );
    await refused(
      "insert into rule_triggers (organization_id, rule_id, field, operator, value) values ($1, $2, 'has_tag', 'eq', $3)",
      [org, rule, theirTag],
      /this book's own/,
    );
    await refused(
      "insert into rule_triggers (organization_id, rule_id, field, operator, value) values ($1, $2, 'amount', 'contains', '5')",
      [org, rule],
      /check constraint/,
    );
    const myTag = (await client.query("insert into tags (organization_id, name) values ($1, 'Mine') returning id", [org])).rows[0].id;
    await refused(
      "insert into journal_entry_tags (organization_id, journal_entry_id, tag_id) values ($1, $2, $3)",
      [org, theirEntry, myTag],
      /same organization/,
    );
  });

  it("refuses an invalid pattern on an active rule and answers patterns in Postgres", async () => {
    const { org } = await book();
    const group = (await client.query("insert into rule_groups (organization_id, name) values ($1, 'G') returning id", [org])).rows[0].id;
    const rule = (await client.query("insert into rules (organization_id, group_id, name) values ($1, $2, 'R') returning id", [org, group])).rows[0].id;
    await refused(
      "insert into rule_triggers (organization_id, rule_id, field, operator, value) values ($1, $2, 'description', 'regex', '(')",
      [org, rule],
      /valid regular expression/,
    );
    await client.query("update rules set is_active = false where id = $1", [rule]);
    await client.query(
      "insert into rule_triggers (organization_id, rule_id, field, operator, value) values ($1, $2, 'description', 'regex', '(')",
      [org, rule],
    );
    await refused("update rules set is_active = true where id = $1", [rule], /valid regular expression/);

    const { rows } = await client.query(
      "select pattern_index, text_index from rule_regex_matches(array['^amzn', '(', 'mkt'], array['AMZN Mktp', 'Costco']) order by 1, 2",
    );
    expect(rows).toEqual([
      { pattern_index: 1, text_index: 1 },
      { pattern_index: 3, text_index: 1 },
    ]);
  });

  it("re-books a categorized transaction as a split, keeping its tags, and refuses a locked period", async () => {
    const { org, owner, cash, food, fun } = await book();
    await asUser(client, owner);
    const bt = newId();
    await client.query(
      "insert into bank_transactions (id, organization_id, account_id, external_transaction_id, date, name, amount, status) values ($1, $2, $3, 'costco-1', '2026-03-10', 'Costco', -100, 'unreconciled')",
      [bt, org, cash],
    );
    const entry = (
      await client.query("select post_journal_entry($1, '2026-03-10', 'Costco', $2::jsonb, $3) as id", [
        org,
        JSON.stringify([
          { account_id: food, debit: 100, credit: 0 },
          { account_id: cash, debit: 0, credit: 100 },
        ]),
        bt,
      ])
    ).rows[0].id;
    const tag = (await client.query("insert into tags (organization_id, name) values ($1, 'Household') returning id", [org])).rows[0].id;
    await client.query("insert into journal_entry_tags (organization_id, journal_entry_id, tag_id) values ($1, $2, $3)", [org, entry, tag]);

    await refused("select rebook_bank_transaction($1, $2::jsonb)", [bt, JSON.stringify([{ account_id: food, amount: 90 }])], /add up/);
    const rebooked = (
      await client.query("select rebook_bank_transaction($1, $2::jsonb, 'Costco run') as id", [
        bt,
        JSON.stringify([{ account_id: food, amount: 70 }, { account_id: fun, amount: 30 }]),
      ])
    ).rows[0].id;

    const { rows: lines } = await client.query(
      "select account_id, debit::float, credit::float from journal_lines where journal_entry_id = $1 order by debit, credit",
      [rebooked],
    );
    expect(lines).toEqual([
      { account_id: cash, debit: 0, credit: 100 },
      { account_id: fun, debit: 30, credit: 0 },
      { account_id: food, debit: 70, credit: 0 },
    ]);
    expect((await client.query("select status from journal_entries where id = $1", [entry])).rows[0].status).toBe("void");
    expect((await client.query("select memo from journal_entries where id = $1", [rebooked])).rows[0].memo).toBe("Costco run");
    expect((await client.query("select tag_id from journal_entry_tags where journal_entry_id = $1", [rebooked])).rows).toEqual([
      { tag_id: tag },
    ]);

    // The tagged profit and loss counts it once, by its new lines.
    const { rows: pl } = await client.query(
      "select name, amount::float from get_income_statement_for_tag($1, '2026-01-01', '2026-12-31', $2) where amount <> 0 order by name",
      [org, tag],
    );
    expect(pl).toEqual([
      { name: "Food", amount: 70 },
      { name: "Fun", amount: 30 },
    ]);

    await client.query("RESET ROLE");
    await client.query("update organizations set period_lock_date = '2026-03-31' where id = $1", [org]);
    await asUser(client, owner);
    await refused("select rebook_bank_transaction($1, $2::jsonb)", [bt, JSON.stringify([{ account_id: food, amount: 100 }])], /locked period/);
  });

  it("saves a rule's triggers and actions together, replacing them on an edit", async () => {
    const { org, owner, food, fun } = await book();
    await asUser(client, owner);
    const group = (await client.query("insert into rule_groups (organization_id, name) values ($1, 'G') returning id", [org])).rows[0].id;
    const rule = (
      await client.query("select save_rule($1, $2::jsonb) as id", [
        org,
        JSON.stringify({
          group_id: group,
          name: "R",
          triggers: [{ field: "description", operator: "contains", value: "A" }],
          actions: [{ action_type: "set_category", payload: { account_id: food } }],
        }),
      ])
    ).rows[0].id;
    // A bad action leaves the rule as it was.
    await refused(
      "select save_rule($1, $2::jsonb)",
      [org, JSON.stringify({ id: rule, group_id: group, name: "R2", triggers: [], actions: [{ action_type: "nope" }] })],
      /check constraint/,
    );
    expect((await client.query("select name from rules where id = $1", [rule])).rows[0].name).toBe("R");
    await client.query("select save_rule($1, $2::jsonb)", [
      org,
      JSON.stringify({
        id: rule,
        group_id: group,
        name: "R2",
        strict: false,
        triggers: [
          { field: "amount", operator: "gt", value: "10" },
          { field: "day_of_month", operator: "in", value: "1,15" },
        ],
        actions: [{ action_type: "set_category", payload: { account_id: fun } }],
      }),
    ]);
    const { rows } = await client.query("select field from rule_triggers where rule_id = $1 order by position", [rule]);
    expect(rows).toEqual([{ field: "amount" }, { field: "day_of_month" }]);
  });

  it("restores tags, entry tags and rules from a backup", async () => {
    const orgId = newId();
    const cash = newId();
    const food = newId();
    const entryId = newId();
    const tagId = newId();
    const groupId = newId();
    const ruleId = newId();
    const snapshot = {
      organization: { id: orgId, name: "Restored", workspace_type: "household" },
      accounts: [
        { id: cash, account_number: "1000", name: "Cash", type: "asset", is_active: true },
        { id: food, account_number: "6000", name: "Food", type: "expense", is_active: true },
      ],
      journal_entries: [
        {
          id: entryId, entry_date: "2026-02-01", memo: "Market", status: "posted",
          journal_lines: [
            { id: newId(), account_id: food, debit: 20, credit: 0 },
            { id: newId(), account_id: cash, debit: 0, credit: 20 },
          ],
        },
      ],
      tags: [{ id: tagId, name: "Trip", color: "#336699" }],
      journal_entry_tags: [{ id: newId(), journal_entry_id: entryId, tag_id: tagId }],
      rule_groups: [{ id: groupId, name: "Mine", priority: 5, stop_processing: true }],
      rules: [
        {
          id: ruleId, group_id: groupId, name: "Market", priority: 1, strict: false,
          rule_triggers: [{ id: newId(), position: 0, field: "has_tag", operator: "eq", value: tagId, negate: true }],
          rule_actions: [{ id: newId(), position: 0, action_type: "add_tag", payload: { tag_id: tagId } }],
        },
      ],
      customers: [], vendors: [], invoices: [], bills: [], invoice_payments: [], bill_payments: [], items: [],
      inventory_items: [], fixed_assets: [], recurring_invoices: [], recurring_bills: [], bank_transactions: [],
      bank_reconciliations: [],
    };
    const user = await createUser(client, "rules-restorer@example.com");
    await asUser(client, user);
    await client.query("select restore_organization($1)", [JSON.stringify(snapshot)]);
    await client.query("RESET ROLE");

    expect((await client.query("select name, color from tags where organization_id = $1", [orgId])).rows).toEqual([
      { name: "Trip", color: "#336699" },
    ]);
    expect((await client.query("select tag_id from journal_entry_tags where journal_entry_id = $1", [entryId])).rows).toEqual([
      { tag_id: tagId },
    ]);
    expect((await client.query("select stop_processing, priority from rule_groups where id = $1", [groupId])).rows[0]).toEqual({
      stop_processing: true,
      priority: 5,
    });
    expect((await client.query("select strict from rules where id = $1", [ruleId])).rows[0]).toEqual({ strict: false });
    expect((await client.query("select negate, value from rule_triggers where rule_id = $1", [ruleId])).rows).toEqual([
      { negate: true, value: tagId },
    ]);
    expect((await client.query("select payload from rule_actions where rule_id = $1", [ruleId])).rows).toEqual([
      { payload: { tag_id: tagId } },
    ]);
  });
});
