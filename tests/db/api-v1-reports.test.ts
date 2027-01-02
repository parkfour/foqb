import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";

// The business reports over /api/v1, against the real database.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));
const emitHook = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/plugins/hooks", async (original) => ({ ...(await original<typeof import("@/lib/plugins/hooks")>()), emitHook }));
// Reports must read with the token's client, never the browser session's.
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => {
    throw new Error("no browser session here");
  },
}));

import { GET as report } from "@/app/api/v1/reports/[name]/route";
import { createInvoice } from "@/lib/ar/create-invoice";
import { createBill } from "@/lib/ar/create-bill";
import { recordPayment } from "@/lib/ar/record-payment";

describe("/api/v1 business reports", () => {
  let client: Client;
  let org: string, other: string, owner: string, stranger: string;
  let checking: string, sales: string, rent: string, payable: string, customer: string, vendor: string, tax: string, north: string, invoiceId: string;

  const query = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
  const signIn = (userId: string) => {
    session.caller = { supabase: restClientAs(userId), userId, tokenId: "t", scopes: ["read"] };
  };
  async function get(name: string, search = "") {
    const res = await report(new NextRequest(`http://localhost/api/v1/reports/${name}?organization_id=${org}${search}`), {
      params: Promise.resolve({ name }),
    });
    return { status: res.status, ...(await res.json()) };
  }

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Reports");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, other, stranger, "owner");
    checking = await createAccount(client, org, { type: "asset", name: "Checking", accountNumber: "1010" });
    await createAccount(client, org, { type: "asset", name: "Accounts Receivable", accountNumber: "1200" });
    await createAccount(client, org, { type: "liability", name: "Accounts Payable", accountNumber: "2000" });
    payable = await createAccount(client, org, { type: "liability", name: "Sales Tax Payable", accountNumber: "2200" });
    sales = await createAccount(client, org, { type: "revenue", name: "Sales", accountNumber: "4000" });
    rent = await createAccount(client, org, { type: "expense", name: "Rent", accountNumber: "6000" });
    customer = (await query("insert into customers (organization_id, name) values ($1, 'Client') returning id", [org]))[0].id;
    vendor = (await query("insert into vendors (organization_id, name, is_1099) values ($1, 'Landlord', true) returning id", [org]))[0].id;
    tax = (await query("insert into sales_tax_rates (organization_id, name, rate, account_id) values ($1, 'City', 10, $2) returning id", [org, payable]))[0].id;
    north = (await query("insert into classes (organization_id, name) values ($1, 'North') returning id", [org]))[0].id;

    const supabase = restClientAs(owner);
    const made = async <T extends object>(result: Promise<T | { error: string }>): Promise<T> => {
      const value = await result;
      if ("error" in value && value.error) throw new Error(String(value.error));
      return value as T;
    };
    const line = (account_id: string, unit_price: number) => ({ item_id: null, account_id, description: "", quantity: 1, unit_price });
    const invoice = await made(
      createInvoice(
        supabase,
        { organization_id: org, customer_id: customer, invoice_number: "I-1", invoice_date: "2026-03-01", due_date: "2026-03-31", tax_rate: 0, tax_rate_ids: [tax], class_id: north, lines: [line(sales, 1000)] },
        owner,
      ),
    );
    invoiceId = (invoice as { id: string }).id;
    await made(recordPayment(supabase, owner, "invoice", invoiceId, { payment_date: "2026-03-20", amount: 100, account_id: checking } as never));
    const bill = await made(
      createBill(supabase, { organization_id: org, vendor_id: vendor, bill_number: "B-1", bill_date: "2026-03-01", due_date: "2026-03-15", lines: [line(rent, 2500)] } as never, owner),
    );
    await made(recordPayment(supabase, owner, "bill", (bill as { id: string }).id, { payment_date: "2026-03-10", amount: 2100, account_id: checking } as never));
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("ages what customers owe and what's owed to vendors", async () => {
    const owed = (await get("ar-aging", "&as_of=2026-05-10")).data;
    expect(owed).toMatchObject({ as_of: "2026-05-10", total: 1000 });
    expect(owed.rows).toEqual([
      { id: invoiceId, number: "I-1", party_id: customer, party_name: "Client", due_date: "2026-03-31", remaining: 1000, days_overdue: 40, bucket: "31-60", is_credit: false },
    ]);
    expect(owed.buckets).toContainEqual({ bucket: "31-60", remaining: 1000 });
    expect((await get("ap-aging", "&as_of=2026-03-16")).data).toMatchObject({ total: 400, rows: [{ party_id: vendor, bucket: "1-30", remaining: 400 }] });
    expect((await get("ap-aging")).status).toBe(200);
  });

  it("gives sales tax, income by class, cash flow and 1099 totals", async () => {
    const march = "&start=2026-03-01&end=2026-03-31";
    expect((await get("sales-tax", march)).data).toEqual({
      rows: [{ key: tax, name: "City", account_id: payable, taxable_sales: 1000, collected: 100 }],
      accounts: [{ account_id: payable, name: "Sales Tax Payable", paid: 0, owed: 100 }],
    });
    const byClass = (await get("income-statement-by-class", march)).data;
    expect(byClass.columns).toEqual([{ key: north, name: "North" }, { key: "", name: "Unclassified" }]);
    expect(byClass.rows.find((r: { account_id: string }) => r.account_id === sales).amounts).toEqual({ [north]: 1000 });
    const flow = (await get("cash-flow-statement", march)).data;
    expect(flow).toMatchObject({ net_income: -1500, cash_at_start: 0, cash_at_end: -2000, difference: 0 });
    expect((await get("form-1099", "&year=2026")).data).toEqual({
      year: 2026,
      threshold: 2000,
      vendors: [{ vendor_id: vendor, name: "Landlord", address: null, paid: 2100, by_card: 0, meets_threshold: true }],
    });
  });

  it("counts every invoice, past the 1,000 the database gives at a time", async () => {
    await query(
      `with i as (
         insert into invoices (organization_id, customer_id, invoice_number, invoice_date, status, tax_amount)
         select $1, $2, 'M-' || n, '2025-06-01', 'open', 1 from generate_series(1, 1100) n returning id
       ) insert into invoice_lines (invoice_id, account_id, quantity, unit_price, amount) select id, $3, 1, 10, 10 from i`,
      [org, customer, sales],
    );
    expect((await get("ar-aging", "&as_of=2025-12-31")).data.total).toBe(12100);
    expect((await get("sales-tax", "&start=2025-06-01&end=2025-06-30")).data.rows).toMatchObject([{ key: "single", taxable_sales: 11000, collected: 1100 }]);
  });

  it("refuses missing dates, and a book that isn't theirs", async () => {
    for (const [name, search] of [["sales-tax", "&start=2026-03-01"], ["cash-flow-statement", ""], ["form-1099", ""], ["form-1099", "&year=next"], ["ar-aging", "&as_of=soon"]]) {
      expect((await get(name, search)).status, name).toBe(400);
    }
    expect((await get("nope")).status).toBe(404);
    signIn(stranger);
    for (const [name, search] of [["ar-aging", ""], ["ap-aging", ""], ["sales-tax", "&start=2026-03-01&end=2026-03-31"], ["cash-flow-statement", "&start=2026-03-01&end=2026-03-31"], ["income-statement-by-class", "&start=2026-03-01&end=2026-03-31"], ["form-1099", "&year=2026"]]) {
      expect((await get(name, search)).status, name).toBe(403);
    }
  });
});
