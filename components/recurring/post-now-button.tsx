"use client";

import { useState, useTransition } from "react";
import { postRecurringEntryNow } from "@/app/(dashboard)/journal/recurring/actions";

export function PostNowButton({ id, name }: { id: string; name: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        aria-label={`Generate ${name} now`}
        onClick={() => startTransition(async () => setError((await postRecurringEntryNow(id)).error))}
        className="text-slate-600 underline hover:text-slate-900 disabled:opacity-50"
      >
        Generate now
      </button>
      {error && <span role="alert" className="text-red-600">{error}</span>}
    </span>
  );
}
