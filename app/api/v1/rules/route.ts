import { apiRoute } from "@/lib/api/v1";
import { loadRuleGroups } from "@/lib/rules/apply";

// GET /api/v1/rules?organization_id=: rule groups, each with its rules,
// conditions (triggers) and actions, in the order they run.
export const GET = apiRoute(async (ctx) => ({ data: await loadRuleGroups(ctx.caller.supabase, ctx.orgId()) }));
