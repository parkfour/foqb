import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { addMember, createAccount, createOrg, createUser, newId } from "./helpers";
import { removeBooks, restClientAs } from "./rest";

// Files over /api/v1, against the real database.
const session = vi.hoisted(() => ({ caller: null as unknown, notes: vi.fn(async () => ["VAT no. 123"]) }));
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  authenticate: async () => session.caller,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => null }));
vi.mock("@/lib/plugins/server-loader", () => ({ invoiceNotes: session.notes }));

import { GET as attachments } from "@/app/api/v1/attachments/route";
import { GET as exportBook } from "@/app/api/v1/organizations/[id]/export/route";
import { GET as invoicePdf } from "@/app/api/v1/invoices/[id]/pdf/route";

type Handler = (req: NextRequest, route: { params: Promise<never> }) => Promise<Response>;

describe("/api/v1 files", () => {
  let client: Client;
  let org: string, other: string, owner: string, viewer: string, stranger: string, invoice: string, customer: string;

  const query = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
  const signIn = (userId: string) => {
    session.caller = { supabase: restClientAs(userId), userId, tokenId: "t", scopes: ["read"] };
  };
  const get = (handler: unknown, params: Record<string, string>, search = "") =>
    (handler as Handler)(new NextRequest(`http://localhost/api/v1/x${search}`), { params: Promise.resolve(params) as Promise<never> });

  beforeAll(async () => {
    client = new Client({ connectionString: inject("databaseUrl") });
    await client.connect();
    owner = await createUser(client, `o-${newId()}@example.com`);
    viewer = await createUser(client, `v-${newId()}@example.com`);
    stranger = await createUser(client, `s-${newId()}@example.com`);
    org = await createOrg(client, "API Files");
    other = await createOrg(client, "Not Theirs");
    await addMember(client, org, owner, "owner");
    await addMember(client, org, viewer, "viewer");
    await addMember(client, other, stranger, "owner");
    const sales = await createAccount(client, org, { type: "revenue", name: "Sales", accountNumber: "4000" });
    customer = (await query("insert into customers (organization_id, name) values ($1, 'Client') returning id", [org]))[0].id;
    invoice = (await query("insert into invoices (organization_id, customer_id, invoice_number, invoice_date, status) values ($1, $2, 'I-1', '2026-03-01', 'open') returning id", [org, customer]))[0].id;
    await query("insert into invoice_lines (invoice_id, account_id, quantity, unit_price, amount) values ($1, $2, 1, 100, 100)", [invoice, sales]);
  });
  afterAll(async () => {
    await removeBooks(client, [org, other], [owner, viewer, stranger]);
    await client.end();
  });
  beforeEach(() => signIn(owner));

  it("gives an invoice's PDF to anyone who can see the invoice", async () => {
    signIn(viewer);
    const res = await get(invoicePdf, { id: invoice });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await get(invoicePdf, { id: "x" })).status).toBe(400);

    signIn(stranger);
    session.notes.mockClear();
    expect((await get(invoicePdf, { id: invoice })).status).toBe(404);
    expect(session.notes).not.toHaveBeenCalled();
  });

  it("gives a book's whole backup to its owner only", async () => {
    // Longer than a chunk, with characters that fall across the cut.
    const memo = "x" + "🧾".repeat(40_000);
    await query("insert into journal_entries (organization_id, entry_date, memo, status) values ($1, '2026-03-01', $2, 'draft')", [org, memo]);
    const res = await get(exportBook, { id: org });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(org);
    const backup = await res.json();
    expect(backup.organization.id).toBe(org);
    expect(backup.invoices).toHaveLength(1);
    expect(backup.journal_entries[0].memo).toBe(memo);

    expect((await get(exportBook, { id: other })).status).toBe(404);
    signIn(viewer);
    expect((await get(exportBook, { id: org })).status).toBe(403);
  });

  it("lists every attachment in a book, a page at a time", async () => {
    const entry = (await query("insert into journal_entries (organization_id, entry_date, status) values ($1, '2026-03-02', 'draft') returning id", [org]))[0].id;
    for (const name of ["a.pdf", "b.pdf", "c.pdf"]) {
      await query("insert into attachments (organization_id, journal_entry_id, file_name, content_type, size_bytes, data) values ($1, $2, $3, 'application/pdf', 5, '%PDF-')", [org, entry, name]);
    }
    const list = async (page: string) => (await get(attachments, {}, `?organization_id=${org}${page}`)).json();
    const first = await list("&limit=2");
    expect(first.meta).toEqual({ limit: 2, offset: 0, total: 3 });
    expect(first.data[0]).toEqual({ id: expect.any(String), file_name: "a.pdf", content_type: "application/pdf", size_bytes: 5, created_at: expect.any(String), journal_entry_id: entry });
    expect((await list("&limit=2&offset=2")).data.map((a: { file_name: string }) => a.file_name)).toEqual(["c.pdf"]);
    signIn(stranger);
    expect((await get(attachments, {}, `?organization_id=${org}`)).status).toBe(403);
  });

  it("says so when the PDF's font can't draw a name", async () => {
    await query("update customers set name = '주식회사' where id = $1", [customer]);
    const res = await get(invoicePdf, { id: invoice });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("unsupported_text");
  });
});
