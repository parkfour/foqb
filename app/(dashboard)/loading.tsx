// Shown while any page in the app loads (a period change, a report), so a
// click answers at once instead of leaving the old page up.
export default function Loading() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-label="Loading">
      <div className="h-8 w-48 animate-pulse rounded-md bg-slate-200" />
      <div className="h-32 animate-pulse rounded-lg border border-slate-200 bg-white shadow-sm" />
      <div className="h-72 animate-pulse rounded-lg border border-slate-200 bg-white shadow-sm" />
    </div>
  );
}
