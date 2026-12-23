"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setEntryTagsAction } from "@/app/(dashboard)/tags/actions";
import type { TagOption } from "@/lib/tags";

export function TagChip({ tag }: { tag: TagOption }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
      <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: tag.color ?? "#94a3b8" }} />
      {tag.name}
    </span>
  );
}

// An entry's tags as chips; a writer can change them in place. The list
// opens in the row rather than floating: rows sit in scrolling tables that
// would clip a popover.
export function EntryTags({
  entryId,
  tags,
  selected,
  canEdit,
  label,
}: {
  entryId: string;
  tags: TagOption[];
  selected: string[];
  canEdit: boolean;
  label: string;
}) {
  const router = useRouter();
  const [ids, setIds] = useState(selected);
  const [newTag, setNewTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const chosen = tags.filter((t) => ids.includes(t.id));

  const save = (next: string[], name?: string) =>
    startTransition(async () => {
      const result = await setEntryTagsAction(entryId, next, name);
      setError(result.error);
      if (result.tagIds) {
        setIds(result.tagIds);
        setNewTag("");
        router.refresh();
      }
    });

  if (!canEdit) {
    return chosen.length > 0 ? (
      <span className="mt-1 flex flex-wrap gap-1">
        {chosen.map((t) => (
          <TagChip key={t.id} tag={t} />
        ))}
      </span>
    ) : null;
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {chosen.map((t) => (
        <TagChip key={t.id} tag={t} />
      ))}
      <details>
        <summary
          aria-label={`Tags for ${label}`}
          className="flex min-h-6 cursor-pointer list-none items-center rounded px-1 text-xs text-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
        >
          {chosen.length ? "Edit tags" : "+ Tag"}
        </summary>
        <div className="mt-1 w-56 rounded-md border border-slate-200 bg-white p-2 text-sm shadow-sm">
          {tags.length === 0 && <p className="px-1 py-1 text-xs text-slate-500">No tags yet.</p>}
          <ul className="max-h-48 overflow-y-auto">
            {tags.map((t) => (
              <li key={t.id}>
                <label className="flex min-h-8 items-center gap-2 rounded px-1 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    disabled={pending}
                    checked={ids.includes(t.id)}
                    onChange={(e) => save(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))}
                  />
                  {t.name}
                </label>
              </li>
            ))}
          </ul>
          <form
            className="mt-2 flex gap-1 border-t border-slate-100 pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (newTag.trim()) save(ids, newTag);
            }}
          >
            <input
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              maxLength={50}
              placeholder="New tag"
              aria-label="New tag name"
              className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
            />
            <button type="submit" disabled={pending || !newTag.trim()} className="rounded bg-slate-900 px-2 text-xs text-white disabled:opacity-50">
              Add
            </button>
          </form>
          {error && (
            <p role="alert" className="mt-1 text-xs text-red-600">
              {error}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
