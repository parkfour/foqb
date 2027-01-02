import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { Client } from "pg";
import { createAccount, createOrg, newId } from "./helpers";
import { removeBooks } from "./rest";

// Every kind of record that points at a customer, an item or an account
// without going when it does: delete_organization has to remove it first.
let client: Client;
beforeAll(async () => {
  client = new Client({ connectionString: inject("databaseUrl") });
  await client.connect();
});
afterAll(() => client.end());

it("deletes a book that has one of everything", async () => {
  const org = await createOrg(client, "Everything");
  const account = (type: "asset" | "equity" | "revenue", name: string, accountNumber: string) => createAccount(client, org, { type, name, accountNumber });
  const cash = await account("asset", "Checking", "1010");
  const receivable = await account("asset", "Accounts Receivable", "1200");
  const sales = await account("revenue", "Sales", "4000");
  const insert = async (table: string, values: Record<string, unknown>): Promise<string> => {
    const row: Record<string, unknown> = { id: newId(), organization_id: org, ...values };
    const columns = Object.keys(row).filter((c) => row[c] !== undefined);
    await client.query(`insert into ${table} (${columns.join(", ")}) values (${columns.map((_, i) => `$${i + 1}`).join(", ")})`, columns.map((c) => row[c]));
    return row.id as string;
  };
  const customer = await insert("customers", { name: "Client" });
  const item = await insert("items", { name: "Advice", income_account_id: sales });
  const estimate = await insert("estimates", { customer_id: customer, estimate_number: "E-1", estimate_date: "2026-03-01" });
  await insert("estimate_lines", { estimate_id: estimate, item_id: item, account_id: sales, unit_price: 5 });
  const entry = await insert("journal_entries", { entry_date: "2026-03-01", status: "draft" });
  const memo = await insert("credit_memos", { customer_id: customer, memo_number: "C-1", memo_date: "2026-03-01", total: 5, ar_account_id: receivable, journal_entry_id: entry });
  await insert("credit_memo_lines", { credit_memo_id: memo, account_id: sales, amount: 5 });
  await insert("time_entries", { customer_id: customer, item_id: item, work_date: "2026-03-01", hours: 1 });
  await insert("mileage_trips", { trip_date: "2026-03-01", miles: 1, rate: 1, purpose: "Visit" });
  await insert("sales_tax_rates", { name: "City", rate: 1, account_id: sales });
  const security = await insert("securities", { symbol: "ABC", name: "ABC" });
  await insert("investment_trades", { account_id: cash, security_id: security, trade_date: "2026-03-01", kind: "buy", quantity: 1, price: 1 });
  const cls = await insert("classes", { name: "North" });
  const recurring = await insert("recurring_journal_entries", { name: "Rent", frequency: "monthly", next_date: "2026-04-01", anchor_day: 1 });
  await insert("recurring_journal_entry_lines", { recurring_journal_entry_id: recurring, account_id: cash, debit: 1, class_id: cls });
  await client.query("insert into organization_stripe_settings (organization_id, secret_key, deposit_account_id) values ($1, 'x', $2)", [org, cash]);

  await removeBooks(client, [org], []);
  expect((await client.query("select id from organizations where id = $1", [org])).rows).toEqual([]);
});
