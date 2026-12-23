"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentOrgId } from "@/lib/org/current";
import type { ActionState } from "@/app/(dashboard)/actions";
import { applyRulesToPast, loadRuleGroups, previewRules, type ApplyResult, type PastFilter, type PastRowResult } from "@/lib/rules/apply";
import { validateRule, type Rule, type RuleAction, type RuleGroup, type RuleTrigger } from "@/lib/rules/types";

export interface RuleInput {
  id?: string;
  group_id: string;
  name: string;
  priority: number;
  is_active: boolean;
  strict: boolean;
  stop_processing: boolean;
  triggers: RuleTrigger[];
  actions: RuleAction[];
}

function revalidate() {
  revalidatePath("/rules");
}

function intOr(value: FormDataEntryValue | null, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) ? n : fallback;
}

export async function createRuleGroup(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const orgId = await getCurrentOrgId();
  const name = ((formData.get("name") as string) ?? "").trim();
  if (!orgId) return { error: "Choose a book first" };
  if (!name || name.length > 100) return { error: "Give the group a name (up to 100 characters)" };
  const supabase = await createClient();
  const { error } = await supabase.from("rule_groups").insert({
    organization_id: orgId,
    name,
    priority: intOr(formData.get("priority"), 10),
    stop_processing: formData.get("stopProcessing") === "on",
  });
  if (error) return { error: error.message };
  revalidate();
  return { error: null };
}

// Switches one of a group's flags.
export async function toggleRuleGroup(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  const field = formData.get("field") as string;
  if (!id || (field !== "is_active" && field !== "stop_processing")) return;
  const supabase = await createClient();
  await supabase.from("rule_groups").update({ [field]: formData.get("value") !== "true" }).eq("id", id);
  revalidate();
}

export async function deleteRuleGroup(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("rule_groups").delete().eq("id", id);
  revalidate();
}

export async function saveRuleAction(input: RuleInput): Promise<{ error: string | null; id?: string }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  if (!input.group_id) return { error: "Choose the rule's group" };
  const problem = validateRule(input);
  if (problem) return { error: problem };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_rule", {
    p_org_id: orgId,
    p_rule: {
      ...input,
      name: input.name.trim(),
      triggers: input.triggers.map((t) => ({ ...t, value: t.value.trim() })),
    },
  });
  if (error) return { error: error.message };
  revalidate();
  return { error: null, id: data as string };
}

export async function toggleRuleActive(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("rules").update({ is_active: formData.get("isActive") !== "true" }).eq("id", id);
  revalidate();
}

export async function deleteRule(formData: FormData): Promise<void> {
  const id = formData.get("id") as string;
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("rules").delete().eq("id", id);
  revalidate();
}

// Which rules to run: a draft from the editor (not saved yet), one saved
// rule, or the whole book's.
export interface RuleSelection {
  draft?: RuleInput;
  ruleId?: string;
}

async function selectedGroups(orgId: string, selection: RuleSelection): Promise<RuleGroup[] | string> {
  if (selection.draft) {
    const problem = validateRule(selection.draft);
    if (problem) return problem;
    const rule: Rule = { ...selection.draft, id: selection.draft.id ?? "draft", is_active: true, stop_processing: true };
    return [{ id: "draft", name: "Draft", priority: 0, is_active: true, stop_processing: true, rules: [rule] }];
  }
  const supabase = await createClient();
  const groups = await loadRuleGroups(supabase, orgId);
  if (!selection.ruleId) return groups;
  // One rule, run as if switched on.
  const only = groups.flatMap((g) => g.rules).find((r) => r.id === selection.ruleId);
  if (!only) return "Rule not found";
  return [{ id: "one", name: "One rule", priority: 0, is_active: true, stop_processing: true, rules: [{ ...only, is_active: true }] }];
}

export async function previewRulesAction(
  selection: RuleSelection,
  filter: PastFilter,
): Promise<{ error: string | null; rows?: PastRowResult[] }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  try {
    const groups = await selectedGroups(orgId, selection);
    if (typeof groups === "string") return { error: groups };
    return { error: null, rows: await previewRules(await createClient(), orgId, groups, filter) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't test the rules" };
  }
}

export async function applyRulesAction(
  selection: RuleSelection,
  filter: PastFilter,
): Promise<{ error: string | null; result?: ApplyResult }> {
  const orgId = await getCurrentOrgId();
  if (!orgId) return { error: "Choose a book first" };
  if (selection.draft) return { error: "Save the rule before applying it" };
  try {
    const groups = await selectedGroups(orgId, selection);
    if (typeof groups === "string") return { error: groups };
    const result = await applyRulesToPast(await createClient(), orgId, groups, filter);
    revalidatePath("/transactions");
    revalidatePath("/register");
    revalidatePath("/journal");
    return { error: null, result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Couldn't apply the rules" };
  }
}
