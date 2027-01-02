import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";
import { openApiDocument } from "@/lib/api/openapi";

// The /api/v1 lists, invoices, bills and payments against the real
// database, each answer held to the OpenAPI document's schema for it.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));

// The plugins an event would reach need the whole app; that it's sent is enough.
const emitHook = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/plugins/hooks", async (original) => ({ ...(await original<typeof import("@/lib/plugins/hooks")>()), emitHook }));

import * as classes from "@/app/api/v1/classes/route";
import * as customers from "@/app/api/v1/customers/route";
import * as customer from "@/app/api/v1/customers/[id]/route";
import * as vendors from "@/app/api/v1/vendors/route";
import * as items from "@/app/api/v1/items/route";
import * as item from "@/app/api/v1/items/[id]/route";
import * as rates from "@/app/api/v1/sales-tax-rates/route";
import * as invoices from "@/app/api/v1/invoices/route";
import * as invoice from "@/app/api/v1/invoices/[id]/route";
import { POST as payInvoice } from "@/app/api/v1/invoices/[id]/payments/route";
import { POST as voidInvoice } from "@/app/api/v1/invoices/[id]/void/route";
import * as bills from "@/app/api/v1/bills/route";
import * as bill from "@/app/api/v1/bills/[id]/route";
import { POST as payBill } from "@/app/api/v1/bills/[id]/payments/route";
import { POST as voidBill } from "@/app/api/v1/bills/[id]/void/route";
import * as accounts from "@/app/api/v1/accounts/route";
import * as organizations from "@/app/api/v1/organizations/route";
import * as entries from "@/app/api/v1/journal-entries/route";
import * as feed from "@/app/api/v1/bank-transactions/route";

type Schema = { $ref?: string; type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; items?: Schema };
const schemas = openApiDocument.components.schemas as unknown as Record<string, Schema>;

// Throws where a value isn't what the schema says, a field too many included.
function check(schema: Schema, value: unknown, at = "data"): void {
  if (schema.$ref) return check(schemas[schema.$ref.split("/").pop()!], value, at);
  if (schema.enum) return expect(schema.enum, at).toContain(value);
  const types = [schema.type].flat();
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  expect(types.map((t) => (t === "integer" ? "number" : t)), at).toContain(actual);
  if (actual === "array") (value as unknown[]).forEach((v, i) => check(schema.items!, v, `${at}[${i}]`));
  if (actual === "object") {
    expect(Object.keys(value as object).sort(), at).toEqual(Object.keys(schema.properties!).sort());
    for (const [key, child] of Object.entries(schema.properties!)) check(child, (value as Record<string, unknown>)[key], `${at}.${key}`);
  }
}

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1 lists, invoices, bills and payments", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string;
  let checking: string, sales: string, rent: string, fx: string;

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
  const line = (account: string, price: number) => ({ account_id: account, description: "Work", quantity: 1, unit_price: price });
  const deposit = async (amount: number): Promise<string> =>
    (
      await query(
        `insert into bank_transactions (organization_id, account_id, external_transaction_id, date, name, amount, status)
         values ($1, $2, $3, '2026-03-10', 'DEPOSIT', $4, 'unreconciled') returning id`,
        [org, checking, newId(), amount],
      )
    )[0].id;

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Records");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    checking = await createAccount(client, org, { type: "asset", name: "Checking", accountNumber: "1010" });
    await createAccount(client, org, { type: "asset", name: "Accounts Receivable", accountNumber: "1200" });
    await createAccount(client, org, { type: "liability", name: "Accounts Payable", accountNumber: "2000" });
    sales = await createAccount(client, org, { type: "revenue", name: "Sales", accountNumber: "4000" });
    rent = await createAccount(client, org, { type: "expense", name: "Rent", accountNumber: "6000" });
    fx = await createAccount(client, org, { type: "expense", name: "Exchange", accountNumber: "7000" });
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("adds, finds, changes and sets aside a customer", async () => {
    const made = await add(customers.POST, { name: " Acme 100% ", email: "a@example.com" });
    expect(made.status).toBe(201);
    check(schemas.Customer, made.data);
    expect(made.data).toMatchObject({ name: "Acme 100%", email: "a@example.com", phone: null, is_active: true });
    expect(emitHook).toHaveBeenLastCalledWith("customer:created", { customerId: made.data.id, name: "Acme 100%", email: "a@example.com", orgId: org });
    await add(customers.POST, { name: "Acme 1000" });

    const id = made.data.id;
    expect((await list(customers.GET, "&q=Ac*0")).data).toEqual([]);
    expect((await list(customers.GET, "&q=100%25")).data.map((c: { id: string }) => c.id)).toEqual([id]);
    const changed = await call(customer.PATCH, "PATCH", { id, body: { email: "", is_active: false } });
    expect(changed.data).toMatchObject({ name: "Acme 100%", email: null, is_active: false });
    expect((await call(customer.GET, "GET", { id })).data).toEqual(changed.data);
    expect((await list(customers.GET, "&is_active=true")).data.map((c: { name: string }) => c.name)).toEqual(["Acme 1000"]);
  });

  it("refuses a field it can't set, a bad value, and a name already taken", async () => {
    const refusals: [unknown, object, number][] = [
      [customers.POST, { name: "  " }, 400],
      [customers.POST, {}, 400],
      [customers.POST, { name: "A", balance: 5 }, 400],
      [vendors.POST, { name: "A", is_1099: "yes" }, 400],
      [items.POST, { name: "A" }, 400],
      [items.POST, { name: "A", income_account_id: sales, sale_price: -1 }, 400],
      [items.POST, { name: "A", income_account_id: sales, quantity_on_hand: 5 }, 400],
      // Not an account of this book.
      [items.POST, { name: "A", income_account_id: newId() }, 400],
    ];
    for (const [handler, body, status] of refusals) expect((await add(handler, body)).status, JSON.stringify(body)).toBe(status);
    const { id } = (await add(customers.POST, { name: "Same book" })).data;
    expect((await call(customer.PATCH, "PATCH", { id, body: {} })).status).toBe(400);
    expect((await call(customer.PATCH, "PATCH", { id, body: { organization_id: other } })).status).toBe(400);

    expect((await add(classes.POST, { name: "North" })).status).toBe(201);
    const again = await add(classes.POST, { name: "North" });
    expect([again.status, again.error.code]).toEqual([409, "already_exists"]);
  });

  it("gives an item's stock on hand, and null when it isn't tracked", async () => {
    const plain = (await add(items.POST, { name: "Advice", income_account_id: sales, sale_price: 99.5 })).data;
    expect(plain).toMatchObject({ sale_price: 99.5, track_quantity: false, on_hand: null });
    const [{ id }] = await query(
      "insert into items (organization_id, name, income_account_id, track_quantity, quantity_on_hand) values ($1, 'Widget', $2, true, 7) returning id",
      [org, sales],
    );
    expect((await call(item.GET, "GET", { id })).data.on_hand).toBe(7);
  });

  it("takes payments on an invoice until it's paid, by hand and from the bank feed, then voids it", async () => {
    const customerId = (await add(customers.POST, { name: "Payer" })).data.id;
    const made = await add(invoices.POST, { customer_id: customerId, invoice_number: "INV-1", invoice_date: "2026-03-01", due_date: null, tax_rate: 0, lines: [line(sales, 100)] });
    expect(made.status).toBe(201);
    check(schemas.Created, made.data);
    const id = made.data.id;
    const read = async () => (await call(invoice.GET, "GET", { id })).data;
    const pay = (body: object) => call(payInvoice, "POST", { id, body: { payment_date: "2026-03-10", ...body } });
    expect(await read()).toMatchObject({ total: 100, balance_due: 100, status: "open" });

    for (const body of [
      { amount: 0, deposit_account_id: checking },
      { amount: 10.005, deposit_account_id: checking },
      { amount: 100.01, deposit_account_id: checking },
      { amount: 10 },
      { amount: 10, deposit_account_id: checking, payment_date: "2026-02-30" },
      { amount: 10, bank_transaction_id: newId() },
      // Fields that don't apply, or don't exist, aren't quietly dropped.
      { amount: 10, deposit_account_id: checking, foreign_amount: 9 },
      { amount: 10, deposit_account_id: checking, acount: 1 },
    ]) expect((await pay(body)).status, JSON.stringify(body)).toBe(400);
    expect((await read()).balance_due).toBe(100);

    const first = await pay({ amount: 40.1, deposit_account_id: checking });
    expect(first.status).toBe(201);
    check(schemas.InvoicePayment, first.data);
    expect(first.data.invoice_status).toBe("partial");
    expect(emitHook).toHaveBeenLastCalledWith("invoice_payment:recorded", { paymentId: first.data.id, invoiceId: id, invoiceStatus: "partial", orgId: org });
    expect((await read()).balance_due).toBe(59.9);

    const bankId = await deposit(59.9);
    expect((await pay({ bank_transaction_id: bankId })).data.invoice_status).toBe("paid");
    const paid = await read();
    check(schemas.Invoice, paid);
    expect([paid.status, paid.balance_due, paid.invoice_payments.length]).toEqual(["paid", 0, 2]);
    expect((await pay({ amount: 1, deposit_account_id: checking })).error.message).toMatch(/already paid/);

    expect((await list(invoices.GET, `&customer_id=${customerId}`)).data).toEqual([paid]);
    expect((await list(invoices.GET, `&customer_id=${newId()}`)).data).toEqual([]);

    expect((await call(voidInvoice, "POST", { id, body: {} })).data).toEqual({ id, status: "void" });
    expect(await read()).toMatchObject({ status: "void", balance_due: 0, invoice_payments: [] });
    expect(await query("select status from bank_transactions where id = $1", [bankId])).toEqual([{ status: "unreconciled" }]);
    expect((await call(voidInvoice, "POST", { id, body: {} })).status).toBe(409);
  });

  it("pays and voids a bill, one in another currency with its exchange loss", async () => {
    const vendor = await add(vendors.POST, { name: "Landlord", is_1099: true });
    check(schemas.Vendor, vendor.data);
    const made = await add(bills.POST, { vendor_id: vendor.data.id, bill_number: "B-1", bill_date: "2026-03-01", due_date: "2026-03-31", lines: [line(rent, 50)] });
    const id = made.data.id;
    const paid = await call(payBill, "POST", { id, body: { payment_date: "2026-03-10", amount: 50, payment_account_id: checking } });
    check(schemas.BillPayment, paid.data);
    const read = (await call(bill.GET, "GET", { id })).data;
    check(schemas.Bill, read);
    expect([read.status, read.total, read.balance_due]).toEqual(["paid", 50, 0]);
    expect((await call(voidBill, "POST", { id, body: {} })).status).toBe(200);

    const euros = await add(bills.POST, {
      vendor_id: vendor.data.id, bill_number: "B-2", bill_date: "2026-03-01", due_date: null, lines: [line(rent, 110)], currency: "EUR", exchange_rate: 1.1,
    });
    expect(euros.status).toBe(201);
    const payment = { payment_date: "2026-03-10", foreign_amount: 100, exchange_rate: 1.2, payment_account_id: checking };
    for (const extra of [{ amount: 100 }, { foreign_amount: 99.995 }]) {
      expect((await call(payBill, "POST", { id: euros.data.id, body: { ...payment, fx_account_id: fx, ...extra } })).status).toBe(400);
    }
    expect((await call(payBill, "POST", { id: euros.data.id, body: payment })).error.message).toMatch(/exchange gains and losses/);
    expect((await call(payBill, "POST", { id: euros.data.id, body: { ...payment, fx_account_id: fx } })).data.bill_status).toBe("paid");
    const settled = (await call(bill.GET, "GET", { id: euros.data.id })).data;
    check(schemas.Bill, settled);
    expect(settled).toMatchObject({ total: 110, balance_due: 0 });
  });

  it("refuses a book-currency payment through an account in another currency", async () => {
    const euroAccount = await createAccount(client, org, { type: "asset", name: "Euro Checking", accountNumber: "1020" });
    await query("update accounts set currency = 'EUR' where id = $1", [euroAccount]);
    const euroRow = async (amount: number) =>
      (
        await query(
          `insert into bank_transactions (organization_id, account_id, external_transaction_id, date, name, amount, status, exchange_rate)
           values ($1, $2, $3, '2026-03-10', 'EURO', $4, 'unreconciled', 1.1) returning id`,
          [org, euroAccount, newId(), amount],
        )
      )[0].id;
    const customerId = (await add(customers.POST, { name: "Euro payer" })).data.id;
    const vendorId = (await add(vendors.POST, { name: "Euro payee" })).data.id;
    const dated = { due_date: null, tax_rate: 0 };
    const sale = (await add(invoices.POST, { ...dated, customer_id: customerId, invoice_number: "INV-E", invoice_date: "2026-03-01", lines: [line(sales, 100)] })).data.id;
    const cost = (await add(bills.POST, { ...dated, vendor_id: vendorId, bill_number: "B-E", bill_date: "2026-03-01", lines: [line(rent, 100)] })).data.id;

    const payment_date = "2026-03-10";
    const answers = [
      await call(payInvoice, "POST", { id: sale, body: { payment_date, bank_transaction_id: await euroRow(100) } }),
      await call(payInvoice, "POST", { id: sale, body: { payment_date, amount: 100, deposit_account_id: euroAccount } }),
      await call(payBill, "POST", { id: cost, body: { payment_date, bank_transaction_id: await euroRow(-100) } }),
      await call(payBill, "POST", { id: cost, body: { payment_date, amount: 100, payment_account_id: euroAccount } }),
    ];
    for (const { status, error } of answers) {
      expect(status).toBe(400);
      expect(error.message).toMatch(/in the book's currency/);
    }
    expect((await call(invoice.GET, "GET", { id: sale })).data).toMatchObject({ status: "open", balance_due: 100 });
    expect((await call(bill.GET, "GET", { id: cost })).data).toMatchObject({ status: "open", balance_due: 100 });
  });

  it("lets a viewer read but not write, and a stranger do neither", async () => {
    const customerId = (await add(customers.POST, { name: "Guarded" })).data.id;
    const invoiceId = (await add(invoices.POST, { customer_id: customerId, invoice_number: "INV-9", invoice_date: "2026-03-01", due_date: null, tax_rate: 0, lines: [line(sales, 10)] })).data.id;
    const payment = { payment_date: "2026-03-10", amount: 10, deposit_account_id: checking };
    const attempts = async () => [
      (await add(customers.POST, { name: "X" })).status,
      (await call(customer.PATCH, "PATCH", { id: customerId, body: { name: "X" } })).status,
      (await call(payInvoice, "POST", { id: invoiceId, body: payment })).status,
      (await call(voidInvoice, "POST", { id: invoiceId, body: {} })).status,
    ];

    signIn(viewer);
    expect((await call(customer.GET, "GET", { id: customerId })).status).toBe(200);
    expect(await attempts()).toEqual([403, 403, 403, 403]);

    signIn(stranger);
    expect((await call(customer.GET, "GET", { id: customerId })).status).toBe(404);
    expect((await list(customers.GET)).data).toEqual([]);
    expect(await attempts()).toEqual([403, 404, 404, 404]);

    expect(await query("select name from customers where id = $1", [customerId])).toEqual([{ name: "Guarded" }]);
    expect(await query("select status from invoices where id = $1", [invoiceId])).toEqual([{ status: "open" }]);
  });

  it("answers every list as the OpenAPI document says", async () => {
    await query("insert into sales_tax_rates (organization_id, name, rate) values ($1, 'City', 1.5)", [org]);
    await deposit(5);
    const lists: [string, unknown][] = [
      ["Class", classes.GET], ["Customer", customers.GET], ["Vendor", vendors.GET], ["Item", items.GET], ["SalesTaxRate", rates.GET],
      ["Invoice", invoices.GET], ["Bill", bills.GET], ["Account", accounts.GET], ["Organization", organizations.GET],
      ["JournalEntry", entries.GET], ["BankTransaction", feed.GET],
    ];
    for (const [name, handler] of lists) {
      const { data } = await list(handler);
      expect(data.length, name).toBeGreaterThan(0);
      for (const row of data) check(schemas[name], row, name);
    }
  });
});
