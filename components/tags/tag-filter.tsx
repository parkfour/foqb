import type { TagOption } from "@/lib/tags";

// A ?tag= filter as a plain GET form, keeping the page's other parameters.
export function TagFilter({
  tags,
  selected,
  keep = {},
  action,
}: {
  tags: TagOption[];
  selected?: string;
  keep?: Record<string, string | undefined>;
  action?: string;
}) {
  if (tags.length === 0) return null;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      {Object.entries(keep).map(([name, value]) =>
        value ? <input key={name} type="hidden" name={name} value={value} /> : null,
      )}
      <label className="flex items-center gap-2 text-sm text-slate-700">
        Tag
        <select
          name="tag"
          defaultValue={selected ?? ""}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
        >
          <option value="">Any tag</option>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        className="min-h-10 rounded-md border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
      >
        Filter
      </button>
    </form>
  );
}
