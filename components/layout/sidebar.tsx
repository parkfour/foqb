"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMobileNav } from "@/components/layout/mobile-nav-provider";
import { GETTING_STARTED_URL } from "@/lib/legal/source-code";
import {
  LayoutDashboard,
  Landmark,
  ClipboardCheck,
  BookOpen,
  BarChart3,
  ListFilter,
  NotebookPen,
  Tag,
  Tags,
  PiggyBank,
  Settings,
  Users,
  Building2,
  History,
  Boxes,
  Shield,
  ChevronDown,
  ChevronRight,
  X,
  TrendingUp,
  CreditCard,
  Home,
  ArrowLeftRight,
  PieChart,
  Puzzle,
  Clock,
  Car,
  LineChart,
  Repeat,
  ExternalLink,
  type LucideIcon,
} from "lucide-react";

interface NavLeaf {
  type: "link";
  href: string;
  label: string;
  icon: LucideIcon;
}

interface NavGroup {
  type: "group";
  label: string;
  icon: LucideIcon;
  prefix: string;
  items: { href: string; label: string }[];
}

interface NavHeading {
  type: "heading";
  label: string;
}

type NavEntry = NavLeaf | NavGroup | NavHeading;

const BASE_NAV_ENTRIES: NavEntry[] = [
  { type: "heading", label: "Daily" },
  { type: "link", href: "/", label: "Dashboard", icon: LayoutDashboard },
  { type: "link", href: "/transactions", label: "Bank Transactions", icon: Landmark },
  { type: "link", href: "/reconcile", label: "Reconcile", icon: ClipboardCheck },
  { type: "heading", label: "Sales & Purchases" },
  {
    type: "group",
    label: "Customers",
    icon: Users,
    prefix: "/customers",
    items: [
      { href: "/customers", label: "All Customers" },
      { href: "/customers/new", label: "New Customer" },
      { href: "/customers/invoices/new", label: "Invoice" },
      { href: "/customers/payments/new", label: "Receive Payment" },
      { href: "/customers/invoices", label: "All Invoices" },
      { href: "/customers/estimates", label: "Estimates" },
      { href: "/customers/credit-memos", label: "Credit Memos" },
      { href: "/customers/recurring", label: "Recurring Invoices" },
    ],
  },
  {
    type: "group",
    label: "Vendors",
    icon: Building2,
    prefix: "/vendors",
    items: [
      { href: "/vendors", label: "All Vendors" },
      { href: "/vendors/new", label: "New Vendor" },
      { href: "/vendors/bills/new", label: "Enter Bill" },
      { href: "/vendors/payments/new", label: "Make Payment" },
      { href: "/vendors/bills", label: "All Bills" },
      { href: "/vendors/recurring", label: "Recurring Bills" },
    ],
  },
  { type: "heading", label: "Books" },
  { type: "link", href: "/accounts", label: "Chart of Accounts", icon: BookOpen },
  { type: "link", href: "/journal", label: "Journal Entries", icon: NotebookPen },
  { type: "link", href: "/journal/recurring", label: "Recurring Entries", icon: Repeat },
  { type: "link", href: "/items", label: "Items", icon: Tag },
  { type: "link", href: "/fixed-assets", label: "Fixed Assets", icon: Boxes },
  { type: "heading", label: "Track" },
  { type: "link", href: "/time", label: "Time", icon: Clock },
  { type: "link", href: "/mileage", label: "Mileage", icon: Car },
  { type: "link", href: "/classes", label: "Classes", icon: Tag },
  { type: "link", href: "/tags", label: "Tags", icon: Tags },
  { type: "link", href: "/rules", label: "Rules", icon: ListFilter },
  { type: "heading", label: "Reports & Admin" },
  { type: "link", href: "/reports", label: "Financial Reports", icon: BarChart3 },
  { type: "link", href: "/between-books", label: "Between Your Books", icon: ArrowLeftRight },
  { type: "link", href: "/audit-log", label: "Audit Log", icon: History },
];

const HOUSEHOLD_NAV_ENTRIES: NavEntry[] = [
  { type: "link", href: "/", label: "Net Worth", icon: TrendingUp },
  { type: "link", href: "/register", label: "Register", icon: CreditCard },
  { type: "link", href: "/transactions", label: "Bank Transactions", icon: Landmark },
  { type: "link", href: "/reconcile", label: "Reconcile", icon: ClipboardCheck },
  { type: "link", href: "/budget", label: "Budget", icon: PieChart },
  { type: "link", href: "/piggy-banks", label: "Savings Goals", icon: PiggyBank },
  { type: "link", href: "/subscriptions", label: "Recurring Charges", icon: Repeat },
  { type: "link", href: "/properties", label: "Properties & Assets", icon: Home },
  { type: "link", href: "/mileage", label: "Mileage", icon: Car },
  { type: "link", href: "/investments", label: "Investments", icon: LineChart },
  { type: "link", href: "/cash-flow", label: "Cash Flow", icon: ArrowLeftRight },
  { type: "link", href: "/accounts", label: "Chart of Accounts", icon: BookOpen },
  { type: "link", href: "/journal", label: "Journal Entries", icon: NotebookPen },
  { type: "link", href: "/journal/recurring", label: "Recurring Entries", icon: Repeat },
  { type: "link", href: "/between-books", label: "Between Your Books", icon: ArrowLeftRight },
  { type: "link", href: "/tags", label: "Tags", icon: Tags },
  { type: "link", href: "/rules", label: "Rules", icon: ListFilter },
  { type: "link", href: "/audit-log", label: "Audit Log", icon: History },
];

const SETTINGS_NAV_ITEM: NavLeaf = { type: "link", href: "/settings", label: "Settings", icon: Settings };

const SITE_ADMIN_NAV_ITEM: NavLeaf = {
  type: "link",
  href: "/site-admin",
  label: "Site Admin",
  icon: Shield,
};

const NAV_GROUPS = BASE_NAV_ENTRIES.filter((entry): entry is NavGroup => entry.type === "group");

// Below md the sidebar is a drawer: a dialog while open, inert while closed.
const MOBILE_QUERY = "(max-width: 767px)";
function subscribeMobile(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(MOBILE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}
function isMobileNow() {
  return typeof window.matchMedia === "function" && window.matchMedia(MOBILE_QUERY).matches;
}

export function Sidebar({
  showSiteAdmin = false,
  workspaceType = "business",
  orgName,
  orgLogoDataUrl,
  sourceCodeUrl,
  pluginPages = [],
}: {
  showSiteAdmin?: boolean;
  workspaceType?: "business" | "household";
  orgName?: string;
  sourceCodeUrl?: string | null;
  orgLogoDataUrl?: string | null;
  // Enabled plugins' own pages, listed before Settings.
  pluginPages?: { href: string; label: string }[];
}) {
  const { isOpen, close } = useMobileNav();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const isMobile = useSyncExternalStore(subscribeMobile, isMobileNow, () => false);

  useEffect(() => {
    if (!isOpen) return;
    closeButtonRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, close]);
  const pathname = usePathname();
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    () => new Set(NAV_GROUPS.filter((group) => pathname.startsWith(group.prefix)).map((g) => g.label)),
  );

  const isHousehold = workspaceType === "household";
  const pluginEntries: NavLeaf[] = pluginPages.map((p) => ({ type: "link", ...p, icon: Puzzle }));
  const navEntries = isHousehold
    ? [
        ...HOUSEHOLD_NAV_ENTRIES,
        ...pluginEntries,
        SETTINGS_NAV_ITEM,
        ...(showSiteAdmin ? [SITE_ADMIN_NAV_ITEM] : []),
      ]
    : [
        ...BASE_NAV_ENTRIES,
        ...pluginEntries,
        SETTINGS_NAV_ITEM,
        ...(showSiteAdmin ? [SITE_ADMIN_NAV_ITEM] : []),
      ];

  function toggleGroup(label: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) {
        next.delete(label);
      } else {
        next.add(label);
      }
      return next;
    });
  }

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/30 md:hidden"
          onClick={close}
          aria-hidden="true"
        />
      )}

      <aside
        id="sidebar-nav"
        role={isMobile && isOpen ? "dialog" : undefined}
        aria-modal={isMobile && isOpen ? true : undefined}
        aria-label="Navigation"
        inert={isMobile && !isOpen ? true : undefined}
        className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 transform flex-col print:hidden border-r border-slate-200 bg-white transition-transform duration-200 md:sticky md:top-0 md:h-screen md:translate-x-0 ${
          isOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between px-4 py-4">
          {orgLogoDataUrl ? (
            <span className="flex items-center gap-2 overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element -- data: URI, not an optimizable asset */}
              <img
                src={orgLogoDataUrl}
                alt=""
                className="h-7 w-7 shrink-0 rounded-md border border-slate-100 object-contain"
              />
              <span className="truncate text-lg font-semibold text-slate-900">{orgName}</span>
            </span>
          ) : (
            <span className="flex items-center gap-2">
              <Image src="/icon.svg" alt="" width={28} height={28} unoptimized className="rounded-md" />
              <span className="text-lg font-semibold text-slate-900">FOQB</span>
            </span>
          )}
          <button
            ref={closeButtonRef}
            type="button"
            onClick={close}
            className="rounded-md p-1 text-slate-500 md:hidden"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-2">
          {navEntries.map((entry) => {
            if (entry.type === "heading") {
              return (
                <p
                  key={`heading-${entry.label}`}
                  className="mt-3 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 first:mt-0"
                >
                  {entry.label}
                </p>
              );
            }
            if (entry.type === "link") {
              const isActive = pathname === entry.href;
              const Icon = entry.icon;
              return (
                <Link
                  key={entry.href}
                  href={entry.href}
                  onClick={close}
                  className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {entry.label}
                </Link>
              );
            }

            const isExpanded = expandedGroups.has(entry.label);
            const Icon = entry.icon;
            const Chevron = isExpanded ? ChevronDown : ChevronRight;

            return (
              <div key={entry.label}>
                <button
                  type="button"
                  onClick={() => toggleGroup(entry.label)}
                  aria-expanded={isExpanded}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <Icon className="h-4 w-4" />
                  <span className="flex-1 text-left">{entry.label}</span>
                  <Chevron className="h-4 w-4" />
                </button>
                {isExpanded && (
                  <div className="ml-6 flex flex-col gap-1 border-l border-slate-200 pl-3">
                    {entry.items.map((item) => {
                      const isActive = pathname === item.href;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={close}
                          className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                            isActive
                              ? "bg-slate-900 text-white"
                              : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                          }`}
                        >
                          {item.label}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="shrink-0 px-4 py-3 text-xs text-slate-600">
          <p>
            <a
              href={GETTING_STARTED_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-6 items-center gap-1 py-1 font-medium text-slate-700 hover:text-slate-900 hover:underline"
            >
              Getting started
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
          <p>
            <Link
              href="/changelog"
              className="inline-flex min-h-6 items-center py-1 hover:text-slate-900 hover:underline"
              title="What's new"
            >
              v{process.env.NEXT_PUBLIC_APP_VERSION} · {process.env.NEXT_PUBLIC_GIT_SHA}
            </Link>
          </p>
          <p className="flex flex-wrap gap-x-3">
            <Link href="/terms" className="inline-flex min-h-6 items-center py-1 hover:text-slate-900 hover:underline">
              Terms
            </Link>
            <Link href="/privacy" className="inline-flex min-h-6 items-center py-1 hover:text-slate-900 hover:underline">
              Privacy
            </Link>
            <Link href="/security" className="inline-flex min-h-6 items-center py-1 hover:text-slate-900 hover:underline">
              Security
            </Link>
            {sourceCodeUrl && (
              <a
                href={sourceCodeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-6 items-center gap-0.5 py-1 hover:text-slate-900 hover:underline"
              >
                Source
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </p>
        </div>
      </aside>
    </>
  );
}
