// SPDX-FileCopyrightText: 2026 Park Four, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

"use server";

import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentUserRole } from "@/lib/org/current";
import { getPluginData, setPluginData } from "@/lib/plugins/data";
import { getOrgEnabledPluginIds } from "@/lib/plugins/settings";
import { EU_STANDARD_RATES, isVatNumberShape } from "./rates";
import { vatReport } from "./report";
import type { VatSummary } from "./summary";

const PLUGIN = "eu-vat";

export interface VatSettings {
  country: string;
  vatNumber: string;
  // Liability: VAT charged on sales. Asset: VAT paid on purchases, to reclaim.
  outputAccountId: string;
  inputAccountId: string;
}

// Customers that are VAT-registered businesses in another EU country:
// their invoices carry no VAT, and the customer accounts for it.
export type ReverseChargeCustomers = Record<string, { vatNumber: string }>;

export interface VatSetup {
  settings: VatSettings;
  reverseCharge: ReverseChargeCustomers;
  customers: { id: string; name: string }[];
  accounts: { id: string; account_number: string; name: string; type: string }[];
  rates: { id: string; name: string; rate: number; is_active: boolean }[];
}

type Result<T = null> = { ok: true; value: T } | { ok: false; error: string };
const fail = (err: unknown): { ok: false; error: string } => ({ ok: false, error: err instanceof Error ? err.message : String(err) });

// Every action: the plugin is on for the book (acknowledged by the instance
// and the book), and the caller may read, or write.
async function open(orgId: string, write: boolean) {
  const supabase = await createClient();
  if (!(await getOrgEnabledPluginIds(supabase, orgId)).includes(PLUGIN)) {
    throw new Error("EU VAT isn't turned on for this book. An owner turns it on in Settings, after acknowledging its disclaimer.");
  }
  const role = await getCurrentUserRole(orgId);
  if (!role || (write && !canWrite(role))) throw new Error("You can't change VAT settings in this book.");
  return supabase;
}

const EMPTY: VatSettings = { country: "", vatNumber: "", outputAccountId: "", inputAccountId: "" };

export async function getVatSetup(orgId: string): Promise<Result<VatSetup>> {
  try {
    const supabase = await open(orgId, false);
    const [settings, reverseCharge, { data: customers }, { data: accounts }, { data: rates }] = await Promise.all([
      getPluginData<VatSettings>(supabase, orgId, PLUGIN, "settings"),
      getPluginData<ReverseChargeCustomers>(supabase, orgId, PLUGIN, "reverse-charge"),
      supabase.from("customers").select("id, name").eq("organization_id", orgId).eq("is_active", true).order("name"),
      supabase
        .from("accounts")
        .select("id, account_number, name, type")
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .is("currency", null)
        .in("type", ["asset", "liability"])
        .order("account_number"),
      supabase.from("sales_tax_rates").select("id, name, rate, is_active").eq("organization_id", orgId).order("name"),
    ]);
    return {
      ok: true,
      value: {
        settings: settings ?? EMPTY,
        reverseCharge: reverseCharge ?? {},
        customers: (customers ?? []) as VatSetup["customers"],
        accounts: (accounts ?? []) as VatSetup["accounts"],
        rates: (rates ?? []) as VatSetup["rates"],
      },
    };
  } catch (err) {
    return fail(err);
  }
}

export async function saveVatSetup(orgId: string, settings: VatSettings, reverseCharge: ReverseChargeCustomers): Promise<Result> {
  try {
    const supabase = await open(orgId, true);
    if (settings.country && !EU_STANDARD_RATES[settings.country]) throw new Error("Choose an EU country");
    if (settings.vatNumber && !isVatNumberShape(settings.vatNumber)) throw new Error("That doesn't look like an EU VAT number");
    for (const [, c] of Object.entries(reverseCharge)) {
      if (!isVatNumberShape(c.vatNumber)) throw new Error(`${c.vatNumber || "A blank"} isn't an EU VAT number`);
    }
    await Promise.all([
      setPluginData(supabase, orgId, PLUGIN, "settings", settings),
      setPluginData(supabase, orgId, PLUGIN, "reverse-charge", reverseCharge),
    ]);
    return { ok: true, value: null };
  } catch (err) {
    return fail(err);
  }
}

// A VAT rate is a named sales tax rate (Settings -> Sales tax) whose
// credit goes to the output VAT account; invoices pick it like any other.
export async function addVatRate(orgId: string, name: string, rate: number): Promise<Result> {
  try {
    const supabase = await open(orgId, true);
    const settings = await getPluginData<VatSettings>(supabase, orgId, PLUGIN, "settings");
    if (!settings?.outputAccountId) throw new Error("Choose the output VAT account first");
    if (!(rate > 0 && rate < 100) || !name.trim()) throw new Error("A name and a rate between 0 and 100 are needed");
    const { error } = await supabase
      .from("sales_tax_rates")
      .insert({ organization_id: orgId, name: name.trim(), rate, account_id: settings.outputAccountId });
    if (error) throw new Error(error.code === "23505" ? "There's already a rate with that name" : error.message);
    return { ok: true, value: null };
  } catch (err) {
    return fail(err);
  }
}

export async function getVatSummary(orgId: string, start: string, end: string): Promise<Result<VatSummary>> {
  try {
    return { ok: true, value: await vatReport(await open(orgId, false), orgId, start, end) };
  } catch (err) {
    return fail(err);
  }
}
