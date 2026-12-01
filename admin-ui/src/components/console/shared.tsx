import * as React from "react";
import { useAuth } from "@/api/auth-context";
import Header from "@/components/layout/header";
import { navigationForRole } from "@/components/layout/navigation";
import { setOrganizationScope } from "@/api/session";
import BrandLogo from "@/components/BrandLogo";
import { cn } from "@/lib/utils";

export function ConsoleShell({ title, children }: { title: string; children: React.ReactNode }) {
  const { session, loading, signOut, setOrganization } = useAuth();
  const selectedOrg = new URLSearchParams(window.location.search).get("org") ?? "";

  React.useEffect(() => {
    if (session?.role === "platform_admin") setOrganizationScope(selectedOrg || null);
    else setOrganizationScope(null);
  }, [selectedOrg, session?.role]);

  React.useEffect(() => {
    if (!loading && !session) window.location.replace(import.meta.env.BASE_URL);
  }, [loading, session]);

  if (loading || !session) return <p className="p-6" role="status">Loading session…</p>;
  const navigation = navigationForRole(session.role);
  const currentPath = window.location.pathname.replace(import.meta.env.BASE_URL.replace(/\/$/, ""), "") || "/";
  return (
    <div className="flex min-h-screen bg-background">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-card md:flex">
        <div className="flex h-16 items-center border-b px-5">
          <BrandLogo />
        </div>
        <p className="px-5 pb-2 pt-5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Workspace</p>
        <nav aria-label="Workspace" className="flex-1 space-y-0.5 overflow-y-auto px-3 pb-4">
          {navigation.map((item) => {
            const active = currentPath === item.to;
            return (
              <a
                aria-current={active ? "page" : undefined}
                className={cn(
                  "block rounded-md px-3 py-2 text-sm transition-colors",
                  active ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                href={`${import.meta.env.BASE_URL}${item.to.replace(/^\//, "")}`}
                key={item.to}
              >
                {item.label}
              </a>
            );
          })}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
        <Header onSignOut={() => { signOut(); window.location.assign(import.meta.env.BASE_URL); }} />
        <main className="mx-auto w-full max-w-7xl space-y-6 p-4 md:p-8">
          <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
          {children}
        </main>
      </div>
    </div>
  );
}

export function LoadingState({ children = "Loading…" }: { children?: React.ReactNode }) {
  return <p role="status" className="py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export function ErrorState({ message }: { message: string }) {
  return <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{message}</p>;
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed bg-card/50 p-10 text-center text-sm text-muted-foreground">{children}</p>;
}

const STATUS_TONE: Record<string, string> = {
  published: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-400",
  active: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-400",
  completed: "bg-primary/10 text-primary ring-primary/20",
  sent: "bg-primary/10 text-primary ring-primary/20",
  delivered: "bg-primary/10 text-primary ring-primary/20",
  pending: "bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-400",
  paused: "bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-400",
  queued: "bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-400",
  failed: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-400",
  open: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-400",
  dead: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-400",
};

export function StatusBadge({ status }: { status: string }) {
  const tone = STATUS_TONE[status.toLowerCase()] ?? "bg-muted text-muted-foreground ring-border";
  return (
    <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ring-1 ring-inset", tone)}>
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function ConfirmDialog({
  label,
  description,
  onConfirm,
  children,
}: {
  label: string;
  description: string;
  onConfirm: () => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" className="inline-flex h-9 items-center rounded-md border border-input bg-card px-3 text-sm font-semibold shadow-sm transition-colors hover:bg-muted" onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4 backdrop-blur-[2px]" role="presentation">
          <section aria-labelledby="confirm-title" aria-modal="true" className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 shadow-xl" role="dialog">
            <h2 id="confirm-title" className="text-lg font-semibold">{label}</h2>
            <p className="text-sm text-muted-foreground">{description}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="inline-flex h-9 items-center rounded-md border border-input bg-card px-3 text-sm font-semibold hover:bg-muted" onClick={() => setOpen(false)}>Cancel</button>
              <button type="button" className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground shadow-sm hover:bg-primary/90" onClick={() => { onConfirm(); setOpen(false); }}>Confirm</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

export function DataTable<T>({
  columns,
  rows,
  page,
  pageSize,
  total,
  onPageChange,
  rowKey,
}: {
  columns: Array<{ key: string; label: string; render: (row: T) => React.ReactNode }>;
  rows: T[];
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  rowKey: (row: T) => React.Key;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/50"><tr>{columns.map((column) => <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground" key={column.key}>{column.label}</th>)}</tr></thead>
          <tbody>{rows.map((row) => <tr className="border-t transition-colors hover:bg-muted/40" key={rowKey(row)}>{columns.map((column) => <td className="px-4 py-3" key={column.key}>{column.render(row)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="flex items-center justify-between border-t bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        <span>{total === 0 ? "0 results" : `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}</span>
        <div className="flex gap-2">
          <button type="button" className="rounded-md border border-input bg-card px-3 py-1 text-[13px] font-semibold transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</button>
          <button type="button" className="rounded-md border border-input bg-card px-3 py-1 text-[13px] font-semibold transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}
