import express, { Router } from 'express';
import type { PgDb } from '../db/pg';
import { createAdminController } from '../controllers/admin.controller';
import { createFailuresController } from '../controllers/failures.controller';
import { createLearnerController } from '../controllers/learner.controller';
import { authenticateAdmin, requireRole, resolveOrgFromPrincipal } from '../middleware/adminAuth';
import type { AdminAuthService } from '../services/adminAuth.service';
import type { CourseService } from '../services/course.service';
import type { EnrollmentService } from '../services/enrollment.service';
import type { OrganisationsService } from '../services/organisations.service';
import type { SchedulerService } from '../services/scheduler.service';
import type { DeadLetterService } from '../services/deadLetters.service';
import type { InboundEventService } from '../services/inboundEvents.service';
import type { OutboundService } from '../services/outbound.service';
import type { LearnerService } from '../services/learner.service';
import type { OptOutService } from '../services/optout.service';
import type { CertificateService } from '../services/certificate.service';
import type { BroadcastService } from '../services/broadcast.service';
import {
  createBroadcastMediaUploadController,
  createCourseAudioUploadController,
} from '../controllers/courseMedia.controller';
import { createBroadcastController } from '../controllers/broadcast.controller';
import { createMicrolearnController } from '../controllers/microlearn.controller';
import { createStudioController } from '../controllers/studio.controller';
import { createChannelsController } from '../controllers/channels.controller';
import { createChatController } from '../controllers/chat.controller';
import type { ChatService } from '../services/chat.service';
import type { PaymentService } from '../services/payment.service';
import type { TemplateService } from '../services/templates.service';
import type { FlowService } from '../services/flow.service';
import type { HandoffService } from '../services/handoff.service';
import type { ProgramService } from '../services/program.service';
import type { PeopleService } from '../services/people.service';
import type { DashboardService } from '../services/dashboard.service';

export interface AdminRouterOptions {
  db: PgDb;
  courses: CourseService;
  orgs: OrganisationsService;
  auth: AdminAuthService;
  /** Learner-data services. Omit all four to leave the export/delete routes unmounted. */
  enrollments?: EnrollmentService;
  learners?: LearnerService;
  optOuts?: OptOutService;
  certificates?: CertificateService;
  /** Schedule store. Omit to leave the schedule routes unmounted (404, feature off). */
  schedules?: SchedulerService;
  /** Dead letters + replay. Omit to leave the failure routes unmounted (404, feature off). */
  deadLetters?: DeadLetterService;
  /** Durable inbound store + outbound pipeline for learner export/delete. */
  inbound?: InboundEventService;
  outbound?: OutboundService;
  /** Consent-checked broadcast service. Omit to leave broadcast routes unmounted. */
  broadcasts?: BroadcastService;
  /** Cohorts + learner CSV import (ported from MicroLearn). Omit to leave those routes off. */
  people?: PeopleService;
  /** Keyword flows, handoff inbox and learner/program tools. Omit to leave those routes off. */
  payments?: PaymentService;
  templates?: TemplateService;
  /** Chat History page. Omit to leave /admin/chats off. */
  chats?: ChatService;
  flows?: FlowService;
  handoffs?: HandoffService;
  programs?: ProgramService;
  /** Staff overview aggregate. Omit to leave /admin/summary off. */
  dashboard?: DashboardService;
  /** Publicly served media folder used for course audio uploads. */
  mediaDir?: string;
  /** Public HTTPS origin used to construct Twilio-fetchable media URLs. */
  publicBaseUrl?: string;
  /** Bootstrap platform_admin credential (ADMIN_API_KEY). Omit when keyless. */
  bootstrapKey?: string;
}

/**
 * Admin API. Every route requires authentication (per-user key or bootstrap key);
 * course routes additionally resolve the tenant org from the principal, and
 * management routes are role-gated. Cross-org access fails with 404 (never 403),
 * insufficient role with 403, bad credentials with 401.
 */
export function createAdminRouter({
  db,
  courses,
  orgs,
  auth,
  enrollments,
  learners,
  optOuts,
  certificates,
  schedules,
  deadLetters,
  inbound,
  outbound,
  broadcasts,
  people,
  dashboard,
  flows,
  handoffs,
  programs,
  payments,
  templates,
  chats,
  mediaDir,
  publicBaseUrl,
  bootstrapKey,
}: AdminRouterOptions): Router {
  const router = Router();
  const c = createAdminController({
    db,
    courses,
    orgs,
    auth,
    schedules,
    enrollments,
    learners,
    optOuts,
    outbound,
    certificates,
  });
  const manageUsers = requireRole('platform_admin', 'org_admin');

  router.use(
    authenticateAdmin(auth, bootstrapKey),
    express.json({ limit: '256kb' }),
    resolveOrgFromPrincipal(orgs),
  );

  // Courses & lessons: every admin role, tenant-scoped.
  const m = createMicrolearnController({ auth, courses, people, dashboard });
  // Static course paths must precede '/courses/:id'.
  router.post('/courses/import', manageUsers, m.importCourse);
  router.get('/templates/course.csv', manageUsers, m.courseTemplate);
  router.get('/templates/learners.csv', manageUsers, m.learnersTemplate);
  router.post('/courses/:id/duplicate', manageUsers, m.duplicateCourse);
  router.post('/courses/:id/archive', manageUsers, m.archiveCourse);
  router.post('/courses/:id/unarchive', manageUsers, m.unarchiveCourse);
  if (chats) {
    const chat = createChatController({ auth, chats });
    router.get('/chats', manageUsers, chat.list);
    router.get('/chats/:id', manageUsers, chat.get);
    router.post('/chats/:id/reply', manageUsers, chat.reply);
    router.post('/chats/:id/resolve', manageUsers, chat.resolve);
  }
  const ch = createChannelsController({ auth, payments, templates });
  if (payments) {
    router.post('/courses/:id/price', manageUsers, ch.setPrice);
    router.get('/payments', manageUsers, ch.listPayments);
  }
  if (templates) {
    router.get('/message-templates', manageUsers, ch.listTemplates);
    router.post('/message-templates', manageUsers, ch.createTemplate);
    router.post('/message-templates/:sid/submit', manageUsers, ch.submitTemplate);
  }
  const st = createStudioController({ auth, courses, flows, handoffs, programs });
  router.post('/courses/:id/ongoing', manageUsers, st.setOngoing);
  router.post('/courses/:id/settings', manageUsers, st.courseSettings);
  if (programs) {
    router.post('/courses/:id/notify-new-lessons', manageUsers, st.notifyNewLessons);
    router.post('/courses/:id/test-run', manageUsers, st.testRun);
    router.post('/learners/:id/archive', manageUsers, st.archiveLearner);
    router.post('/learners/:id/unarchive', manageUsers, st.unarchiveLearner);
  }
  if (flows) {
    router.get('/flows', manageUsers, st.listFlows);
    router.post('/flows', manageUsers, st.createFlow);
    router.get('/flows/:id', manageUsers, st.getFlow);
    router.put('/flows/:id', manageUsers, st.updateFlow);
    router.delete('/flows/:id', manageUsers, st.deleteFlow);
    router.post('/flows/:id/publish', manageUsers, st.publishFlow);
    router.post('/flows/:id/unpublish', manageUsers, st.unpublishFlow);
    router.get('/flows/:id/responses', manageUsers, st.flowResponses);
    router.get('/flows/:id/responses.csv', manageUsers, st.flowResponsesCsv);
  }
  if (handoffs) {
    router.get('/inbox', manageUsers, st.listInbox);
    router.get('/inbox/:id', manageUsers, st.getInbox);
    router.post('/inbox/:id/reply', manageUsers, st.replyInbox);
    router.post('/inbox/:id/resolve', manageUsers, st.resolveInbox);
  }
  router.get('/courses', c.listCourses);
  router.post('/courses', manageUsers, c.createCourse);
  router.get('/courses/:id', c.getCourse);
  router.patch('/courses/:id', manageUsers, c.updateCourse);
  router.delete('/courses/:id', manageUsers, c.deleteCourse);
  router.post('/courses/:id/publish', manageUsers, c.publishCourse);
  router.post('/courses/:id/unpublish', manageUsers, c.unpublishCourse);

  router.post('/courses/:id/lessons', manageUsers, c.addLesson);
  router.put('/courses/:id/lessons/:lessonId', manageUsers, c.updateLesson);
  router.delete('/courses/:id/lessons/:lessonId', manageUsers, c.deleteLesson);
  router.post(
    '/course-audio',
    manageUsers,
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    createCourseAudioUploadController({ mediaDir, publicBaseUrl }),
  );
  router.post(
    '/broadcast-media',
    manageUsers,
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    createBroadcastMediaUploadController({ mediaDir, publicBaseUrl }),
  );

  // Course schedules are operational controls, not course authoring.
  // tenant-scoped. Mounted only when the schedule store is configured.
  if (schedules) {
    router.get('/courses/:id/schedule', manageUsers, c.getCourseSchedule);
    router.put('/courses/:id/schedule', manageUsers, c.setCourseSchedule);
    router.delete('/courses/:id/schedule', manageUsers, c.deleteCourseSchedule);
  }

  // Organisations: platform_admin only.
  router.get('/orgs', requireRole('platform_admin'), c.listOrgs);
  router.post('/orgs', requireRole('platform_admin'), c.createOrg);

  // Users & keys: platform_admin + org_admin (org_admin pinned to own org inside).
  const readLearners = requireRole('platform_admin', 'org_admin', 'instructor');
  router.get('/users', manageUsers, c.listUsers);
  router.post('/users', manageUsers, c.createUser);
  router.post('/users/:id/keys', manageUsers, c.rotateUserKey);
  router.delete('/users/:id/keys/:keyId', manageUsers, c.revokeUserKey);

  // Recovery (lost org_admin key): platform_admin only; revokes all live keys first.
  router.post('/users/:id/recover', requireRole('platform_admin'), c.recoverUserKey);

  // Audit log: platform_admin (all or ?org=) + org_admin (own org).
  router.get('/audit', requireRole('platform_admin', 'org_admin'), c.listAudit);

  // Cohorts, learner CSV import and the staff overview. Reads: every admin role.
  const readPeople = requireRole('platform_admin', 'org_admin', 'instructor');
  if (people) {
    router.post('/learners/import', manageUsers, m.importLearners);
    router.get('/cohorts', readPeople, m.listCohorts);
    router.post('/cohorts', manageUsers, m.createCohort);
    router.get('/cohorts/:id', readPeople, m.getCohort);
    router.patch('/cohorts/:id', manageUsers, m.updateCohort);
    router.delete('/cohorts/:id', manageUsers, m.deleteCohort);
    router.post('/cohorts/:id/members', manageUsers, m.addMembers);
    router.delete('/cohorts/:id/members/:memberId', manageUsers, m.removeMember);
    router.post('/cohorts/:id/enroll', manageUsers, m.enrollCohort);
    router.get('/cohorts/:id/export.csv', manageUsers, m.exportCohort);
  }
  if (dashboard) router.get('/summary', readPeople, m.summary);

  // ---- Session (any authenticated admin) ----------------------------------------------

  router.get('/session', c.getSession);

  // ---- Learners: read for instructors; management remains org_admin/platform_admin -----

  if (enrollments && learners && optOuts) {
    router.get('/learners', readLearners, c.listLearners);
    router.get('/learners/:id', readLearners, c.getLearner);
  }

  // ---- Enrollments: read for instructors; management remains org_admin/platform_admin -

  if (enrollments) {
    router.get('/enrollments', readLearners, c.listEnrollments);
    router.post('/enrollments', manageUsers, c.createEnrollment);
    router.post('/enrollments/:id/pause', manageUsers, c.pauseEnrollment);
    router.post('/enrollments/:id/resume', manageUsers, c.resumeEnrollment);
  }

  // ---- Delivery (org_admin + platform_admin) ------------------------------------------

  if (outbound) {
    router.get('/delivery', manageUsers, c.listDelivery);
    router.get('/delivery/:id', manageUsers, c.getDelivery);
  }

  // Course-scoped, consent-checked broadcasts: management roles only.
  if (broadcasts) {
    const bc = createBroadcastController({ broadcasts, auth, templates });
    router.get('/broadcasts', manageUsers, bc.list);
    router.post('/broadcasts/send', manageUsers, bc.send);
    router.post('/broadcasts/:id/cancel', manageUsers, bc.cancel);
    router.get('/broadcasts/audience', manageUsers, bc.audience);
    router.post('/broadcasts/preview', manageUsers, bc.preview);
    router.post('/broadcasts/:id/queue', manageUsers, bc.queue);
    router.get('/broadcasts/:id', manageUsers, bc.status);
  }

  // ---- Certificates (org_admin + platform_admin) --------------------------------------

  if (certificates) {
    router.get('/certificates', manageUsers, c.listCertificates);
    router.post('/certificates', manageUsers, c.issueCertificate);
    router.post('/certificates/:id/resend', manageUsers, c.resendCertificate);
  }

  // ---- Schedule preview (org_admin + platform_admin) ----------------------------------

  if (schedules) {
    router.get('/schedule-preview', manageUsers, c.schedulePreview);
  }

  // Enrollment schedules + org delivery defaults (Phase 3): platform_admin +
  // org_admin, org-scoped, audited. Mounted only when configured.
  if (schedules) {
    router.get('/enrollments/:id/schedule', manageUsers, c.getEnrollmentSchedule);
    router.put('/enrollments/:id/schedule', manageUsers, c.setEnrollmentSchedule);
    router.get('/schedule-defaults', manageUsers, c.getScheduleDefaults);
    router.put('/schedule-defaults', manageUsers, c.setScheduleDefaults);
  }

  // Dead letters + controlled replay (Phase 3): platform_admin + org_admin,
  // org-scoped, audited. Mounted only when configured.
  if (deadLetters) {
    const fc = createFailuresController({ deadLetters, auth });
    router.get('/failures', manageUsers, fc.listFailures);
    router.get('/failures/:id', manageUsers, fc.getFailure);
    router.post('/failures/:id/replay', manageUsers, fc.replayFailure);
    router.post('/failures/:id/discard', manageUsers, fc.discardFailure);
  }

  // Learner data: platform_admin + org_admin, scoped to the caller's org, audited.
  // Mounted only when all learner services plus the durable stores are configured (else 404).
  if (enrollments && learners && optOuts && certificates && inbound && outbound) {
    const lc = createLearnerController({
      auth,
      enrollments,
      learners,
      optOuts,
      certificates,
      inbound,
      outbound,
    });
    router.get(
      '/learners/:phone/export',
      requireRole('platform_admin', 'org_admin'),
      lc.exportLearner,
    );
    router.delete('/learners/:phone', requireRole('platform_admin', 'org_admin'), lc.deleteLearner);
  }

  return router;
}
