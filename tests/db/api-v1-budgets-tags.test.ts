import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";
import { check, schemas } from "./api-schema";

// Changing budgets and tags over /api/v1, against the real database.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));
const emitHook = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/plugins/hooks", async (original) => ({ ...(await original<typeof import("@/lib/plugins/hooks")>()), emitHook }));

import * as budget from "@/app/api/v1/budgets/[yearMonth]/route";
import { POST as copyPrevious } from "@/app/api/v1/budgets/[yearMonth]/copy-previous/route";
import { POST as move } from "@/app/api/v1/budgets/[yearMonth]/move/route";
import * as tags from "@/app/api/v1/tags/route";
import * as tag from "@/app/api/v1/tags/[id]/route";
import { PUT as setTags } from "@/app/api/v1/journal-entries/[id]/tags/route";

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1 budgets and tags", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string;
  let food: string, fuel: string, income: string, entry: string;

  const signIn = (userId: string) => {
    session.caller = { supabase: restClientAs(userId), userId, tokenId: "t", scopes: ["read", "write"] };
  };
  async function call(handler: unknown, method: string, params: Record<string, string>, body?: object) {
    const req = new NextRequest(`http://localhost/api/v1/x?organization_id=${org}`, { method, body: body && JSON.stringify(body) });
    const res = await (handler as Handler)(req, { params: Promise.resolve(params) as Promise<never> });
    return { status: res.status, ...(await res.json()) };
  }
  const change = (yearMonth: string, ...categories: object[]) => call(budget.PATCH, "PATCH", { yearMonth }, { categories });
  const month = async (yearMonth: string) =>
    Object.fromEntries(
      ((await call(budget.GET, "GET", { yearMonth })).data.categories as { accountId: string; budgetedAmount: number; notes: string | null; rollover: boolean }[]).map((c) => [
        c.accountId,
        [c.budgetedAmount, c.notes, c.rollover],
      ]),
    );

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Budgets");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    food = await createAccount(client, org, { type: "expense", name: "Food", accountNumber: "6000" });
    fuel = await createAccount(client, org, { type: "expense", name: "Fuel", accountNumber: "6100" });
    income = await createAccount(client, org, { type: "revenue", name: "Pay", accountNumber: "4000" });
    entry = (await client.query("insert into journal_entries (organization_id, entry_date, status) values ($1, '2026-03-01', 'draft') returning id", [org])).rows[0].id;
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("changes only the categories and fields sent, copies a month, and moves money", async () => {
    const set = await change("2026-01", { account_id: food, budgeted_amount: 400.5, notes: " Groceries " }, { account_id: fuel, budgeted_amount: 100, rollover: true });
    expect(set.status).toBe(200);
    expect(await month("2026-01")).toEqual({ [food]: [400.5, "Groceries", false], [fuel]: [100, null, true] });
    await change("2026-01", { account_id: food, budgeted_amount: 300 });
    await change("2026-01", { account_id: fuel, rollover: false });
    expect(await month("2026-01")).toEqual({ [food]: [300, "Groceries", false], [fuel]: [100, null, false] });

    const copied = await call(copyPrevious, "POST", { yearMonth: "2026-02" }, {});
    expect(copied.meta).toEqual({ copied: 2 });
    expect((await month("2026-02"))[food][0]).toBe(300);
    expect((await call(copyPrevious, "POST", { yearMonth: "2026-01" }, {})).status).toBe(409);

    expect((await call(move, "POST", { yearMonth: "2026-02" }, { from_account_id: food, to_account_id: fuel, amount: 50.25 })).status).toBe(200);
    expect(await month("2026-02")).toEqual({ [food]: [249.75, "Groceries", false], [fuel]: [150.25, null, false] });
    expect((await call(move, "POST", { yearMonth: "2026-02" }, { from_account_id: food, to_account_id: fuel, amount: 1000 })).status).toBe(400);
    expect(await month("2026-02")).toEqual({ [food]: [249.75, "Groceries", false], [fuel]: [150.25, null, false] });
  });

  it("refuses a bad budget, all of it", async () => {
    const before = await month("2026-01");
    const good = { account_id: food, budgeted_amount: 1 };
    for (const bad of [
      { account_id: income, budgeted_amount: 1 }, { account_id: newId(), budgeted_amount: 1 }, { account_id: fuel }, { account_id: fuel, budgeted_amount: -1 },
      { account_id: fuel, budgeted_amount: 1.005 }, { account_id: fuel, budgeted_amount: 1, spent: 2 }, { account_id: food.toUpperCase(), budgeted_amount: 2 }, { account_id: fuel, notes: "x" },
    ]) expect((await change("2026-01", good, bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await change("2026-13", good)).status).toBe(400);
    expect((await change("2026-01")).status).toBe(400);
    expect((await call(move, "POST", { yearMonth: "2026-01" }, { from_account_id: food, to_account_id: income, amount: 1 })).status).toBe(400);
    expect(await month("2026-01")).toEqual(before);
  });

  it("renames, sets and deletes tags", async () => {
    const make = async (name: string) => (await call(tags.POST, "POST", {}, { organization_id: org, name })).data.id as string;
    const [trip, gift] = [await make("Trip"), await make("Gift")];
    const renamed = await call(tag.PATCH, "PATCH", { id: trip }, { name: " Holiday ", color: "#336699" });
    check(schemas.Tag, renamed.data);
    expect(renamed.data).toEqual({ id: trip, name: "Holiday", color: "#336699" });
    expect((await call(tag.PATCH, "PATCH", { id: trip }, { name: "gift" })).status).toBe(409);
    expect((await call(tag.PATCH, "PATCH", { id: trip }, { color: "blue" })).status).toBe(400);

    const on = async (ids: unknown) => call(setTags, "PUT", { id: entry }, { tag_ids: ids });
    const tagged = await on([trip, gift.toUpperCase(), gift]);
    check(schemas.JournalEntry, tagged.data);
    const idsOf = (answer: { data: { journal_entry_tags: { tag_id: string }[] } }) => answer.data.journal_entry_tags.map((t) => t.tag_id).sort();
    expect(idsOf(tagged)).toEqual([trip, gift].sort());
    expect(idsOf(await on([gift]))).toEqual([gift]);
    expect((await on([newId()])).status).toBe(400);
    expect((await on("x")).status).toBe(400);
    expect((await call(tag.DELETE, "DELETE", { id: gift })).data).toEqual({ id: gift, deleted: true });
    expect(idsOf(await on([]))).toEqual([]);
  });

  it("lets a viewer read but not write, and a stranger do neither", async () => {
    const id = (await call(tags.POST, "POST", {}, { organization_id: org, name: "Kept" })).data.id;
    await call(setTags, "PUT", { id: entry }, { tag_ids: [id] });
    await change("2026-05", { account_id: food, budgeted_amount: 9 });
    const attempts = async () => [
      (await change("2026-05", { account_id: food, budgeted_amount: 1 })).status,
      (await change("2026-05", { account_id: food, rollover: true })).status,
      (await call(copyPrevious, "POST", { yearMonth: "2026-06" }, {})).status,
      (await call(move, "POST", { yearMonth: "2026-05" }, { from_account_id: food, to_account_id: fuel, amount: 1 })).status,
      (await call(tag.PATCH, "PATCH", { id }, { name: "X" })).status,
      (await call(tag.DELETE, "DELETE", { id })).status,
      (await call(setTags, "PUT", { id: entry }, { tag_ids: [] })).status,
    ];
    signIn(viewer);
    expect(await attempts()).toEqual([403, 403, 403, 403, 403, 403, 403]);
    signIn(stranger);
    expect(await attempts()).toEqual([403, 403, 403, 403, 404, 404, 404]);
    signIn(owner);
    expect((await month("2026-05"))[food]).toEqual([9, null, false]);
  });
});
