import { apiRoute, fromDatabase } from "@/lib/api/v1";

// GET /api/v1/organizations: the books the token's user belongs to, with their role.
export const GET = apiRoute(async ({ caller }) => {
  const { data, error } = await caller.supabase
    .from("organization_members")
    .select("role, organizations(id, name, workspace_type, currency, timezone)")
    .eq("user_id", caller.userId);
  if (error) throw fromDatabase(error);
  return {
    data: ((data ?? []) as unknown as { role: string; organizations: Record<string, unknown> | null }[])
      .filter((m) => m.organizations)
      .map((m) => ({ ...m.organizations, role: m.role })),
  };
});
