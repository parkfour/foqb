import { apiRoute, badRequest, isUuid } from "@/lib/api/v1";
import { previewRules, type PastFilter } from "@/lib/rules/apply";
import { groupsForSelection, type RuleSelection } from "@/lib/rules/groups";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// POST /api/v1/rules/test { organization_id, rule? | rule_id?, start?, end?,
// bank_account_id?, include_categorized? }: what the rule (one not saved,
// one saved, or all of them) would do to the bank feed. Changes nothing.
export const POST = apiRoute(async (ctx) => {
  const body = await ctx.json();
  const orgId = ctx.orgId(body);
  const selection: RuleSelection = {};
  if (body.rule && typeof body.rule === "object") selection.draft = body.rule as RuleSelection["draft"];
  else if (body.rule_id !== undefined) {
    if (!isUuid(body.rule_id)) throw badRequest("rule_id is a rule's id");
    selection.ruleId = body.rule_id;
  }
  for (const key of ["start", "end"] as const) {
    if (body[key] !== undefined && (typeof body[key] !== "string" || !DATE.test(body[key] as string))) {
      throw badRequest(`${key} is a date, YYYY-MM-DD`);
    }
  }
  if (body.bank_account_id !== undefined && !isUuid(body.bank_account_id)) throw badRequest("bank_account_id is an account's id");
  const groups = await groupsForSelection(ctx.caller.supabase, orgId, selection);
  if (typeof groups === "string") throw badRequest(groups);
  const filter: PastFilter = {
    start: (body.start as string | undefined) ?? null,
    end: (body.end as string | undefined) ?? null,
    bankAccountId: (body.bank_account_id as string | undefined) ?? null,
    includeCategorized: body.include_categorized === true,
  };
  const rows = await previewRules(ctx.caller.supabase, orgId, groups, filter);
  return { data: rows, meta: { total: rows.length } };
});
