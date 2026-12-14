import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { GETTING_STARTED_URL } from "@/lib/legal/source-code";

const STEPS: { title: string; body: string; href?: string }[] = [
  {
    title: "Connect your bank",
    body: "Transactions come in on their own, and each account's opening balance is worked out for you.",
  },
  {
    title: "Check your chart of accounts",
    body: "Six starter accounts are ready. Add an expense account for each kind of spending you want to see on reports.",
    href: "/accounts",
  },
  {
    title: "Starting earlier, or moving from another app?",
    body: "Older months can come from statement PDFs, and past entries from a Wave export or a spreadsheet.",
    href: `${GETTING_STARTED_URL}#3-bring-in-your-transactions`,
  },
];

// A business book with nothing booked yet: next steps instead of a
// dashboard of zeros.
export function EmptyBook({ canWrite }: { canWrite: boolean }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-balance text-xl font-semibold text-slate-900">Let&apos;s get your books started</h1>
      {canWrite ? (
        <>
          <p className="mt-1 text-pretty text-sm text-slate-600">
            Nothing has been booked yet. Once transactions come in, this page shows your totals.
          </p>
          <ol className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
            {STEPS.map((step, i) => {
              const external = step.href?.startsWith("http") ?? false;
              const content = (
                <>
                  <p className="text-balance text-sm font-semibold text-slate-900">
                    {i + 1}. {step.title}
                    {external && (
                      <>
                        <ExternalLink className="ml-1 inline h-3.5 w-3.5 align-[-2px] text-slate-400" aria-hidden="true" />
                        <span className="sr-only"> (opens in a new tab)</span>
                      </>
                    )}
                  </p>
                  <p className="mt-1 text-pretty text-sm text-slate-600">{step.body}</p>
                </>
              );
              return (
                <li key={step.title}>
                  {step.href ? (
                    <Link
                      href={step.href}
                      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      className="block h-full rounded-md border border-slate-200 p-4 hover:border-slate-300 hover:bg-slate-50"
                    >
                      {content}
                    </Link>
                  ) : (
                    <div className="h-full rounded-md border border-slate-200 p-4">{content}</div>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Link
              href="/settings#bank-connections"
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Connect a bank
            </Link>
            <Link
              href="/customers/invoices/new"
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              Create an invoice
            </Link>
            <a
              href={GETTING_STARTED_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 hover:text-slate-900 hover:underline"
            >
              Read the getting started guide
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        </>
      ) : (
        <p className="mt-1 text-pretty text-sm text-slate-600">
          Nothing has been booked in this book yet. Once someone who can edit it connects a bank or adds
          transactions, this page shows the totals.
        </p>
      )}
    </section>
  );
}
