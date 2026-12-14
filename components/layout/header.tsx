"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, LogOut, Menu, Plus, UserCircle, WifiOff } from "lucide-react";
import Link from "next/link";
import { useOnlineStatus } from "@/components/providers/online-status-provider";
import { MOBILE_NAV_TRIGGER_ID, useMobileNav } from "@/components/layout/mobile-nav-provider";
import { logout } from "@/app/logout/actions";
import { switchOrganization } from "@/app/(dashboard)/actions";
import type { MemberRole, UserOrganization } from "@/lib/org/current";

interface HeaderProps {
  organizations: UserOrganization[];
  currentOrgId: string | null;
  role: MemberRole | null;
}

function orgLabel(org: UserOrganization): string {
  return `${org.name}${org.workspace_type === "household" ? " (Household)" : ""}`;
}

export function Header({ organizations, currentOrgId, role }: HeaderProps) {
  const isOnline = useOnlineStatus();
  const mobileNav = useMobileNav();
  const currentOrg = organizations.find((org) => org.id === currentOrgId) ?? organizations[0];
  // The list is open for one book; once a switch lands on another, it's
  // closed. (Closing it on the click itself would remove the form before
  // it submits.)
  const bookKey = currentOrgId ?? "";
  const [openFor, setOpenFor] = useState<string | null>(null);
  const menuOpen = openFor === bookKey;
  const setMenuOpen = (open: boolean) => setOpenFor(open ? bookKey : null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenFor(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenFor(null);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  return (
    <header className="flex h-16 items-center justify-between gap-2 print:hidden border-b border-slate-200 bg-white px-4 md:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <button
          id={MOBILE_NAV_TRIGGER_ID}
          type="button"
          onClick={mobileNav.open}
          aria-expanded={mobileNav.isOpen}
          aria-controls="sidebar-nav"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 md:hidden"
          aria-label="Open navigation"
        >
          <Menu className="h-5 w-5" />
        </button>
        {organizations.length > 0 && currentOrg ? (
          <div ref={menuContainerRef} className="relative min-w-0 max-w-full">
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-expanded={menuOpen}
              aria-label={`Switch organization: ${orgLabel(currentOrg)}`}
              className="flex min-h-11 max-w-[13rem] items-center gap-2 rounded-md border border-slate-200 bg-white py-1.5 pl-2.5 pr-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 sm:min-h-9 sm:max-w-xs"
            >
              {currentOrg.logoDataUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- data: URI, not an optimizable asset
                <img
                  src={currentOrg.logoDataUrl}
                  alt=""
                  className="h-5 w-5 shrink-0 rounded border border-slate-100 object-contain"
                />
              )}
              <span className="truncate">{orgLabel(currentOrg)}</span>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            </button>

            {menuOpen && (
              <div
                className="absolute left-0 z-40 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-md border border-slate-200 bg-white py-1 shadow-lg"
              >
                {organizations.map((org) => {
                  const isCurrent = org.id === currentOrgId;
                  return (
                    <form key={org.id} action={switchOrganization}>
                      <input type="hidden" name="organizationId" value={org.id} />
                      <button
                        type="submit"
                        aria-current={isCurrent ? "true" : undefined}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-slate-100 ${
                          isCurrent ? "font-semibold text-slate-900" : "text-slate-700"
                        }`}
                      >
                        <span className="truncate">{orgLabel(org)}</span>
                        {isCurrent && <Check className="h-4 w-4 shrink-0 text-slate-900" aria-hidden="true" />}
                      </button>
                    </form>
                  );
                })}
                <div className="my-1 border-t border-slate-100" aria-hidden="true" />
                <Link
                  href="/organizations/new"
                  onClick={() => setMenuOpen(false)}
                  className="flex items-center gap-2 px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
                >
                  <Plus className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                  <span>Create or restore another organization</span>
                </Link>
              </div>
            )}
          </div>
        ) : (
          <span className="text-sm font-medium text-slate-500">No organization</span>
        )}
        {role === "viewer" && (
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
            Read-only
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 sm:gap-4">
        {!isOnline && (
          <span
            className="flex items-center gap-1.5 rounded-full bg-red-100 px-2 py-1 text-xs font-medium text-red-800 sm:px-2.5"
            aria-label="Offline"
            title="Offline"
          >
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Offline</span>
          </span>
        )}

        <Link
          href="/settings#password"
          className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 text-slate-500 hover:bg-slate-50 sm:h-9 sm:w-9"
          aria-label="Your password and sign-in"
          title="Your password and sign-in"
        >
          <UserCircle className="h-5 w-5" />
        </Link>

        <form action={logout}>
          <button
            type="submit"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 text-slate-500 hover:bg-slate-50 sm:h-9 sm:w-9"
            aria-label="Log out"
            title="Log out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </form>
      </div>
    </header>
  );
}
