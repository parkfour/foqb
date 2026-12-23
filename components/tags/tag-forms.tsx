"use client";

import { useActionState } from "react";
import { createTag, updateTag } from "@/app/(dashboard)/tags/actions";
import type { ActionState } from "@/app/(dashboard)/actions";
import type { TagOption } from "@/lib/tags";

const initialState: ActionState = { error: null };
const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";
const button =
  "min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50";

export function AddTagForm() {
  const [state, formAction, pending] = useActionState(createTag, initialState);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input name="name" required maxLength={50} placeholder="New tag" aria-label="New tag name" className={input} />
      <input name="color" type="color" defaultValue="#64748b" aria-label="Tag color" className="h-10 w-12 rounded border border-slate-300" />
      <button type="submit" disabled={pending} className={button}>
        Add tag
      </button>
      {state.error && <p role="alert" className="text-sm text-red-600">{state.error}</p>}
    </form>
  );
}

export function EditTagForm({ tag }: { tag: TagOption }) {
  const [state, formAction, pending] = useActionState(updateTag, initialState);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={tag.id} />
      <input name="name" required maxLength={50} defaultValue={tag.name} aria-label={`Name of tag ${tag.name}`} className={input} />
      <input name="color" type="color" defaultValue={tag.color ?? "#64748b"} aria-label={`Color of tag ${tag.name}`} className="h-10 w-12 rounded border border-slate-300" />
      <button type="submit" disabled={pending} className={button}>
        Save
      </button>
      {state.error && <p role="alert" className="text-sm text-red-600">{state.error}</p>}
    </form>
  );
}
