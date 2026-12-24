import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi } from "@/api/admin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConsoleShell } from "./console-shell";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "./shared";

/** Paid courses (Stripe) and WhatsApp message templates (Twilio Content API). */

const errorText = (error: unknown) => (error instanceof Error ? error.message : "The request failed. Please try again.");

export function PaymentsScreen() {
  const payments = useQuery({ queryKey: ["payments"], queryFn: adminApi.payments.list, refetchInterval: 30000 });
  return (
    <ConsoleShell title="Payments">
      <p className="text-sm text-muted-foreground">Paid courses are sold through Stripe Checkout. Set a price on a course (Courses → Program tools). When a learner asks to start it they get a secure payment link in chat; access is granted only after Stripe confirms the payment.</p>
      {payments.isLoading ? <LoadingState>Loading payments…</LoadingState>
        : payments.isError || !payments.data ? <ErrorState message={errorText(payments.error)} />
          : <>
            {!payments.data.enabled && <ErrorState message="Stripe is not configured. Set STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and PUBLIC_BASE_URL on the server." />}
            {payments.data.payments.length === 0 ? <EmptyState>No payments yet.</EmptyState> : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-muted/50 text-xs uppercase text-muted-foreground"><tr><th className="px-4 py-2">Course</th><th className="px-4 py-2">Learner</th><th className="px-4 py-2">Amount</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">When</th></tr></thead>
                  <tbody>{payments.data.payments.map((p) => (
                    <tr className="border-t" key={p.id}><td className="px-4 py-2">{p.courseTitle}</td><td className="px-4 py-2">{p.phone}</td><td className="px-4 py-2">{new Intl.NumberFormat("en-IN", { style: "currency", currency: p.currency.toUpperCase() }).format(p.amountCents / 100)}</td><td className="px-4 py-2"><StatusBadge status={p.status} /></td><td className="px-4 py-2">{new Date(p.paidAt ?? p.createdAt).toLocaleString()}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </>}
    </ConsoleShell>
  );
}

export function TemplatesScreen() {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["message-templates"], queryFn: adminApi.messageTemplates.list });
  const [name, setName] = React.useState("");
  const [body, setBody] = React.useState("");
  const [examples, setExamples] = React.useState("");
  const [category, setCategory] = React.useState<"UTILITY" | "MARKETING" | "AUTHENTICATION">("UTILITY");
  const [error, setError] = React.useState("");
  const [info, setInfo] = React.useState("");
  const create = useMutation({
    mutationFn: () => adminApi.messageTemplates.create({ name: name.trim(), body, examples: examples.split(",").map((e) => e.trim()).filter(Boolean) }),
    onSuccess: async (result) => { setError(""); setInfo(`Template created (${result.sid}). Submit it for WhatsApp approval below.`); setBody(""); setExamples(""); await client.invalidateQueries({ queryKey: ["message-templates"] }); },
    onError: (cause) => { setInfo(""); setError(errorText(cause)); },
  });
  const submit = useMutation({
    mutationFn: ({ sid, templateName }: { sid: string; templateName: string }) => adminApi.messageTemplates.submit(sid, { name: templateName, category }),
    onSuccess: async (result) => { setError(""); setInfo(`Submitted for approval (${result.status}). WhatsApp usually replies within a day.`); await client.invalidateQueries({ queryKey: ["message-templates"] }); },
    onError: (cause) => { setInfo(""); setError(errorText(cause)); },
  });
  return (
    <ConsoleShell title="WhatsApp templates">
      <p className="text-sm text-muted-foreground">WhatsApp only lets you start a conversation (or write after 24 hours of silence) with an approved template. Create one here and submit it for approval. Choose an approved template in the broadcast composer, or set <code>TWILIO_CONTENT_SID_BROADCAST</code> on the server as the default.</p>
      {error && <ErrorState message={error} />}
      {info && <p className="text-sm" role="status">{info}</p>}
      <section aria-label="New template" className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold">New template</h2>
        <label className="block space-y-1 text-sm">Name (lower-case, digits, _)<Input aria-label="Template name" maxLength={60} onChange={(event) => setName(event.target.value)} placeholder="class_reminder" value={name} /></label>
        <label className="block space-y-1 text-sm">Message (use {"{{1}}"}, {"{{2}}"} for variables)
          <textarea aria-label="Template text" className="min-h-24 w-full rounded-md border bg-background p-2 text-sm" maxLength={1024} onChange={(event) => setBody(event.target.value)} placeholder="Hi {{1}}, your class starts at {{2}} today." value={body} />
        </label>
        <label className="block space-y-1 text-sm">Example values, in order (comma separated)<Input aria-label="Example values" onChange={(event) => setExamples(event.target.value)} placeholder="Asha, 5pm" value={examples} /></label>
        <Button disabled={!name.trim() || !body.trim() || create.isPending} onClick={() => create.mutate()} type="button">Create template</Button>
      </section>
      <label className="flex items-center gap-2 text-sm">Category when submitting
        <select aria-label="Category" className="h-10 rounded-md border bg-background px-2" onChange={(event) => setCategory(event.target.value as typeof category)} value={category}>
          <option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option><option value="AUTHENTICATION">Authentication</option>
        </select>
      </label>
      {list.isLoading ? <LoadingState>Loading templates…</LoadingState>
        : list.isError ? <ErrorState message={errorText(list.error)} />
          : !list.data?.templates.length ? <EmptyState>No templates yet.</EmptyState>
            : <ul className="divide-y rounded-lg border">
              {list.data.templates.map((t) => (
                <li className="space-y-1 p-3 text-sm" key={t.sid}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{t.name} <span className="text-xs text-muted-foreground">({t.language})</span></span>
                    <span className="flex items-center gap-2">
                      {t.approval ? <StatusBadge status={t.approval.status} /> : <span className="text-xs text-muted-foreground">not submitted</span>}
                      {!t.approval && <Button disabled={submit.isPending} onClick={() => submit.mutate({ sid: t.sid, templateName: /^[a-z0-9_]+$/u.test(t.name) ? t.name : t.name.toLowerCase().replace(/[^a-z0-9_]+/gu, "_") })} size="sm" variant="outline">Submit for approval</Button>}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-muted-foreground">{t.body}</p>
                  <p className="font-mono text-xs text-muted-foreground">{t.sid}{t.approval?.rejectionReason ? ` · rejected: ${t.approval.rejectionReason}` : ""}</p>
                </li>
              ))}
            </ul>}
    </ConsoleShell>
  );
}
