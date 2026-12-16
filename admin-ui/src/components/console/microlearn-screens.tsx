import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi, downloadCsv, type LearnerImportPreview, type LearnerImportResult } from "@/api/admin";
import { useAuth } from "@/api/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConsoleShell } from "./console-shell";
import { ConfirmDialog, EmptyState, ErrorState, LoadingState, StatusBadge } from "./shared";

/** Screens ported from MicroLearn: cohorts + CSV import, and the staff analytics overview. */

function message(error: unknown): string {
  return error instanceof Error ? error.message : "The request failed. Please try again.";
}

const MAX_CSV_BYTES = 200 * 1024;

function readCsvFile(file: File): Promise<string> {
  if (file.size > MAX_CSV_BYTES) return Promise.reject(new Error("That file is larger than 200 KB."));
  return file.text();
}

function CsvInput({ label, value, onChange }: { label: string; value: string; onChange: (csv: string) => void }) {
  const [error, setError] = React.useState("");
  return (
    <div className="space-y-2">
      <label className="block space-y-1 text-sm">
        {label}
        <input
          accept=".csv,text/csv"
          aria-label={`${label} file`}
          className="block w-full text-sm"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            try {
              onChange(await readCsvFile(file));
              setError("");
            } catch (cause) {
              setError(message(cause));
            }
          }}
          type="file"
        />
      </label>
      <textarea
        aria-label={`${label} text`}
        className="min-h-24 w-full rounded-md border bg-background p-2 font-mono text-xs"
        onChange={(event) => onChange(event.target.value)}
        placeholder="…or paste CSV text here"
        value={value}
      />
      {error && <ErrorState message={error} />}
    </div>
  );
}

export function LearnerImportCard({ cohortId }: { cohortId?: number }) {
  const client = useQueryClient();
  const [csv, setCsv] = React.useState("");
  const [code, setCode] = React.useState("91");
  const [consent, setConsent] = React.useState(false);
  const [preview, setPreview] = React.useState<LearnerImportPreview | null>(null);
  const [result, setResult] = React.useState<LearnerImportResult | null>(null);
  const [error, setError] = React.useState("");
  const base = { csv, ...(code.trim() ? { defaultCountryCode: code.trim() } : {}), ...(cohortId !== undefined ? { cohortId } : {}) };
  const check = useMutation({
    mutationFn: () => adminApi.cohorts.importLearners({ ...base, dryRun: true }),
    onSuccess: (data) => { setPreview(data); setResult(null); setError(""); },
    onError: (cause) => setError(message(cause)),
  });
  const run = useMutation({
    mutationFn: () => adminApi.cohorts.importLearners({ ...base, consent: true }),
    onSuccess: async (data) => {
      setResult(data.result ?? null);
      setPreview(null);
      setError("");
      await Promise.all([client.invalidateQueries({ queryKey: ["cohorts"] }), client.invalidateQueries({ queryKey: ["cohort"] })]);
    },
    onError: (cause) => setError(message(cause)),
  });
  return (
    <section aria-label="Import learners from CSV" className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Import learners from CSV</h2>
        <Button onClick={() => void downloadCsv("/admin/templates/learners.csv", "learners-template.csv").catch((cause) => setError(message(cause)))} size="sm" type="button" variant="outline">Download template</Button>
      </div>
      <p className="text-sm text-muted-foreground">Columns: name, phone, cohort (optional). A cohort column creates the cohorts for you.</p>
      {error && <ErrorState message={error} />}
      <CsvInput label="Learners CSV" onChange={(value) => { setCsv(value); setPreview(null); setResult(null); }} value={csv} />
      <label className="flex items-center gap-2 text-sm">Default country code
        <Input aria-label="Default country code" className="w-20" onChange={(event) => setCode(event.target.value)} value={code} />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input checked={consent} className="mt-1" onChange={(event) => setConsent(event.target.checked)} type="checkbox" />
        <span>I confirm these people have agreed to receive WhatsApp messages from us.</span>
      </label>
      <div className="flex gap-2">
        <Button disabled={!csv.trim() || check.isPending} onClick={() => check.mutate()} type="button" variant="outline">Check file</Button>
        <Button disabled={!csv.trim() || !consent || run.isPending} onClick={() => run.mutate()} type="button">Import learners</Button>
      </div>
      {preview && (
        <p className="text-sm" role="status">
          {preview.valid} valid row(s){preview.cohorts?.length ? `, cohorts: ${preview.cohorts.join(", ")}` : ""}; {preview.rejectedCount ?? 0} problem(s).
        </p>
      )}
      {result && (
        <p className="text-sm" role="status">
          Imported {result.imported} of {result.total}; {result.cohortsCreated} new cohort(s); {result.alreadyInCohort} already in the cohort; {result.rejected.length} rejected.
        </p>
      )}
      {((preview?.rejected?.length ?? 0) > 0 || (result?.rejected.length ?? 0) > 0) && (
        <ul className="max-h-40 list-disc space-y-1 overflow-auto pl-5 text-sm text-destructive">
          {(result?.rejected ?? preview?.rejected ?? []).map((row) => <li key={`${row.line}-${row.reason}`}>Line {row.line}: {row.reason}</li>)}
        </ul>
      )}
    </section>
  );
}

export function CourseImportCard() {
  const client = useQueryClient();
  const [csv, setCsv] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [note, setNote] = React.useState("");
  const [problems, setProblems] = React.useState<string[]>([]);
  const [error, setError] = React.useState("");
  const send = useMutation({
    mutationFn: (dryRun: boolean) => adminApi.courses.importCsv({ csv, title: title.trim(), dryRun }),
    onSuccess: async (data, dryRun) => {
      setError("");
      setProblems([]);
      if (dryRun) setNote(`The file is valid: ${data.lessons} lesson(s).`);
      else {
        setNote(`Created draft course "${data.course?.title}".`);
        setCsv("");
        setTitle("");
        await client.invalidateQueries({ queryKey: ["courses"] });
      }
    },
    onError: (cause) => {
      setNote("");
      setError(message(cause));
      const body = (cause as { details?: unknown }).details;
      setProblems(Array.isArray(body) ? body.map(String) : []);
    },
  });
  return (
    <section aria-label="Import course from CSV" className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Import a course from CSV</h2>
        <Button onClick={() => void downloadCsv("/admin/templates/course.csv", "course-template.csv").catch((cause) => setError(message(cause)))} size="sm" type="button" variant="outline">Download template</Button>
      </div>
      <p className="text-sm text-muted-foreground">One row per lesson, with optional media and a quiz. The course is created as a draft.</p>
      {error && <ErrorState message={error} />}
      {problems.length > 0 && <ul className="list-disc pl-5 text-sm text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <label className="block space-y-1 text-sm">Course title<Input maxLength={100} onChange={(event) => setTitle(event.target.value)} value={title} /></label>
      <CsvInput label="Course CSV" onChange={setCsv} value={csv} />
      <div className="flex gap-2">
        <Button disabled={!csv.trim() || send.isPending} onClick={() => send.mutate(true)} type="button" variant="outline">Check file</Button>
        <Button disabled={!csv.trim() || !title.trim() || send.isPending} onClick={() => send.mutate(false)} type="button">Import course</Button>
      </div>
      {note && <p className="text-sm" role="status">{note}</p>}
    </section>
  );
}

export function CohortsScreen() {
  const { session } = useAuth();
  const canManage = session?.role === "org_admin" || session?.role === "platform_admin";
  const client = useQueryClient();
  const cohorts = useQuery({ queryKey: ["cohorts"], queryFn: adminApi.cohorts.list });
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const [name, setName] = React.useState("");
  const [error, setError] = React.useState("");
  const create = useMutation({
    mutationFn: () => adminApi.cohorts.create({ name: name.trim() }),
    onSuccess: async ({ cohort }) => { setName(""); setError(""); setSelectedId(cohort.id); await client.invalidateQueries({ queryKey: ["cohorts"] }); },
    onError: (cause) => setError(message(cause)),
  });
  return (
    <ConsoleShell title="Cohorts">
      {error && <ErrorState message={error} />}
      {canManage && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) create.mutate(); }}>
          <label className="space-y-1 text-sm">New cohort<Input className="w-64" maxLength={80} onChange={(event) => setName(event.target.value)} value={name} /></label>
          <Button disabled={!name.trim() || create.isPending} type="submit">Create cohort</Button>
        </form>
      )}
      {cohorts.isLoading ? <LoadingState>Loading cohorts…</LoadingState>
        : cohorts.isError ? <ErrorState message={message(cohorts.error)} />
          : !cohorts.data?.cohorts.length ? <EmptyState>No cohorts yet. Create one or import a CSV with a cohort column.</EmptyState>
            : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {cohorts.data.cohorts.map((cohort) => (
                <button className="rounded-lg border p-4 text-left hover:bg-muted/40" key={cohort.id} onClick={() => setSelectedId(cohort.id)} type="button">
                  <span className="block font-semibold">{cohort.name}</span>
                  <span className="text-sm text-muted-foreground">{cohort.memberCount} learner(s)</span>
                </button>
              ))}
            </div>}
      {selectedId !== null && <CohortDetailPanel canManage={canManage} id={selectedId} onClose={() => setSelectedId(null)} />}
      {canManage && <LearnerImportCard {...(selectedId !== null ? { cohortId: selectedId } : {})} />}
    </ConsoleShell>
  );
}

function CohortDetailPanel({ id, canManage, onClose }: { id: number; canManage: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const detail = useQuery({ queryKey: ["cohort", id], queryFn: () => adminApi.cohorts.get(id) });
  const courses = useQuery({ queryKey: ["courses", "published"], queryFn: () => adminApi.courses.list("published") });
  const [phone, setPhone] = React.useState("");
  const [memberName, setMemberName] = React.useState("");
  const [consent, setConsent] = React.useState(false);
  const [courseId, setCourseId] = React.useState("");
  const [info, setInfo] = React.useState("");
  const [error, setError] = React.useState("");
  const refresh = async () => {
    await Promise.all([client.invalidateQueries({ queryKey: ["cohort", id] }), client.invalidateQueries({ queryKey: ["cohorts"] })]);
  };
  const add = useMutation({
    mutationFn: () => adminApi.cohorts.addMembers(id, { contacts: [{ phone, name: memberName }], consent: true as const }),
    onSuccess: async (data) => {
      setError("");
      if (data.rejected.length) setError(data.rejected[0]?.reason ?? "Invalid phone number");
      else { setPhone(""); setMemberName(""); setInfo(data.added ? "Added." : "Already in this cohort."); }
      await refresh();
    },
    onError: (cause) => setError(message(cause)),
  });
  const remove = useMutation({ mutationFn: (memberId: number) => adminApi.cohorts.removeMember(id, memberId), onSuccess: refresh, onError: (cause) => setError(message(cause)) });
  const enroll = useMutation({
    mutationFn: () => adminApi.cohorts.enroll(id, { courseId: Number(courseId), consent: true as const }),
    onSuccess: ({ result }) => {
      setError("");
      setInfo(`Enrolled ${result.enrolled} of ${result.total}. Already enrolled: ${result.alreadyEnrolled}; opted out: ${result.skippedOptedOut}; busy with another course: ${result.skippedActiveCourse}.`);
    },
    onError: (cause) => setError(message(cause)),
  });
  const del = useMutation({ mutationFn: () => adminApi.cohorts.remove(id), onSuccess: async () => { onClose(); await client.invalidateQueries({ queryKey: ["cohorts"] }); }, onError: (cause) => setError(message(cause)) });
  if (detail.isLoading) return <LoadingState>Loading cohort…</LoadingState>;
  if (detail.isError || !detail.data) return <ErrorState message={message(detail.error)} />;
  const cohort = detail.data.cohort;
  return (
    <section aria-label={`Cohort ${cohort.name}`} className="space-y-4 rounded-lg border p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{cohort.name} <span className="text-sm font-normal text-muted-foreground">({cohort.memberCount})</span></h2>
        <div className="flex gap-2">
          {canManage && <Button onClick={() => void downloadCsv(`/admin/cohorts/${id}/export.csv`, "cohort.csv").catch((cause) => setError(message(cause)))} size="sm" type="button" variant="outline">Export CSV</Button>}
          <Button onClick={onClose} size="sm" type="button" variant="outline">Close</Button>
        </div>
      </div>
      {error && <ErrorState message={error} />}
      {info && <p className="text-sm" role="status">{info}</p>}
      {cohort.members.length === 0 ? <EmptyState>No learners in this cohort yet.</EmptyState> : (
        <ul className="divide-y rounded-md border">
          {cohort.members.map((member) => (
            <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm" key={member.id}>
              <span>{member.name || "Unnamed"} · {member.phone} {member.optedOut && <StatusBadge status="opted out" />}</span>
              {canManage && <ConfirmDialog description="They stay a learner; only the cohort membership is removed." label="Remove from cohort?" onConfirm={() => remove.mutate(member.id)}>Remove</ConfirmDialog>}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <>
          <div className="space-y-2 rounded-md border p-3">
            <h3 className="text-sm font-semibold">Add a learner</h3>
            <div className="flex flex-wrap gap-2">
              <Input aria-label="Learner name" className="w-48" onChange={(event) => setMemberName(event.target.value)} placeholder="Name" value={memberName} />
              <Input aria-label="Learner phone" className="w-56" onChange={(event) => setPhone(event.target.value)} placeholder="+91 98765 43210" value={phone} />
            </div>
            <label className="flex items-start gap-2 text-sm"><input checked={consent} className="mt-1" onChange={(event) => setConsent(event.target.checked)} type="checkbox" /><span>This person has agreed to receive WhatsApp messages from us.</span></label>
            <Button disabled={!phone.trim() || !consent || add.isPending} onClick={() => add.mutate()} type="button">Add learner</Button>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <h3 className="text-sm font-semibold">Enroll the whole cohort in a course</h3>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Course" className="h-10 rounded-md border bg-background px-2 text-sm" onChange={(event) => setCourseId(event.target.value)} value={courseId}>
                <option value="">Choose a published course…</option>
                {(courses.data?.courses ?? []).map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
              </select>
              <ConfirmDialog description="Creates a pending enrollment for everyone who can take it. Opted-out learners and learners busy with another course are skipped. Nobody is messaged." label="Enroll this cohort?" onConfirm={() => enroll.mutate()}>Enroll cohort</ConfirmDialog>
            </div>
          </div>
          <ConfirmDialog description="Deletes the group only. Learners, enrollments and progress are not touched." label="Delete cohort?" onConfirm={() => del.mutate()}>Delete cohort</ConfirmDialog>
        </>
      )}
    </section>
  );
}

const pct = (value: number | null) => (value === null ? "—" : `${value}%`);

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-bold">{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function AnalyticsScreen() {
  const summary = useQuery({ queryKey: ["summary"], queryFn: adminApi.summary, refetchInterval: 60_000 });
  const s = summary.data?.summary;
  const max = Math.max(1, ...(s?.daily ?? []).map((d) => Math.max(d.started, d.completed)));
  return (
    <ConsoleShell title="Analytics">
      {summary.isLoading ? <LoadingState>Loading analytics…</LoadingState>
        : summary.isError || !s ? <ErrorState message={message(summary.error)} />
          : <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label="Learners" value={s.enrollments.learners} hint={`${s.optedOut} opted out`} />
              <Stat label="Active enrollments" value={s.enrollments.active} hint={`${s.enrollments.pending} waiting to start`} />
              <Stat label="Completion rate" value={pct(s.enrollments.completionRate)} hint={`${s.enrollments.completed} completed`} />
              <Stat label="Certificates issued" value={s.certificatesIssued} />
              <Stat label="Published courses" value={s.courses.published} hint={`${s.courses.draft} draft · ${s.courses.archived} archived`} />
              <Stat label="Cohorts" value={s.cohorts} />
              <Stat label="Quiz accuracy" value={pct(s.quiz.correctRate)} hint={`${s.quiz.answers} answers`} />
              <Stat label={`Delivery (last ${s.messages.windowDays} days)`} value={pct(s.messages.deliveryRate)} hint={`${s.messages.sent} sent · ${s.messages.failed} failed`} />
            </div>
            <section aria-label="Last 14 days" className="space-y-2 rounded-lg border p-4">
              <h2 className="font-semibold">Last 14 days</h2>
              <div className="flex h-32 items-end gap-1" role="img" aria-label="Enrollments started and completed per day">
                {s.daily.map((day) => (
                  <div className="flex flex-1 flex-col items-center justify-end gap-0.5" key={day.date} title={`${day.date}: ${day.started} started, ${day.completed} completed`}>
                    <div className="w-full rounded-t bg-primary" style={{ height: `${(day.started / max) * 100}%` }} />
                    <div className="w-full rounded-t bg-emerald-500" style={{ height: `${(day.completed / max) * 100}%` }} />
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground"><span className="text-primary">■</span> started · <span className="text-emerald-500">■</span> completed</p>
            </section>
            <section aria-label="Courses" className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground"><tr><th className="px-4 py-2">Course</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Enrolled</th><th className="px-4 py-2">Active</th><th className="px-4 py-2">Completed</th><th className="px-4 py-2">Completion</th><th className="px-4 py-2">Avg progress</th></tr></thead>
                <tbody>{s.perCourse.map((c) => (
                  <tr className="border-t" key={c.courseId}><td className="px-4 py-2">{c.title}</td><td className="px-4 py-2"><StatusBadge status={c.status} /></td><td className="px-4 py-2">{c.enrolled}</td><td className="px-4 py-2">{c.active}</td><td className="px-4 py-2">{c.completed}</td><td className="px-4 py-2">{pct(c.completionRate)}</td><td className="px-4 py-2">{pct(c.averageProgress)}</td></tr>
                ))}</tbody>
              </table>
            </section>
          </>}
    </ConsoleShell>
  );
}
