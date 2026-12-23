import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { Client } from "pg";
import { addMember, asUser, createAccount, createCustomer, createOrg, createUser, createVendor, newId } from "./helpers";

describe("currencies on lines, invoices and bills (20260101000104)", () => {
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
    const bank = await createAccount(client, org, { type: "asset", name: "Checking" });
    const ar = await createAccount(client, org, { type: "asset", name: "Accounts Receivable" });
    const ap = await createAccount(client, org, { type: "liability", name: "Accounts Payable" });
    const sales = await createAccount(client, org, { type: "revenue", name: "Sales" });
    const meals = await createAccount(client, org, { type: "expense", name: "Meals" });
    const fx = await createAccount(client, org, { type: "revenue", name: "Exchange gain/loss" });
    const eurBank = await createAccount(client, org, { type: "asset", name: "Euro account" });
    await client.query("update accounts set currency = 'EUR' where id = $1", [eurBank]);
    return { org, owner, bank, ar, ap, sales, meals, fx, eurBank };
  }

  const post = (org: string, lines: object[]) =>
    client.query("select post_journal_entry($1, '2026-03-01', 'Test', $2::jsonb) as id", [org, JSON.stringify(lines)]);

  it("records what a dollar line was in another currency, and checks it", async () => {
    const b = await book();
    await asUser(client, b.owner);
    const { rows } = await post(b.org, [
      { account_id: b.meals, debit: 45.36, credit: 0, foreign_currency: "eur", foreign_amount: 42, exchange_rate: 1.08 },
      { account_id: b.bank, debit: 0, credit: 45.36 },
    ]);
    expect(
      (await client.query("select foreign_currency, foreign_amount::float, exchange_rate::float from journal_lines where journal_entry_id = $1 and account_id = $2", [rows[0].id, b.meals])).rows[0],
    ).toEqual({ foreign_currency: "EUR", foreign_amount: 42, exchange_rate: 1.08 });

    await refused("select post_journal_entry($1, '2026-03-01', 'x', $2::jsonb)", [
      b.org, JSON.stringify([{ account_id: b.meals, debit: 5, foreign_amount: 4 }, { account_id: b.bank, credit: 5 }]),
    ], /says which currency/);
    await refused("select post_journal_entry($1, '2026-03-01', 'x', $2::jsonb)", [
      b.org, JSON.stringify([{ account_id: b.meals, debit: 5, foreign_currency: "USD", foreign_amount: 5 }, { account_id: b.bank, credit: 5 }]),
    ], /already in USD/);
    await refused("select post_journal_entry($1, '2026-03-01', 'x', $2::jsonb)", [
      b.org, JSON.stringify([{ account_id: b.eurBank, debit: 5, foreign_currency: "GBP", foreign_amount: 4 }, { account_id: b.bank, credit: 5 }]),
    ], /is in EUR, not GBP/);
    await client.query("RESET ROLE");
  });

  it("books a realized exchange gain when a euro invoice is paid at a better rate, partly then in full", async () => {
    const b = await book();
    const invoice = newId();
    await client.query(
      "insert into invoices (id, organization_id, customer_id, invoice_number, invoice_date, status, tax_amount, currency, exchange_rate) values ($1, $2, $3, 'E-1', '2026-03-01', 'open', 0, 'EUR', 1.10)",
      [invoice, b.org, await createCustomer(client, b.org)],
    );
    // €1,000 at 1.10: $1,100 in AR.
    await client.query("insert into invoice_lines (invoice_id, account_id, quantity, unit_price, amount) values ($1, $2, 1, 1100, 1100)", [invoice, b.sales]);
    await asUser(client, b.owner);

    const first = (
      await client.query("select record_foreign_invoice_payment($1, '2026-03-20', 400, 1.12, $2, $3, $4) as r", [invoice, b.bank, b.ar, b.fx])
    ).rows[0].r;
    expect(first).toMatchObject({ status: "partial", gain: 8 });
    await refused("select record_foreign_invoice_payment($1, '2026-03-21', 700, 1.12, $2, $3, $4)", [invoice, b.bank, b.ar, b.fx], /more than the 600.00 left/);
    const last = (
      await client.query("select record_foreign_invoice_payment($1, '2026-03-25', 600, 1.05, $2, $3, $4) as r", [invoice, b.bank, b.ar, b.fx])
    ).rows[0].r;
    expect(last).toMatchObject({ status: "paid", gain: -30 });

    const balance = async (account: string) =>
      Number((await client.query("select coalesce(sum(debit - credit), 0) as b from journal_lines where account_id = $1", [account])).rows[0].b);
    expect(await balance(b.bank)).toBe(448 + 630);
    expect(await balance(b.ar)).toBe(-1100); // the invoice's own entry isn't posted in this test
    expect(await balance(b.fx)).toBe(22); // gain 8, loss 30: a net debit of 22
    expect(
      (await client.query("select sum(amount)::float as s from invoice_payments where invoice_id = $1", [invoice])).rows[0].s,
    ).toBe(1100);

    await refused("select record_foreign_invoice_payment($1, '2026-03-26', 1, 1.05, $2, $3, $4)", [invoice, b.bank, b.ar, b.fx], /already paid/);
    await client.query("RESET ROLE");
  });

  it("books a realized loss when a euro bill costs more to pay, and refuses a euro bank account", async () => {
    const b = await book();
    const bill = newId();
    await client.query(
      "insert into bills (id, organization_id, vendor_id, bill_number, bill_date, status, currency, exchange_rate) values ($1, $2, $3, 'B-1', '2026-03-01', 'open', 'EUR', 1.10)",
      [bill, b.org, await createVendor(client, b.org)],
    );
    await client.query("insert into bill_lines (bill_id, account_id, quantity, unit_price, amount) values ($1, $2, 1, 550, 550)", [bill, b.meals]);
    await asUser(client, b.owner);
    await refused("select record_foreign_bill_payment($1, '2026-03-20', 500, 1.12, $2, $3, $4)", [bill, b.eurBank, b.ap, b.fx], /account in the book's currency/);
    await refused("select record_foreign_bill_payment($1, '2026-03-20', 500, 1.12, $2, $3, null)", [bill, b.bank, b.ap], /gains and losses/);
    const r = (await client.query("select record_foreign_bill_payment($1, '2026-03-20', 500, 1.12, $2, $3, $4) as r", [bill, b.bank, b.ap, b.fx])).rows[0].r;
    expect(r).toMatchObject({ status: "paid", loss: 10 });
    const { rows } = await client.query(
      `select a.name, jl.debit::float, jl.credit::float, jl.foreign_currency from journal_lines jl join accounts a on a.id = jl.account_id
        join bill_payments bp on bp.journal_entry_id = jl.journal_entry_id where bp.bill_id = $1 order by a.name`,
      [bill],
    );
    expect(rows).toEqual([
      { name: "Accounts Payable", debit: 550, credit: 0, foreign_currency: null },
      { name: "Checking", debit: 0, credit: 560, foreign_currency: "EUR" },
      { name: "Exchange gain/loss", debit: 10, credit: 0, foreign_currency: null },
    ]);
    await client.query("RESET ROLE");
  });

  it("keeps a document's currency different from the book's, with a rate", async () => {
    const b = await book();
    const customer = await createCustomer(client, b.org);
    await refused(
      "insert into invoices (organization_id, customer_id, invoice_number, invoice_date, currency, exchange_rate) values ($1, $2, 'X', current_date, 'USD', 1)",
      [b.org, customer],
      /already in USD/,
    );
    await refused(
      "insert into invoices (organization_id, customer_id, invoice_number, invoice_date, currency) values ($1, $2, 'X', current_date, 'EUR')",
      [b.org, customer],
      /invoices_currency_rate/,
    );
  });

  it("lets anyone signed in read cached rates, and nobody but the server write them", async () => {
    const b = await book();
    await client.query("insert into exchange_rates (base_currency, quote_currency, rate_date, rate, source) values ('EUR', 'USD', '2026-03-02', 1.0842, 'ECB')");
    await asUser(client, b.owner);
    expect((await client.query("select rate::float from exchange_rates where rate_date = '2026-03-02'")).rows).toEqual([{ rate: 1.0842 }]);
    await refused("insert into exchange_rates (base_currency, quote_currency, rate_date, rate, source) values ('GBP', 'USD', '2026-03-02', 1.3, 'me')", [], /row-level security/);
    await client.query("RESET ROLE");
  });

  it("restores foreign line, document and payment details", async () => {
    const orgId = newId();
    const cash = newId();
    const meals = newId();
    const customer = newId();
    const invoice = newId();
    const entryId = newId();
    const snapshot = {
      organization: { id: orgId, name: "Restored", workspace_type: "business" },
      accounts: [
        { id: cash, account_number: "1000", name: "Cash", type: "asset", is_active: true },
        { id: meals, account_number: "6000", name: "Meals", type: "expense", is_active: true },
      ],
      journal_entries: [
        {
          id: entryId, entry_date: "2026-02-01", memo: "Dinner", status: "posted",
          journal_lines: [
            { id: newId(), account_id: meals, debit: 45.36, credit: 0, foreign_currency: "EUR", foreign_amount: 42, exchange_rate: 1.08 },
            { id: newId(), account_id: cash, debit: 0, credit: 45.36 },
          ],
        },
      ],
      customers: [{ id: customer, name: "Anna", is_active: true }],
      invoices: [{ id: invoice, customer_id: customer, invoice_number: "E-1", invoice_date: "2026-02-01", status: "open", tax_rate: 0, tax_amount: 0,
        currency: "EUR", exchange_rate: 1.1, invoice_lines: [] }],
      vendors: [], bills: [], invoice_payments: [], bill_payments: [], items: [],
      inventory_items: [], fixed_assets: [], recurring_invoices: [], recurring_bills: [], bank_transactions: [],
      bank_reconciliations: [],
    };
    const user = await createUser(client, "fx-restorer@example.com");
    await asUser(client, user);
    await client.query("select restore_organization($1)", [JSON.stringify(snapshot)]);
    await client.query("RESET ROLE");
    expect((await client.query("select foreign_currency from journal_lines where journal_entry_id = $1 and account_id = $2", [entryId, meals])).rows).toEqual([
      { foreign_currency: "EUR" },
    ]);
    expect((await client.query("select currency, exchange_rate::float from invoices where id = $1", [invoice])).rows[0]).toEqual({ currency: "EUR", exchange_rate: 1.1 });
  });
});
