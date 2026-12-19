# Hardening changes

## Task 1 — Durable inbound acceptance

- Made inbound-event acceptance and job enqueue transactional, including duplicate-webhook repair.
- Added a recovery sweep for accepted inbound events without an inbound job.
- Regression coverage: `tests/durable-inbound.test.ts`.

## Task 2 — Atomic job claiming

- Replaced read-then-claim with one atomic `UPDATE … RETURNING` claim using `FOR UPDATE SKIP LOCKED`.
- Regression coverage: `tests/durable-inbound.test.ts` exercises concurrent claimers.

## Task 3 — Scheduler locking and slot durability

- Kept the advisory lock and unlock on the same dedicated PostgreSQL client.
- Made each schedule-slot claim and its job insertion transactional.
- Regression coverage: `tests/scheduler.test.ts`.

## Task 4 — Tenant-isolated learner data

- Added append-only migration v6, `learner-export-organisation-scope`, to attribute historical
  inbound events only when a learner has enrollments in exactly one organization.
- Scoped learner export and deletion to the caller's organization; shared profiles are preserved
  when the learner remains enrolled elsewhere.
- Regression coverage: `tests/pg.foundation.test.ts` and `tests/learner.data.test.ts`.

## Task 5 — Confirmed-send progress retries

- Retry progress actions after an already-confirmed delivery without resending the message.
- Write a replayable dead letter when progress-action retries are exhausted.
- Regression coverage: `tests/durable-outbound.test.ts`.

## Task 6 — Poison inbound work

- Dead-letter generic inbound processing failures and associate outbound retry exhaustion with the
  originating inbound event.
- Regression coverage: `tests/durable-inbound.test.ts` and `tests/durable-outbound.test.ts`.

## Task 7 — Instructor course read-only access

- Guarded course and lesson create, edit, delete, publish, and unpublish routes for
  `org_admin`/`platform_admin`; course reads remain available to instructors.
- Hid course mutation controls from instructors while retaining read-only course content.
- Updated instructor fixtures to create test courses using an admin key.
- Regression coverage: `tests/admin.rbac.test.ts`, `tests/admin.step1.test.ts`, and
  `admin-ui/src/components/console/screens.test.tsx`.

## Task 8 — Reproducible admin UI install

- Aligned `@eslint/js` to ESLint 9 and upgraded `@testing-library/react` to a release whose peer
  range supports React 19. Regenerated the admin UI lockfile.
- Removed the ESLint-config compatibility workaround.
- Verified clean `npm ci --prefix admin-ui` without peer-resolution override flags.

## Task 9 — Unified scripts

- Added `ci:all`, `typecheck:all`, `lint:all`, `test:all`, and compiled `start:worker` scripts.

## Task 10 — Container and environment configuration

- Added the readiness heartbeat setting to `.env.example` and corrected the certificate-secret
  production guidance to match the actual fallback behavior.
- Confirmed Docker ignore rules exclude references, archives, environment files, generated output,
  dependencies, and data.
- Validated `docker-compose.yml` syntax. Docker itself was not run.

## Verification and limitations

- Focused results during implementation: `tests/admin.rbac.test.ts` 11 passed,
  `tests/admin.step1.test.ts` 53 passed, and admin UI `screens.test.tsx` 18 passed.
- Combined root gate passed: typecheck, lint, and build; 455 passed, 1 skipped, 0 failed across
  36 test files.
- Admin UI gate passed: typecheck, lint, and build; 49 passed, 0 skipped, 0 failed across 8 test
  files.
- A clean `npm ci --prefix admin-ui` completed without peer-resolution override flags. The Compose
  file parsed as valid YAML; Docker was not run.
- This folder has no Git metadata, so the requested per-task commits could not be created.
- No real Twilio messages were sent. Container runtime behavior remains unverified.

## File manifest

- Backend: `src/controllers/whatsapp.controller.ts`, `src/services/inboundEvents.service.ts`,
  `src/services/jobs.service.ts`, `src/worker/processor.ts`, `src/services/scheduler.service.ts`,
  `src/db/migratePg.ts`, `src/services/enrollment.service.ts`,
  `src/controllers/learner.controller.ts`, `src/services/learner.service.ts`,
  `src/routes/admin.ts`.
- Tests: `tests/durable-inbound.test.ts`, `tests/scheduler.test.ts`,
  `tests/learner.data.test.ts`, `tests/pg.foundation.test.ts`, `tests/durable-outbound.test.ts`,
  `tests/admin.rbac.test.ts`, `tests/admin.step1.test.ts`.
- Admin UI: `admin-ui/src/components/console/courses-screen.tsx`,
  `admin-ui/src/components/console/screens.test.tsx`, `admin-ui/eslint.config.js`,
  `admin-ui/package.json`, `admin-ui/package-lock.json`.
- Runtime/project configuration: `package.json`, `.env.example`, `CHANGES.md`.
- Documentation and support: `README.md`, `scripts/check-admin-ui-deps.cjs`.

## Broadcast overhaul

- Audiences: course roster (server-resolved, filter by registered/in-progress/paused/completed), all registered learners, or any typed/imported numbers (+ optional extras on top of a roster). Opt-outs always excluded; 24-hour window / approved template still enforced.
- Fixed: registered-but-not-started (pending) learners and "no recorded consent" rows were blocked; registration is consent, so enrollment status/consent timestamp no longer gate an admin notice.
- Fixed: worker send-time check joined enrollments/courses with inner joins, so non-enrolled numbers and all-learner broadcasts were silently skipped after showing as eligible.
- Fixed: migration v9 widens `consent_source` CHECK to allow `whatsapp_bot` (starting a course from chat violated the old constraint).
- Removed the duplicate legacy `/admin/broadcast` endpoint and "Broadcast" screen (it bypassed the window/template and never delivered reliably).
- New `GET /admin/broadcasts/audience?courseId=` counts; limit raised to 500 per broadcast.

## MicroLearn parity — features ported from MicroLearn

New in Ekatra (migration v10, `src/db/microlearnSchema.ts`):

- **Course duplicate** (`POST /admin/courses/:id/duplicate`): copies lessons, media and quizzes (answer keys + explanations) into a new draft.
- **Course archive / unarchive**: new `archived` course status; hidden from learners and registration, nothing deleted.
- **Course CSV import** (`POST /admin/courses/import`, template at `/admin/templates/course.csv`): one row per lesson with optional media and quiz; all-or-nothing, `dryRun` check, per-line errors.
- **Cohorts** (`/admin/cohorts…`): named learner groups per organisation, add/remove members, masked-phone CSV export, enroll a whole cohort in a published course (skips opted-out learners and learners with an active course; nobody is messaged).
- **Learner CSV import** (`POST /admin/learners/import`, template at `/admin/templates/learners.csv`): `name,phone,cohort`, default country code, duplicate/invalid-row reporting, requires an explicit consent attestation (recorded per member and in the audit log).
- **Public certificate verification** (`GET /verify/:code`, `?format=json`): shows name, course, date, code; never a phone number.
- **Staff analytics** (`GET /admin/summary`): live totals, completion/quiz/delivery rates (`null` when there is no data), per-course table and a 14-day trend.
- **Admin console**: new Cohorts and Analytics pages; Duplicate/Archive buttons and CSV import on Courses; CSV templates download.

Tests: `tests/microlearn.parity.test.ts`; `tests/ingress.test.ts` route inventory and `docs/route-inventory.md` updated.

Not ported (needs architecture changes or a different platform): Telegram and web learner channels, the visual flow builder, human-handoff inbox, Meta template management, Stripe, Supabase auth/edge functions.

## Easier, custom broadcasts (migration v11)

- **One-step send** (`POST /admin/broadcasts/send`): no more review-then-queue with a 15-minute expiry. "Review recipients" is still there as an optional check.
- **Cohort audience**: send to a saved cohort (Cohorts page) as well as a course, all learners, or typed/imported numbers.
- **Schedule for later** (`sendAt`, 1 minute to 90 days ahead) and **cancel** a scheduled broadcast. The worker queues due broadcasts every tick (safe with several workers). Opt-outs and the 24-hour window are re-checked at send time, not at scheduling time.
- **Personalisation**: `{name}` and `{first_name}` are filled per learner ("there" when the name is unknown), including when the approved template is used.
- **History** (`GET /admin/broadcasts`) with sent / delivered / read / failed / skipped counts.
- WhatsApp rule unchanged: free text only reaches people who messaged you in the last 24 hours; everyone else needs the approved template (`TWILIO_CONTENT_SID_BROADCAST`), otherwise they are skipped and counted.

## New sample course

`current-affairs-starter` (9 lessons, quizzes with explanations: Parliament, Budget, RBI/repo rate, GDP/inflation, Constitution, ECI, UN/G20/BRICS, weekly revision habit). Created by `npm run seed` together with the existing `python-basics` sample. It is evergreen on purpose: add weekly news lessons yourself.
