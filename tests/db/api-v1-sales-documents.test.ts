import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";
import { check, schemas } from "./api-schema";

// Estimates and credit memos over /api/v1, against the real database.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));
const emitHook = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/plugins/hooks", async (original) => ({ ...(await original<typeof import("@/lib/plugins/hooks")>()), emitHook }));

import * as estimates from "@/app/api/v1/estimates/route";
import * as estimate from "@/app/api/v1/estimates/[id]/route";
import { POST as invoiceEstimate } from "@/app/api/v1/estimates/[id]/invoice/route";
import * as memos from "@/app/api/v1/credit-memos/route";
import * as memo from "@/app/api/v1/credit-memos/[id]/route";
import { POST as applyMemo } from "@/app/api/v1/credit-memos/[id]/apply/route";
import * as invoices from "@/app/api/v1/invoices/route";
import * as invoice from "@/app/api/v1/invoices/[id]/route";

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1 estimates and credit memos", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string;
  let sales: string, customer: string, otherCustomer: string, cityTax: string;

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
  const list = (handler: unknown, search = "") => call(handler, "GET", { search: `?organization_id=${org}${search}` });
  const add = (handler: unknown, body: object) => call(handler, "POST", { body: { organization_id: org, ...body } });
  const line = (quantity: number, unit_price: number) => ({ account_id: sales, description: "Work", quantity, unit_price });
  const newEstimate = (body: object = {}) =>
    add(estimates.POST, { customer_id: customer, estimate_number: `E-${newId().slice(0, 8)}`, estimate_date: "2026-03-01", lines: [line(2, 50)], ...body });
  const newMemo = (body: object = {}) =>
    add(memos.POST, { customer_id: customer, memo_number: `C-${newId().slice(0, 8)}`, memo_date: "2026-03-05", lines: [{ account_id: sales, amount: 30 }], ...body });
  const newInvoice = async (amount: number, customerId = customer): Promise<string> =>
    (await add(invoices.POST, { customer_id: customerId, invoice_number: `I-${newId().slice(0, 8)}`, invoice_date: "2026-03-01", due_date: null, tax_rate: 0, lines: [line(1, amount)] })).data.id;

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Sales");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    await createAccount(client, org, { type: "asset", name: "Accounts Receivable", accountNumber: "1200" });
    const payable = await createAccount(client, org, { type: "liability", name: "Sales Tax Payable", accountNumber: "2200" });
    sales = await createAccount(client, org, { type: "revenue", name: "Sales", accountNumber: "4000" });
    const named = async (name: string) => (await query("insert into customers (organization_id, name) values ($1, $2) returning id", [org, name]))[0].id;
    customer = await named("Client");
    otherCustomer = await named("Someone else");
    cityTax = (await query("insert into sales_tax_rates (organization_id, name, rate, account_id) values ($1, 'City', 10, $2) returning id", [org, payable]))[0].id;
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("makes an estimate, accepts it, and invoices it once", async () => {
    const made = await newEstimate({ tax_rate_ids: [cityTax], expiry_date: "2026-04-01" });
    expect(made.status).toBe(201);
    const id = made.data.id;
    expect(emitHook).toHaveBeenLastCalledWith("estimate:created", expect.objectContaining({ estimateId: id, subtotal: 100, orgId: org }));
    const read = (await call(estimate.GET, "GET", { id })).data;
    check(schemas.Estimate, read);
    expect(read).toMatchObject({ status: "open", subtotal: 100, invoice_id: null, tax_rate_ids: [cityTax] });
    expect((await call(estimate.PATCH, "PATCH", { id, body: { status: "accepted" } })).data.status).toBe("accepted");
    expect((await list(estimates.GET, `&status=accepted&customer_id=${customer}`)).data.map((e: { id: string }) => e.id)).toEqual([id]);

    const bill = (invoice_number: string) => call(invoiceEstimate, "POST", { id, body: { invoice_number, invoice_date: "2026-03-10" } });
    const answers = await Promise.all([bill("X-1"), bill("X-2")]);
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409]);
    const won = answers.find((a) => a.status === 201)!;
    check(schemas.Created, won.data);
    expect((await call(invoice.GET, "GET", { id: won.data.id })).data).toMatchObject({ total: 110, balance_due: 110 });
    expect((await call(estimate.GET, "GET", { id })).data).toMatchObject({ status: "invoiced", invoice_id: won.data.id });
    expect((await call(estimate.PATCH, "PATCH", { id, body: { status: "open" } })).status).toBe(409);
  });

  it("puts an estimate back when its invoice can't be made", async () => {
    const { id } = (await newEstimate()).data;
    const refused = await call(invoiceEstimate, "POST", { id, body: { invoice_number: "X-9", invoice_date: "2026-03-10", class_id: newId() } });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect((await call(estimate.GET, "GET", { id })).data).toMatchObject({ status: "open", invoice_id: null });
  });

  it("refuses a bad estimate", async () => {
    for (const bad of [
      { lines: [] }, { lines: [line(0, 5)] }, { lines: [line(1, 5.005)] }, { lines: ["x"] }, { estimate_number: " " }, { estimate_date: "2026-02-30" },
      { tax_rate: -1 }, { tax_rate_ids: [newId()] }, { customer_id: newId() },
    ]) expect((await newEstimate(bad)).status, JSON.stringify(bad)).toBe(400);
    const { id } = (await newEstimate()).data;
    for (const body of [{}, { status: "invoiced" }, { status: "open", customer_id: customer }]) {
      expect((await call(estimate.PATCH, "PATCH", { id, body })).status).toBe(400);
    }
  });

  it("posts a credit memo and applies it once, to an invoice that owes enough", async () => {
    const made = await newMemo({ reason: "Returned" });
    expect(made.status).toBe(201);
    check(schemas.CreditMemo, made.data);
    expect(made.data).toMatchObject({ total: 30, reason: "Returned", applied_to_invoice_id: null });
    const id = made.data.id;
    const apply = (invoice_id: string) => call(applyMemo, "POST", { id, body: { invoice_id } });

    expect((await apply(await newInvoice(29.99))).error.message).toMatch(/more than/);
    expect((await apply(await newInvoice(100, otherCustomer))).error.message).toMatch(/different customers/);
    expect((await apply(newId())).status).toBe(400);
    const owed = await newInvoice(100);
    const applied = await Promise.all([apply(owed), apply(owed)]);
    expect(applied.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(applied.find((a) => a.status === 200)!.data).toEqual({ id, invoice_id: owed, invoice_status: "partial" });
    expect((await call(invoice.GET, "GET", { id: owed })).data.balance_due).toBe(70);
    expect((await apply(owed)).error.code).toBe("already_applied");
    expect((await call(memo.GET, "GET", { id })).data.applied_to_invoice_id).toBe(owed);

    const settled = await newInvoice(30);
    await newMemo({ invoice_id: settled });
    const late = (await newMemo()).data.id;
    expect((await call(applyMemo, "POST", { id: late, body: { invoice_id: settled } })).status).toBe(409);

    const atOnce = await newMemo({ invoice_id: await newInvoice(30) });
    expect(atOnce.data.applied_to_invoice_id).not.toBeNull();
    const count = async () => (await query("select count(*)::int as n from credit_memos where organization_id = $1", [org]))[0].n;
    const before = await count();
    // Refused whole: no memo left behind unapplied.
    expect((await newMemo({ invoice_id: await newInvoice(5) })).status).toBe(400);
    expect((await newMemo({ lines: [{ account_id: sales, amount: 0 }] })).status).toBe(400);
    expect(await count()).toBe(before);
    for (const row of (await list(memos.GET, `&customer_id=${customer}`)).data) check(schemas.CreditMemo, row);
  });

  it("lets a viewer read but not write, and a stranger do neither", async () => {
    const estimateId = (await newEstimate()).data.id;
    const memoId = (await newMemo()).data.id;
    const invoiceId = await newInvoice(100);
    const attempts = async () => [
      (await newEstimate()).status,
      (await call(estimate.PATCH, "PATCH", { id: estimateId, body: { status: "declined" } })).status,
      (await call(invoiceEstimate, "POST", { id: estimateId, body: { invoice_number: "Z", invoice_date: "2026-03-10" } })).status,
      (await newMemo()).status,
      (await call(applyMemo, "POST", { id: memoId, body: { invoice_id: invoiceId } })).status,
    ];
    signIn(viewer);
    expect((await call(memo.GET, "GET", { id: memoId })).status).toBe(200);
    expect(await attempts()).toEqual([403, 403, 403, 403, 403]);
    signIn(stranger);
    expect((await list(memos.GET)).data).toEqual([]);
    expect(await attempts()).toEqual([403, 404, 404, 403, 404]);
    expect(await query("select status from estimates where id = $1", [estimateId])).toEqual([{ status: "open" }]);
  });
});
