// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { canWrite, getCurrentUserRole } from "@/lib/org/current";
import { encryptToken } from "@/lib/crypto/token-encryption";
import { getOrgEnabledPluginIds } from "@/lib/plugins/settings";
import { deletePluginData, getPluginData, setPluginData } from "@/lib/plugins/data";
import { FRED_KEY } from "./fhfa";
import { RENTCAST_KEY } from "./rentcast";
import { API_KEYS, NOTE_BASES_KEY, PLUGIN_ID, type ApiKeyName, type NoteBases } from "./server";
import { refreshBook, valuesView, type ValuesView } from "./view";

export type ActionResult = { error: string } | { ok: true; message?: string };

async function isOn(organizationId: string): Promise<boolean> {
  return (await getOrgEnabledPluginIds(createAdminClient(), organizationId)).includes(PLUGIN_ID);
}

export async function getPropertyValuesView(organizationId: string): Promise<ValuesView | null> {
  const role = await getCurrentUserRole(organizationId);
  if (!role || !(await isOn(organizationId))) return null;
  return valuesView(await createClient(), createAdminClient(), organizationId, canWrite(role));
}

const KEY_SHAPES: Record<ApiKeyName, { pattern: RegExp; label: string; normalize: (k: string) => string }> = {
  fred: { pattern: FRED_KEY, label: "A FRED API key is 32 letters and digits", normalize: (k) => k.toLowerCase() },
  rentcast: { pattern: RENTCAST_KEY, label: "That doesn't look like a RentCast API key", normalize: (k) => k },
};
const isKeyName = (s: unknown): s is ApiKeyName => s === "fred" || s === "rentcast";

// For the Settings section. The keys never leave the server.
export async function getApiKeyStatus(organizationId: string): Promise<{ isOwner: boolean; saved: Record<ApiKeyName, boolean> } | null> {
  const role = await getCurrentUserRole(organizationId);
  if (!role) return null;
  const admin = createAdminClient();
  const [fred, rentcast] = await Promise.all(
    (["fred", "rentcast"] as const).map((k) => getPluginData<{ encrypted?: string }>(admin, organizationId, PLUGIN_ID, API_KEYS[k])),
  );
  return { isOwner: role === "owner", saved: { fred: !!fred?.encrypted, rentcast: !!rentcast?.encrypted } };
}

export async function saveApiKey(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const organizationId = formData.get("organizationId") as string;
  const name = formData.get("keyName");
  if (!isKeyName(name)) return { error: "Unknown key" };
  const shape = KEY_SHAPES[name];
  const key = shape.normalize(((formData.get("apiKey") as string) ?? "").trim());
  if ((await getCurrentUserRole(organizationId)) !== "owner") return { error: "Only an owner can set API keys" };
  if (!shape.pattern.test(key)) return { error: shape.label };
  await setPluginData(createAdminClient(), organizationId, PLUGIN_ID, API_KEYS[name], { encrypted: encryptToken(key) });
  return { ok: true, message: "Saved. Use Refresh values on Properties & Assets to value them now." };
}

export async function removeApiKey(organizationId: string, name: ApiKeyName): Promise<ActionResult> {
  if (!isKeyName(name)) return { error: "Unknown key" };
  if ((await getCurrentUserRole(organizationId)) !== "owner") return { error: "Only an owner can remove API keys" };
  await deletePluginData(createAdminClient(), organizationId, PLUGIN_ID, API_KEYS[name]);
  return { ok: true, message: "Removed." };
}

// A note's collateral value when the loan was made; null clears it.
export async function saveNoteBase(organizationId: string, noteId: string, value: number | null): Promise<ActionResult> {
  if (!canWrite(await getCurrentUserRole(organizationId))) return { error: "Only owners and accountants can change this" };
  if (value !== null && !(Number.isFinite(value) && value > 0 && value < 1e12)) return { error: "Enter the value in dollars" };
  const supabase = await createClient();
  const { data: note } = await supabase
    .from("mortgage_notes")
    .select("id")
    .eq("id", noteId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!note) return { error: "That note isn't in this book" };
  const bases = { ...((await getPluginData<NoteBases>(supabase, organizationId, PLUGIN_ID, NOTE_BASES_KEY)) ?? {}) };
  if (value === null) delete bases[noteId];
  else bases[noteId] = Math.round(value * 100) / 100;
  await setPluginData(supabase, organizationId, PLUGIN_ID, NOTE_BASES_KEY, bases);
  return { ok: true };
}

export async function refreshPropertyValues(organizationId: string): Promise<ActionResult> {
  if (!canWrite(await getCurrentUserRole(organizationId))) return { error: "Only owners and accountants can refresh values" };
  if (!(await isOn(organizationId))) return { error: "Property values is off in this book" };
  const done = await refreshBook(createAdminClient(), organizationId);
  if (!done) return { ok: true, message: "Refreshed a few minutes ago." };
  const { updated, missed } = done;
  return {
    ok: true,
    message: updated || missed ? `Refreshed. ${updated} estimated value${updated === 1 ? "" : "s"} replaced${missed ? `, ${missed} couldn't be valued` : ""}.` : "Refreshed.",
  };
}
