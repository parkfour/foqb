import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs, restClientAsService } from "./rest";
import { check, schemas } from "./api-schema";

// The endpoints plugins add, against the real database; only Stripe and the
// mail server are stand-ins.
const mocks = vi.hoisted(() => ({ caller: null as unknown, sendMail: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}), makeLink: vi.fn(), limit: vi.fn(async () => true) }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => mocks.caller,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => restClientAsService() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => {
    throw new Error("no browser session here");
  },
}));
vi.mock("@/lib/auth/rate-limit", () => ({ checkRateLimit: mocks.limit }));
vi.mock("@/plugins/email-invoices/mailer", async (original) => ({ ...(await original<typeof import("@/plugins/email-invoices/mailer")>()), sendMail: mocks.sendMail }));
vi.mock("@/plugins/stripe-payments/stripe", async (original) => ({
  ...(await original<typeof import("@/plugins/stripe-payments/stripe")>()),
  createPaymentLink: mocks.makeLink,
  deactivatePaymentLink: async () => {},
}));

import { GET as listPlugins } from "@/app/api/v1/plugins/route";
import { GET, POST } from "@/app/api/v1/plugins/[plugin]/[...path]/route";
import { encryptToken } from "@/lib/crypto/token-encryption";
import { setOrgPluginConfig } from "@/lib/plugins/settings";

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1/plugins", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string;
  let invoice: string, theirInvoice: string, checking: string, note: string;

  const query = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
  const signIn = (userId: string) => {
    mocks.caller = { supabase: restClientAs(userId), userId, tokenId: "t", scopes: ["read", "write"] };
  };
  async function call(method: "GET" | "POST", url: string, body: object = {}, book = org) {
    const [path, search = ""] = url.split("?");
    const [plugin, ...rest] = path.split("/");
    const req = new NextRequest(`http://localhost/api/v1/plugins/${path}?organization_id=${book}&${search}`, {
      method,
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
    const handler = (method === "GET" ? GET : POST) as unknown as Handler;
    const res = await handler(req, { params: Promise.resolve({ plugin, path: rest }) as unknown as Promise<never> });
    return { status: res.status, ...(await res.json()) };
  }
  const turn = (book: string, user: string, plugin: string, enabled: boolean) => setOrgPluginConfig(restClientAs(user), book, plugin, { enabled });

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Plugins");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");

    const newInvoice = async (book: string) => {
      const sales = await createAccount(client, book, { type: "revenue", name: "Sales", accountNumber: "4000" });
      const customer = (await query("insert into customers (organization_id, name, email) values ($1, 'Client', 'client@example.com') returning id", [book]))[0].id;
      const id = (await query("insert into invoices (organization_id, customer_id, invoice_number, invoice_date, status) values ($1, $2, 'I-1', '2026-03-01', 'open') returning id", [book, customer]))[0].id;
      await query("insert into invoice_lines (invoice_id, account_id, quantity, unit_price, amount) values ($1, $2, 1, 100, 100)", [id, sales]);
      return id as string;
    };
    invoice = await newInvoice(org);
    theirInvoice = await newInvoice(other);
    checking = await createAccount(client, org, { type: "asset", name: "Checking", accountNumber: "1010" });
    const receivable = await createAccount(client, org, { type: "asset", name: "Note", accountNumber: "1500" });
    const interest = await createAccount(client, org, { type: "revenue", name: "Interest", accountNumber: "4100" });
    note = (
      await query(
        `insert into mortgage_notes (organization_id, name, borrower_name, borrower_tin_encrypted, origination_date, original_principal, annual_rate, term_months, first_payment_date, payment_amount, escrow_amount, match_text, note_account_id, interest_account_id)
         values ($1, 'Elm St', 'Bo Rower', $2, '2026-01-01', 1000, 12, 12, '2026-02-01', 100, 0, 'ROWER', $3, $4) returning id`,
        [org, encryptToken("123-45-6789"), receivable, interest],
      )
    )[0].id;
    for (const plugin of ["stripe-payments", "email-invoices", "mortgage-notes"]) await turn(org, owner, plugin, true);
    await turn(other, stranger, "stripe-payments", true);
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    signIn(owner);
    vi.clearAllMocks();
  });

  it("lists the plugins on in a book, with their endpoints", async () => {
    const list = async () => {
      const res = await (listPlugins as unknown as Handler)(new NextRequest(`http://localhost/x?organization_id=${org}`), { params: Promise.resolve({}) as Promise<never> });
      return { status: res.status, ...(await res.json()) };
    };
    const { data } = await list();
    check(schemas.Plugins, data);
    expect(data.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(["stripe-payments", "email-invoices", "mortgage-notes"]));
    expect(data.map((p: { id: string }) => p.id)).not.toContain("property-values");
    expect(data.find((p: { id: string }) => p.id === "mortgage-notes").endpoints[0]).toMatchObject({ method: "GET", path: "/api/v1/plugins/mortgage-notes/notes", access: "writer" });
    signIn(stranger);
    expect((await list()).status).toBe(403);
  });

  it("answers only where the plugin is on, and only what it has", async () => {
    expect((await call("GET", "property-values/values")).error.code).toBe("plugin_off");
    // Needs its disclaimer acknowledged, whatever the book's switch says.
    await turn(org, owner, "eu-vat", true);
    expect((await call("GET", "eu-vat/summary?start=2026-01-01&end=2026-03-31")).error.code).toBe("plugin_off");
    for (const name of ["nope", "constructor", "__proto__"]) expect((await call("GET", `${name}/x`)).status, name).toBe(404);
    expect((await call("GET", "mortgage-notes/nope")).error.code).toBe("not_found");
    expect((await call("POST", "mortgage-notes/notes")).status).toBe(404);

    signIn(stranger);
    expect((await call("GET", `stripe-payments/invoices/${invoice}/payment-link`)).status).toBe(403);
    expect((await call("GET", `stripe-payments/invoices/${invoice}/payment-link`, {}, other)).status).toBe(404);
  });

  it("makes a payment link once, for an invoice in the book", async () => {
    const link = `stripe-payments/invoices/${invoice}/payment-link`;
    expect((await call("GET", link)).data).toEqual({ is_set_up: false, link: null });
    expect((await call("POST", link)).error.code).toBe("not_set_up");
    await query("insert into organization_stripe_settings (organization_id, secret_key, deposit_account_id) values ($1, $2, $3)", [org, encryptToken("sk_test_1234567890ab"), checking]);

    mocks.makeLink.mockRejectedValueOnce(new Error("Stripe: no"));
    expect(await call("POST", link)).toMatchObject({ status: 502, error: { code: "stripe_failed" } });
    mocks.makeLink.mockResolvedValue({ id: "pl_1", url: "https://buy.stripe.com/1" });
    expect((await call("POST", link)).data).toEqual({ url: "https://buy.stripe.com/1", amount: 100, status: "open" });
    expect((await call("POST", link)).data.url).toBe("https://buy.stripe.com/1");
    expect(mocks.makeLink).toHaveBeenCalledTimes(2);
    expect(mocks.makeLink.mock.calls[1][1]).toMatchObject({ amount: 100, currency: "USD", invoiceId: invoice });

    expect((await call("POST", `stripe-payments/invoices/${theirInvoice}/payment-link`)).status).toBe(404);
    signIn(viewer);
    expect((await call("GET", link)).data).toMatchObject({ is_set_up: true, link: { amount: 100 } });
    expect((await call("POST", link)).status).toBe(403);
  });

  it("emails an invoice with its PDF", async () => {
    const emails = `email-invoices/invoices/${invoice}/emails`;
    expect((await call("POST", emails)).error.code).toBe("not_set_up");
    await query(
      "insert into organization_smtp_settings (organization_id, host, port, username, password_encrypted, from_address) values ($1, 'smtp.example.com', 587, 'u', $2, 'me@example.com')",
      [org, encryptToken("pw")],
    );
    expect((await call("POST", emails)).data).toEqual({ invoice_id: invoice, sent_to: "client@example.com", subject: "Invoice I-1" });
    const mail = mocks.sendMail.mock.calls[0][1] as { fromName: string; text: string; attachment: { filename: string; content: Buffer } };
    expect(mail).toMatchObject({ fromName: "API Plugins", attachment: { filename: "Invoice-I-1.pdf" } });
    expect(mail.text).toContain("$100.00");
    expect(mail.attachment.content.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await call("GET", emails)).data).toEqual([{ sent_to: "client@example.com", subject: "Invoice I-1", sent_at: expect.any(String) }]);

    for (const bad of [{ to: "a@b.co, c@d.co" }, { to: 5 }, { subject: "a\nBcc: x" }]) expect((await call("POST", emails, bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await call("POST", `email-invoices/invoices/${theirInvoice}/emails`)).status).toBe(404);
    mocks.limit.mockResolvedValueOnce(false);
    expect((await call("POST", emails)).status).toBe(429);
    signIn(viewer);
    expect((await call("POST", emails)).status).toBe(403);
    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
  });

  it("gives mortgage notes to those who can write, without whole taxpayer ids", async () => {
    const { data } = await call("GET", "mortgage-notes/notes");
    expect(data).toMatchObject([{ id: note, borrower_name: "Bo Rower", annual_rate: 12, balance: 0, borrower_tin_last4: "6789" }]);
    const form = await call("GET", `mortgage-notes/notes/${note}/form-1098?year=2026`);
    expect(form.data).toMatchObject({ year: 2026, interest_received: 0, principal_outstanding: 1000, borrower: { name: "Bo Rower", tin_last4: "6789" } });
    expect(JSON.stringify(form)).not.toContain("123-45");
    expect((await call("GET", `mortgage-notes/notes/${note}/form-1098`)).status).toBe(400);
    expect((await call("GET", `mortgage-notes/notes/${newId()}/form-1098?year=2026`)).status).toBe(404);
    expect((await call("POST", `mortgage-notes/notes/${note}/book-payments`)).data).toEqual({ booked: 0 });
    signIn(viewer);
    expect((await call("GET", "mortgage-notes/notes")).status).toBe(403);
  });

  it("changes nothing in a suspended book, which its owner can still read", async () => {
    await query("update organizations set suspended_at = now(), status = 'suspended' where id = $1", [org]);
    try {
      expect((await call("GET", "mortgage-notes/notes")).status).toBe(200);
      expect((await call("POST", `email-invoices/invoices/${invoice}/emails`)).status).toBe(403);
      expect((await call("POST", `stripe-payments/invoices/${invoice}/payment-link`)).status).toBe(403);
      expect(mocks.sendMail).not.toHaveBeenCalled();
    } finally {
      await query("update organizations set suspended_at = null, status = 'active' where id = $1", [org]);
    }
  });

  it("gives property values and the VAT summary once their plugins are on", async () => {
    await turn(org, owner, "property-values", true);
    await query("insert into properties (organization_id, name, kind, estimated_value) values ($1, 'Home', 'real_estate', 300000)", [org]);
    expect((await call("GET", "property-values/values")).data).toMatchObject({ source: "fhfa", refreshed_at: null, rows: [{ kind: "property", name: "Home", estimated_value: 300000 }, { kind: "note" }] });
    expect((await call("POST", "property-values/refresh")).data).toEqual({ refreshed: true, updated: 0, missed: 0 });
    signIn(viewer);
    expect((await call("GET", "property-values/values")).data.rows).toHaveLength(1);

    signIn(owner);
    const { euVatServer } = await import("@/plugins/eu-vat/server");
    const summary = euVatServer.api![0];
    const range: Record<string, string> = { start: "2026-01-01", end: "2026-03-31" };
    const request = { supabase: restClientAs(owner), userId: owner, organizationId: org, role: "owner" as const, params: {}, query: (k: string) => range[k] ?? null, json: async () => ({}) };
    expect((await summary.run(request)).data).toMatchObject({ no_vat: 100, output_vat: 0, due: 0 });
    await expect(summary.run({ ...request, query: () => null })).rejects.toThrow(/dates/);
  });
});
