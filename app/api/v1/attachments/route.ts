import { todayInBook } from "@/lib/api/accounts";
import { ATTACHMENT_COLUMNS } from "@/lib/api/columns";
import { apiRoute, fromDatabase, listResult } from "@/lib/api/v1";

// GET /api/v1/attachments?organization_id=: every attachment in the book
// and the entry it's on, oldest first, so one added while the pages are
// being read comes at the end.
export const GET = apiRoute(async (ctx) => {
  const orgId = ctx.orgId();
  const page = ctx.page();
  const { supabase } = ctx.caller;
  await todayInBook(supabase, orgId);
  const { data, count, error } = await supabase
    .from("attachments")
    .select(`${ATTACHMENT_COLUMNS}, journal_entry_id`, { count: "exact" })
    .eq("organization_id", orgId)
    .order("created_at")
    .order("id")
    .range(page.offset, page.offset + page.limit - 1);
  if (error) throw fromDatabase(error);
  return listResult(data, count, page);
});
