import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";

// The /api/v1 handlers against the real database: what row-level security,
// triggers and functions answer, which the mocks in tests/api can't show.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));

import { POST as categorize } from "@/app/api/v1/bank-transactions/[id]/categorize/route";
import { POST as ignore } from "@/app/api/v1/bank-transactions/[id]/ignore/route";
import { POST as reopen } from "@/app/api/v1/bank-transactions/[id]/reopen/route";
import { GET as report } from "@/app/api/v1/reports/[name]/route";
import { GET as listAttachments, POST as upload } from "@/app/api/v1/journal-entries/[id]/attachments/route";
import { GET as download, DELETE as remove } from "@/app/api/v1/attachments/[id]/route";

type Params = Record<string, string>;
type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1 bank feed, net worth and attachments", () => {
  let client: Client;
  let org: string, owner: string, viewer: string, stranger: string;
  let checking: string, euros: string, food: string, fun: string, tag: string, north: string;

  const query = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
  const signIn = (userId: string) => {
    session.caller = { supabase: restClientAs(userId), userId, tokenId: "t", scopes: ["read", "write"] };
  };

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    [owner, viewer, stranger] = [
      await createUser(client, `o-${newId()}@example.com`),
      await createUser(client, `v-${newId()}@example.com`),
      await createUser(client, `s-${newId()}@example.com`),
    ];
    org = await createOrg(client, "API Routes");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    checking = await createAccount(client, org, { type: "asset", name: "Checking", accountNumber: "1010" });
    euros = await createAccount(client, org, { type: "asset", name: "Euros", accountNumber: "1020" });
    food = await createAccount(client, org, { type: "expense", name: "Food", accountNumber: "6100" });
    fun = await createAccount(client, org, { type: "expense", name: "Fun", accountNumber: "6200" });
    await query("update accounts set currency = 'EUR' where id = $1", [euros]);
    tag = (await query("insert into tags (organization_id, name) values ($1, 'Trip') returning id", [org]))[0].id;
    north = (await query("insert into classes (organization_id, name) values ($1, 'North') returning id", [org]))[0].id;
  });
  afterAll(async () => {
    await removeBooks(client, [org], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  async function call(handler: unknown, method: string, params: Params, body?: unknown, search = "") {
    const payload = body === undefined || body instanceof FormData ? body : JSON.stringify(body);
    const req = new NextRequest(`http://localhost/api/v1/x${search}`, { method, body: payload as BodyInit | undefined });
    const res = await (handler as Handler)(req, { params: Promise.resolve(params) as Promise<never> });
    const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
    return { status: res.status, data: json?.data, error: json?.error, res };
  }
  const feedRow = async (account = checking): Promise<string> =>
    (
      await query(
        `insert into bank_transactions (organization_id, account_id, external_transaction_id, date, name, amount, status)
         values ($1, $2, $3, '2026-03-05', 'SHOP', -12.5, 'unreconciled') returning id`,
        [org, account, newId()],
      )
    )[0].id;
  const statusOf = async (id: string) => (await query("select status from bank_transactions where id = $1", [id]))[0].status;
  const png = () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255])], "r.png"));
    return form;
  };
  const netWorth = (search = "") => call(report, "GET", { name: "net-worth" }, undefined, `?organization_id=${org}${search}`);

  it("books nothing when a tag isn't this book's", async () => {
    const id = await feedRow();
    const res = await call(categorize, "POST", { id }, { account_id: food, tag_ids: [tag, newId()] });
    expect([res.status, res.error.code]).toEqual([400, "invalid_request"]);
    expect(await statusOf(id)).toBe("unreconciled");
  });

  it("keeps the receipt and tags on a transaction whose category changes", async () => {
    const id = await feedRow();
    const first = await call(categorize, "POST", { id }, { account_id: food, class_id: north, tag_ids: [tag] });
    expect(first.status).toBe(200);
    const uploaded = await call(upload, "POST", { id: first.data.journal_entry_id }, png());
    expect(uploaded.status).toBe(201);

    const second = await call(categorize, "POST", { id }, { account_id: fun });
    expect(second.data.journal_entry_id).not.toBe(first.data.journal_entry_id);
    const listed = await call(listAttachments, "GET", { id: second.data.journal_entry_id });
    expect(listed.data.map((a: { id: string }) => a.id)).toEqual([uploaded.data.id]);
    expect((await call(listAttachments, "GET", { id: first.data.journal_entry_id })).data).toEqual([]);
    expect(await query("select tag_id from journal_entry_tags where journal_entry_id = $1", [second.data.journal_entry_id])).toEqual([{ tag_id: tag }]);

    const file = await call(download, "GET", { id: uploaded.data.id });
    expect(new Uint8Array(await file.res.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255]));
  });

  it("keeps the receipt when a transaction is re-opened and booked again", async () => {
    const id = await feedRow();
    const first = await call(categorize, "POST", { id }, { account_id: food });
    const uploaded = await call(upload, "POST", { id: first.data.journal_entry_id }, png());
    expect((await call(reopen, "POST", { id }, {})).status).toBe(200);
    expect((await call(upload, "POST", { id: first.data.journal_entry_id }, png())).status).toBe(409);
    const second = await call(categorize, "POST", { id }, { splits: [{ account_id: food, amount: 5 }, { account_id: fun, amount: 7.5 }] });
    const listed = await call(listAttachments, "GET", { id: second.data.journal_entry_id });
    expect(listed.data.map((a: { id: string }) => a.id)).toEqual([uploaded.data.id]);
  });

  it("never takes another book's file, whatever reopened_entry_id says", async () => {
    const other = await createOrg(client, "Other Book");
    try {
      const entry = (await query("insert into journal_entries (organization_id, entry_date, memo, status) values ($1, '2026-03-05', 'x', 'void') returning id", [other]))[0].id;
      await query(
        "insert into attachments (organization_id, journal_entry_id, file_name, content_type, size_bytes, data) values ($1, $2, 'x.pdf', 'application/pdf', 1, 'x')",
        [other, entry],
      );
      const id = await feedRow();
      await query("update bank_transactions set reopened_entry_id = $1 where id = $2", [entry, id]);
      const { data } = await call(categorize, "POST", { id }, { account_id: food });
      expect((await call(listAttachments, "GET", { id: data.journal_entry_id })).data).toEqual([]);
      expect(await query("select journal_entry_id from attachments where organization_id = $1", [other])).toEqual([{ journal_entry_id: entry }]);
    } finally {
      await removeBooks(client, [other], []);
    }
  });

  it("refuses the transaction's own account as its category", async () => {
    const id = await feedRow();
    expect((await call(categorize, "POST", { id }, { account_id: checking })).status).toBe(400);
    expect(await statusOf(id)).toBe("unreconciled");
  });

  it("says so rather than ignoring a class, memo or rate on a categorized row", async () => {
    const id = await feedRow();
    const { data } = await call(categorize, "POST", { id }, { account_id: food });
    for (const extra of [{ class_id: north }, { memo: "x" }, { exchange_rate: 2 }]) {
      const res = await call(categorize, "POST", { id }, { account_id: fun, ...extra });
      expect([res.status, res.error.code]).toEqual([409, "already_matched"]);
    }
    expect(await query("select journal_entry_id from bank_transactions where id = $1", [id])).toEqual([{ journal_entry_id: data.journal_entry_id }]);
  });

  it("books a row in another currency at the rate given, and takes a rate nowhere else", async () => {
    const id = await feedRow(euros);
    expect((await call(categorize, "POST", { id }, { account_id: food })).error.message).toMatch(/exchange rate/);
    // A refused booking doesn't leave its rate behind.
    expect((await call(categorize, "POST", { id }, { account_id: newId(), exchange_rate: 11 })).status).toBe(400);
    expect(await query("select exchange_rate from bank_transactions where id = $1", [id])).toEqual([{ exchange_rate: null }]);
    const res = await call(categorize, "POST", { id }, { splits: [{ account_id: food, amount: 5 }, { account_id: fun, amount: 7.5 }], exchange_rate: 1.1 });
    expect(res.status).toBe(200);
    const lines = await query("select debit::float, credit::float from journal_lines where journal_entry_id = $1 order by debit", [res.data.journal_entry_id]);
    expect(lines).toEqual([{ debit: 0, credit: 13.75 }, { debit: 5.5, credit: 0 }, { debit: 8.25, credit: 0 }]);

    const dollars = await feedRow();
    expect((await call(categorize, "POST", { id: dollars }, { account_id: food, exchange_rate: 1.1 })).status).toBe(400);
    expect(await statusOf(dollars)).toBe("unreconciled");
  });

  it("answers 404 for what isn't there, 403 for what a viewer can't change, 409 for the wrong state", async () => {
    const open = await feedRow();
    const booked = await feedRow();
    const { data } = await call(categorize, "POST", { id: booked }, { account_id: food });
    const { data: file } = await call(upload, "POST", { id: data.journal_entry_id }, png());

    expect((await call(ignore, "POST", { id: booked }, {})).status).toBe(409);
    expect((await call(reopen, "POST", { id: open }, {})).status).toBe(409);
    expect((await call(ignore, "POST", { id: newId() }, {})).status).toBe(404);
    expect((await call(reopen, "POST", { id: newId() }, {})).status).toBe(404);
    expect((await call(remove, "DELETE", { id: newId() })).status).toBe(404);

    signIn(viewer);
    expect((await call(categorize, "POST", { id: open }, { account_id: food })).status).toBe(403);
    expect((await call(categorize, "POST", { id: booked }, { account_id: fun })).status).toBe(403);
    expect((await call(ignore, "POST", { id: open }, {})).status).toBe(403);
    expect((await call(reopen, "POST", { id: booked }, {})).status).toBe(403);
    expect((await call(upload, "POST", { id: data.journal_entry_id }, png())).status).toBe(403);
    expect((await call(remove, "DELETE", { id: file.id })).status).toBe(403);

    signIn(stranger);
    expect((await call(categorize, "POST", { id: open }, { account_id: food })).status).toBe(404);
    expect((await call(remove, "DELETE", { id: file.id })).status).toBe(404);

    signIn(owner);
    expect((await call(ignore, "POST", { id: open }, {})).status).toBe(200);
    expect((await call(reopen, "POST", { id: open }, {})).status).toBe(200);
    expect((await call(reopen, "POST", { id: booked }, {})).status).toBe(200);
    expect([await statusOf(open), await statusOf(booked)]).toEqual(["unreconciled", "unreconciled"]);
    expect((await call(remove, "DELETE", { id: file.id })).status).toBe(200);
  });

  it("reports net worth without writing anything, to members only", async () => {
    for (const search of ["", "&as_of=2026-03-31", "&history=true"]) expect((await netWorth(search)).status).toBe(200);
    expect(await query("select date from net_worth_snapshots where organization_id = $1", [org])).toEqual([]);
    for (const day of ["2026-99-99", "2026-02-30", "9999-12-31"]) expect((await netWorth(`&as_of=${day}`)).status).toBe(400);

    await query("insert into properties (organization_id, name, estimated_value, purchase_date) values ($1, 'House', 300000, '2026-06-01')", [org]);
    expect((await netWorth("&as_of=2026-05-31")).data.breakdown.real_estate).toBe(0);
    expect((await netWorth("&as_of=2026-06-01")).data.breakdown.real_estate).toBe(300000);

    signIn(viewer);
    expect((await netWorth()).status).toBe(200);
    signIn(stranger);
    expect((await netWorth()).status).toBe(403);
    expect((await call(report, "GET", { name: "balance-sheet" }, undefined, `?organization_id=${org}&as_of=2026-03-31`)).status).toBe(403);
  });
});
