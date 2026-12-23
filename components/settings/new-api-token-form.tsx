"use client";

import { useActionState } from "react";
import { createApiToken } from "@/app/(dashboard)/settings/api-token-actions";

const input = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";

export function NewApiTokenForm() {
  const [state, formAction, pending] = useActionState(createApiToken, { error: null });
  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Name
          <input name="name" required maxLength={100} placeholder="Spreadsheet sync" className={input} />
        </label>
        <fieldset className="flex items-center gap-3 text-sm text-slate-700">
          <legend className="sr-only">What it can do</legend>
          <label className="flex items-center gap-1">
            <input type="checkbox" name="scopes" value="read" defaultChecked /> Read
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" name="scopes" value="write" /> Write
          </label>
        </fieldset>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Expires
          <select name="expires_in_days" defaultValue="90" className={input}>
            <option value="30">in 30 days</option>
            <option value="90">in 90 days</option>
            <option value="366">in a year</option>
            <option value="0">never</option>
          </select>
        </label>
        <button
          type="submit"
          disabled={pending}
          className="min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Make token
        </button>
      </form>
      {state.error && <p role="alert" className="text-sm text-red-600">{state.error}</p>}
      {state.token && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-medium">Copy it now: it won&apos;t be shown again.</p>
          <code className="mt-1 block break-all select-all font-mono text-xs">{state.token}</code>
        </div>
      )}
    </div>
  );
}
