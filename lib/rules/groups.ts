import type { SupabaseClient } from "@supabase/supabase-js";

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
