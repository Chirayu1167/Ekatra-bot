"use client";

import * as React from "react";
import ExcelJS from "exceljs";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  adminApi,
  MAX_BROADCAST_RECIPIENTS,
  type BroadcastAudience,
  type BroadcastEnrollmentStatus,
  type BroadcastPreview,
  type BroadcastRejectionReason,
  type BroadcastSendResult,
  type BroadcastMedia,
  type BroadcastMediaPosition,
} from "@/api/admin";
import { useAuth } from "@/api/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConsoleShell } from "@/components/console/console-shell";
import { ErrorState } from "@/components/console/shared";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The request failed. Please try again.";
}

export const Route = createFileRoute("/broadcasts")({
  component: BroadcastsScreen,
});

const REJECTION_LABELS: Record<BroadcastRejectionReason, string> = {
  invalid_number: "Invalid international number",
  duplicate: "Duplicate number",
  not_enrolled: "Not a registered learner",
  not_active: "Enrollment is not active",
  consent_missing: "No recorded consent",
  opted_out: "Learner opted out (STOP)",
  outside_window_template_required:
    "Hasn't messaged in 24 hours and no approved broadcast template is selected or configured",
  outside_window_media_requires_window:
    "Attachment needs a recent WhatsApp reply (within 24 hours)",
  course_unavailable: "Course is unavailable",
};

const AUDIENCE_OPTIONS: Array<{ value: BroadcastAudience; title: string; hint: string }> = [
  { value: "course", title: "Learners of a course", hint: "Everyone who registered for the selected course." },
  { value: "cohort", title: "A cohort", hint: "A saved group of learners (see Cohorts)." },
  { value: "all_learners", title: "All registered learners", hint: "Everyone registered in any course." },
  { value: "numbers", title: "Specific numbers only", hint: "Type or import any numbers, registered or not." },
];

const STATUS_OPTIONS: Array<{ value: BroadcastEnrollmentStatus; label: string }> = [
  { value: "pending", label: "Registered, not started" },
  { value: "active", label: "In progress" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
];

function firstColumnPhones(fileRows: string[]): string[] {
  const rows = fileRows.map((row) => row.trim()).filter(Boolean);
  if (rows.length && ["phone", "phone number", "mobile", "mobile number"].includes(rows[0]!.toLowerCase())) {
    rows.shift();
  }
  return rows;
}

function parsePhoneCsv(text: string): string[] {
  const normalized = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index]!;
    if (quoted) {
      if (character === '"' && normalized[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (character === '\r' && normalized[index + 1] === '\n') index += 1;
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error('The CSV contains an unclosed quoted value.');
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return firstColumnPhones(rows.map((values) => values[0] ?? ''));
}

async function readPhoneWorkbook(file: File): Promise<string[]> {
  if (file.size > 2 * 1024 * 1024) throw new Error("Choose a workbook smaller than 2 MB.");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error("The workbook has no sheets.");
  if (worksheet.rowCount > MAX_BROADCAST_RECIPIENTS + 1) {
    throw new Error(`A broadcast is limited to ${MAX_BROADCAST_RECIPIENTS} numbers.`);
  }
  const phones = firstColumnPhones(
    Array.from({ length: worksheet.rowCount }, (_, index) => worksheet.getCell(index + 1, 1).text),
  );
  if (phones.length === 0) throw new Error("No phone numbers found in the first column.");
  if (phones.length > MAX_BROADCAST_RECIPIENTS) {
    throw new Error(`A broadcast is limited to ${MAX_BROADCAST_RECIPIENTS} numbers.`);
  }
  return phones;
}

function rejectionText(preview: BroadcastPreview): string {
  return preview.rejected
    .map(({ reason, count }) => `${REJECTION_LABELS[reason]}: ${count}`)
    .join("; ");
}

function BroadcastsScreen() {
  const { session } = useAuth();
  const canManage = session?.role === "org_admin" || session?.role === "platform_admin";
  const [audience, setAudience] = React.useState<BroadcastAudience>("course");
  const [courseId, setCourseId] = React.useState("");
  const [cohortId, setCohortId] = React.useState("");
  const [sendWhen, setSendWhen] = React.useState<"now" | "later">("now");
  const [sendAtLocal, setSendAtLocal] = React.useState("");
  const [sendConfirm, setSendConfirm] = React.useState(false);
  const [sendResult, setSendResult] = React.useState<BroadcastSendResult | null>(null);
  const messageRef = React.useRef<HTMLTextAreaElement | null>(null);
  const client = useQueryClient();
  const [statuses, setStatuses] = React.useState<BroadcastEnrollmentStatus[]>(
    STATUS_OPTIONS.map((option) => option.value),
  );
  const [message, setMessage] = React.useState("");
  const [templateSid, setTemplateSid] = React.useState("");
  const [templateVariables, setTemplateVariables] = React.useState<Record<string, string>>({});
  const [manualNumbers, setManualNumbers] = React.useState("");
  const [fileNumbers, setFileNumbers] = React.useState<string[]>([]);
  const [fileLabel, setFileLabel] = React.useState("");
  const [inputError, setInputError] = React.useState("");
  const [preview, setPreview] = React.useState<BroadcastPreview | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [queued, setQueued] = React.useState(false);
  const [media, setMedia] = React.useState<BroadcastMedia[]>([]);
  const [mediaPosition, setMediaPosition] = React.useState<BroadcastMediaPosition>("after");
  const [uploadingMedia, setUploadingMedia] = React.useState(false);

  const courses = useQuery({
    queryKey: ["broadcast-courses"],
    queryFn: () => adminApi.courses.list("published"),
    enabled: canManage,
  });
  const messageTemplates = useQuery({
    queryKey: ["message-templates"],
    queryFn: adminApi.messageTemplates.list,
    enabled: canManage,
  });
  const cohorts = useQuery({
    queryKey: ["cohorts"],
    queryFn: adminApi.cohorts.list,
    enabled: canManage && audience === "cohort",
  });
  const history = useQuery({
    queryKey: ["broadcast-history"],
    queryFn: adminApi.broadcasts.list,
    enabled: canManage,
    refetchInterval: 15000,
  });
  const usesRoster = audience === "course" || audience === "all_learners";
  const approvedTemplates = (messageTemplates.data?.templates ?? []).filter(
    (template) => template.approval?.status.toLowerCase() === "approved",
  );
  const selectedTemplate = approvedTemplates.find((template) => template.sid === templateSid);
  const templateVariablesReady =
    !templateSid ||
    Boolean(
      selectedTemplate &&
        selectedTemplate.variables.every((key) => templateVariables[key]?.trim()) &&
        Object.keys(templateVariables).length === selectedTemplate.variables.length,
    );
  const rosterCourseId = audience === "course" && courseId ? Number(courseId) : undefined;
  const counts = useQuery({
    queryKey: ["broadcast-audience", audience, rosterCourseId ?? null],
    queryFn: () => adminApi.broadcasts.audience(rosterCourseId),
    enabled: canManage && usesRoster && (audience === "all_learners" || rosterCourseId !== undefined),
  });
  const phoneNumbers = React.useMemo(
    () => [
      ...manualNumbers
        .split(/\r?\n/)
        .flatMap((line) => line.split(/[,;]/))
        .map((value) => value.trim())
        .filter(Boolean),
      ...fileNumbers,
    ],
    [manualNumbers, fileNumbers],
  );
  const rosterSize = counts.data
    ? statuses.reduce((sum, status) => sum + counts.data[status], 0)
    : undefined;

  const resetPreview = () => {
    setPreview(null);
    setQueued(false);
    setConfirming(false);
  };

  const previewMutation = useMutation({
    mutationFn: () =>
      adminApi.broadcasts.preview({
        audience,
        courseId: courseId ? Number(courseId) : undefined,
        ...(audience === "cohort" && cohortId ? { cohortId: Number(cohortId) } : {}),
        statuses: usesRoster ? statuses : undefined,
        message: message.trim(),
        phoneNumbers,
        media,
        mediaPosition,
        ...(templateSid ? { templateSid, templateVariables } : {}),
      }),
    onSuccess: (result) => {
      setPreview(result);
      setQueued(false);
      setConfirming(false);
    },
  });
  const queueMutation = useMutation({
    mutationFn: () => adminApi.broadcasts.queue(preview!.id),
    onSuccess: () => {
      setQueued(true);
      setConfirming(false);
    },
  });
  const sendMutation = useMutation({
    mutationFn: () =>
      adminApi.broadcasts.send({
        audience,
        courseId: courseId ? Number(courseId) : undefined,
        ...(audience === "cohort" && cohortId ? { cohortId: Number(cohortId) } : {}),
        statuses: usesRoster ? statuses : undefined,
        message: message.trim(),
        phoneNumbers,
        media,
        mediaPosition,
        ...(templateSid ? { templateSid, templateVariables } : {}),
        ...(sendWhen === "later" && sendAtLocal ? { sendAt: new Date(sendAtLocal).toISOString() } : {}),
      }),
    onSuccess: async (result) => {
      setSendResult(result);
      setSendConfirm(false);
      setPreview(null);
      await client.invalidateQueries({ queryKey: ["broadcast-history"] });
    },
    onError: () => setSendConfirm(false),
  });
  const cancelMutation = useMutation({
    mutationFn: (id: number) => adminApi.broadcasts.cancel(id),
    onSuccess: () => client.invalidateQueries({ queryKey: ["broadcast-history"] }),
  });
  const insertToken = (token: string) => {
    const el = messageRef.current;
    const start = el?.selectionStart ?? message.length;
    const end = el?.selectionEnd ?? message.length;
    setMessage(`${message.slice(0, start)}${token}${message.slice(end)}`.slice(0, 1024));
    resetPreview();
  };
  const status = useQuery({
    queryKey: ["broadcast-status", preview?.id],
    queryFn: () => adminApi.broadcasts.status(preview!.id),
    enabled: Boolean(preview && queued),
    refetchInterval: (query) => {
      const current = query.state.data;
      return current && current.queued + current.sending > 0 ? 3000 : false;
    },
  });

  const handleWorkbook = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setInputError("");
    setFileNumbers([]);
    setFileLabel("");
    try {
      let phones: string[];
      if (file.name.toLowerCase().endsWith(".csv")) {
        phones = parsePhoneCsv(await file.text());
      } else if (file.name.toLowerCase().endsWith(".xlsx")) {
        phones = await readPhoneWorkbook(file);
      } else {
        throw new Error("Choose a CSV or Excel (.xlsx) file.");
      }
      setFileNumbers(phones);
      setFileLabel(`${file.name} (${phones.length} numbers)`);
      resetPreview();
    } catch (error) {
      setInputError(error instanceof Error ? error.message : "The workbook could not be read.");
    }
  };

  const handleMediaUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length === 0) return;
    setInputError("");
    if (media.length + files.length > 5) {
      setInputError("Add no more than 5 photos or videos.");
      return;
    }
    setUploadingMedia(true);
    try {
      const uploaded: BroadcastMedia[] = [];
      for (const file of files) {
        if (file.size > 16 * 1024 * 1024) throw new Error(`${file.name} is larger than 16 MB.`);
        const kind: "image" | "video" | null =
          file.type.startsWith("image/") ? "image"
            : file.type === "video/mp4" || file.name.toLowerCase().endsWith(".mp4") ? "video"
              : null;
        if (!kind) throw new Error(`${file.name} must be a JPEG, PNG, or MP4 file.`);
        uploaded.push(await adminApi.broadcastMedia.upload(file, kind));
      }
      setMedia((current) => [...current, ...uploaded]);
      resetPreview();
    } catch (error) {
      setInputError(error instanceof Error ? error.message : "The attachment could not be uploaded.");
    } finally {
      setUploadingMedia(false);
    }
  };

  const toggleStatus = (value: BroadcastEnrollmentStatus) => {
    setStatuses((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
    resetPreview();
  };

  const audienceReady =
    audience === "numbers"
      ? phoneNumbers.length > 0
      : audience === "cohort"
        ? Boolean(cohortId)
        : (audience === "course" ? Boolean(courseId) : true) &&
        statuses.length > 0 &&
        (phoneNumbers.length > 0 || rosterSize !== 0);
  const tooMany = phoneNumbers.length > MAX_BROADCAST_RECIPIENTS;

  const requestPreview = () => {
    setInputError("");
    setPreview(null);
    previewMutation.mutate();
  };

  if (!canManage) {
    return (
      <ConsoleShell title="Broadcasts">
        <ErrorState message="Broadcasts are available to organisation admins only." />
      </ConsoleShell>
    );
  }

  const rejectedTotal = preview ? preview.rejected.reduce((sum, item) => sum + item.count, 0) : 0;

  return (
    <ConsoleShell title="Broadcast & Invitations">
      <p className="max-w-3xl text-sm text-muted-foreground">
        Send a WhatsApp notice or invitation to a course's registered learners, to everyone registered, or to any
        numbers you type or import from CSV or Excel.
      </p>

      {courses.isError && <ErrorState message={errorMessage(courses.error)} />}
      {previewMutation.isError && <ErrorState message={errorMessage(previewMutation.error)} />}
      {queueMutation.isError && <ErrorState message={errorMessage(queueMutation.error)} />}
      {status.isError && <ErrorState message={errorMessage(status.error)} />}
      {inputError && <ErrorState message={inputError} />}
      {sendMutation.isError && <ErrorState message={errorMessage(sendMutation.error)} />}
      {cancelMutation.isError && <ErrorState message={errorMessage(cancelMutation.error)} />}
      {sendResult && (
        <p className="rounded-md border bg-muted/40 p-3 text-sm" role="status">
          {sendResult.status === "scheduled"
            ? `Scheduled for ${new Date(sendResult.scheduledFor ?? "").toLocaleString()} to ${sendResult.acceptedCount} learner(s).`
            : `Sent: ${sendResult.queuedCount} message(s) queued${sendResult.skippedCount ? `, ${sendResult.skippedCount} skipped` : ""}.`}
          {sendResult.rejected.length > 0 && ` Not eligible: ${sendResult.rejected.map(({ reason, count }) => `${REJECTION_LABELS[reason]}: ${count}`).join("; ")}.`}
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(16rem,0.8fr)]">
        <Card>
          <CardContent className="space-y-5 p-5">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Send to</legend>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {AUDIENCE_OPTIONS.map((option) => (
                  <label
                    className={`cursor-pointer rounded-md border p-3 text-sm ${audience === option.value ? "border-primary bg-primary/5" : ""}`}
                    key={option.value}
                  >
                    <input
                      checked={audience === option.value}
                      className="mr-2"
                      name="broadcast-audience"
                      onChange={() => {
                        setAudience(option.value);
                        resetPreview();
                      }}
                      type="radio"
                      value={option.value}
                    />
                    <span className="font-medium">{option.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{option.hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            {audience === "cohort" && (
              <label className="block space-y-2 text-sm font-medium">
                Cohort
                <select
                  aria-label="Cohort"
                  className="h-10 w-full rounded-md border bg-background px-3 font-normal"
                  onChange={(event) => {
                    setCohortId(event.target.value);
                    resetPreview();
                  }}
                  value={cohortId}
                >
                  <option value="">Select a cohort</option>
                  {(cohorts.data?.cohorts ?? []).map((cohort) => (
                    <option key={cohort.id} value={cohort.id}>{cohort.name} ({cohort.memberCount})</option>
                  ))}
                </select>
              </label>
            )}

            {audience !== "all_learners" && audience !== "cohort" && (
              <label className="block space-y-2 text-sm font-medium">
                {audience === "course" ? "Course" : "Course (optional, for reporting)"}
                <select
                  aria-label="Course"
                  className="h-10 w-full rounded-md border bg-background px-3 font-normal"
                  onChange={(event) => {
                    setCourseId(event.target.value);
                    resetPreview();
                  }}
                  value={courseId}
                >
                  <option value="">{audience === "course" ? "Select a published course" : "No course"}</option>
                  {(courses.data?.courses ?? []).map((course) => (
                    <option key={course.id} value={course.id}>{course.title}</option>
                  ))}
                </select>
              </label>
            )}

            {usesRoster && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Learner status</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {STATUS_OPTIONS.map((option) => (
                    <label className="flex items-center gap-2 text-sm" key={option.value}>
                      <input
                        checked={statuses.includes(option.value)}
                        onChange={() => toggleStatus(option.value)}
                        type="checkbox"
                      />
                      {option.label}
                      {counts.data && (
                        <span className="text-xs text-muted-foreground">({counts.data[option.value]})</span>
                      )}
                    </label>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground" role="status">
                  {audience === "course" && !courseId
                    ? "Choose a course to see who is registered."
                    : counts.isLoading
                      ? "Counting registered learners…"
                      : rosterSize !== undefined
                        ? `${rosterSize} registered learner${rosterSize === 1 ? "" : "s"} selected before opt-out and window checks.`
                        : ""}
                </p>
              </fieldset>
            )}

            <label className="block space-y-2 text-sm font-medium">
              Message
              <textarea
                ref={messageRef}
                aria-label="Message"
                className="min-h-32 w-full resize-y rounded-md border bg-background p-3 font-normal"
                maxLength={1024}
                onChange={(event) => {
                  setMessage(event.target.value);
                  resetPreview();
                }}
                placeholder="Write a short update or invitation"
                value={message}
              />
              <span className="block text-xs font-normal text-muted-foreground">
                {message.length}/1024 characters
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Personalise:
              <Button onClick={() => insertToken("{first_name}")} size="sm" type="button" variant="outline">{"{first_name}"}</Button>
              <Button onClick={() => insertToken("{name}")} size="sm" type="button" variant="outline">{"{name}"}</Button>
              <span>is replaced by each learner's name ("there" if unknown).</span>
            </div>

            <section className="space-y-3 rounded-md border p-4">
              <div>
                <h2 className="text-sm font-medium">Template for closed 24-hour windows</h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  People who messaged you in the last 24 hours receive the message above. Everyone else needs an approved WhatsApp template.
                </p>
              </div>
              <label className="block space-y-2 text-sm font-medium">
                Approved template
                <select
                  aria-label="Broadcast template"
                  className="h-10 w-full rounded-md border bg-background px-3 font-normal"
                  onChange={(event) => {
                    const sid = event.target.value;
                    const template = approvedTemplates.find((item) => item.sid === sid);
                    setTemplateSid(sid);
                    setTemplateVariables(Object.fromEntries((template?.variables ?? []).map((key) => [key, ""])));
                    resetPreview();
                  }}
                  value={templateSid}
                >
                  <option value="">Use the server's configured default</option>
                  {approvedTemplates.map((template) => (
                    <option key={template.sid} value={template.sid}>{template.name} ({template.language})</option>
                  ))}
                </select>
              </label>
              {messageTemplates.isLoading && <p className="text-xs text-muted-foreground">Loading approved templates…</p>}
              {messageTemplates.isError && (
                <p className="text-xs text-destructive" role="alert">
                  The template list could not be loaded. You can still use the server's configured default.
                </p>
              )}
              {!messageTemplates.isLoading && !messageTemplates.isError && approvedTemplates.length === 0 && (
                <p className="text-xs text-muted-foreground">No approved templates were found. The server default is still available if configured.</p>
              )}
              {selectedTemplate && (
                <div className="space-y-3 border-t pt-3">
                  <p className="text-xs text-muted-foreground">
                    Set every variable used by this template. Name tokens are filled separately for each learner.
                  </p>
                  {selectedTemplate.variables.map((key) => (
                    <label className="block space-y-1 text-sm" key={key}>
                      Value for {"{{"}{key}{"}}"}
                      <input
                        aria-label={`Value for template variable ${key}`}
                        className="h-10 w-full rounded-md border bg-background px-3 font-normal"
                        maxLength={1024}
                        onChange={(event) => {
                          setTemplateVariables((current) => ({ ...current, [key]: event.target.value }));
                          resetPreview();
                        }}
                        placeholder="You can use {first_name} or {name}"
                        value={templateVariables[key] ?? ""}
                      />
                    </label>
                  ))}
                  <div className="rounded-md bg-muted/50 p-3">
                    <p className="mb-1 text-xs font-medium">Template preview</p>
                    <p className="whitespace-pre-wrap text-sm">
                      {selectedTemplate.body
                        .replace(/\{\{\s*(\d+)\s*\}\}/gu, (placeholder, key: string) => templateVariables[key] || placeholder)
                        .replace(/\{first_name\}/giu, "Asha")
                        .replace(/\{name\}/giu, "Asha Rao")}
                    </p>
                  </div>
                </div>
              )}
            </section>

            <div className="space-y-3 rounded-md border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium">Photos or videos</h2>
                  <p className="text-xs text-muted-foreground">JPEG, PNG or MP4, up to 16 MB each (5 files maximum).</p>
                </div>
                <label className="inline-flex cursor-pointer items-center rounded-md border px-3 py-2 text-sm font-medium">
                  <input
                    accept="image/jpeg,image/png,video/mp4"
                    className="sr-only"
                    disabled={uploadingMedia || media.length >= 5}
                    multiple
                    onChange={(event) => void handleMediaUpload(event)}
                    type="file"
                  />
                  {uploadingMedia ? "Uploading…" : "Add photos / videos"}
                </label>
              </div>
              {media.length > 0 && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {media.map((item, index) => (
                      <div className="flex items-center gap-3 rounded-md border p-2" key={item.url}>
                        {item.kind === "image" ? (
                          <img alt="" className="h-16 w-16 rounded object-cover" src={item.url} />
                        ) : (
                          <video className="h-16 w-16 rounded object-cover" muted src={item.url} />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{item.kind === "image" ? "Photo" : "Video"} {index + 1}</p>
                          <p className="truncate text-xs text-muted-foreground">{item.url}</p>
                        </div>
                        <Button
                          onClick={() => {
                            setMedia((current) => current.filter((_, itemIndex) => itemIndex !== index));
                            resetPreview();
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                  <fieldset className="flex flex-wrap gap-4 text-sm">
                    <legend className="mb-2 w-full text-sm font-medium">Attachment position</legend>
                    <label className="flex items-center gap-2">
                      <input
                        checked={mediaPosition === "before"}
                        onChange={() => { setMediaPosition("before"); resetPreview(); }}
                        type="radio"
                      />
                      Photos/videos before message
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        checked={mediaPosition === "after"}
                        onChange={() => { setMediaPosition("after"); resetPreview(); }}
                        type="radio"
                      />
                      Photos/videos after message
                    </label>
                  </fieldset>
                </>
              )}
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">When</legend>
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <label className="flex items-center gap-2"><input checked={sendWhen === "now"} name="send-when" onChange={() => setSendWhen("now")} type="radio" />Send now</label>
                <label className="flex items-center gap-2"><input checked={sendWhen === "later"} name="send-when" onChange={() => setSendWhen("later")} type="radio" />Schedule for later</label>
                {sendWhen === "later" && (
                  <input aria-label="Send at" className="h-10 rounded-md border bg-background px-3" min={new Date(Date.now() + 120000).toISOString().slice(0, 16)} onChange={(event) => setSendAtLocal(event.target.value)} type="datetime-local" value={sendAtLocal} />
                )}
              </div>
              {sendWhen === "later" && <p className="text-xs text-muted-foreground">Uses your browser's time zone. Opt-outs and the 24-hour window are checked at send time.</p>}
            </fieldset>

            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="manual-broadcast-numbers">
                {usesRoster ? "Extra phone numbers (optional)" : "Phone numbers"}
              </label>
              <textarea
                id="manual-broadcast-numbers"
                className="min-h-24 w-full resize-y rounded-md border bg-background p-3 text-sm"
                onChange={(event) => {
                  setManualNumbers(event.target.value);
                  resetPreview();
                }}
                placeholder={"+919876543210\n+14155550123"}
                value={manualNumbers}
              />
              <p className="text-xs text-muted-foreground">Use one international number (+country code) per line, or separate numbers with commas.</p>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="broadcast-workbook">
                Import phone numbers
              </label>
              <input
                accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                aria-label="Import phone numbers"
                className="block w-full text-sm file:mr-3 file:rounded-md file:border file:bg-muted file:px-3 file:py-2"
                id="broadcast-workbook"
                onChange={(event) => void handleWorkbook(event)}
                type="file"
              />
              <p className="text-xs text-muted-foreground">
                CSV or Excel: the first column must contain numbers; an optional header may be “Phone”.
                {fileLabel && ` Imported: ${fileLabel}.`}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <span className="text-sm text-muted-foreground">
                {phoneNumbers.length} typed/imported number{phoneNumbers.length === 1 ? "" : "s"} (max {MAX_BROADCAST_RECIPIENTS} per broadcast)
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    (!message.trim() && media.length === 0) || !audienceReady || tooMany ||
                    !templateVariablesReady || previewMutation.isPending || queueMutation.isPending
                  }
                  onClick={requestPreview}
                  variant="outline"
                >
                  {previewMutation.isPending ? "Checking recipients…" : "Review recipients"}
                </Button>
                <Button
                  disabled={
                    (!message.trim() && media.length === 0) || !audienceReady || tooMany || sendMutation.isPending ||
                    !templateVariablesReady || (sendWhen === "later" && !sendAtLocal)
                  }
                  onClick={() => setSendConfirm(true)}
                >
                  {sendWhen === "later" ? "Schedule broadcast" : "Send broadcast"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <aside className="space-y-4">
          <Card>
            <CardContent className="space-y-3 p-5">
              <h2 className="font-semibold">Delivery rules</h2>
              <p className="text-sm text-muted-foreground">
                Anyone with a valid number can be messaged, registered or not. People who sent STOP are always excluded.
              </p>
              <p className="text-sm text-muted-foreground">
                Free-form text is only delivered within 24 hours of the person's last WhatsApp message to you.
                Otherwise the selected approved template (or the server default) is used; without one those numbers are not sent.
              </p>
              <p className="text-sm text-muted-foreground">
                Photos and videos are sent only to people who replied within the last 24 hours.
              </p>
              <p className="text-sm text-muted-foreground">
                Review the counts before queueing. Opt-outs and the 24-hour window are checked again right before each send.
              </p>
            </CardContent>
          </Card>

          {preview && (
            <Card>
              <CardContent className="space-y-4 p-5">
                <h2 className="font-semibold">Recipient review</h2>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-muted-foreground">Eligible</dt><dd className="text-lg font-semibold">{preview.acceptedCount}</dd></div>
                  <div><dt className="text-muted-foreground">Via template</dt><dd className="text-lg font-semibold">{preview.templateCount}</dd></div>
                  <div><dt className="text-muted-foreground">Not eligible</dt><dd className="text-lg font-semibold">{rejectedTotal}</dd></div>
                </dl>
                {preview.rejected.length > 0 ? (
                  <ul aria-label="Rejected recipient reasons" className="space-y-1 border-t pt-3 text-sm">
                    {preview.rejected.map(({ reason, count }) => (
                      <li className="flex justify-between gap-3" key={reason}>
                        <span className="text-muted-foreground">{REJECTION_LABELS[reason]}</span><span>{count}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="border-t pt-3 text-sm text-muted-foreground">Every selected number can receive this message.</p>
                )}
                {!preview.templateConfigured &&
                  preview.rejected.some((item) => item.reason === "outside_window_template_required") && (
                    <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground" role="note">
                      Numbers that haven't messaged in the last 24 hours need an approved WhatsApp template.
                      Select an approved template above or configure <code>TWILIO_CONTENT_SID_BROADCAST</code> as the server default.
                    </p>
                  )}
                <p className="text-xs text-muted-foreground">Phone numbers are not shown in the server review.</p>
                {queued ? (
                  <div className="space-y-3 border-t pt-3" aria-live="polite">
                    <h3 className="font-medium">Broadcast status</h3>
                    {status.data ? (
                      <p className="text-sm text-muted-foreground">
                        {status.data.queued} queued · {status.data.sending} sending · {status.data.sent} sent ·
                        {" "}{status.data.delivered} delivered · {status.data.read} read · {status.data.failed} failed ·
                        {" "}{status.data.unknown} uncertain · {status.data.skipped} skipped
                      </p>
                    ) : <p className="text-sm text-muted-foreground" role="status">Loading status…</p>}
                    <p className="text-xs text-muted-foreground">Delivery receipts do not indicate course learning or completion.</p>
                  </div>
                ) : (
                  <Button
                    className="w-full"
                    disabled={preview.acceptedCount === 0 || queueMutation.isPending}
                    onClick={() => setConfirming(true)}
                  >
                    {queueMutation.isPending ? "Queueing…" : `Queue ${preview.acceptedCount} messages`}
                  </Button>
                )}
              </CardContent>
            </Card>
          )}
        </aside>
      </div>

      {sendConfirm && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
          <section aria-labelledby="broadcast-send-title" aria-modal="true" className="w-full max-w-md space-y-4 rounded-lg bg-background p-6 shadow-xl" role="dialog">
            <h2 className="text-lg font-semibold" id="broadcast-send-title">{sendWhen === "later" ? "Schedule this broadcast?" : "Send this broadcast now?"}</h2>
            <p className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{message.trim().replace(/\\([*_~`])/g, "$1")}</p>
            <p className="text-sm text-muted-foreground">
              {sendWhen === "later"
                ? `It will be sent on ${sendAtLocal ? new Date(sendAtLocal).toLocaleString() : "the chosen time"}. You can cancel it until then.`
                : "It is queued immediately and cannot be recalled."}{" "}
              People who sent STOP are excluded automatically.
            </p>
            <div className="flex justify-end gap-2">
              <Button disabled={sendMutation.isPending} onClick={() => setSendConfirm(false)} variant="outline">Cancel</Button>
              <Button disabled={sendMutation.isPending} onClick={() => sendMutation.mutate()}>
                {sendMutation.isPending ? "Working…" : sendWhen === "later" ? "Confirm schedule" : "Confirm send"}
              </Button>
            </div>
          </section>
        </div>
      )}

      <section aria-label="Recent broadcasts" className="space-y-3">
        <h2 className="text-lg font-semibold">Recent broadcasts</h2>
        {!history.data?.broadcasts.length ? (
          <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {history.data.broadcasts.map((item) => (
              <li className="flex flex-wrap items-start justify-between gap-3 p-3 text-sm" key={item.id}>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{item.message}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.cohortName ?? item.courseTitle ?? (item.audience === "all_learners" ? "All learners" : "Numbers")}
                    {" · "}
                    {item.status === "scheduled"
                      ? `scheduled for ${new Date(item.scheduledFor ?? "").toLocaleString()}`
                      : item.status === "cancelled"
                        ? "cancelled"
                        : `${item.sent}/${item.recipients} sent · ${item.delivered} delivered · ${item.read} read · ${item.failed} failed · ${item.skipped} skipped`}
                  </p>
                </div>
                {item.status === "scheduled" && (
                  <Button disabled={cancelMutation.isPending} onClick={() => cancelMutation.mutate(item.id)} size="sm" variant="outline">Cancel</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {confirming && preview && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
          <section aria-labelledby="broadcast-confirm-title" aria-modal="true" className="w-full max-w-md space-y-4 rounded-lg bg-background p-6 shadow-xl" role="dialog">
            <h2 className="text-lg font-semibold" id="broadcast-confirm-title">Queue this broadcast?</h2>
            <p className="text-sm text-muted-foreground">
              This queues {preview.acceptedCount} WhatsApp message{preview.acceptedCount === 1 ? "" : "s"}.
              Opt-outs and the 24-hour window are checked again by the worker before each send.
            </p>
            <div className="flex justify-end gap-2">
              <Button disabled={queueMutation.isPending} onClick={() => setConfirming(false)} variant="outline">Cancel</Button>
              <Button disabled={queueMutation.isPending} onClick={() => queueMutation.mutate()}>
                {queueMutation.isPending ? "Queueing…" : "Confirm queue"}
              </Button>
            </div>
          </section>
        </div>
      )}
    </ConsoleShell>
  );
}
