import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "@/lib/api/auth";
import { apiRoute, badRequest, forbidden, fromDatabase, isUuid, listResult } from "@/lib/api/v1";
import { emitHook } from "@/lib/plugins/hooks";
import { ensureServerPluginsLoaded } from "@/lib/plugins/server-loader";

// A book's lists that work the same way: classes, customers, vendors and
// items. Each can be listed, read, added to and changed. Nothing is deleted
// here: what's been used can't be, so is_active: false sets it aside.

type Row = Record<string, unknown>;
type Parse = (value: unknown, field: string) => unknown;

interface RecordType {
  table: string;
  columns: string;
  label: string;
  // What a request may set, and how each is checked.
  fields: Record<string, Parse>;
  required: string[];
  // Adds to the rows read what isn't a column.
  extend?: (supabase: SupabaseClient, rows: Row[]) => Promise<Row[]>;
  created?: (row: Row, orgId: string) => Promise<void>;
}

const name =
  (max: number): Parse =>
  (value, field) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || text.length > max) throw badRequest(`${field}: 1 to ${max} characters`);
    return text;
  };
// Empty clears it.
const text =
  (max = 5000): Parse =>
  (value, field) => {
    if (value === null) return null;
    if (typeof value !== "string" || value.length > max) throw badRequest(`${field} is text, up to ${max} characters`);
    return value.trim() || null;
  };
const flag: Parse = (value, field) => {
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

// GET ?organization_id=[&q=][&is_active=], POST { organization_id, … }
export function recordCollection(type: RecordType) {
  return {
    GET: apiRoute(async (ctx) => {
      const page = ctx.page();
      let query = ctx.caller.supabase
        .from(type.table)
        .select(type.columns, { count: "exact" })
        .eq("organization_id", ctx.orgId())
        .order("name")
        .order("id")
        .range(page.offset, page.offset + page.limit - 1);
      const search = ctx.query("q")?.trim();
      // PostgREST reads * as %, and has no way to escape it: any one character.
      if (search) query = query.ilike("name", `%${search.replace(/[\\%_]/g, "\\$&").replaceAll("*", "_")}%`);
      const active = ctx.query("is_active");
      if (active !== null) {
        if (active !== "true" && active !== "false") throw badRequest("is_active is true or false");
        query = query.eq("is_active", active === "true");
      }
      const { data, error, count } = await query;
      if (error) throw fromDatabase(error);
      return listResult(await extended(type, ctx.caller.supabase, (data ?? []) as unknown as Row[]), count, page);
    }),

    POST: apiRoute(async (ctx) => {
      const body = await ctx.json();
      const orgId = ctx.orgId(body);
      const values = parseFields(type, body, ["organization_id"]);
      for (const field of type.required) if (values[field] === undefined) throw badRequest(`${field} is required`);
      const { data, error } = await ctx.caller.supabase
        .from(type.table)
        .insert({ ...values, organization_id: orgId })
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

// GET, and PATCH with only the fields to change.
export function recordItem(type: RecordType) {
  const read = async (supabase: SupabaseClient, id: string): Promise<Row> => {
    if (!isUuid(id)) throw badRequest(`Not a ${type.label.toLowerCase()} id`);
    const { data, error } = await supabase.from(type.table).select(type.columns).eq("id", id).maybeSingle();
    if (error) throw fromDatabase(error);
    if (!data) throw new ApiError(404, "not_found", `${type.label} not found`);
    return data as unknown as Row;
  };
  return {
    GET: apiRoute(async ({ caller, params }) => ({
      data: (await extended(type, caller.supabase, [await read(caller.supabase, params.id)]))[0],
    })),

    PATCH: apiRoute(async ({ caller, params, json }) => {
      await read(caller.supabase, params.id);
      const values = parseFields(type, await json());
      if (Object.keys(values).length === 0) throw badRequest("Send at least one field to change");
      const { data, error } = await caller.supabase.from(type.table).update(values).eq("id", params.id).select(type.columns).maybeSingle();
      if (error) throw fromDatabase(error);
      // It's there to read, so what stopped the change is their role.
      if (!data) throw forbidden();
      return { data: (await extended(type, caller.supabase, [data as unknown as Row]))[0] };
    }),
  };
}
