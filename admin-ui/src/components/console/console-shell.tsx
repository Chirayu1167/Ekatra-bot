"use client";

import * as React from "react";
import { useAuth } from "@/api/auth-context";
import Sidebar from "@/components/dashboard/Sidebar";
import { setOrganizationScope } from "@/api/session";

/**
 * Page chrome shared with the MicroLearn console: sidebar + scrolling main area with a centred
 * container, then a title block (h1 + muted description) and the page content.
 */
export function ConsoleShell({
  children,
  title,
  description,
  actions,
}: {
  children?: React.ReactNode;
  title?: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  const { session, loading } = useAuth();
  const selectedOrg = new URLSearchParams(window.location.search).get("org") ?? "";

  // A platform admin can act inside one organisation with ?org=<slug>.
  React.useEffect(() => {
    if (session?.role === "platform_admin") setOrganizationScope(selectedOrg || null);
    else setOrganizationScope(null);
  }, [selectedOrg, session?.role]);

  React.useEffect(() => {
    if (!loading && !session) {
      window.location.replace("/");
    }
  }, [loading, session]);

  if (loading || !session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" role="status" aria-label="Loading">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="container mx-auto space-y-6 py-6 px-4 md:px-6">
          {title && (
            <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h1 className="text-2xl font-bold">{title}</h1>
                {description && <p className="text-muted-foreground">{description}</p>}
              </div>
              {actions}
            </header>
          )}
          {children}
        </div>
      </main>
    </div>
  );
}
