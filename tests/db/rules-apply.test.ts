import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { Client } from "pg";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";
import { applyRulesToNewRow, applyRulesToPast, loadRuleGroups, previewRules } from "@/lib/rules/apply";

// lib/rules/apply.ts through supabase-js against the real schema
// (PostgREST), signed in as the book's owner. Each test has a book of its
// own, since what's written through the API commits.
describe("rules applied to bank transactions", () => {
  let client: Client;
  const orgIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
  });

  afterAll(async () => {
    await removeBooks(client, orgIds, userIds);
    await client.end();
  });

  async function book() {
    const userId = await createUser(client, `rules-${newId()}@example.com`);
    const orgId = await createOrg(client, "Rules Book");
    await addMember(client, orgId, userId, "owner");
    orgIds.push(orgId);
    userIds.push(userId);
    const checking = await createAccount(client, orgId, { name: "Checking", type: "asset", accountNumber: "1000" });
    const food = await createAccount(client, orgId, { name: "Food", type: "expense", accountNumber: "6000" });
    const fun = await createAccount(client, orgId, { name: "Fun", type: "expense", accountNumber: "6100" });
    const tag = (await client.query("insert into tags (organization_id, name) values ($1, 'Household') returning id", [orgId])).rows[0].id as string;
    const group = (await client.query("insert into rule_groups (organization_id, name) values ($1, 'Mine') returning id", [orgId])).rows[0].id as string;
    const rule = (name: string, priority: number, triggers: object[], actions: object[]) =>
      client.query("select save_rule($1, $2::jsonb)", [
        orgId,
        JSON.stringify({ group_id: group, name, priority, stop_processing: true, triggers, actions }),
      ]);
    await rule("Costco", 10, [{ field: "description", operator: "regex", value: "^costco" }], [
      { action_type: "split_percent", payload: { splits: [{ account_id: food, percent: 70 }, { account_id: fun, percent: 30 }] } },
      { action_type: "add_tag", payload: { tag_id: tag } },
    ]);
    await rule("Netflix", 20, [{ field: "description", operator: "contains", value: "netflix" }], [{ action_type: "ignore", payload: {} }]);
    await rule("Target", 30, [{ field: "description", operator: "contains", value: "target" }], [
      { action_type: "set_category", payload: { account_id: fun } },
    ]);
    return { userId, orgId, checking, food, fun, tag, supabase: restClientAs(userId) };
  }

  async function bankRow(orgId: string, accountId: string, name: string, amount: number, date = "2026-03-10") {
    const id = newId();
    await client.query(
      "insert into bank_transactions (id, organization_id, account_id, external_transaction_id, date, name, amount, status) values ($1, $2, $3, $4, $5, $6, $7, 'unreconciled')",
      [id, orgId, accountId, `x-${id}`, date, name, amount],
    );
    return id;
  }

  const linesOf = async (bankTransactionId: string) =>
    (
      await client.query(
        `select a.name, jl.debit::float, jl.credit::float
           from bank_transactions bt join journal_lines jl on jl.journal_entry_id = bt.journal_entry_id
           join accounts a on a.id = jl.account_id
          where bt.id = $1 order by a.name`,
        [bankTransactionId],
      )
    ).rows;

  it("books a new row as a tagged split and ignores another", async () => {
    const b = await book();
    const costco = await bankRow(b.orgId, b.checking, "COSTCO #12", -100);
    const netflix = await bankRow(b.orgId, b.checking, "NETFLIX.COM", -15);
    const other = await bankRow(b.orgId, b.checking, "Corner shop", -7);

    expect(await applyRulesToNewRow(b.supabase, b.orgId, b.checking, { id: costco, date: "2026-03-10", name: "COSTCO #12", amount: -100 })).toBe(true);
    expect(await applyRulesToNewRow(b.supabase, b.orgId, b.checking, { id: netflix, date: "2026-03-10", name: "NETFLIX.COM", amount: -15 })).toBe(true);
    expect(await applyRulesToNewRow(b.supabase, b.orgId, b.checking, { id: other, date: "2026-03-10", name: "Corner shop", amount: -7 })).toBe(false);

    expect(await linesOf(costco)).toEqual([
      { name: "Checking", debit: 0, credit: 100 },
      { name: "Food", debit: 70, credit: 0 },
      { name: "Fun", debit: 30, credit: 0 },
    ]);
    const { rows: tagged } = await client.query(
      "select t.tag_id from bank_transactions bt join journal_entry_tags t on t.journal_entry_id = bt.journal_entry_id where bt.id = $1",
      [costco],
    );
    expect(tagged).toEqual([{ tag_id: b.tag }]);
    const status = async (id: string) => (await client.query("select status from bank_transactions where id = $1", [id])).rows[0].status;
    expect(await status(netflix)).toBe("ignored");
    expect(await status(other)).toBe("unreconciled");
  });

  it("previews without writing, then re-categorizes the past, leaving a locked period alone", async () => {
    const b = await book();
    const target = await bankRow(b.orgId, b.checking, "TARGET 0042", -40);
    await client.query("select post_journal_entry($1, '2026-03-10', 'TARGET 0042', $2::jsonb, $3)", [
      b.orgId,
      JSON.stringify([{ account_id: b.food, debit: 40, credit: 0 }, { account_id: b.checking, debit: 0, credit: 40 }]),
      target,
    ]);
    const oldTarget = await bankRow(b.orgId, b.checking, "TARGET 0001", -25, "2026-01-05");
    await client.query("select post_journal_entry($1, '2026-01-05', 'TARGET 0001', $2::jsonb, $3)", [
      b.orgId,
      JSON.stringify([{ account_id: b.food, debit: 25, credit: 0 }, { account_id: b.checking, debit: 0, credit: 25 }]),
      oldTarget,
    ]);
    const costco = await bankRow(b.orgId, b.checking, "COSTCO #9", -50);
    await client.query("update organizations set period_lock_date = '2026-01-31' where id = $1", [b.orgId]);

    const groups = await loadRuleGroups(b.supabase, b.orgId);
    const preview = await previewRules(b.supabase, b.orgId, groups, { includeCategorized: true });
    expect(preview.map((r) => [r.description, r.skipped]).sort()).toEqual([
      ["COSTCO #9", null],
      ["TARGET 0001", "In a locked period"],
      ["TARGET 0042", null],
    ]);
    expect(await linesOf(target)).toContainEqual({ name: "Food", debit: 40, credit: 0 });

    // Only uncategorized rows unless asked.
    expect((await previewRules(b.supabase, b.orgId, groups, {})).map((r) => r.description)).toEqual(["COSTCO #9"]);

    const result = await applyRulesToPast(b.supabase, b.orgId, groups, { includeCategorized: true, start: "2026-01-01" });
    expect(result.changed).toBe(2);
    expect(result.skipped.map((s) => s.description)).toEqual(["TARGET 0001"]);
    expect(await linesOf(target)).toEqual([
      { name: "Checking", debit: 0, credit: 40 },
      { name: "Fun", debit: 40, credit: 0 },
    ]);
    expect(await linesOf(oldTarget)).toContainEqual({ name: "Food", debit: 25, credit: 0 });
    expect(await linesOf(costco)).toContainEqual({ name: "Food", debit: 35, credit: 0 });

    // Running it again changes nothing.
    expect((await previewRules(b.supabase, b.orgId, groups, { includeCategorized: true, start: "2026-02-01" })).length).toBe(0);
    // Unlocked again, so the book can be removed after the tests.
    await client.query("update organizations set period_lock_date = null where id = $1", [b.orgId]);
  });
});
