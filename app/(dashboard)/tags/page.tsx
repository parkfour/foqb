import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { AddTagForm, EditTagForm } from "@/components/tags/tag-forms";
import { TagChip } from "@/components/tags/entry-tags";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole } from "@/lib/org/current";
import { fetchTags } from "@/lib/tags";
import { deleteTag } from "./actions";

const DESCRIPTION = "Labels for journal entries (a trip, a project, reimbursable), any number on an entry.";

export default async function TagsPage() {
  const orgId = await getCurrentOrgId();
  if (!orgId) {
    return (
      <div>
        <PageHeader title="Tags" description={DESCRIPTION} />
        <p className="text-sm text-slate-500">Create an organization first.</p>
      </div>
    );
  }
  const supabase = await createClient();
  const [tags, role, { data: counts }] = await Promise.all([
    fetchTags(supabase, orgId),
    getCurrentUserRole(orgId),
    supabase.from("journal_entry_tags").select("tag_id").eq("organization_id", orgId),
  ]);
  const used = new Map<string, number>();
  for (const row of (counts ?? []) as { tag_id: string }[]) used.set(row.tag_id, (used.get(row.tag_id) ?? 0) + 1);
  const userCanWrite = canWrite(role);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Tags" description={DESCRIPTION} />
      <p className="text-sm text-slate-600">
        Tag entries on the Register, Bank Transactions and Journal Entries, or let{" "}
        <Link href="/rules" className="underline hover:text-slate-900">rules</Link> tag them as they come in. Reports can be
        narrowed to one tag.
      </p>
      {userCanWrite && <AddTagForm />}
      <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <caption className="sr-only">Tags</caption>
          <tbody>
            {tags.length === 0 ? (
              <tr>
                <td className="px-5 py-6 text-center text-slate-500">No tags yet.</td>
              </tr>
            ) : (
              tags.map((tag) => (
                <tr key={tag.id} className="border-b border-slate-100 last:border-0">
                  <td className="px-5 py-3">{userCanWrite ? <EditTagForm tag={tag} /> : <TagChip tag={tag} />}</td>
                  <td className="px-5 py-3 text-slate-600">
                    <Link href={`/journal?tag=${tag.id}`} className="hover:underline">
                      {used.get(tag.id) ?? 0} {(used.get(tag.id) ?? 0) === 1 ? "entry" : "entries"}
                    </Link>
                  </td>
                  <td className="px-5 py-3 text-right">
                    {userCanWrite && (
                      <form action={deleteTag}>
                        <input type="hidden" name="id" value={tag.id} />
                        <button
                          type="submit"
                          aria-label={`Delete tag ${tag.name}`}
                          className="min-h-9 rounded text-sm text-slate-400 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                        >
                          Delete
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
