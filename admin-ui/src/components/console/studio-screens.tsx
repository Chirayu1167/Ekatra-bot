import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi, downloadCsv, type Course, type FlowDetail, type FlowStep } from "@/api/admin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConsoleShell } from "./console-shell";
import { ConfirmDialog, EmptyState, ErrorState, LoadingState, StatusBadge } from "./shared";

/** Screens ported from MicroLearn: staff inbox ("talk to a person"), keyword flows, program tools. */

const errorText = (error: unknown) => (error instanceof Error ? error.message : "The request failed. Please try again.");

// ---------------------------------------------------------------------------------------------
// Flows
// ---------------------------------------------------------------------------------------------

const STEP_LABELS: Record<FlowStep["type"], string> = {
  message: "Say something",
  ask: "Ask a question",
  choice: "Ask to choose",
  handoff: "Talk to a person",
};

const blankStep = (type: FlowStep["type"]): FlowStep => {
  switch (type) {
    case "message": return { type: "message", text: "" };
    case "ask": return { type: "ask", text: "", saveAs: "", validate: "text" };
    case "choice": return { type: "choice", text: "", saveAs: "", options: ["", ""] };
    case "handoff": return { type: "handoff", text: "" };
  }
};

interface Draft { id: number | null; name: string; keywords: string; steps: FlowStep[]; }
const emptyDraft: Draft = { id: null, name: "", keywords: "", steps: [blankStep("message")] };
const toDraft = (flow: FlowDetail): Draft => ({ id: flow.id, name: flow.name, keywords: flow.keywords.join(", "), steps: flow.steps });

export function FlowsScreen() {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["flows"], queryFn: adminApi.flows.list });
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [error, setError] = React.useState("");
  const [info, setInfo] = React.useState("");
  const [responsesFor, setResponsesFor] = React.useState<number | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: ["flows"] });
  const open = useMutation({
    mutationFn: (id: number) => adminApi.flows.get(id),
    onSuccess: ({ flow }) => { setDraft(toDraft(flow)); setError(""); setInfo(""); },
    onError: (cause) => setError(errorText(cause)),
  });
  const body = (d: Draft) => ({ name: d.name, keywords: d.keywords.split(",").map((k) => k.trim()).filter(Boolean), steps: d.steps });
  const save = useMutation({
    mutationFn: (d: Draft) => (d.id === null ? adminApi.flows.create(body(d)) : adminApi.flows.update(d.id, body(d))),
    onSuccess: async ({ flow }) => { setDraft(toDraft(flow)); setError(""); setInfo("Saved."); await refresh(); },
    onError: (cause) => { setInfo(""); setError(errorText(cause)); },
  });
  const publish = useMutation({
    mutationFn: ({ id, on }: { id: number; on: boolean }) => (on ? adminApi.flows.publish(id) : adminApi.flows.unpublish(id)),
    onSuccess: async ({ flow }) => { setDraft(toDraft(flow)); setError(""); setInfo(flow.status === "published" ? "Published. Learners can now start it with its keyword." : "Unpublished."); await refresh(); },
    onError: (cause) => { setInfo(""); setError(errorText(cause)); },
  });
  const remove = useMutation({
    mutationFn: (id: number) => adminApi.flows.remove(id),
    onSuccess: async () => { setDraft(null); await refresh(); },
    onError: (cause) => setError(errorText(cause)),
  });
  const update = (patch: Partial<Draft>) => setDraft((current) => (current ? { ...current, ...patch } : current));
  const setStep = (index: number, step: FlowStep) => update({ steps: (draft?.steps ?? []).map((s, i) => (i === index ? step : s)) });
  const move = (index: number, delta: number) => {
    const steps = [...(draft?.steps ?? [])];
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    [steps[index], steps[target]] = [steps[target] as FlowStep, steps[index] as FlowStep];
    update({ steps });
  };
  const status = list.data?.flows.find((flow) => flow.id === draft?.id)?.status;
  return (
    <ConsoleShell title="Flows">
      <p className="text-sm text-muted-foreground">A flow is a short conversation a learner starts by sending a keyword: say something, ask a question, offer choices, or hand over to a person. Answers are saved and can be exported.</p>
      {error && <ErrorState message={error} />}
      {info && <p className="text-sm" role="status">{info}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => { setDraft({ ...emptyDraft, steps: [blankStep("message")] }); setError(""); setInfo(""); }}>New flow</Button>
      </div>
      {list.isLoading ? <LoadingState>Loading flows…</LoadingState>
        : list.isError ? <ErrorState message={errorText(list.error)} />
          : !list.data?.flows.length ? <EmptyState>No flows yet.</EmptyState>
            : <ul className="divide-y rounded-lg border">
              {list.data.flows.map((flow) => (
                <li className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm" key={flow.id}>
                  <div>
                    <p className="font-medium">{flow.name} <StatusBadge status={flow.status} /></p>
                    <p className="text-xs text-muted-foreground">Keywords: {flow.keywords.join(", ") || "none"} · {flow.stepCount} step(s) · {flow.completedSessions} completed · {flow.activeSessions} in progress</p>
                  </div>
                  <div className="flex gap-2">
                    <Button onClick={() => open.mutate(flow.id)} size="sm" variant="outline">Edit</Button>
                    <Button onClick={() => setResponsesFor(responsesFor === flow.id ? null : flow.id)} size="sm" variant="outline">Responses</Button>
                  </div>
                </li>
              ))}
            </ul>}

      {responsesFor !== null && <FlowResponses id={responsesFor} />}

      {draft && (
        <section aria-label="Flow editor" className="space-y-4 rounded-lg border p-4">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-sm">Name<Input maxLength={80} onChange={(event) => update({ name: event.target.value })} value={draft.name} /></label>
            <label className="space-y-1 text-sm">Keywords (comma separated)<Input aria-label="Keywords" onChange={(event) => update({ keywords: event.target.value })} placeholder="survey, feedback" value={draft.keywords} /></label>
          </div>
          <ol className="space-y-3">
            {draft.steps.map((step, index) => (
              <li className="space-y-2 rounded-md border p-3" key={index}>
                <div className="flex items-center justify-between gap-2 text-sm font-medium">
                  <span>{index + 1}. {STEP_LABELS[step.type]}</span>
                  <span className="flex gap-1">
                    <Button aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)} size="sm" type="button" variant="outline">↑</Button>
                    <Button aria-label={`Move step ${index + 1} down`} disabled={index === draft.steps.length - 1} onClick={() => move(index, 1)} size="sm" type="button" variant="outline">↓</Button>
                    <Button aria-label={`Delete step ${index + 1}`} onClick={() => update({ steps: draft.steps.filter((_, i) => i !== index) })} size="sm" type="button" variant="outline">Delete</Button>
                  </span>
                </div>
                <textarea aria-label={`Step ${index + 1} message`} className="min-h-16 w-full rounded-md border bg-background p-2 text-sm" maxLength={900} onChange={(event) => setStep(index, { ...step, text: event.target.value })} placeholder={step.type === "handoff" ? "Optional message, e.g. Connecting you to our team" : "Message (you can use {first_name})"} value={step.text ?? ""} />
                {(step.type === "ask" || step.type === "choice") && (
                  <div className="flex flex-wrap gap-2 text-sm">
                    <label className="space-y-1">Save answer as<Input aria-label={`Step ${index + 1} answer name`} className="w-40" maxLength={30} onChange={(event) => setStep(index, { ...step, saveAs: event.target.value.toLowerCase() })} placeholder="city" value={step.saveAs} /></label>
                    {step.type === "ask" && (
                      <label className="space-y-1">Answer type
                        <select aria-label={`Step ${index + 1} answer type`} className="h-10 rounded-md border bg-background px-2" onChange={(event) => setStep(index, { ...step, validate: event.target.value as "text" | "number" | "email" | "phone" })} value={step.validate ?? "text"}>
                          <option value="text">Any text</option><option value="number">Number</option><option value="email">Email</option><option value="phone">Phone</option>
                        </select>
                      </label>
                    )}
                  </div>
                )}
                {step.type === "choice" && (
                  <div className="space-y-1">
                    {step.options.map((option, optionIndex) => (
                      <div className="flex gap-2" key={optionIndex}>
                        <Input aria-label={`Step ${index + 1} option ${optionIndex + 1}`} maxLength={60} onChange={(event) => setStep(index, { ...step, options: step.options.map((o, i) => (i === optionIndex ? event.target.value : o)) })} placeholder={`Option ${optionIndex + 1}`} value={option} />
                        {step.options.length > 2 && <Button onClick={() => setStep(index, { ...step, options: step.options.filter((_, i) => i !== optionIndex) })} size="sm" type="button" variant="outline">Remove</Button>}
                      </div>
                    ))}
                    {step.options.length < 5 && <Button onClick={() => setStep(index, { ...step, options: [...step.options, ""] })} size="sm" type="button" variant="outline">Add option</Button>}
                  </div>
                )}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(STEP_LABELS) as FlowStep["type"][]).map((type) => (
              <Button disabled={draft.steps.length >= 30} key={type} onClick={() => update({ steps: [...draft.steps, blankStep(type)] })} size="sm" type="button" variant="outline">+ {STEP_LABELS[type]}</Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={save.isPending} onClick={() => save.mutate(draft)} type="button">Save flow</Button>
            {draft.id !== null && (status === "published"
              ? <Button disabled={publish.isPending} onClick={() => publish.mutate({ id: draft.id as number, on: false })} type="button" variant="outline">Unpublish</Button>
              : <Button disabled={publish.isPending} onClick={() => publish.mutate({ id: draft.id as number, on: true })} type="button" variant="outline">Publish</Button>)}
            {draft.id !== null && <ConfirmDialog description="Deletes the flow and its saved answers." label="Delete flow?" onConfirm={() => remove.mutate(draft.id as number)}>Delete</ConfirmDialog>}
            <Button onClick={() => setDraft(null)} type="button" variant="outline">Close</Button>
          </div>
          <p className="text-xs text-muted-foreground">Saving changes ends any conversation that is in progress. Learners can send EXIT to leave a flow. Words the bot already uses (NEXT, HELP, HUMAN…) cannot be keywords.</p>
        </section>
      )}
    </ConsoleShell>
  );
}

function FlowResponses({ id }: { id: number }) {
  const responses = useQuery({ queryKey: ["flow-responses", id], queryFn: () => adminApi.flows.responses(id) });
  const [error, setError] = React.useState("");
  if (responses.isLoading) return <LoadingState>Loading responses…</LoadingState>;
  if (responses.isError || !responses.data) return <ErrorState message={errorText(responses.error)} />;
  const { keys, rows } = responses.data;
  return (
    <section aria-label="Flow responses" className="space-y-2 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Responses ({rows.length})</h2>
        <Button onClick={() => void downloadCsv(`/admin/flows/${id}/responses.csv`, "flow-responses.csv").catch((cause) => setError(errorText(cause)))} size="sm" variant="outline">Download CSV</Button>
      </div>
      {error && <ErrorState message={error} />}
      {rows.length === 0 ? <EmptyState>No one has finished this flow yet.</EmptyState> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-muted-foreground"><tr><th className="px-2 py-1">Learner</th>{keys.map((k) => <th className="px-2 py-1" key={k}>{k}</th>)}<th className="px-2 py-1">Finished</th></tr></thead>
            <tbody>{rows.map((row, i) => (
              <tr className="border-t" key={i}><td className="px-2 py-1">{row.name || "—"} · {row.phone}</td>{keys.map((k) => <td className="px-2 py-1" key={k}>{row.answers[k] ?? ""}</td>)}<td className="px-2 py-1">{new Date(row.completedAt).toLocaleString()}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Course program tools (ongoing programs and test runs)
// ---------------------------------------------------------------------------------------------

export function CourseProgramTools({ course, onChanged }: { course: Course; onChanged: () => void | Promise<void> }) {
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("91");
  const [note, setNote] = React.useState("");
  const [error, setError] = React.useState("");
  const ongoing = course.moreModulesComing === true;
  const toggle = useMutation({
    mutationFn: () => adminApi.programs.setOngoing(course.id, !ongoing),
    onSuccess: async () => { setError(""); setNote(ongoing ? "Program finished: learners who reach the last lesson now complete it." : "Marked as ongoing: learners wait at the last lesson instead of finishing."); await onChanged(); },
    onError: (cause) => setError(errorText(cause)),
  });
  const notify = useMutation({
    mutationFn: () => adminApi.programs.notifyNewLessons(course.id),
    onSuccess: ({ result }) => { setError(""); setNote(`Told ${result.notified} learner(s). ${result.outsideWindow} are outside the 24-hour window and will see the new lessons when they send NEXT.`); },
    onError: (cause) => setError(errorText(cause)),
  });
  const settings = useMutation({
    mutationFn: (patch: { quizRetry?: boolean; dayPacing?: boolean }) => adminApi.programs.setSettings(course.id, patch),
    onSuccess: async (_data, patch) => {
      setError("");
      setNote(
        patch.quizRetry !== undefined
          ? patch.quizRetry ? "Quiz retry is on: a wrong first answer gets one more try." : "Quiz retry is off: the answer is shown after the first try."
          : patch.dayPacing ? "Day pacing is on: lessons open on their Day (set it on each lesson)." : "Day pacing is off: learners get the next lesson as soon as they ask.",
      );
      await onChanged();
    },
    onError: (cause) => setError(errorText(cause)),
  });
  const [price, setPrice] = React.useState("");
  const [currency, setCurrency] = React.useState("inr");
  const savePrice = useMutation({
    mutationFn: () => {
      const amount = price.trim() === "" ? 0 : Math.round(Number(price) * 100);
      return adminApi.payments.setPrice(course.id, { priceCents: Number.isFinite(amount) ? amount : 0, currency });
    },
    onSuccess: (result) => { setError(""); setNote(result.priceCents ? `Price saved. ${result.enabled ? "Learners get a Stripe payment link when they start this course." : "Stripe is not configured yet, so paid courses cannot be started."}` : "The course is free."); },
    onError: (cause) => setError(errorText(cause)),
  });
  const test = useMutation({
    mutationFn: () => adminApi.programs.testRun(course.id, { phone: phone.trim(), ...(code.trim() ? { defaultCountryCode: code.trim() } : {}) }),
    onSuccess: (result) => { setError(""); setNote(result.instructions); },
    onError: (cause) => setError(errorText(cause)),
  });
  return (
    <section aria-label="Program tools" className="space-y-3 rounded-md border p-3">
      <h3 className="text-sm font-semibold">Program tools</h3>
      {error && <ErrorState message={error} />}
      {note && <p className="text-sm" role="status">{note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={toggle.isPending} onClick={() => toggle.mutate()} size="sm" type="button" variant="outline">{ongoing ? "Finish program (no more lessons)" : "Mark as ongoing program"}</Button>
        {ongoing && <ConfirmDialog description="Sends “new lessons are ready” to learners who were waiting at the end and wrote to you in the last 24 hours." label="Notify learners?" onConfirm={() => notify.mutate()}>Notify new lessons</ConfirmDialog>}
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><input checked={course.quizRetry === true} disabled={settings.isPending} onChange={(event) => settings.mutate({ quizRetry: event.target.checked })} type="checkbox" />Quiz retry (one more try before the answer is shown)</label>
        <label className="flex items-center gap-2"><input checked={course.dayPacing === true} disabled={settings.isPending} onChange={(event) => settings.mutate({ dayPacing: event.target.checked })} type="checkbox" />Day pacing (lessons open on their Day)</label>
      </div>
      <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={(event) => { event.preventDefault(); savePrice.mutate(); }}>
        <label className="space-y-1">Price (leave empty for free)<Input aria-label="Course price" className="w-32" inputMode="decimal" onChange={(event) => setPrice(event.target.value)} placeholder="499" value={price} /></label>
        <select aria-label="Currency" className="h-10 rounded-md border bg-background px-2" onChange={(event) => setCurrency(event.target.value)} value={currency}>
          {["inr", "usd", "eur", "gbp", "aed", "sgd", "aud", "cad"].map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}
        </select>
        <Button disabled={savePrice.isPending} size="sm" type="submit" variant="outline">Save price</Button>
      </form>
      <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={(event) => { event.preventDefault(); if (phone.trim()) test.mutate(); }}>
        <label className="space-y-1">Test on my phone<Input aria-label="Test phone number" className="w-48" onChange={(event) => setPhone(event.target.value)} placeholder="98765 43210" value={phone} /></label>
        <label className="space-y-1">Code<Input aria-label="Test country code" className="w-16" onChange={(event) => setCode(event.target.value)} value={code} /></label>
        <Button disabled={!phone.trim() || test.isPending} size="sm" type="submit" variant="outline">Start test run</Button>
      </form>
      <p className="text-xs text-muted-foreground">A test run works on drafts too and is left out of every statistic. Send “start course” from that phone to begin.</p>
    </section>
  );
}
