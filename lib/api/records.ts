import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, forbidden, fromDatabase, isDate, isUuid, listResult, type ApiContext } from "@/lib/api/v1";
import { emitHook } from "@/lib/plugins/hooks";
import { ensureServerPluginsLoaded } from "@/lib/plugins/server-loader";

// A book's lists that work the same way: classes, customers, vendors and
// items. Each can be listed, read, added to and changed. Nothing is deleted
// here: what's been used can't be, so is_active: false sets it aside. The
// logs (lib/api/logs.ts) work the same but go by date, and can be deleted.

export type Row = Record<string, unknown>;
export type Parse = (value: unknown, field: string) => unknown;

export interface RecordType {
  table: string;
  columns: string;
  label: string;
  // What a request may set, and how each is checked.
  fields: Record<string, Parse>;
  required: string[];
  // Adds to the rows read what isn't a column.
  extend?: (supabase: SupabaseClient, rows: Row[]) => Promise<Row[]>;
  created?: (row: Row, orgId: string) => Promise<void>;
  // Fills in what a new one leaves out.
  defaults?: (values: Row, userId: string) => Row;
  // A log: listed by this date, newest first (from, to), and by these
  // columns (an id, or true/false).
  date?: string;
  filters?: Record<string, "id" | "flag">;
  // What it's booked by: one in use there can't be changed or deleted.
  booked?: { column: string; by: (row: Row) => boolean; message: string };
}

export const name =
  (max: number): Parse =>
  (value, field) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || text.length > max) throw badRequest(`${field}: 1 to ${max} characters`);
    return text;
  };
// Empty clears it.
export const text =
  (max = 5000): Parse =>
  (value, field) => {
    if (value === null) return null;
    if (typeof value !== "string" || value.length > max) throw badRequest(`${field} is text, up to ${max} characters`);
    return value.trim() || null;
  };
export const flag: Parse = (value, field) => {
  if (typeof value !== "boolean") throw badRequest(`${field} is true or false`);
  return value;
};

export const CLASSES: RecordType = {
  table: "classes",
  columns: "id, name, is_active",
  label: "Class",
  fields: { name: name(100), is_active: flag },
  required: ["name"],
};

export const CUSTOMERS: RecordType = {
  table: "customers",
  columns: "id, name, email, phone, billing_address, is_active",
  label: "Customer",
  fields: { name: name(200), email: text(255), phone: text(50), billing_address: text(), is_active: flag },
  required: ["name"],
  created: async (row, orgId) => {
    await emitHook("customer:created", { customerId: row.id as string, name: row.name as string, email: row.email as string | null, orgId });
  },
};

export const VENDORS: RecordType = {
  table: "vendors",
  columns: "id, name, email, phone, address, is_1099, is_active",
  label: "Vendor",
  fields: { name: name(200), email: text(255), phone: text(50), address: text(), is_1099: flag, is_active: flag },
  required: ["name"],
  created: async (row, orgId) => {
    await emitHook("vendor:created", { vendorId: row.id as string, name: row.name as string, email: row.email as string | null, orgId });
  },
};

// Stock (track_quantity, on_hand) is read only: counts and their accounts
// are set up in the app.
export const ITEMS: RecordType = {
  table: "items",
  columns: "id, name, description, income_account_id, sale_price, track_quantity, is_active",
  label: "Item",
  fields: {
    name: name(200),
    description: text(),
    income_account_id: (value, field) => {
      if (!isUuid(value)) throw badRequest(`${field} is an account's id`);
      return value;
    },
    sale_price: (value, field) => {
      if (value === null) return null;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw badRequest(`${field} is a number, zero or more`);
      return value;
    },
    is_active: flag,
  },
  required: ["name", "income_account_id"],
  extend: async (supabase, rows) => {
    const tracked = rows.filter((r) => r.track_quantity).map((r) => r.id);
    const onHand = new Map<unknown, number>();
    if (tracked.length > 0) {
      const { data, error } = await supabase.from("item_stock").select("item_id, on_hand").in("item_id", tracked);
      if (error) throw fromDatabase(error);
      for (const s of data ?? []) onHand.set(s.item_id, Number(s.on_hand));
    }
    return rows.map((r) => ({ ...r, on_hand: r.track_quantity ? (onHand.get(r.id) ?? 0) : null }));
  },
};

// Changed and deleted here; listed and added in app/api/v1/tags/route.ts.
export const TAGS: RecordType = {
  table: "tags",
  columns: "id, name, color",
  label: "Tag",
  fields: {
    name: name(50),
    color: (value, field) => {
      if (value !== null && (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value))) throw badRequest(`${field} is like #336699`);
      return value;
    },
  },
  required: ["name"],
};

// Listed only.
export const SALES_TAX_RATES: RecordType = {
  table: "sales_tax_rates",
  columns: "id, name, rate, account_id, is_active",
  label: "Sales tax rate",
  fields: {},
  required: [],
};

// A field that isn't one is refused, not dropped: the caller would think it
// was saved.
function parseFields(type: RecordType, body: Row, ignore: string[] = []): Row {
  const values: Row = {};
  for (const [field, value] of Object.entries(body)) {
    if (ignore.includes(field)) continue;
    const parse = Object.hasOwn(type.fields, field) ? type.fields[field] : undefined;
    if (!parse) throw badRequest(`${field} can't be set; the fields are ${Object.keys(type.fields).join(", ")}`);
    values[field] = parse(value, field);
  }
  return values;
}

const extended = async (type: RecordType, supabase: SupabaseClient, rows: Row[]) =>
  type.extend ? type.extend(supabase, rows) : rows;

// The part of a query used here; supabase-js's own type, for a table named
// at run time, is too deep for TypeScript.
interface ListQuery extends PromiseLike<{ data: unknown[] | null; error: { code?: string; message: string } | null; count: number | null }> {
  order: (column: string, options?: { ascending: boolean }) => ListQuery;
  eq: (column: string, value: unknown) => ListQuery;
  gte: (column: string, value: string) => ListQuery;
  lte: (column: string, value: string) => ListQuery;
  ilike: (column: string, pattern: string) => ListQuery;
  range: (from: number, to: number) => ListQuery;
}

const trueOrFalse = (value: string, field: string): boolean => {
  if (value !== "true" && value !== "false") throw badRequest(`${field} is true or false`);
  return value === "true";
};

function byName(query: ListQuery, param: ApiContext["query"]): ListQuery {
  let found = query.order("name");
  const search = param("q")?.trim();
  // PostgREST reads * as %, and has no way to escape it: any one character.
  if (search) found = found.ilike("name", `%${search.replace(/[\\%_]/g, "\\$&").replaceAll("*", "_")}%`);
  const active = param("is_active");
  return active === null ? found : found.eq("is_active", trueOrFalse(active, "is_active"));
}

function byDate(query: ListQuery, param: ApiContext["query"], column: string, filters: NonNullable<RecordType["filters"]>): ListQuery {
  let found = query.order(column, { ascending: false });
  for (const field of ["from", "to"]) {
    const day = param(field);
    if (day === null) continue;
    if (!isDate(day)) throw badRequest(`${field} is a date, YYYY-MM-DD`);
    found = field === "from" ? found.gte(column, day) : found.lte(column, day);
  }
  for (const [field, kind] of Object.entries(filters)) {
    const value = param(field);
    if (value === null) continue;
    if (kind === "id" && !isUuid(value)) throw badRequest(`${field} is an id`);
    found = found.eq(field, kind === "flag" ? trueOrFalse(value, field) : value);
  }
  return found;
}

// GET ?organization_id=[&q=][&is_active=], or a log's [&from=][&to=]; POST { organization_id, … }
export function recordCollection(type: RecordType) {
  return {
    GET: apiRoute(async (ctx) => {
      const page = ctx.page();
      const all = ctx.caller.supabase.from(type.table).select(type.columns, { count: "exact" }).eq("organization_id", ctx.orgId()) as unknown as ListQuery;
      const query = (type.date ? byDate(all, ctx.query, type.date, type.filters ?? {}) : byName(all, ctx.query))
        .order("id")
        .range(page.offset, page.offset + page.limit - 1);
      const { data, error, count } = await query;
      if (error) throw fromDatabase(error);
      return listResult(await extended(type, ctx.caller.supabase, (data ?? []) as Row[]), count, page);
    }),

    POST: apiRoute(async (ctx) => {
      const body = await ctx.json();
      const orgId = ctx.orgId(body);
      const values = parseFields(type, body, ["organization_id"]);
      for (const field of type.required) if (values[field] === undefined) throw badRequest(`${field} is required`);
      const { data, error } = await ctx.caller.supabase
        .from(type.table)
        .insert({ ...(type.defaults?.(values, ctx.caller.userId) ?? values), organization_id: orgId })
        .select(type.columns)
        .single();
      if (error) throw fromDatabase(error);
      const row = data as unknown as Row;
      if (type.created) {
        ensureServerPluginsLoaded();
        await type.created(row, orgId);
      }
      return { data: (await extended(type, ctx.caller.supabase, [row]))[0], status: 201 };
    }),
  };
}

// GET, PATCH with only the fields to change, and DELETE for a log.
export function recordItem(type: RecordType) {
  const read = async (supabase: SupabaseClient, id: string): Promise<Row> => {
    if (!isUuid(id)) throw badRequest(`Not a ${type.label.toLowerCase()} id`);
    const { data, error } = await supabase.from(type.table).select(type.columns).eq("id", id).maybeSingle();
    if (error) throw fromDatabase(error);
    if (!data) throw new ApiError(404, "not_found", `${type.label} not found`);
    return data as unknown as Row;
  };
  const changeable = async (supabase: SupabaseClient, id: string): Promise<Row> => {
    const row = await read(supabase, id);
    if (type.booked?.by(row)) throw new ApiError(409, "booked", type.booked.message);
    return row;
  };
  // Only if it hasn't been booked since it was read.
  const asRead = <Q extends { eq: (column: string, value: unknown) => Q; is: (column: string, value: null) => Q }>(query: Q, row: Row): Q => {
    if (!type.booked) return query;
    const was = row[type.booked.column];
    return was === null ? query.is(type.booked.column, null) : query.eq(type.booked.column, was);
  };
  // Nothing changed: booked or deleted since it was read, or else it's there
  // to read, so what stopped the change is their role.
  const whyNot = async (supabase: SupabaseClient, id: string): Promise<ApiError> => {
    await changeable(supabase, id);
    return forbidden();
  };
  return {
    GET: apiRoute(async ({ caller, params }) => ({
      data: (await extended(type, caller.supabase, [await read(caller.supabase, params.id)]))[0],
    })),

    PATCH: apiRoute(async ({ caller, params, json }) => {
      const before = await changeable(caller.supabase, params.id);
      const values = parseFields(type, await json());
      if (Object.keys(values).length === 0) throw badRequest("Send at least one field to change");
      const { data, error } = await asRead(caller.supabase.from(type.table).update(values).eq("id", params.id), before).select(type.columns).maybeSingle();
      if (error) throw fromDatabase(error);
      if (!data) throw await whyNot(caller.supabase, params.id);
      return { data: (await extended(type, caller.supabase, [data as unknown as Row]))[0] };
    }),

    DELETE: apiRoute(async ({ caller, params }) => {
      const before = await changeable(caller.supabase, params.id);
      const { data, error } = await asRead(caller.supabase.from(type.table).delete().eq("id", params.id), before).select("id");
      if (error) throw fromDatabase(error);
      if (!data?.length) throw await whyNot(caller.supabase, params.id);
      return { data: { id: params.id, deleted: true } };
    }),
  };
}
