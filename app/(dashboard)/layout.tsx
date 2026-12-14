import type { ReactNode } from "react";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { DownloadButton } from "@/components/ui/download-button";
import { createClient } from "@/lib/supabase/server";
import { canWrite, getCurrentOrgId, getCurrentUserRole, getOrgStatus, getUserOrganizations } from "@/lib/org/current";
import { isSiteAdmin } from "@/lib/org/site-admin";
import { requireCurrentPolicyAcceptance } from "@/lib/legal/policy";
import { getSourceCodeUrl } from "@/lib/legal/source-code";
import { getBookClock } from "@/lib/org/book-clock";
import { BookClockProvider } from "@/components/providers/book-clock-provider";
import { BookCurrencyProvider } from "@/components/providers/book-currency-provider";
import { getBookCurrency } from "@/lib/org/book-currency";
import { EnabledPluginsProvider } from "@/components/plugins/plugin-slot";
import { ungatedPluginIds } from "@/lib/plugins/acknowledgements";
import { getOrgEnabledPluginIds } from "@/lib/plugins/settings";
import { pluginPageLinks } from "@/lib/plugins/pages";
import { UncategorizedToast } from "@/components/layout/uncategorized-toast";
import { MobileNavProvider } from "@/components/layout/mobile-nav-provider";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  await requireCurrentPolicyAcceptance();

  const [currentOrgId, organizations, siteAdmin] = await Promise.all([
    getCurrentOrgId(),
    getUserOrganizations(),
    isSiteAdmin(),
  ]);
  const [role, orgStatus, bookClock, currency] = await Promise.all([
    getCurrentUserRole(currentOrgId),
    getOrgStatus(currentOrgId),
    getBookClock(currentOrgId),
    getBookCurrency(currentOrgId),
  ]);

  let orgPluginIds = ungatedPluginIds();
  if (currentOrgId) {
    const supabase = await createClient();
    orgPluginIds = await getOrgEnabledPluginIds(supabase, currentOrgId).catch(() => ungatedPluginIds());
  }

  const currentOrg = organizations.find((org) => org.id === currentOrgId) ?? null;

  return (
    <MobileNavProvider>
      <div className="flex min-h-screen bg-slate-50">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:shadow-lg"
        >
          Skip to main content
        </a>
        <Sidebar
          showSiteAdmin={siteAdmin}
          workspaceType={currentOrg?.workspace_type ?? "business"}
          orgName={currentOrg?.name}
          orgLogoDataUrl={currentOrg?.logoDataUrl}
          sourceCodeUrl={getSourceCodeUrl()}
          pluginPages={pluginPageLinks(currentOrg?.workspace_type ?? "business", orgPluginIds)}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <Header organizations={organizations} currentOrgId={currentOrgId} role={role} />
          <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-6 focus:outline-none md:px-8">
            {orgStatus === "suspended" && (
              <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <p className="font-medium">This organization has been suspended.</p>
                <p className="mt-1 text-amber-800">
                  Contact your Site Admin to restore access.
                  {role === "owner" && (
                    <>
                      {" "}
                      You can still{" "}
                      <DownloadButton
                        href="/api/export/organization"
                        label="download a backup"
                        className="underline"
                      />{" "}
                      of your data.
                    </>
                  )}
                </p>
              </div>
            )}
            <BookClockProvider timeZone={bookClock.timeZone} changes={bookClock.changes}>
              <BookCurrencyProvider currency={currency}>
                <EnabledPluginsProvider ids={orgPluginIds}>{children}</EnabledPluginsProvider>
              </BookCurrencyProvider>
            </BookClockProvider>
            {canWrite(role) && (
              <UncategorizedToast suppressOnDashboard={currentOrg?.workspace_type !== "household"} />
            )}
          </main>
        </div>
      </div>
    </MobileNavProvider>
  );
}
