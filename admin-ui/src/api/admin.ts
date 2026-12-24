import { request } from './client';

export type AdminRole = 'platform_admin' | 'org_admin' | 'instructor';
export const MAX_BROADCAST_RECIPIENTS = 500;
export type EnrollmentStatus = 'pending' | 'active' | 'paused' | 'completed';
export type CourseStatus = 'draft' | 'published' | 'archived';

export interface AdminSession {
  id: number | null;
  name: string;
  role: AdminRole;
  orgId: number | null;
  orgSlug: string | null;
}

export interface Organisation {
  id: number;
  slug: string;
  name: string;
}

export interface CourseItem {
  kind: 'text' | 'image' | 'document' | 'video' | 'audio' | 'link' | 'quiz';
  text?: string;
  caption?: string;
  url?: string;
  label?: string;
  explanation?: string | null;
  options?: Array<{ label: string; correct?: boolean }>;
}

export interface CourseLesson {
  id: number;
  courseId: number;
  position: number;
  title: string;
  day?: number | null;
  items: CourseItem[];
}

export interface Course {
  id: number;
  orgId: number;
  slug: string;
  title: string;
  description: string;
  status: CourseStatus;
  lessonCount: number;
  moreModulesComing?: boolean;
  quizRetry?: boolean;
  dayPacing?: boolean;
  createdAt: string;
  updatedAt: string;
  lessons?: CourseLesson[];
}

export interface PageResult {
  page: number;
  pageSize: number;
  total: number;
}

export interface Learner {
  id: number;
  name: string;
  phone: string;
  course: string;
  progress: number;
  status: EnrollmentStatus;
  optedOut: boolean;
  test?: boolean;
}

export interface LearnerDetail {
  id: number;
  phone: string;
  name: string;
  optedOut: boolean;
  enrollments: Array<{
    id: number;
    courseId: number;
    courseTitle: string;
    status: EnrollmentStatus;
    progress: number;
    startedAt: string;
    updatedAt: string;
    completedAt: string | null;
  }>;
}

export interface Enrollment {
  id: number;
  userId: string;
  courseId: number;
  courseTitle: string;
  status: EnrollmentStatus;
  progress: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface Schedule {
  dailyTime: string | null;
  timezone: string;
  slots: Array<{ dow: number; time: string }>;
  kind?: 'daily' | 'custom';
  enabled?: boolean;
  graceHours?: number;
}

export interface User {
  id: number;
  orgId: number | null;
  name: string;
  role: AdminRole;
  createdAt: string;
  keys?: Array<{ id: number; prefix: string; createdAt: string; revokedAt: string | null }>;
}

export interface AuditEntry {
  id: number;
  actorUserId: number | null;
  orgId: number | null;
  action: string;
  target: string;
  createdAt: string;
}

export interface DeliveryMessage {
  id: number;
  status: string;
  kind: string;
  providerMessageId: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  nextRetryAt: string | null;
  learnerId: number | null;
}

export interface FailureCount {
  reasonCode: string;
  count: number;
}

export interface Failure {
  id: number;
  kind: 'inbound' | 'outbound';
  status: 'open' | 'replayed' | 'discarded';
  reason: string;
  reasonCode: string;
  createdAt: string;
  resolutionNote: string;
  userId: string | null;
  messageStatus: string | null;
  attempts: number | null;
  [key: string]: unknown;
}

export type BroadcastRejectionReason =
  | 'invalid_number'
  | 'duplicate'
  | 'not_enrolled'
  | 'not_active'
  | 'consent_missing'
  | 'opted_out'
  | 'outside_window_template_required'
  | 'outside_window_media_requires_window'
  | 'course_unavailable';

export type BroadcastAudience = 'course' | 'numbers' | 'all_learners' | 'cohort';
export type BroadcastEnrollmentStatus = 'pending' | 'active' | 'paused' | 'completed';
export type BroadcastMedia = { kind: 'image' | 'video'; url: string };
export type BroadcastMediaPosition = 'before' | 'after';

export interface BroadcastAudienceCounts {
  total: number;
  pending: number;
  active: number;
  paused: number;
  completed: number;
}

export interface BroadcastPreviewRequest {
  audience: BroadcastAudience;
  courseId?: number;
  cohortId?: number;
  statuses?: BroadcastEnrollmentStatus[];
  message: string;
  phoneNumbers: string[];
  media?: BroadcastMedia[];
  mediaPosition?: BroadcastMediaPosition;
  templateSid?: string;
  templateVariables?: Record<string, string>;
}

export interface BroadcastSendResult {
  id: number;
  status: 'scheduled' | 'queued';
  scheduledFor: string | null;
  acceptedCount: number;
  queuedCount: number | null;
  skippedCount: number | null;
  templateCount: number;
  rejected: Array<{ reason: BroadcastRejectionReason; count: number }>;
}

export interface BroadcastHistoryItem {
  id: number;
  status: 'scheduled' | 'queued' | 'cancelled';
  audience: BroadcastAudience;
  message: string;
  courseTitle: string | null;
  cohortName: string | null;
  scheduledFor: string | null;
  queuedAt: string | null;
  createdAt: string;
  recipients: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
}

export interface BroadcastPreview {
  id: number;
  audience: BroadcastAudience;
  acceptedCount: number;
  templateCount: number;
  templateConfigured: boolean;
  rejected: Array<{ reason: BroadcastRejectionReason; count: number }>;
}

export interface BroadcastStatus {
  id: number;
  status: 'draft' | 'scheduled' | 'queued' | 'cancelled';
  scheduledFor?: string | null;
  total: number;
  previewed: number;
  queued: number;
  sending: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  unknown: number;
  skipped: number;
}

export interface ChatSummary {
  id: number;
  name: string;
  phone: string;
  platform: 'whatsapp' | 'telegram';
  lastMessage: { direction: 'in' | 'out'; text: string; at: string } | null;
  needsAttention: boolean;
  windowOpen: boolean;
}
export interface ChatMessage {
  direction: 'in' | 'out';
  text: string;
  at: string;
  status: string;
}

export interface PaymentRow {
  id: number;
  courseId: number;
  courseTitle: string;
  phone: string;
  amountCents: number;
  currency: string;
  status: 'pending' | 'paid' | 'expired';
  createdAt: string;
  paidAt: string | null;
}
export interface MessageTemplate {
  sid: string;
  name: string;
  language: string;
  body: string;
  variables: string[];
  approval: { status: string; name: string | null; category: string | null; rejectionReason: string | null } | null;
  createdAt: string | null;
}

export interface HandoffSummary {
  id: number;
  status: 'open' | 'resolved';
  phone: string;
  name: string;
  reason: string;
  requestedAt: string;
  resolvedAt: string | null;
  lastMessage: { direction: 'in' | 'out'; text: string; at: string } | null;
  windowOpen: boolean;
}
export interface ConversationMessage {
  direction: 'in' | 'out';
  text: string;
  at: string;
  status: string;
}
export type FlowStep =
  | { type: 'message'; text: string }
  | { type: 'ask'; text: string; saveAs: string; validate?: 'text' | 'number' | 'email' | 'phone' }
  | { type: 'choice'; text: string; saveAs: string; options: string[] }
  | { type: 'handoff'; text?: string };
export interface FlowInput {
  name: string;
  keywords: string[];
  steps: FlowStep[];
}
export interface FlowSummary {
  id: number;
  name: string;
  status: 'draft' | 'published';
  keywords: string[];
  stepCount: number;
  activeSessions: number;
  completedSessions: number;
  updatedAt: string;
}
export interface FlowDetail extends FlowSummary {
  steps: FlowStep[];
}

export interface CohortSummary {
  id: number;
  name: string;
  description: string;
  memberCount: number;
  createdAt: string;
}
export interface CohortMember {
  id: number;
  phone: string;
  name: string;
  addedAt: string;
  optedOut: boolean;
}
export interface CohortDetail extends CohortSummary {
  members: CohortMember[];
}
export interface CohortEnrollResult {
  total: number;
  enrolled: number;
  alreadyEnrolled: number;
  skippedOptedOut: number;
  skippedActiveCourse: number;
}
export interface LearnerImportPreview {
  valid?: number;
  cohorts?: string[];
  rejected?: Array<{ line: number; value: string; reason: string }>;
  rejectedCount?: number;
}
export interface LearnerImportResult {
  total: number;
  imported: number;
  alreadyInCohort: number;
  cohortsCreated: number;
  rejected: Array<{ line: number; value: string; reason: string }>;
}
export interface DashboardSummary {
  generatedAt: string;
  courses: { total: number; published: number; draft: number; archived: number };
  enrollments: {
    total: number;
    pending: number;
    active: number;
    paused: number;
    completed: number;
    learners: number;
    completionRate: number | null;
  };
  certificatesIssued: number;
  cohorts: number;
  optedOut: number;
  quiz: { answers: number; correct: number; correctRate: number | null };
  messages: {
    windowDays: number;
    total: number;
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    deliveryRate: number | null;
  };
  perCourse: Array<{
    courseId: number;
    title: string;
    status: string;
    lessons: number;
    enrolled: number;
    active: number;
    completed: number;
    completionRate: number | null;
    averageProgress: number | null;
  }>;
  daily: Array<{ date: string; started: number; completed: number }>;
}

/** Download an authenticated CSV (template/export) through the browser. */
export async function downloadCsv(path: string, filename: string): Promise<void> {
  const { getApiKey } = await import('./session');
  const token = getApiKey();
  const response = await fetch(`${import.meta.env.VITE_API_BASE ?? ''}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error('The download failed. Please try again.');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function queryString(values: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

export const adminApi = {
  session: () => request<AdminSession>('/admin/session'),
  organisations: () => request<{ organisations: Organisation[] }>('/admin/orgs'),
  courses: {
    list: (status?: CourseStatus) =>
      request<{ courses: Course[] }>(`/admin/courses${queryString({ status })}`),
    get: (id: number) => request<{ course: Course }>(`/admin/courses/${id}`),
    create: (body: {
      title: string;
      description?: string;
      lessons?: Array<{ title: string; items: CourseItem[] }>;
    }) =>
      request<{ course: Course }>(`/admin/courses`, { method: 'POST', body: JSON.stringify(body) }),
    uploadAudio: (file: File) =>
      request<{ url: string }>('/admin/course-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      }),
    update: (id: number, body: { title?: string; description?: string }) =>
      request<{ course: Course }>(`/admin/courses/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    delete: (id: number) => request<void>(`/admin/courses/${id}`, { method: 'DELETE' }),
    duplicate: (id: number) =>
      request<{ course: Course }>(`/admin/courses/${id}/duplicate`, { method: 'POST' }),
    archive: (id: number) =>
      request<{ course: Course }>(`/admin/courses/${id}/archive`, { method: 'POST' }),
    unarchive: (id: number) =>
      request<{ course: Course }>(`/admin/courses/${id}/unarchive`, { method: 'POST' }),
    importCsv: (body: { csv: string; title: string; description?: string; dryRun?: boolean }) =>
      request<{ course?: Course; valid?: boolean; lessons?: number }>('/admin/courses/import', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    publish: (id: number) =>
      request<{ course: Course }>(`/admin/courses/${id}/publish`, { method: 'POST' }),
    unpublish: (id: number) =>
      request<{ course: Course }>(`/admin/courses/${id}/unpublish`, { method: 'POST' }),
    addLesson: (id: number, body: { title: string; items: CourseItem[] }) =>
      request<{ course: Course }>(`/admin/courses/${id}/lessons`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updateLesson: (
      courseId: number,
      lessonId: number,
      body: { title?: string; items?: CourseItem[]; day?: number | null },
    ) =>
      request<{ course: Course }>(`/admin/courses/${courseId}/lessons/${lessonId}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    deleteLesson: (courseId: number, lessonId: number) =>
      request<{ course: Course }>(`/admin/courses/${courseId}/lessons/${lessonId}`, {
        method: 'DELETE',
      }),
    getSchedule: (id: number) =>
      request<{ schedule: Schedule | null }>(`/admin/courses/${id}/schedule`),
    setSchedule: (id: number, schedule: Schedule & { kind: 'daily' | 'custom' }) =>
      request<{ schedule: Schedule }>(`/admin/courses/${id}/schedule`, {
        method: 'PUT',
        body: JSON.stringify(schedule),
      }),
    deleteSchedule: (id: number) =>
      request<void>(`/admin/courses/${id}/schedule`, { method: 'DELETE' }),
  },
  chats: {
    list: (params: { search?: string; filter?: 'all' | 'attention'; platform?: 'whatsapp' | 'telegram'; page?: number } = {}) =>
      request<{ chats: ChatSummary[]; total: number; page: number; pageSize: number }>(`/admin/chats${queryString(params)}`),
    get: (id: number) => request<{ chat: ChatSummary; messages: ChatMessage[]; handoffId: number | null }>(`/admin/chats/${id}`),
    reply: (id: number, text: string) => request<{ messageId: number }>(`/admin/chats/${id}/reply`, { method: 'POST', body: JSON.stringify({ text }) }),
    resolve: (id: number) => request<{ resolved: true }>(`/admin/chats/${id}/resolve`, { method: 'POST', body: '{}' }),
  },
  payments: {
    list: () => request<{ enabled: boolean; payments: PaymentRow[] }>('/admin/payments'),
    setPrice: (id: number, body: { priceCents: number | null; currency?: string }) =>
      request<{ priceCents: number | null; enabled: boolean }>(`/admin/courses/${id}/price`, { method: 'POST', body: JSON.stringify(body) }),
  },
  messageTemplates: {
    list: () => request<{ templates: MessageTemplate[] }>('/admin/message-templates'),
    create: (body: { name: string; body: string; language?: string; examples?: string[] }) =>
      request<{ sid: string }>('/admin/message-templates', { method: 'POST', body: JSON.stringify(body) }),
    submit: (sid: string, body: { name: string; category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION' }) =>
      request<{ status: string }>(`/admin/message-templates/${sid}/submit`, { method: 'POST', body: JSON.stringify(body) }),
  },
  programs: {
    setSettings: (id: number, body: { quizRetry?: boolean; dayPacing?: boolean }) =>
      request<{ course: Course }>(`/admin/courses/${id}/settings`, { method: 'POST', body: JSON.stringify(body) }),
    setOngoing: (id: number, ongoing: boolean) =>
      request<{ course: Course }>(`/admin/courses/${id}/ongoing`, { method: 'POST', body: JSON.stringify({ ongoing }) }),
    notifyNewLessons: (id: number) =>
      request<{ result: { notified: number; outsideWindow: number; optedOut: number } }>(
        `/admin/courses/${id}/notify-new-lessons`,
        { method: 'POST', body: '{}' },
      ),
    testRun: (id: number, body: { phone: string; defaultCountryCode?: string }) =>
      request<{ enrollmentId: number; instructions: string }>(`/admin/courses/${id}/test-run`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  },
  inbox: {
    list: (status: 'open' | 'resolved' | 'all' = 'open') => request<{ requests: HandoffSummary[] }>(`/admin/inbox?status=${status}`),
    get: (id: number) => request<{ handoff: HandoffSummary; messages: ConversationMessage[] }>(`/admin/inbox/${id}`),
    reply: (id: number, text: string) =>
      request<{ messageId: number }>(`/admin/inbox/${id}/reply`, { method: 'POST', body: JSON.stringify({ text }) }),
    resolve: (id: number) => request<{ resolved: true }>(`/admin/inbox/${id}/resolve`, { method: 'POST', body: '{}' }),
  },
  flows: {
    list: () => request<{ flows: FlowSummary[] }>('/admin/flows'),
    get: (id: number) => request<{ flow: FlowDetail }>(`/admin/flows/${id}`),
    create: (body: FlowInput) => request<{ flow: FlowDetail }>('/admin/flows', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: number, body: FlowInput) =>
      request<{ flow: FlowDetail }>(`/admin/flows/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    remove: (id: number) => request<void>(`/admin/flows/${id}`, { method: 'DELETE' }),
    publish: (id: number) => request<{ flow: FlowDetail }>(`/admin/flows/${id}/publish`, { method: 'POST', body: '{}' }),
    unpublish: (id: number) => request<{ flow: FlowDetail }>(`/admin/flows/${id}/unpublish`, { method: 'POST', body: '{}' }),
    responses: (id: number) =>
      request<{
        keys: string[];
        rows: Array<{ phone: string; name: string; completedAt: string; answers: Record<string, string> }>;
      }>(`/admin/flows/${id}/responses`),
  },
  cohorts: {
    list: () => request<{ cohorts: CohortSummary[] }>('/admin/cohorts'),
    get: (id: number) => request<{ cohort: CohortDetail }>(`/admin/cohorts/${id}`),
    create: (body: { name: string; description?: string }) =>
      request<{ cohort: CohortDetail }>('/admin/cohorts', { method: 'POST', body: JSON.stringify(body) }),
    remove: (id: number) => request<void>(`/admin/cohorts/${id}`, { method: 'DELETE' }),
    addMembers: (
      id: number,
      body: { contacts: Array<{ phone: string; name?: string }>; defaultCountryCode?: string; consent: true },
    ) =>
      request<{ added: number; alreadyMembers: number; rejected: Array<{ index: number; reason: string }> }>(
        `/admin/cohorts/${id}/members`,
        { method: 'POST', body: JSON.stringify(body) },
      ),
    removeMember: (id: number, memberId: number) =>
      request<void>(`/admin/cohorts/${id}/members/${memberId}`, { method: 'DELETE' }),
    enroll: (id: number, body: { courseId: number; consent: true }) =>
      request<{ result: CohortEnrollResult }>(`/admin/cohorts/${id}/enroll`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    importLearners: (body: {
      csv: string;
      defaultCountryCode?: string;
      cohortId?: number;
      consent?: true;
      dryRun?: boolean;
    }) =>
      request<LearnerImportPreview & { result?: LearnerImportResult }>('/admin/learners/import', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  },
  summary: () => request<{ summary: DashboardSummary }>('/admin/summary'),
  learners: {
    list: (
      params: {
        courseId?: number;
        status?: EnrollmentStatus;
        optedOut?: boolean;
        archived?: boolean;
        search?: string;
        page?: number;
        pageSize?: number;
      } = {},
    ) => request<{ learners: Learner[] } & PageResult>(`/admin/learners${queryString(params)}`),
    get: (id: number) => request<LearnerDetail>(`/admin/learners/${id}`),
    archive: (id: number) => request<{ archived: boolean }>(`/admin/learners/${id}/archive`, { method: 'POST', body: '{}' }),
    unarchive: (id: number) => request<{ archived: boolean }>(`/admin/learners/${id}/unarchive`, { method: 'POST', body: '{}' }),
  },
  enrollments: {
    list: (
      params: {
        courseId?: number;
        status?: EnrollmentStatus;
        page?: number;
        pageSize?: number;
      } = {},
    ) =>
      request<{ enrollments: Enrollment[] } & PageResult>(
        `/admin/enrollments${queryString(params)}`,
      ),
    create: (body: { phone: string; courseId: number; consent: true }) =>
      request<{ enrollment: Enrollment; created: boolean }>('/admin/enrollments', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    pause: (id: number) =>
      request<{ ok: true; status: 'paused' }>(`/admin/enrollments/${id}/pause`, { method: 'POST' }),
    resume: (id: number) =>
      request<{ ok: true; status: 'active' }>(`/admin/enrollments/${id}/resume`, {
        method: 'POST',
      }),
    getSchedule: (id: number) =>
      request<{ schedule: Schedule | null }>(`/admin/enrollments/${id}/schedule`),
    setSchedule: (id: number, schedule: Partial<Schedule>) =>
      request<{ schedule: Schedule }>(`/admin/enrollments/${id}/schedule`, {
        method: 'PUT',
        body: JSON.stringify(schedule),
      }),
  },
  scheduleDefaults: {
    get: () =>
      request<{ defaults: { timezone: string; dailyTime: string | null; graceHours: number } }>(
        '/admin/schedule-defaults',
      ),
    set: (schedule: { timezone?: string; dailyTime?: string | null; graceHours?: number }) =>
      request<{ defaults: { timezone: string; dailyTime: string | null; graceHours: number } }>(
        '/admin/schedule-defaults',
        {
          method: 'PUT',
          body: JSON.stringify(schedule),
        },
      ),
  },
  schedulePreview: (enrollmentId: number, count = 5) =>
    request<{ times: Array<{ utc: string; local: string }>; timezone?: string; note?: string }>(
      `/admin/schedule-preview${queryString({ enrollmentId, count })}`,
    ),
  delivery: {
    list: (
      params: {
        status?: string;
        courseId?: number;
        learnerId?: number;
        page?: number;
        pageSize?: number;
      } = {},
    ) =>
      request<{ messages: DeliveryMessage[] } & PageResult>(
        `/admin/delivery${queryString(params)}`,
      ),
    get: (id: number) =>
      request<
        DeliveryMessage & {
          attemptCount: number;
          attempts: Array<{
            attemptNo: number;
            status: string;
            providerMessageId: string | null;
            errorCode: string | null;
          }>;
          messages?: Array<{ text?: string; mediaUrl?: string }>;
        }
      >(`/admin/delivery/${id}`),
  },
  certificates: {
    list: (
      params: {
        courseId?: number;
        status?: EnrollmentStatus;
        page?: number;
        pageSize?: number;
      } = {},
    ) =>
      request<
        {
          certificates: Array<{
            id: number;
            code: string;
            learnerName: string;
            courseTitle: string;
            issuedAt: string;
            enrollmentId: number;
          }>;
        } & PageResult
      >(`/admin/certificates${queryString(params)}`),
    resend: (id: number) =>
      request<{ ok: true; messageId: number }>(`/admin/certificates/${id}/resend`, {
        method: 'POST',
      }),
  },
  users: {
    list: (org?: string) => request<{ users: User[] }>(`/admin/users${queryString({ org })}`),
    create: (body: { name: string; role: AdminRole; org?: string }) =>
      request<{ user: User; apiKey: string; keyId: number; prefix: string }>('/admin/users', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    rotate: (id: number) =>
      request<{ apiKey: string; keyId: number; prefix: string; revoked: number }>(
        `/admin/users/${id}/keys`,
        { method: 'POST', body: '{}' },
      ),
    revoke: (id: number, keyId: number) =>
      request<void>(`/admin/users/${id}/keys/${keyId}`, { method: 'DELETE' }),
    recover: (id: number) =>
      request<{ apiKey: string; keyId: number; prefix: string; revoked: number }>(
        `/admin/users/${id}/recover`,
        { method: 'POST', body: '{}' },
      ),
  },
  audit: (org?: string) =>
    request<{ entries: AuditEntry[] }>(`/admin/audit${queryString({ org })}`),
  failures: {
    list: (
      params: {
        kind?: 'inbound' | 'outbound';
        status?: 'open' | 'replayed' | 'discarded';
        limit?: number;
      } = {},
    ) =>
      request<{ failures: Failure[]; counts: FailureCount[] }>(
        `/admin/failures${queryString(params)}`,
      ),
    get: (id: number) =>
      request<{
        failure: Failure;
        attempts: Array<{
          attemptNo: number;
          status: string;
          providerMessageId: string | null;
          errorCode: string | null;
        }>;
        event: unknown | null;
      }>(`/admin/failures/${id}`),
    replay: (id: number, note = '') =>
      request<{ replayed: true }>(`/admin/failures/${id}/replay`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      }),
    discard: (id: number, reason: string) =>
      request<{ discarded: true }>(`/admin/failures/${id}/discard`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),
  },
  broadcastMedia: {
    upload: (file: File, kind: 'image' | 'video') =>
      request<{ kind: 'image' | 'video'; url: string }>('/admin/broadcast-media', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Broadcast-Media-Kind': kind,
        },
        body: file,
      }),
  },
  broadcasts: {
    audience: (courseId?: number) =>
      request<BroadcastAudienceCounts>(
        `/admin/broadcasts/audience${queryString({ courseId })}`,
      ),
    preview: (body: BroadcastPreviewRequest) =>
      request<BroadcastPreview>('/admin/broadcasts/preview', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    queue: (id: number) =>
      request<{ queued: true; queuedCount: number; skippedCount: number }>(
        `/admin/broadcasts/${id}/queue`,
        { method: 'POST', body: '{}' },
      ),
    status: (id: number) => request<BroadcastStatus>(`/admin/broadcasts/${id}`),
    /** One step: send now, or schedule with `sendAt` (ISO date-time with offset). */
    send: (body: BroadcastPreviewRequest & { sendAt?: string }) =>
      request<BroadcastSendResult>('/admin/broadcasts/send', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    list: () => request<{ broadcasts: BroadcastHistoryItem[] }>('/admin/broadcasts'),
    cancel: (id: number) =>
      request<{ cancelled: true }>(`/admin/broadcasts/${id}/cancel`, { method: 'POST', body: '{}' }),
  },
  status: {
    readiness: () => request<Record<string, unknown>>('/ready'),
    worker: () => request<Record<string, unknown>>('/worker-status'),
  },
};
