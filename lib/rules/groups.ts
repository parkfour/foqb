import type { SupabaseClient } from "@supabase/supabase-js";
import { validateRule, type Rule, type RuleGroup } from "@/lib/rules/types";
import { loadRuleGroups } from "@/lib/rules/apply";

export const DEFAULT_GROUP_NAME = "Categorization rules";

// The book's first rule group, made if it has none: where a rule goes
// when it's made from the Bank Feed.
export async function defaultRuleGroupId(supabase: SupabaseClient, organizationId: string): Promise<string> {
  const { data: first } = await supabase
    .from("rule_groups")
    .select("id")
    .eq("organization_id", organizationId)
    .order("priority")
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (first) return first.id as string;
  const { data, error } = await supabase
    .from("rule_groups")
    .insert({ organization_id: organizationId, name: DEFAULT_GROUP_NAME })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "Couldn't make a rule group");
  return data.id as string;
}

// What a test or a run applies: a rule not yet saved (run alone, as if on),
// one saved rule (likewise), or all of the book's rules.
export interface RuleSelection {
  draft?: Omit<Rule, "id" | "is_active" | "stop_processing"> & { id?: string };
  ruleId?: string;
}

export async function groupsForSelection(
  supabase: SupabaseClient,
  orgId: string,
  selection: RuleSelection,
): Promise<RuleGroup[] | string> {
  if (selection.draft) {
    const problem = validateRule(selection.draft);
    if (problem) return problem;
    const rule: Rule = { ...selection.draft, id: selection.draft.id ?? "draft", is_active: true, stop_processing: true };
    return [{ id: "draft", name: "Draft", priority: 0, is_active: true, stop_processing: true, rules: [rule] }];
  }
  const groups = await loadRuleGroups(supabase, orgId);
  if (!selection.ruleId) return groups;
  const only = groups.flatMap((g) => g.rules).find((r) => r.id === selection.ruleId);
  if (!only) return "Rule not found";
  return [{ id: "one", name: "One rule", priority: 0, is_active: true, stop_processing: true, rules: [{ ...only, is_active: true }] }];
}
