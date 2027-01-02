import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { jwtVerify } from "jose";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseMock, fail, ok } from "./supabase-mock";

const { adminMock, rateLimitMock } = vi.hoisted(() => ({ adminMock: vi.fn(), rateLimitMock: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: adminMock }));
vi.mock("@/lib/auth/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { ApiError, authenticate, mintUserJwt } from "@/lib/api/auth";
import { hashToken, newToken, scopeFor } from "@/lib/api/tokens";
import { apiRoute } from "@/lib/api/v1";
import { POST as postEntry } from "@/app/api/v1/journal-entries/route";
import { POST as categorizeTx } from "@/app/api/v1/bank-transactions/[id]/categorize/route";
import { POST as ignoreTx } from "@/app/api/v1/bank-transactions/[id]/ignore/route";
import { POST as reopenTx } from "@/app/api/v1/bank-transactions/[id]/reopen/route";
import { GET as getReport } from "@/app/api/v1/reports/[name]/route";
import { GET as listAttachments, POST as uploadAttachment } from "@/app/api/v1/journal-entries/[id]/attachments/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { openApiDocument } from "@/lib/api/openapi";
import { DELETE as deleteAttachment } from "@/app/api/v1/attachments/[id]/route";

const SECRET = "test-secret-at-least-thirty-two-characters!";
const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const B = "44444444-4444-4444-8444-444444444444";

function tokenRow(overrides: Record<string, unknown> = {}) {
  return { id: "tok-1", user_id: USER, scopes: ["read", "write"], expires_at: null, revoked_at: null, ...overrides };
}

function admin(row: unknown, extra: Record<string, unknown> = {}) {
  const mock = createSupabaseMock({ tables: { user_api_tokens: { select: ok(row), update: ok(null) }, ...extra } });
  adminMock.mockReturnValue(mock.client);
  return mock;
}

const request = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${newToken().token}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeEach(() => {
  vi.stubEnv("SUPABASE_JWT_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  rateLimitMock.mockResolvedValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  adminMock.mockReset();
});

describe("tokens", () => {
  it("makes a prefixed random token and keeps only its hash", () => {
    const { token, hash, prefix } = newToken();
    expect(token).toMatch(/^foqb_pat_[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(token.startsWith(prefix)).toBe(true);
    expect(newToken().token).not.toBe(token);
    expect(scopeFor("GET")).toBe("read");
    expect(scopeFor("post")).toBe("write");
  });

  it("mints a short user JWT that row-level security reads as the user", async () => {
    const jwt = await mintUserJwt(USER, SECRET, new Date("2026-03-01T00:00:00Z"));
    const { payload } = await jwtVerify(jwt, new TextEncoder().encode(SECRET), {
      audience: "authenticated",
      currentDate: new Date("2026-03-01T00:01:00Z"),
    });
    expect(payload).toMatchObject({ sub: USER, role: "authenticated", aal: "aal2" });
    expect(Number(payload.exp) - Number(payload.iat)).toBe(300);
  });
});

describe("authenticate", () => {
  it("is off without a JWT secret", async () => {
    vi.stubEnv("SUPABASE_JWT_SECRET", "");
    await expect(authenticate("Bearer foqb_pat_x", "GET")).rejects.toMatchObject({ status: 503 });
  });

  it("refuses a missing, unknown, revoked or expired token, and the wrong scope", async () => {
    await expect(authenticate(null, "GET")).rejects.toMatchObject({ status: 401 });
    await expect(authenticate("Bearer sk_live_x", "GET")).rejects.toMatchObject({ status: 401 });
    admin(null);
    await expect(authenticate("Bearer foqb_pat_x", "GET")).rejects.toMatchObject({ status: 401 });
    admin(tokenRow({ revoked_at: "2026-01-01T00:00:00Z" }));
    await expect(authenticate("Bearer foqb_pat_x", "GET")).rejects.toMatchObject({ status: 401 });
    admin(tokenRow({ expires_at: "2026-01-01T00:00:00Z" }));
    await expect(authenticate("Bearer foqb_pat_x", "GET", new Date("2026-02-01"))).rejects.toMatchObject({ status: 401 });
    admin(tokenRow({ scopes: ["read"] }));
    await expect(authenticate("Bearer foqb_pat_x", "POST")).rejects.toMatchObject({ status: 403, code: "insufficient_scope" });
  });

  it("looks the token up by its hash and limits its rate", async () => {
    const mock = admin(tokenRow());
    const caller = await authenticate("Bearer foqb_pat_abc", "GET");
    expect(caller).toMatchObject({ userId: USER, tokenId: "tok-1" });
    expect(mock.tables.user_api_tokens.eq).toHaveBeenCalledWith("token_hash", hashToken("foqb_pat_abc"));
    expect(rateLimitMock).toHaveBeenCalledWith("api-token", "tok-1", 120, 60);

    rateLimitMock.mockResolvedValueOnce(false);
    await expect(authenticate("Bearer foqb_pat_abc", "GET")).rejects.toMatchObject({ status: 429 });
  });
});

describe("apiRoute", () => {
  it("answers errors in one shape, and needs organization_id", async () => {
    admin(tokenRow());
    const route = apiRoute(async (ctx) => ({ data: ctx.orgId() }));
    const res = await route(request("GET", "/x"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: "invalid_request", message: expect.stringContaining("organization_id") } });
    const okRes = await route(request("GET", `/x?organization_id=${ORG}`));
    expect(await okRes.json()).toEqual({ data: ORG });
  });

  it("frees the Idempotency-Key after a limit that will pass", async () => {
    const db = admin(tokenRow(), { api_idempotency_keys: { insert: ok(null), update: ok(null), delete: ok(null) } });
    const limited = apiRoute(async () => {
      throw new ApiError(429, "rate_limited", "Later");
    });
    expect((await limited(request("POST", "/x", { a: 1 }, { "idempotency-key": "k9" }))).status).toBe(429);
    expect(db.tables.api_idempotency_keys.delete).toHaveBeenCalled();
    expect(db.tables.api_idempotency_keys.update).not.toHaveBeenCalled();
  });

  it("gives the first answer back for a repeated Idempotency-Key, and refuses one reused for another request", async () => {
    const run = vi.fn(async () => ({ data: { id: "new" }, status: 201 }));
    const route = apiRoute(run);

    // First time: the key is claimed, the request runs, the answer is kept.
    const first = admin(tokenRow(), { api_idempotency_keys: { insert: ok(null), update: ok(null), delete: ok(null) } });
    const res = await route(request("POST", "/x", { a: 1 }, { "idempotency-key": "k1" }));
    expect(res.status).toBe(201);
    expect(run).toHaveBeenCalledTimes(1);
    expect(first.tables.api_idempotency_keys.update).toHaveBeenCalledWith({ status: 201, response: { data: { id: "new" } } });

    // Again: the claim fails, and the kept answer comes back.
    const claimed = admin(tokenRow(), {
      api_idempotency_keys: { insert: fail("duplicate key", "23505"), delete: ok(null), select: ok(null) },
    });
    const insertCall = first.tables.api_idempotency_keys.insert.mock.calls[0][0] as { request_hash: string };
    claimed.tables.api_idempotency_keys.maybeSingle.mockResolvedValue(
      ok({ request_hash: insertCall.request_hash, status: 201, response: { data: { id: "new" } } }),
    );
    const again = await route(request("POST", "/x", { a: 1 }, { "idempotency-key": "k1" }));
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await again.json()).toEqual({ data: { id: "new" } });
    expect(run).toHaveBeenCalledTimes(1);

    const other = await route(request("POST", "/x", { a: 2 }, { "idempotency-key": "k1" }));
    expect(other.status).toBe(422);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("frees the Idempotency-Key when the request crashes, so it can be sent again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const mock = admin(tokenRow(), { api_idempotency_keys: { insert: ok(null), update: ok(null), delete: ok(null) } });
    const route = apiRoute(async () => {
      throw new Error("connection reset");
    });
    const res = await route(request("POST", "/x", { a: 1 }, { "idempotency-key": "k2" }));
    expect(res.status).toBe(500);
    expect(mock.tables.api_idempotency_keys.delete).toHaveBeenCalledTimes(1);
    expect(mock.tables.api_idempotency_keys.update).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("POST /api/v1/journal-entries", () => {
  it("checks the lines, then posts through post_journal_entry as the token's user", async () => {
    admin(tokenRow());
    const userClient = createSupabaseMock({
      tables: { journal_entries: { select: ok({ id: "je-1", status: "posted" }) } },
      rpcs: { post_journal_entry: ok("je-1") },
    });
    const auth = await import("@/lib/api/auth");
    const spy = vi.spyOn(auth, "authenticate").mockResolvedValue({
      supabase: userClient.client as unknown as SupabaseClient,
      userId: USER,
      tokenId: "tok-1",
      scopes: ["read", "write"],
    });

    const unbalanced = await postEntry(
      request("POST", "/journal-entries", {
        organization_id: ORG,
        entry_date: "2026-03-01",
        lines: [{ account_id: A, debit: 10 }, { account_id: B, credit: 9 }],
      }),
    );
    expect(unbalanced.status).toBe(400);

    const res = await postEntry(
      request("POST", "/journal-entries", {
        organization_id: ORG,
        entry_date: "2026-03-01",
        memo: "Rent",
        lines: [{ account_id: A, debit: 10 }, { account_id: B, credit: 10, foreign_currency: "EUR", foreign_amount: 9.2 }],
      }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { id: "je-1", status: "posted" } });
    expect(userClient.client.rpc).toHaveBeenCalledWith("post_journal_entry", {
      p_org_id: ORG,
      p_entry_date: "2026-03-01",
      p_memo: "Rent",
      p_lines: [
        { account_id: A, debit: 10, credit: 0, description: null, class_id: null },
        { account_id: B, debit: 0, credit: 10, description: null, class_id: null, foreign_amount: 9.2, foreign_currency: "EUR" },
      ],
    });
    spy.mockRestore();
  });
});

describe("bank-transaction triage endpoints", () => {
  const TX = "55555555-5555-4555-8555-555555555555";
  const TAG = "66666666-6666-4666-8666-666666666666";
  const JE = "77777777-7777-4777-8777-777777777777";

  it("categorizes an unreconciled bank transaction, applies tags, and recategorizes a matched one", async () => {
    const auth = await import("@/lib/api/auth");
    const userClient = createSupabaseMock({
      tables: {
        bank_transactions: {
          select: ok({
            id: TX,
            organization_id: ORG,
            account_id: A,
            date: "2026-03-02",
            name: "Coffee",
            amount: -12.5,
            status: "unreconciled",
            journal_entry_id: JE,
            cleared: false,
          }),
        },
        journal_entry_tags: { upsert: ok(null) },
        tags: { select: ok([{ id: TAG }]) },
      },
      rpcs: { post_journal_entry: ok(JE), recategorize_bank_transaction: ok(JE) },
    });
    const spy = vi.spyOn(auth, "authenticate").mockResolvedValue({
      supabase: userClient.client as unknown as SupabaseClient,
      userId: USER,
      tokenId: "tok-1",
      scopes: ["read", "write"],
    });

    const bad = await categorizeTx(
      request("POST", `/bank-transactions/${TX}/categorize`, { account_id: B, splits: [{ account_id: B, amount: 12.5 }] }),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(bad.status).toBe(400);

    const res = await categorizeTx(
      request("POST", `/bank-transactions/${TX}/categorize`, { account_id: B, tag_ids: [TAG] }),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    expect(userClient.client.rpc).toHaveBeenCalledWith(
      "post_journal_entry",
      expect.objectContaining({ p_org_id: ORG, p_bank_transaction_id: TX }),
    );
    expect(userClient.tables.journal_entry_tags.upsert).toHaveBeenCalledTimes(1);

    // Matched row recategorizes via recategorize_bank_transaction.
    userClient.tables.bank_transactions.maybeSingle.mockResolvedValueOnce(
      ok({ id: TX, organization_id: ORG, account_id: A, amount: -12.5, status: "matched" }),
    );
    const recat = await categorizeTx(
      request("POST", `/bank-transactions/${TX}/categorize`, { account_id: B }),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(recat.status).toBe(200);
    expect(userClient.client.rpc).toHaveBeenCalledWith("recategorize_bank_transaction", {
      p_bank_transaction_id: TX,
      p_account_id: B,
    });
    spy.mockRestore();
  });

  it("ignores an unreconciled row and reopens a categorized/ignored row", async () => {
    const auth = await import("@/lib/api/auth");
    const userClient = createSupabaseMock({
      tables: { bank_transactions: { update: ok({ id: TX, status: "ignored" }), select: ok({ status: "ignored" }) } },
      rpcs: { reopen_bank_transaction: ok(null) },
    });
    const spy = vi.spyOn(auth, "authenticate").mockResolvedValue({
      supabase: userClient.client as unknown as SupabaseClient,
      userId: USER,
      tokenId: "tok-1",
      scopes: ["read", "write"],
    });

    const ignored = await ignoreTx(request("POST", `/bank-transactions/${TX}/ignore`), {
      params: Promise.resolve({ id: TX }),
    });
    expect(ignored.status).toBe(200);
    expect(await ignored.json()).toEqual({ data: { id: TX, status: "ignored" } });

    const reopened = await reopenTx(request("POST", `/bank-transactions/${TX}/reopen`), {
      params: Promise.resolve({ id: TX }),
    });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toEqual({ data: { id: TX, status: "unreconciled" } });
    expect(userClient.client.rpc).toHaveBeenCalledWith("reopen_bank_transaction", { p_bank_transaction_id: TX });
    spy.mockRestore();
  });
});

describe("household report endpoints", () => {
  it("totals income, expenses and net for the income summary", async () => {
    const auth = await import("@/lib/api/auth");
    const userClient = createSupabaseMock({
      tables: {},
      rpcs: {
        get_income_statement: ok([
          { account_id: A, account_number: "4000", name: "Salary", type: "revenue", amount: 5000 },
          { account_id: B, account_number: "5000", name: "Groceries", type: "expense", amount: 625.5 },
        ]),
      },
    });
    const spy = vi.spyOn(auth, "authenticate").mockResolvedValue({
      supabase: userClient.client as unknown as SupabaseClient,
      userId: USER,
      tokenId: "tok-1",
      scopes: ["read"],
    });

    const res = await getReport(
      request("GET", `/reports/income-summary?organization_id=${ORG}&start=2026-03-01&end=2026-03-31`),
      { params: Promise.resolve({ name: "income-summary" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        start: "2026-03-01",
        end: "2026-03-31",
        income: 5000,
        expenses: 625.5,
        net: 4374.5,
        categories: [
          { account_id: A, account_number: "4000", name: "Salary", type: "revenue", amount: 5000 },
          { account_id: B, account_number: "5000", name: "Groceries", type: "expense", amount: 625.5 },
        ],
      },
    });
    spy.mockRestore();
  });
});

describe("attachment endpoints", () => {
  const JE = "77777777-7777-4777-8777-777777777777";
  const ATT = "88888888-8888-4888-8888-888888888888";
  // Minimal valid PNG signature header.
  const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  it("lists, uploads, rejects unsupported types, and deletes attachments", async () => {
    const auth = await import("@/lib/api/auth");
    const saved = { id: ATT, file_name: "receipt.png", content_type: "image/png", size_bytes: PNG_BYTES.length, created_at: "2026-03-01T00:00:00Z" };
    const userClient = createSupabaseMock({
      tables: {
        journal_entries: { select: ok({ id: JE, organization_id: ORG }) },
        attachments: { select: ok([saved]), insert: ok(saved), delete: ok([{ id: ATT }]) },
      },
    });
    const spy = vi.spyOn(auth, "authenticate").mockResolvedValue({
      supabase: userClient.client as unknown as SupabaseClient,
      userId: USER,
      tokenId: "tok-1",
      scopes: ["read", "write"],
    });

    const listed = await listAttachments(request("GET", `/journal-entries/${JE}/attachments`), {
      params: Promise.resolve({ id: JE }),
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ data: [saved] });

    const badForm = new FormData();
    badForm.set("file", new File([new TextEncoder().encode("not an image")], "notes.txt", { type: "text/plain" }));
    const rejected = await uploadAttachment(
      new NextRequest(`http://localhost/api/v1/journal-entries/${JE}/attachments`, {
        method: "POST",
        headers: { authorization: `Bearer ${newToken().token}` },
        body: badForm,
      }),
      { params: Promise.resolve({ id: JE }) },
    );
    expect(rejected.status).toBe(400);

    const okForm = new FormData();
    okForm.set("file", new File([PNG_BYTES], "receipt.png", { type: "image/png" }));
    const uploaded = await uploadAttachment(
      new NextRequest(`http://localhost/api/v1/journal-entries/${JE}/attachments`, {
        method: "POST",
        headers: { authorization: `Bearer ${newToken().token}` },
        body: okForm,
      }),
      { params: Promise.resolve({ id: JE }) },
    );
    expect(uploaded.status).toBe(201);
    expect(await uploaded.json()).toEqual({ data: saved });

    const deleted = await deleteAttachment(request("DELETE", `/attachments/${ATT}`), {
      params: Promise.resolve({ id: ATT }),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ data: { id: ATT, deleted: true } });
    spy.mockRestore();
  });
});

describe("GET /api/v1/me", () => {
  it("gives the token's user and the token, reading no other user's record", async () => {
    const auth = await import("@/lib/api/auth");
    const token = { id: "tok-1", name: "Phone", scopes: ["read"], expires_at: null };
    const userClient = createSupabaseMock({ tables: { user_api_tokens: { select: ok(token) } } });
    const spy = vi.spyOn(auth, "authenticate").mockResolvedValue({
      supabase: userClient.client as unknown as SupabaseClient,
      userId: USER,
      tokenId: "tok-1",
      scopes: ["read"],
    });
    const getUserById = vi.fn(async () => ({
      data: { user: { id: USER, email: "me@example.com", created_at: "2026-01-01T00:00:00Z", factors: [{ status: "verified" }], user_metadata: { private: 1 } } },
      error: null,
    }));
    adminMock.mockReturnValue(createSupabaseMock({ tables: {}, authAdmin: { getUserById } }).client);

    const res = await getMe(request("GET", "/me"));
    expect(await res.json()).toEqual({
      data: { id: USER, email: "me@example.com", created_at: "2026-01-01T00:00:00Z", two_factor: true, token },
    });
    expect(getUserById).toHaveBeenCalledWith(USER);
    expect(userClient.tables.user_api_tokens.eq).toHaveBeenCalledWith("id", "tok-1");
    spy.mockRestore();
  });
});

describe("the OpenAPI document", () => {
  it("has every schema it points to", () => {
    const names = [...JSON.stringify(openApiDocument).matchAll(/#\/components\/schemas\/(\w+)/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(Object.keys(openApiDocument.components.schemas)).toContain(name);
  });

  it("has every route, and no route that isn't there", () => {
    const root = path.join(process.cwd(), "app/api/v1");
    const routes = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => path.basename(f) === "route.ts" && !f.startsWith("openapi.json") && !f.startsWith("plugins/["))
      .map((f) => "/" + path.dirname(f).split(path.sep).join("/").replace(/\[(\w+)\]/g, "{$1}"));
    expect(Object.keys(openApiDocument.paths).sort()).toEqual(routes.sort());
  });
});
