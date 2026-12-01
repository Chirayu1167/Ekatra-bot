"use client";

import * as React from "react";
import { useAuth } from "@/api/auth-context";
import Sidebar from "@/components/dashboard/Sidebar";
import Header from "@/components/layout/header";
import { cn } from "@/lib/utils";

export function ConsoleShell({ children, title }: { children?: React.ReactNode; title?: string }) {
  const { session, loading, signOut } = useAuth();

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
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <div className="relative min-w-0 flex-1">
        <Header onSignOut={() => { signOut(); window.location.assign("/"); }} />
        <main className="mx-auto w-full max-w-7xl space-y-6 p-4 md:p-8">
          {title && (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
