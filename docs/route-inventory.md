# Route inventory (Phases 2–5)

Single source of truth: `ROUTE_INVENTORY` in `src/app.ts`. `tests/ingress.test.ts` pins it —
adding a route without classifying it there breaks the build. A stack-walk count test proves
no route is mounted off-inventory.

No disabled/legacy routes exist in this release: there is no learner web UI beyond `/register`,
no OTP, no mock auth, nothing to gate. If such a route ever appears, it must either stay
unmounted or land in this list behind auth.

## Public (no credentials)

| Route                            | Protection                                                                      | Notes                                                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                    | none (health)                                                                   | Liveness only. Security headers set, no CORS.                                                                                                                                                                                                                  |
| `GET /ready`                     | none (health)                                                                   | Readiness check used by the admin Status screen.                                                                                                                                                                                                               |
| `GET /worker-status`             | none (health)                                                                   | Worker heartbeat status; no learner or message content.                                                                                                                                                                                                        |
| `GET /register`                  | none (page)                                                                     | Static HTML page; visual design frozen.                                                                                                                                                                                                                        |
| `GET /register/courses`          | none (catalog)                                                                  | Published courses of `?org=` (else `default`); unknown org → 404.                                                                                                                                                                                              |
| `POST /register`                 | rate-limited (20/hr/IP, 3/hr/phone, in-memory)                                  | 8kb JSON body bound. Creates pending enrollment only; sends nothing.                                                                                                                                                                                           |
| `GET /certificates/:file`        | capability URL (256-bit HMAC code)                                              | Unguessable code IS the credential. Never accepts an admin key (format mismatch → 404).                                                                                                                                                                        |
| `GET /verify/:code`              | capability URL (signed certificate code)                                        | Public certificate verification page (`?format=json` for machines). Shows name, course, date and code only; never a phone. Unknown or malformed code → 404. |
| `POST /webhooks/whatsapp`        | Twilio signature (`X-Twilio-Signature` over exact public URL + raw form fields) | 32kb form bound. Missing/invalid → 403 with zero processing, zero DB change, zero sends. Durable accept only: stores the event idempotently, enqueues work, returns 200; the worker replies later. In `production`, boot refuses to start with validation off. |
| `POST /webhooks/whatsapp/status` | Twilio signature (same)                                                         | Delivery callbacks: signed, deduped by state, monotonic (no regression). Unknown sids/statuses acked without effect.                                                                                                                                           |

## Admin (all behind `authenticateAdmin`: per-user key or bootstrap key; failures throttled per IP)

| Route                                                                                                                                             | Roles                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET/POST /admin/courses`, `GET/PATCH/DELETE /admin/courses/:id`, `POST …/publish`, `POST …/unpublish`, lesson add/replace/delete                 | any role, tenant-scoped; cross-org → 404                                             |
| `POST /admin/course-audio` (MP3, up to 16 MB)                                                                                                     | `platform_admin` + `org_admin`; writes to the public media directory                 |
| `POST /admin/broadcast-media` (JPEG/PNG/MP4, up to 16 MB)                                                                                         | `platform_admin` + `org_admin`; writes to the public media directory                 |
| `GET/POST /admin/orgs`                                                                                                                            | `platform_admin` only                                                                |
| `GET/POST /admin/users`, `POST /users/:id/keys`, `DELETE /users/:id/keys/:keyId`                                                                  | `platform_admin` + `org_admin` (org_admin pinned to own org)                         |
| `POST /admin/users/:id/recover`                                                                                                                   | `platform_admin` only                                                                |
| `GET /admin/audit`                                                                                                                                | `platform_admin` (all / `?org=`) + `org_admin` (own org)                             |
| `GET /admin/learners/:phone/export`, `DELETE /admin/learners/:phone`                                                                              | `platform_admin` + `org_admin`, scoped (Task 5)                                      |
| `GET/PUT/DELETE /admin/courses/:id/schedule`                                                                                                      | `platform_admin` + `org_admin`, tenant-scoped                                        |
| `GET/PUT /admin/enrollments/:id/schedule`, `GET/PUT /admin/schedule-defaults`                                                                     | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `GET /admin/failures` (list + counts by reason), `GET /admin/failures/:id` (inspect + attempts), `POST …/replay`, `POST …/discard` (needs reason) | `platform_admin` + `org_admin`, tenant-scoped (inbound rows: platform only), audited |
| `GET /admin/session`                                                                                                                              | any authenticated admin                                                              |
| `GET /admin/learners` (list: opaque id, masked phone, course, progress, status, optedOut; filters: courseId, status, optedOut, search)            | all three roles, tenant-scoped; instructors are read-only                            |
| `GET /admin/learners/:id` (detail: enrollments; full phone only for `org_admin`/`platform_admin`, masked for instructor)                          | all three roles, tenant-scoped; instructors are read-only                            |
| `GET /admin/enrollments` (list with filters: courseId, status; masked phone)                                                                      | all three roles, tenant-scoped; instructors are read-only                            |
| `POST /admin/enrollments` (body: { phone, courseId, consent: true }, creates pending enrollment, consent audit-logged)                            | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `POST /admin/enrollments/:id/pause`, `POST /admin/enrollments/:id/resume`                                                                         | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `POST /admin/broadcast` (body: { message, courseId? }, broadcast message to enrolled users or all users)                                          | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `GET /admin/delivery` (list outbound messages: status, kind, provider message id, attempts, timestamps, learner opaque id; no message bodies)     | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `GET /admin/delivery/:id` (detail with attempt chain; message text only for org_admin and platform_admin)                                         | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `POST /admin/broadcasts/preview` (published course, message, up to 100 selected international numbers; returns eligible/template counts and rejection counts only) | `platform_admin` + `org_admin`, tenant-scoped, audited; requires active consented enrollment |
| `POST /admin/broadcasts/:id/queue` (rechecks eligibility and queues accepted recipients through durable outbound jobs)                             | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `GET /admin/broadcasts/:id` (aggregate queued/sent/delivery/failure/skip counts; no phone numbers)                                                | `platform_admin` + `org_admin`, tenant-scoped                                        |
| `GET /admin/certificates` (completion records list)                                                                                               | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `POST /admin/certificates/:id/resend` (re-send through outbound pipeline, OptOutGuardSender applies)                                              | `platform_admin` + `org_admin`, tenant-scoped, audited                               |
| `GET /admin/schedule-preview?enrollmentId=<id>&count=5` (next N send times)                                                                       | `platform_admin` + `org_admin`, tenant-scoped, audited                               |

401 = missing/invalid/revoked/expired credential. 403 = valid credential, insufficient role.
429 = auth-failure budget spent (`RATE_LIMIT_AUTH_FAILURES_PER_HOUR`, default 100/IP/hour).

Broadcast input does not create learners or consent. An approved broadcast template is required
outside the 24-hour WhatsApp customer-service window; the worker rechecks enrollment, consent,
opt-out, course status, and window eligibility.

Instructor learner read access covers every learner in the instructor's org; there is no
per-course assignment. Introducing that restriction would require a migration. Instructors
remain forbidden from enrollment create/pause/resume, all schedule routes (including course
schedules), delivery, certificates, failures, users/keys/audit, and learner export/delete.

## Static

| Route            | Notes                                                                                                                                                                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /media/*`   | Public BY DESIGN (Twilio fetches attachments). `express.static` with `index: false`, `dotfiles: ignore`: no directory listing; `..` traversal returns 404 (tested). Never place secrets here (see `.env.example`).                                                                                                   |
| `GET /console/*` | Admin UI bundle and GET-only SPA fallback. `/console` CSP is `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`; HTML uses `no-store`, hashed assets use immutable caching. No unsafe-inline exception. |

## Hardening applied to every response

`nosniff` + `DENY` framing + `no-referrer` (no CSP — it would break the registration page's
inline script). CORS off by default; allow-list via `CORS_ORIGINS`. Bodies bounded
(8kb register, 32kb webhook, 256kb admin).

## Logging

Phones masked to last 4 (`***3210`); message bodies never logged; no `Authorization` headers,
API keys, or Twilio tokens in logs (see `maskPhone` in `src/logger.ts`).

## MicroLearn parity routes (admin, all `manage-users` unless noted)

| Route | Notes |
| --- | --- |
| `POST /admin/courses/import` | CSV → draft course. All-or-nothing; `dryRun: true` validates only. 422 lists per-line problems. |
| `POST /admin/courses/:id/duplicate` | Copy lessons, media and quizzes into a new draft. |
| `POST /admin/courses/:id/archive`, `POST …/unarchive` | Hide a course without deleting it; unarchive returns it as a draft. |
| `GET /admin/templates/course.csv`, `GET /admin/templates/learners.csv` | CSV templates. |
| `POST /admin/learners/import` | Learner CSV (`name,phone,cohort`). Needs `consent: true` unless `dryRun`. |
| `GET/POST /admin/cohorts`, `GET/PATCH/DELETE /admin/cohorts/:id` | Cohorts. Reads: any admin role. Phones are always masked. |
| `POST /admin/cohorts/:id/members`, `DELETE …/members/:memberId` | Add (needs `consent: true`) or remove members. |
| `POST /admin/cohorts/:id/enroll` | Create pending enrollments for a published course; skips opted-out and busy learners. |
| `GET /admin/cohorts/:id/export.csv` | Masked-phone export. |
| `GET /admin/summary` (any admin role) | Live staff overview and analytics; rates are `null` when there is no data. |
| `GET /admin/broadcasts`, `POST /admin/broadcasts/send`, `POST /admin/broadcasts/:id/cancel` | History; one-step send (now, or `sendAt` for later); cancel a scheduled broadcast. Audiences: course, cohort, all learners, numbers. `{name}` / `{first_name}` are filled per learner. |
| `POST /admin/courses/:id/settings` | `{ quizRetry?, dayPacing? }`: quiz retry (one more try before the answer is shown) and day-based pacing ("Day N" lessons). A lesson's day is set with the lesson PATCH (`day`). |
| `POST /admin/courses/:id/ongoing`, `…/notify-new-lessons`, `…/test-run` | Ongoing-program flag, tell waiting learners about new lessons, staff test run on a phone. |
| `POST /admin/learners/:id/archive`, `…/unarchive` | Hide/restore a learner (`:id` is an enrollment id, like the other learner routes). `GET /admin/learners?archived=true` lists them. |
| `GET/POST /admin/flows`, `GET/PUT/DELETE /admin/flows/:id`, `POST …/publish`, `POST …/unpublish`, `GET …/responses`, `GET …/responses.csv` | Keyword flows. Validation errors are plain English (400); duplicate name/keyword is 409. |
| `GET /admin/inbox`, `GET /admin/inbox/:id`, `POST …/reply`, `POST …/resolve` | "Talk to a person" requests. Reply needs the 24-hour window (409 otherwise). |
| `POST /webhooks/telegram` | `X-Telegram-Bot-Api-Secret-Token` (constant-time). Private text only; stores the event once and enqueues a job. Only mounted when `TELEGRAM_WEBHOOK_SECRET` is set. |
| `POST /webhooks/stripe` | Stripe signature (HMAC-SHA256 over the raw body, 5-minute tolerance). Only mounted when Stripe is configured. |
| `GET /pay/success`, `GET /pay/cancelled` | Static pages Stripe redirects to. |
| `GET/POST /learn/:token` | Web learning page; the signed token is the capability. Only known bot commands are accepted. |
| `POST /admin/courses/:id/price`, `GET /admin/payments` | Course price; payment list (phones masked). |
| `GET/POST /admin/message-templates`, `POST /admin/message-templates/:sid/submit` | Twilio Content templates and WhatsApp approval requests. |
| `GET /admin/chats`, `GET /admin/chats/:id`, `POST …/reply`, `POST …/resolve` | Chat History: every learner with messages (`?search=&filter=attention&platform=`), full conversation, staff reply (WhatsApp 24-hour window), resolve the learner's "talk to a person" request. Phones masked; chats addressed by learner id. |
