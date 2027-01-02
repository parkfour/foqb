// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SupabaseClient } from "@supabase/supabase-js";
import { getPluginData } from "@/lib/plugins/data";
import { getPluginSettings } from "@/lib/plugins/settings";
import {
  API_KEYS,
  DEFAULT_RENTCAST_LIMIT,
  NOTE_BASES_KEY,
  PLUGIN_ID,
  VALUATIONS_KEY,
  newRun,
  valueBook,
  valueSource,
  type NoteBases,
  type PropertyValueSettings,
  type Valuation,
  type Valuations,
  type ValueSource,
} from "./server";

// A book's values as its page shows them, and refreshing them: for the page
// and the API. Callers check who's asking and that the plugin is on.

// A book asks again at most this often; the weekly job does the rest.
const REFRESH_EVERY_MS = 5 * 60 * 1000;

export interface ValuesRow {
  kind: "property" | "note";
  id: string;
  name: string;
  // What was paid (a property) or the collateral's value when the loan was made (a note).
  base: number | null;
  baseDate: string | null;
  estimatedValue: number | null;
  valuation: Valuation | null;
}

export interface ValuesView {
  canWrite: boolean;
  hasFredKey: boolean;
  hasRentcastKey: boolean;
  showZillow: boolean;
  autoUpdate: boolean;
  source: ValueSource;
  refreshedAt: string | null;
  rentcast: { used: number; limit: number } | null;
  rows: ValuesRow[];
}

export async function valuesView(supabase: SupabaseClient, admin: SupabaseClient, organizationId: string, writable: boolean): Promise<ValuesView> {
  const [{ data: properties }, notes, valuations, bases, fredKey, rentcastKey, settings] = await Promise.all([
    supabase
      .from("properties")
      .select("id, name, purchase_price, purchase_date, estimated_value")
      .eq("organization_id", organizationId)
      .eq("kind", "real_estate")
      .order("name"),
    // Notes are for owners and accountants, as on the notes section.
    writable
      ? supabase.from("mortgage_notes").select("id, name, origination_date").eq("organization_id", organizationId).order("name")
      : Promise.resolve({ data: [] }),
    getPluginData<Valuations>(supabase, organizationId, PLUGIN_ID, VALUATIONS_KEY),
    getPluginData<NoteBases>(supabase, organizationId, PLUGIN_ID, NOTE_BASES_KEY),
    getPluginData<{ encrypted?: string }>(admin, organizationId, PLUGIN_ID, API_KEYS.fred),
    getPluginData<{ encrypted?: string }>(admin, organizationId, PLUGIN_ID, API_KEYS.rentcast),
    getPluginSettings<PropertyValueSettings>(admin, organizationId, PLUGIN_ID),
  ]);
  const items = valuations?.items ?? {};
  const source = valueSource(settings.source);
  const month = new Date().toISOString().slice(0, 7);
  return {
    canWrite: writable,
    hasFredKey: !!fredKey?.encrypted,
    hasRentcastKey: !!rentcastKey?.encrypted,
    showZillow: !!process.env.PROPERTY_VALUE_API_URL && (settings.showZillow === true || source === "zillow"),
    autoUpdate: settings.autoUpdate === true,
    source,
    refreshedAt: valuations?.refreshedAt ?? null,
    rentcast: rentcastKey?.encrypted
      ? {
          used: valuations?.rentcastMonth === month ? (valuations.rentcastKeyUsed ?? valuations.rentcastUsed ?? 0) : 0,
          limit: Number.isFinite(settings.rentcastLimit) ? Number(settings.rentcastLimit) : DEFAULT_RENTCAST_LIMIT,
        }
      : null,
    rows: [
      ...(properties ?? []).map((p) => ({
        kind: "property" as const,
        id: p.id as string,
        name: p.name as string,
        base: p.purchase_price === null ? null : Number(p.purchase_price),
        baseDate: p.purchase_date as string | null,
        estimatedValue: p.estimated_value === null ? null : Number(p.estimated_value),
        valuation: items[`property:${p.id}`] ?? null,
      })),
      ...((notes.data ?? []) as { id: string; name: string; origination_date: string }[]).map((n) => ({
        kind: "note" as const,
        id: n.id,
        name: n.name,
        base: bases?.[n.id] ?? null,
        baseDate: n.origination_date,
        estimatedValue: null,
        valuation: items[`note:${n.id}`] ?? null,
      })),
    ],
  };
}

// Null if it was refreshed a few minutes ago.
export async function refreshBook(admin: SupabaseClient, organizationId: string): Promise<{ updated: number; missed: number } | null> {
  const last = (await getPluginData<Valuations>(admin, organizationId, PLUGIN_ID, VALUATIONS_KEY))?.refreshedAt;
  if (last && Date.now() - Date.parse(last) < REFRESH_EVERY_MS) return null;
  return valueBook(admin, organizationId, newRun());
}
