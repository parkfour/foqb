import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ApiError, authenticate, type ApiCaller } from "@/lib/api/auth";

// The shape of every /api/v1 answer: { data, meta? } on success,
// { error: { code, message, details? } } on failure. POSTs (and other
// writes) may send an Idempotency-Key: sending the same request again with
// it gets the first answer back.

export interface ApiResult {
  data: unknown;
  meta?: Record<string, unknown>;
  status?: number;
}

export interface ApiContext {
  caller: ApiCaller;
  req: NextRequest;
  params: Record<string, string>;
  query: (name: string) => string | null;
  // The required organization_id query parameter (or body field).
  orgId: (body?: Record<string, unknown>) => string;
  page: () => { limit: number; offset: number };
  json: () => Promise<Record<string, unknown>>;
}

export const MAX_PAGE = 200;
const DEFAULT_PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

// A real day, not just the shape of one (2026-02-30).
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

// At most two decimals, at any size.
export const isCents = (value: number): boolean => Number(value.toFixed(2)) === value;

export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, "invalid_request", message, details);
}

export const forbidden = () => new ApiError(403, "forbidden", "You can't do that in this book");

// A database error as an API error: not found, refused by row-level
// security, or a rule the database enforces (its message says which).
export function fromDatabase(error: { code?: string; message: string }): ApiError {
  if (error.code === "PGRST116") return new ApiError(404, "not_found", "Not found");
  if (error.code === "42501" || /row-level security|^Not one of your books$|^You can't change this transaction$/.test(error.message)) {
    return forbidden();
  }
  if (error.code === "23505") return new ApiError(409, "already_exists", "There's already one like that in this book");
  return new ApiError(400, "rejected", error.message);
}

const errorResponse = (e: ApiError) =>
  NextResponse.json({ error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } }, { status: e.status });

// Whatever a handler threw, as the answer to send.
export function failure(e: unknown): NextResponse {
  if (e instanceof ApiError) return errorResponse(e);
  console.error("API request failed", e);
  return errorResponse(new ApiError(500, "internal", "Something went wrong"));
}

type Handler = (ctx: ApiContext) => Promise<ApiResult>;
type RouteContext = { params: Promise<Record<string, string>> };

export function apiRoute(handler: Handler) {
  return async (req: NextRequest, route?: RouteContext): Promise<NextResponse> => {
    try {
      const caller = await authenticate(req.headers.get("authorization"), req.method);
      let parsed: Record<string, unknown> | undefined;
      const rawBody = req.method === "GET" ? "" : await req.text();
      const ctx: ApiContext = {
        caller,
        req,
        params: (await route?.params) ?? {},
        query: (name) => req.nextUrl.searchParams.get(name),
        orgId: (body) => {
          const id = req.nextUrl.searchParams.get("organization_id") ?? body?.organization_id;
          if (!isUuid(id)) throw badRequest("organization_id is required (a book's id from GET /api/v1/organizations)");
          return id;
        },
        page: () => {
          const limit = Number(req.nextUrl.searchParams.get("limit") ?? DEFAULT_PAGE);
          const offset = Number(req.nextUrl.searchParams.get("offset") ?? 0);
          if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw badRequest(`limit is 1 to ${MAX_PAGE}`);
          if (!Number.isInteger(offset) || offset < 0) throw badRequest("offset is 0 or more");
          return { limit, offset };
        },
        json: async () => {
          if (parsed) return parsed;
          try {
            const value: unknown = rawBody ? JSON.parse(rawBody) : {};
            if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
            parsed = value as Record<string, unknown>;
            return parsed;
          } catch {
            throw badRequest("The body must be a JSON object");
          }
        },
      };

      const key = req.headers.get("idempotency-key");
      if (key && req.method !== "GET") return await idempotent(caller.userId, key, req, rawBody, () => run(handler, ctx));
      return await run(handler, ctx);
    } catch (e) {
      return failure(e);
    }
  };
}

async function run(handler: Handler, ctx: ApiContext): Promise<NextResponse> {
  try {
    const result = await handler(ctx);
    return NextResponse.json({ data: result.data, ...(result.meta ? { meta: result.meta } : {}) }, { status: result.status ?? 200 });
  } catch (e) {
    if (e instanceof ApiError) return errorResponse(e);
    throw e;
  }
}

async function idempotent(
  userId: string,
  key: string,
  req: NextRequest,
  rawBody: string,
  execute: () => Promise<NextResponse>,
): Promise<NextResponse> {
  if (key.length > 255) throw badRequest("Idempotency-Key is at most 255 characters");
  const admin = createAdminClient();
  const requestHash = createHash("sha256").update(`${req.method} ${req.nextUrl.pathname}${req.nextUrl.search}\n${rawBody}`).digest("hex");
  const { error: claimError } = await admin.from("api_idempotency_keys").insert({
    user_id: userId,
    key,
    method: req.method,
    path: req.nextUrl.pathname,
    request_hash: requestHash,
  });
  if (claimError) {
    const { data: seen } = await admin
      .from("api_idempotency_keys")
      .select("request_hash, status, response")
      .eq("user_id", userId)
      .eq("key", key)
      .maybeSingle();
    if (!seen) throw new ApiError(500, "internal", "Couldn't check the Idempotency-Key");
    if (seen.request_hash !== requestHash) {
      throw new ApiError(422, "idempotency_key_reused", "That Idempotency-Key was used for a different request");
    }
    if (seen.status === null) throw new ApiError(409, "in_progress", "The first request with that Idempotency-Key is still running");
    return NextResponse.json(seen.response, { status: seen.status, headers: { "Idempotent-Replayed": "true" } });
  }

  // After a crash, a 5xx or a limit that will pass, let it be tried again.
  const release = () => admin.from("api_idempotency_keys").delete().eq("user_id", userId).eq("key", key);
  let response: NextResponse;
  try {
    response = await execute();
  } catch (e) {
    await release();
    throw e;
  }
  if (response.status >= 500 || response.status === 429) {
    await release();
    return response;
  }
  await admin
    .from("api_idempotency_keys")
    .update({ status: response.status, response: await response.clone().json() })
    .eq("user_id", userId)
    .eq("key", key);
  return response;
}

// { data, meta } for a list read with { count: "exact" }.
export function listResult(rows: unknown[] | null, count: number | null, page: { limit: number; offset: number }): ApiResult {
  return { data: rows ?? [], meta: { limit: page.limit, offset: page.offset, total: count ?? 0 } };
}

export function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined || value === "") throw badRequest(message);
  return value;
}

// { invoiceId } as { invoice_id }, all the way down. Ids used as keys have
// no capitals, so they stay as they are.
export function snakeCase(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeCase);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), snakeCase(v)]));
}
