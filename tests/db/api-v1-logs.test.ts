import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";
import { check, schemas } from "./api-schema";

// Mileage trips and hours over /api/v1, against the real database.
const session = vi.hoisted(() => ({ caller: null as unknown }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));
const emitHook = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/plugins/hooks", async (original) => ({ ...(await original<typeof import("@/lib/plugins/hooks")>()), emitHook }));

import * as trips from "@/app/api/v1/mileage-trips/route";
import * as trip from "@/app/api/v1/mileage-trips/[id]/route";
import { POST as bookTrips } from "@/app/api/v1/mileage-trips/book/route";
import * as hours from "@/app/api/v1/time-entries/route";
import * as hour from "@/app/api/v1/time-entries/[id]/route";
import { POST as invoiceHours } from "@/app/api/v1/time-entries/invoice/route";

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1 mileage and time", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string;
  let expense: string, equity: string, sales: string, customer: string, item: string;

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
  const book = (year: number) => add(bookTrips, { year, expense_account_id: expense, credit_account_id: equity });

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Logs");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    await createAccount(client, org, { type: "asset", name: "Accounts Receivable", accountNumber: "1200" });
    equity = await createAccount(client, org, { type: "equity", name: "Owner", accountNumber: "3000" });
    sales = await createAccount(client, org, { type: "revenue", name: "Sales", accountNumber: "4000" });
    expense = await createAccount(client, org, { type: "expense", name: "Car", accountNumber: "6000" });
    customer = (await query("insert into customers (organization_id, name) values ($1, 'Client') returning id", [org]))[0].id;
    item = (await query("insert into items (organization_id, name, income_account_id, sale_price) values ($1, 'Advice', $2, 100) returning id", [org, sales]))[0].id;
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("logs trips at the day's standard rate, books the year once, and keeps a booked trip as it is", async () => {
    const first = await add(trips.POST, { trip_date: "2026-03-01", miles: 10, purpose: "Visit" });
    expect(first.status).toBe(201);
    check(schemas.MileageTrip, first.data);
    expect(first.data).toMatchObject({ rate: 0.725, amount: 7.25, booked: false });
    const second = await add(trips.POST, { trip_date: "2026-03-05", miles: 20.5, rate: 1, purpose: "Visit", vehicle: "Van" });
    expect((await call(trip.PATCH, "PATCH", { id: second.data.id, body: { miles: 20 } })).data.amount).toBe(20);
    expect((await list(trips.GET, "&from=2026-03-02&to=2026-03-31")).data.map((t: { id: string }) => t.id)).toEqual([second.data.id]);
    expect((await list(trips.GET)).data.map((t: { trip_date: string }) => t.trip_date)).toEqual(["2026-03-05", "2026-03-01"]);

    const booked = await book(2026);
    expect(booked.status).toBe(201);
    check(schemas.TripsBooked, booked.data);
    expect(booked.data).toMatchObject({ trips: 2, miles: 30, amount: 27.25 });
    expect(await book(2026)).toMatchObject({ status: 409, error: { message: expect.stringMatching(/already booked/) } });
    const entry = booked.data.journal_entry_id;
    expect((await call(trip.GET, "GET", { id: first.data.id })).data).toMatchObject({ booked: true, journal_entry_id: entry });
    for (const attempt of [call(trip.PATCH, "PATCH", { id: first.data.id, body: { miles: 1 } }), call(trip.DELETE, "DELETE", { id: first.data.id })]) {
      const { status, error } = await attempt;
      expect([status, error.code]).toEqual([409, "booked"]);
    }

    // Voided, they're free again.
    await query("update journal_entries set status = 'void' where id = $1", [entry]);
    expect((await call(trip.DELETE, "DELETE", { id: first.data.id })).data).toEqual({ id: first.data.id, deleted: true });
    expect((await book(2026)).data).toMatchObject({ trips: 1, amount: 20 });
  });

  it("books trips only once when asked twice at the same moment", async () => {
    for (let i = 0; i < 60; i++) await query("insert into mileage_trips (organization_id, trip_date, miles, rate, purpose) values ($1, '2025-05-01', 1, 0.7, 'Visit')", [org]);
    const answers = await Promise.all([book(2025), book(2025)]);
    const made = answers.filter((a) => a.status === 201);
    expect(made.length).toBeLessThanOrEqual(1);
    const posted = await query(
      "select id from journal_entries where organization_id = $1 and entry_date = '2025-05-01' and status = 'posted'",
      [org],
    );
    expect(posted.length).toBe(made.length);
  });

  it("refuses accounts mileage can't be booked to, and bad trips", async () => {
    await add(trips.POST, { trip_date: "2024-05-01", miles: 5, purpose: "Visit" });
    for (const accounts of [
      { expense_account_id: sales, credit_account_id: equity },
      { expense_account_id: expense, credit_account_id: expense },
      { expense_account_id: expense, credit_account_id: newId() },
    ]) expect((await add(bookTrips, { year: 2024, ...accounts })).status).toBe(400);
    for (const bad of [{ miles: 0 }, { miles: 1.25 }, { purpose: " " }, { trip_date: "2026-02-30" }, { rate: -1 }, { booked: true }, { journal_entry_id: newId() }]) {
      expect((await add(trips.POST, { trip_date: "2026-04-01", miles: 5, purpose: "Visit", ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await list(trips.GET, "&from=soon")).status).toBe(400);
  });

  it("logs hours and invoices a customer's unbilled ones, once", async () => {
    const day = { work_date: "2026-03-01", customer_id: customer, item_id: item };
    const made = await add(hours.POST, { ...day, hours: 1.5 });
    expect(made.status).toBe(201);
    check(schemas.TimeEntry, made.data);
    expect(made.data).toMatchObject({ user_id: owner, billable: true, rate: null, invoiced: false });
    await add(hours.POST, { ...day, hours: 2, rate: 50 });
    await add(hours.POST, { ...day, hours: 3, billable: false });
    await add(hours.POST, { work_date: "2026-03-02", hours: 4 });
    expect((await list(hours.GET, `&customer_id=${customer}&billable=true`)).meta.total).toBe(2);
    for (const bad of [{ hours: 25 }, { hours: 1.005 }, { hours: "2" }, { customer_id: newId() }, { user_id: stranger }]) {
      expect((await add(hours.POST, { ...day, hours: 1, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }

    const bill = (number: string) => add(invoiceHours, { customer_id: customer, invoice_number: number, invoice_date: "2026-03-31", due_date: "2026-04-30" });
    const answers = await Promise.all([bill("T-1"), bill("T-2")]);
    const invoices = answers.filter((a) => a.status === 201);
    expect(invoices.length).toBeLessThanOrEqual(1);
    const invoice = invoices[0] ?? (await bill("T-3"));
    check(schemas.TimeInvoiced, invoice.data);
    expect(invoice.data.time_entries).toBe(2);
    expect(await query("select sum(l.amount)::float8 as total, count(distinct i.id)::int as invoices from invoices i join invoice_lines l on l.invoice_id = i.id where i.organization_id = $1 and i.status <> 'void'", [org])).toEqual([{ total: 250, invoices: 1 }]);

    expect(await bill("T-4")).toMatchObject({ status: 409, error: { message: expect.stringMatching(/No unbilled hours/) } });
    const locked = await call(hour.PATCH, "PATCH", { id: made.data.id, body: { hours: 9 } });
    expect([locked.status, locked.error.code]).toEqual([409, "booked"]);
    expect((await call(hour.GET, "GET", { id: made.data.id })).data).toMatchObject({ invoiced: true, invoice_id: invoice.data.id });
  });

  it("lets a viewer read but not write, and a stranger do neither", async () => {
    const tripId = (await add(trips.POST, { trip_date: "2023-01-01", miles: 1, purpose: "Visit" })).data.id;
    const hoursId = (await add(hours.POST, { work_date: "2023-01-01", hours: 1 })).data.id;
    const attempts = async () => [
      (await add(trips.POST, { trip_date: "2023-01-01", miles: 1, purpose: "X" })).status,
      (await call(trip.PATCH, "PATCH", { id: tripId, body: { miles: 9 } })).status,
      (await call(trip.DELETE, "DELETE", { id: tripId })).status,
      (await call(hour.DELETE, "DELETE", { id: hoursId })).status,
      (await book(2023)).status,
    ];
    signIn(viewer);
    expect((await call(trip.GET, "GET", { id: tripId })).status).toBe(200);
    expect(await attempts()).toEqual([403, 403, 403, 403, 403]);
    signIn(stranger);
    expect((await list(trips.GET)).data).toEqual([]);
    expect((await attempts()).every((s) => s >= 400)).toBe(true);
    expect(await query("select miles::float8 as miles from mileage_trips where id = $1", [tripId])).toEqual([{ miles: 1 }]);
  });
});
