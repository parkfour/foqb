import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { check, schemas } from "./api-schema";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { bookOpeningBalances } from "@/lib/bank/opening-balance";
import { removeBooks, restClientAs } from "./rest";

// Account balances, ledgers and bank transactions sent in over the API,
// against the real database.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));
// The day's quote comes from a plugin, over the network.
const rates = vi.hoisted(() => new Map<string, number>());
vi.mock("@/lib/bank/foreign-rate", () => ({ importExchangeRate: async (_: unknown, accountId: string) => rates.get(accountId) ?? null }));

import { GET as listAccounts } from "@/app/api/v1/accounts/route";
import { GET as getAccount } from "@/app/api/v1/accounts/[id]/route";
import { GET as getLedger } from "@/app/api/v1/accounts/[id]/ledger/route";
import { GET as listRows, POST as addRows } from "@/app/api/v1/bank-transactions/route";
import { DELETE as deleteRow, GET as getRow } from "@/app/api/v1/bank-transactions/[id]/route";
import { POST as ignoreRow } from "@/app/api/v1/bank-transactions/[id]/ignore/route";

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;
interface Row {
  external_id: string;
  date: string;
  name: string;
  amount: number;
}

describe("/api/v1 accounts and bank transactions", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string;
  let checking: string, savings: string, euro: string, food: string, equity: string, theirs: string;

  const query = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
  const signIn = (userId: string) => {
    session.caller = { supabase: restClientAs(userId), userId, tokenId: "t", scopes: ["read", "write"] };
  };
  async function call(handler: unknown, method: string, options: { id?: string; body?: unknown; search?: string } = {}) {
    const req = new NextRequest(`http://localhost/api/v1/x${options.search ?? ""}`, { method, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    const res = await (handler as Handler)(req, { params: Promise.resolve({ id: options.id }) as Promise<never> });
    const json = await res.json();
    return { status: res.status, data: json.data, error: json.error, meta: json.meta };
  }
  const send = (account: string, transactions: unknown, organization_id = org) =>
    call(addRows, "POST", { body: { organization_id, account_id: account, transactions } });
  const row = (over: Partial<Row> = {}): Row => ({ external_id: newId(), date: "2026-03-02", name: "SHOP", amount: -12.34, ...over });
  const post = (date: string, debit: string, credit: string, amount: number) =>
    restClientAs(owner).rpc("post_journal_entry", {
      p_org_id: org,
      p_entry_date: date,
      p_memo: `On ${date}`,
      p_lines: [
        { account_id: debit, debit: amount, credit: 0 },
        { account_id: credit, debit: 0, credit: amount },
      ],
    });

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Bank Rows");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    checking = await createAccount(client, org, { type: "asset", name: "Checking", accountNumber: "1010" });
    savings = await createAccount(client, org, { type: "asset", name: "Savings", accountNumber: "1020" });
    euro = await createAccount(client, org, { type: "asset", name: "Euro", accountNumber: "1030" });
    await query("update accounts set currency = 'EUR' where id = $1", [euro]);
    equity = await createAccount(client, org, { type: "equity", name: "Equity", accountNumber: "3000" });
    food = await createAccount(client, org, { type: "expense", name: "Food", accountNumber: "6000" });
    theirs = await createAccount(client, other, { type: "asset", name: "Theirs", accountNumber: "1010" });
    const [{ id: group }] = await query("insert into rule_groups (organization_id, name) values ($1, 'G') returning id", [org]);
    const { error } = await restClientAs(owner).rpc("save_rule", {
      p_org_id: org,
      p_rule: {
        group_id: group,
        name: "Groceries",
        triggers: [{ field: "description", operator: "contains", value: "GROCER" }],
        actions: [{ action_type: "set_category", payload: { account_id: food } }],
      },
    });
    expect(error).toBeNull();
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("adds transactions once, and books the ones a rule matches", async () => {
    const rows = [row({ name: "GROCER 12", amount: -52.5 }), row({ name: "MYSTERY" }), row({ name: "NOTICE", amount: 0 })];
    const first = await send(checking, rows);
    expect(first.status).toBe(201);
    expect(first.meta).toEqual({ added: 3, already_there: 0 });
    for (const r of first.data) check(schemas.AddedBankTransaction, r);
    expect(first.data.map((r: { status: string }) => r.status)).toEqual(["matched", "unreconciled", "ignored"]);
    expect(first.data.map((r: Row) => r.external_id)).toEqual(rows.map((r) => r.external_id));
    expect(await query("select debit from journal_lines where account_id = $1", [food])).toEqual([{ debit: "52.50" }]);

    const again = await send(checking, [...rows, row({ name: "NEW" })]);
    expect(again.meta).toEqual({ added: 1, already_there: 3 });
    expect(again.data.map((r: { added: boolean }) => r.added)).toEqual([false, false, false, true]);
    expect(again.data[0].id).toBe(first.data[0].id);
    expect((await call(listRows, "GET", { search: `?organization_id=${org}&account_id=${checking}` })).meta.total).toBe(4);
  });

  it("books both sides of a transfer once, and keeps one account's ids apart from another's", async () => {
    const external_id = "same-id";
    await send(checking, [row({ external_id, name: "TO SAVINGS", amount: -300 })]);
    const arrived = await send(savings, [row({ external_id, name: "FROM CHECKING", amount: 300, date: "2026-03-03" })]);
    expect(arrived.meta).toEqual({ added: 1, already_there: 0 });
    expect(arrived.data[0].status).toBe("matched");
    expect((await call(getAccount, "GET", { id: savings })).data.balance).toBe(300);
  });

  it("doesn't add again what the account already has, however it got there", async () => {
    const account = await createAccount(client, org, { type: "asset", name: "Relinked", accountNumber: "1050" });
    const coffees = [row({ name: "COFFEE", amount: -5 }), row({ name: "COFFEE", amount: -5 })];
    const sent = await send(account, coffees);
    expect((await send(account.toUpperCase(), coffees)).meta).toEqual({ added: 0, already_there: 2 });

    // A bank connected since has taken them over, under its own ids.
    await query("update bank_transactions set external_transaction_id = 'bank-' || id, external_account_id = 'bank' where account_id = $1", [account]);
    const again = await send(account, [...coffees, row({ name: "COFFEE", amount: -5 })]);
    expect(again.data.map((r: { added: boolean }) => r.added)).toEqual([false, false, true]);
    expect(again.data.slice(0, 2).map((r: { id: string }) => r.id).sort()).toEqual(sent.data.map((r: { id: string }) => r.id).sort());
  });

  it("refuses an account a bank connection is filling", async () => {
    const account = await createAccount(client, org, { type: "asset", name: "Linked", accountNumber: "1060" });
    const synced = (ago: string) =>
      query(`update accounts set external_account_id = $2, bank_balance = 10, bank_balance_at = now() - interval '${ago}' where id = $1`, [account, `x-${account}`]);
    await synced("1 hour");
    const refused = await send(account, [row()]);
    expect([refused.status, refused.error.code]).toEqual([409, "bank_connected"]);
    await synced("10 days");
    expect((await send(account, [row()])).status).toBe(201);
  });

  it("keeps a once-linked account's opening balance when another bank syncs", async () => {
    const account = await createAccount(client, org, { type: "asset", name: "Once linked", accountNumber: "1070" });
    await query("update accounts set bank_balance = 1000, bank_balance_at = '2026-02-01' where id = $1", [account]);
    await query(
      `insert into bank_transactions (organization_id, account_id, external_transaction_id, external_account_id, date, name, amount, status)
       values ($1, $2, $3, 'bank', '2026-01-15', 'OLD', -100, 'ignored')`,
      [org, account, newId()],
    );
    const opening = async () => {
      await bookOpeningBalances(restClientAs(owner), org);
      return (await call(getAccount, "GET", { id: account })).data.balance;
    };
    expect(await opening()).toBe(1100);
    await send(account, [row({ amount: -40, date: "2026-03-02", name: "SINCE" })]);
    expect(await opening()).toBe(1100);
  });

  it("gives an account in another currency the day's rate", async () => {
    rates.set(euro, 1.1);
    const { data } = await send(euro, [row({ amount: -10 })]);
    expect(await query("select exchange_rate from bank_transactions where id = $1", [data[0].id])).toEqual([{ exchange_rate: "1.10000000" }]);
  });

  it("takes as many as it says, and adds none of them if one is wrong", async () => {
    const many = Array.from({ length: 200 }, (_, i) => row({ external_id: `many-${i}-${"x".repeat(200)}` }));
    expect((await send(savings, many)).data).toHaveLength(200);

    const bad: unknown[] = [
      [],
      "rows",
      [...many, row()],
      [row(), row({ amount: 1.005 })],
      [row(), row({ date: "2026-02-30" })],
      [row(), row({ name: " " })],
      [row(), { date: "2026-03-02", name: "A", amount: 1 }],
      [row(), row({ amount: 1e12 })],
      [row(), row({ amount: 9_999_999_900.045 })],
      [row(), { ...row(), amount: "5" }],
      [row({ external_id: "twice" }), row({ external_id: "twice" })],
      [null],
    ];
    const count = async () => (await query("select count(*)::int as n from bank_transactions where organization_id = $1", [org]))[0].n;
    const before = await count();
    for (const rows of bad) expect((await send(savings, rows)).status, JSON.stringify(rows).slice(0, 120)).toBe(400);
    expect((await send(food, [row()])).status).toBe(400);
    expect((await send(theirs, [row()])).status).toBe(404);
    expect(await count()).toBe(before);
  });

  it("takes two decimals on a very large amount", async () => {
    expect((await send(savings, [row({ amount: 9_999_999_900.04 })])).data[0].amount).toBe(9_999_999_900.04);
  });

  it("deletes a transaction only once it's ignored", async () => {
    const id = (await send(checking, [row()])).data[0].id;
    check(schemas.BankTransaction, (await call(getRow, "GET", { id })).data);
    expect((await call(deleteRow, "DELETE", { id })).status).toBe(409);
    await call(ignoreRow, "POST", { id, body: {} });
    signIn(viewer);
    expect((await call(deleteRow, "DELETE", { id })).status).toBe(403);
    signIn(owner);
    expect((await call(deleteRow, "DELETE", { id })).data).toEqual({ id, deleted: true });
    expect((await call(getRow, "GET", { id })).status).toBe(404);
  });

  it("gives balances as of a day, and an account's postings newest first", async () => {
    const till = await createAccount(client, org, { type: "asset", name: "Till", accountNumber: "1040" });
    for (const [date, amount] of [["2026-01-05", 100], ["2026-01-10", 50.25], ["2099-01-01", 7]] as const) {
      expect((await post(date, till, equity, amount)).error).toBeNull();
    }
    const account = async (search = "") => (await call(getAccount, "GET", { id: till, search })).data;
    check(schemas.Account, await account());
    expect((await account()).balance).toBe(150.25);
    expect((await account("?as_of=2026-01-05")).balance).toBe(100);

    const list = await call(listAccounts, "GET", { search: `?organization_id=${org}&type=asset&is_active=true` });
    for (const a of list.data) check(schemas.Account, a);
    expect(list.data.find((a: { id: string }) => a.id === till)).toEqual(await account());

    const ledger = (search = "") => call(getLedger, "GET", { id: till, search });
    const all = await ledger();
    for (const l of all.data) check(schemas.LedgerLine, l);
    expect(all.data.map((l: { debit: number }) => l.debit)).toEqual([50.25, 100]);
    expect((await ledger("?limit=1&offset=1")).data).toEqual([all.data[1]]);
    expect((await ledger("?limit=1")).meta).toEqual({ limit: 1, offset: 0, total: 2 });
    expect((await ledger("?start=2026-01-06&end=2099-12-31")).data.map((l: { debit: number }) => l.debit)).toEqual([7, 50.25]);
    expect((await ledger("?start=soon")).status).toBe(400);
  });

  it("lets a viewer read but not add, and a stranger do neither", async () => {
    signIn(viewer);
    expect((await call(getLedger, "GET", { id: checking })).status).toBe(200);
    expect((await send(checking, [row()])).status).toBe(403);
    signIn(stranger);
    expect((await call(getAccount, "GET", { id: checking })).status).toBe(404);
    expect((await call(getLedger, "GET", { id: checking })).status).toBe(404);
    expect((await call(listAccounts, "GET", { search: `?organization_id=${org}` })).status).toBe(403);
    expect((await send(checking, [row()])).status).toBe(404);
    // Their own book, with an account that isn't in it.
    expect((await send(checking, [row()], other)).status).toBe(404);
  });
});
