import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { Client } from "pg";
import { addMember, asUser, createAccount, createOrg, createUser, newId } from "./helpers";

describe("savings goals, recurring entries, expected bills (20260101000103)", () => {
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
    const viewer = await createUser(client, `viewer-${newId()}@example.com`);
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    const cash = await createAccount(client, org, { type: "asset", name: "Checking" });
    const rent = await createAccount(client, org, { type: "expense", name: "Rent" });
    const food = await createAccount(client, org, { type: "expense", name: "Food" });
    return { org, owner, viewer, cash, rent, food };
  }

  it("keeps a savings goal in an asset account and never below zero, without touching the books", async () => {
    const { org, owner, viewer, cash, rent } = await book();
    await asUser(client, owner);
    await refused(
      "insert into piggy_banks (organization_id, account_id, name) values ($1, $2, 'Car')",
      [org, rent],
      /asset account/,
    );
    const goal = (
      await client.query("insert into piggy_banks (organization_id, account_id, name, target_amount) values ($1, $2, 'Car', 5000) returning id", [org, cash])
    ).rows[0].id;
    await client.query("insert into piggy_bank_events (organization_id, piggy_bank_id, amount, event_date) values ($1, $2, 300, '2026-03-01')", [org, goal]);
    await client.query("insert into piggy_bank_events (organization_id, piggy_bank_id, amount, event_date) values ($1, $2, -100, '2026-03-05')", [org, goal]);
    // Deferred: checked at commit, so set constraints to see it now.
    await client.query("SAVEPOINT s");
    await client.query("insert into piggy_bank_events (organization_id, piggy_bank_id, amount, event_date) values ($1, $2, -500, '2026-03-06')", [org, goal]);
    await expect(client.query("set constraints all immediate")).rejects.toThrow(/more than the goal has saved/);
    await client.query("ROLLBACK TO SAVEPOINT s");
    expect((await client.query("select count(*)::int as n from journal_entries where organization_id = $1", [org])).rows[0].n).toBe(0);

    await client.query("RESET ROLE");
    await asUser(client, viewer);
    expect((await client.query("select sum(amount)::float as saved from piggy_bank_events where piggy_bank_id = $1", [goal])).rows[0].saved).toBe(200);
    await refused(
      "insert into piggy_bank_events (organization_id, piggy_bank_id, amount, event_date) values ($1, $2, 5, '2026-03-07')",
      [org, goal],
      /row-level security/,
    );
    await client.query("RESET ROLE");
  });

  it("posts a recurring entry once per date, as a draft when asked, and stops after its end date", async () => {
    const { org, owner, viewer, cash, rent } = await book();
    await asUser(client, owner);
    const id = (
      await client.query("select save_recurring_journal_entry($1, $2::jsonb) as id", [
        org,
        JSON.stringify({
          name: "Rent", frequency: "monthly", next_date: "2026-01-31", end_date: "2026-02-28", auto_post: true,
          lines: [
            { account_id: rent, debit: 1800, credit: 0 },
            { account_id: cash, debit: 0, credit: 1800 },
          ],
        }),
      ])
    ).rows[0].id;
    expect((await client.query("select anchor_day from recurring_journal_entries where id = $1", [id])).rows[0].anchor_day).toBe(31);

    const entry = (await client.query("select post_recurring_journal_entry($1, '2026-01-31', '2026-02-28') as e", [id])).rows[0].e;
    expect((await client.query("select status, memo, source from journal_entries where id = $1", [entry])).rows[0]).toEqual({
      status: "posted", memo: "Rent", source: "recurring",
    });
    await refused("select post_recurring_journal_entry($1, '2026-01-31', '2026-02-28')", [id], /just posted/);

    await client.query("update recurring_journal_entries set auto_post = false where id = $1", [id]);
    const draft = (await client.query("select post_recurring_journal_entry($1, '2026-02-28', '2026-03-31') as e", [id])).rows[0].e;
    expect((await client.query("select status from journal_entries where id = $1", [draft])).rows[0].status).toBe("draft");
    expect((await client.query("select is_active, next_date::text from recurring_journal_entries where id = $1", [id])).rows[0]).toEqual({
      is_active: false, next_date: "2026-03-31",
    });

    await refused(
      "select save_recurring_journal_entry($1, $2::jsonb)",
      [org, JSON.stringify({ name: "Bad", frequency: "monthly", next_date: "2026-01-01", lines: [{ account_id: rent, debit: 5 }, { account_id: cash, credit: 4 }] })],
      /must balance/,
    );
    await client.query("RESET ROLE");
    await asUser(client, viewer);
    await refused("select post_recurring_journal_entry($1, '2026-03-31', '2026-04-30')", [id], /can't post|not found/);
    await client.query("RESET ROLE");
  });

  it("moves budgeted money between envelopes, both or neither", async () => {
    const { org, owner, rent, food } = await book();
    await asUser(client, owner);
    await client.query("insert into monthly_budgets (organization_id, account_id, year_month, budgeted_amount) values ($1, $2, '2026-03', 400)", [org, food]);
    await client.query("select move_budget_amount($1, '2026-03', $2, $3, 150)", [org, food, rent]);
    await refused("select move_budget_amount($1, '2026-03', $2, $3, 300)", [org, food, rent], /doesn't have that much/);
    const { rows } = await client.query(
      "select account_id, budgeted_amount::float as b from monthly_budgets where organization_id = $1 order by b",
      [org],
    );
    expect(rows).toEqual([
      { account_id: rent, b: 150 },
      { account_id: food, b: 250 },
    ]);
    await client.query("RESET ROLE");
  });

  it("refuses another book's account on a goal, a recurring line or a bill", async () => {
    const { org, owner, cash } = await book();
    const other = await book();
    await asUser(client, owner);
    await refused("insert into piggy_banks (organization_id, account_id, name) values ($1, $2, 'X')", [org, other.cash], /organization|same|account/i);
    await refused(
      "insert into expected_bills (organization_id, name, match_text, min_amount, max_amount, frequency, anchor_date, account_id) values ($1, 'X', 'x', 1, 2, 'monthly', '2026-01-01', $2)",
      [org, other.cash],
      /organization|same|account/i,
    );
    await refused(
      "select save_recurring_journal_entry($1, $2::jsonb)",
      [org, JSON.stringify({ name: "X", frequency: "weekly", next_date: "2026-01-01", lines: [{ account_id: other.rent, debit: 5 }, { account_id: cash, credit: 5 }] })],
      /organization|same|account/i,
    );
    await client.query("RESET ROLE");
  });

  it("restores goals, recurring entries and expected bills from a backup", async () => {
    const orgId = newId();
    const cash = newId();
    const rent = newId();
    const goal = newId();
    const template = newId();
    const snapshot = {
      organization: { id: orgId, name: "Restored", workspace_type: "household" },
      accounts: [
        { id: cash, account_number: "1000", name: "Cash", type: "asset", is_active: true },
        { id: rent, account_number: "6000", name: "Rent", type: "expense", is_active: true },
      ],
      journal_entries: [],
      piggy_banks: [
        { id: goal, account_id: cash, name: "Car", target_amount: 5000, target_date: "2027-01-01",
          piggy_bank_events: [{ id: newId(), amount: 250, event_date: "2026-02-01", notes: "first" }] },
      ],
      recurring_journal_entries: [
        { id: template, name: "Rent", frequency: "semimonthly", next_date: "2026-03-15", anchor_day: 15, auto_post: false,
          recurring_journal_entry_lines: [
            { id: newId(), account_id: rent, debit: 900, credit: 0 },
            { id: newId(), account_id: cash, debit: 0, credit: 900 },
          ] },
      ],
      expected_bills: [{ id: newId(), name: "Power", match_text: "city power", min_amount: 60, max_amount: 140, frequency: "monthly", anchor_date: "2026-01-20" }],
      customers: [], vendors: [], invoices: [], bills: [], invoice_payments: [], bill_payments: [], items: [],
      inventory_items: [], fixed_assets: [], recurring_invoices: [], recurring_bills: [], bank_transactions: [],
      bank_reconciliations: [],
    };
    const user = await createUser(client, "goals-restorer@example.com");
    await asUser(client, user);
    await client.query("select restore_organization($1)", [JSON.stringify(snapshot)]);
    await client.query("RESET ROLE");

    expect((await client.query("select name, target_amount::float from piggy_banks where organization_id = $1", [orgId])).rows).toEqual([
      { name: "Car", target_amount: 5000 },
    ]);
    expect((await client.query("select amount::float, notes from piggy_bank_events where piggy_bank_id = $1", [goal])).rows).toEqual([
      { amount: 250, notes: "first" },
    ]);
    expect((await client.query("select frequency, auto_post, anchor_day from recurring_journal_entries where id = $1", [template])).rows[0]).toEqual({
      frequency: "semimonthly", auto_post: false, anchor_day: 15,
    });
    expect((await client.query("select count(*)::int as n from recurring_journal_entry_lines where recurring_journal_entry_id = $1", [template])).rows[0].n).toBe(2);
    expect((await client.query("select expected_day from expected_bills where organization_id = $1", [orgId])).rows).toEqual([{ expected_day: 20 }]);
  });
});
