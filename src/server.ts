import dotenv from 'dotenv';
import { createApp } from './app';
import { PeopleService } from './services/people.service';
import { Chatbot } from './bot/chatbot';
import { CourseBot } from './bot/courseBot';
import { CourseTutor } from './services/courseTutor';
import { LLMService } from './services/llm.service';
import { PaymentService } from './services/payment.service';
import { ChatService } from './services/chat.service';
import { TemplateService } from './services/templates.service';
import type { FetchLike } from './services/telegram.service';
import { FlowService } from './services/flow.service';
import { HandoffService } from './services/handoff.service';
import { ProgramService } from './services/program.service';
import { DashboardService } from './services/dashboard.service';
import {
  assertProductionIngress,
  ConfigError,
  loadEnv,
  shouldRunMigrationsAtStartup,
  type Env,
} from './config/env';
import { createPool } from './db/pg';
import { migratePostgres } from './db/migratePg';
import { createLogger } from './logger';
import { AdminAuthService } from './services/adminAuth.service';
import { CertificateService } from './services/certificate.service';
import { CourseService } from './services/course.service';
import { OrganisationsService } from './services/organisations.service';
import { LearnerService } from './services/learner.service';
import { EnrollmentService } from './services/enrollment.service';
import crypto from 'node:crypto';
import { InboundEventService } from './services/inboundEvents.service';
import { JobService } from './services/jobs.service';
import { OutboundService } from './services/outbound.service';
import { SchedulerService } from './services/scheduler.service';
import { DeadLetterService } from './services/deadLetters.service';
import { OptOutService } from './services/optout.service';
import { BroadcastService } from './services/broadcast.service';

dotenv.config({ quiet: true });

function loadEnvOrExit(): Env {
  try {
    return loadEnv();
  } catch (err) {
    // Fail fast with a clear, secret-free message.
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}

const env = loadEnvOrExit();
try {
  assertProductionIngress(env);
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
const logger = createLogger();

const pool = createPool(
  {
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    ssl: env.DATABASE_SSL,
    statementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS,
  },
  logger,
);

const db = pool;
const orgs = new OrganisationsService(db);
const auth = new AdminAuthService(db);
const courses = new CourseService(db);
const enrollments = new EnrollmentService(db);
const inbound = new InboundEventService(db);
const jobs = new JobService(db);
const outbound = new OutboundService(db);
const schedules = new SchedulerService(db);
const learners = new LearnerService(db);
const optOuts = new OptOutService(db, env.OPTOUT_HASH_SECRET, env.OPTOUT_HASH_SECRET_PREVIOUS);
const broadcasts = new BroadcastService(db, optOuts, inbound, outbound, jobs, env.TWILIO_CONTENT_SID_BROADCAST);
// Dead-letter scope needs the same stores the worker uses (no sending here).
const deadLetters = new DeadLetterService(db, outbound, jobs, optOuts, enrollments, courses);
const people = new PeopleService(db);
const flows = new FlowService(db);
const handoffs = new HandoffService(db, inbound, outbound, jobs);
const programs = new ProgramService(db, inbound, outbound, jobs);
const dashboard = new DashboardService(db);

// Optional channels, all configured by environment variables and off when they are not set.
const fetchFn: FetchLike = (url, init) => fetch(url, init);
const stripeConfig =
  env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.PUBLIC_BASE_URL
    ? { secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET, publicBaseUrl: env.PUBLIC_BASE_URL }
    : undefined;
const payments = new PaymentService(db, stripeConfig, fetchFn);
const templates = new TemplateService({ accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN }, fetchFn);
const portalSecret = env.PORTAL_SECRET ?? env.CERTIFICATE_SECRET;
const portalTutor = new CourseTutor({
  llm: new LLMService({
    config: {
      model: env.LLM_MODEL,
      baseUrl: env.LLM_BASE_URL,
      timeoutMs: env.LLM_TIMEOUT_MS,
      maxTokens: env.LLM_MAX_TOKENS,
      temperature: env.LLM_TEMPERATURE,
    },
    logger,
  }),
  courses,
  questionsPerHour: env.LLM_QUESTIONS_PER_HOUR,
  logger,
});

// NOTE: the API process never sends WhatsApp messages and never runs the bot:
// the webhook only accepts inbound events durably (see whatsapp.controller) and
// the worker (src/worker.ts) owns the CourseBot + Twilio sender + scheduler.
const certificates = new CertificateService(
  db,
  learners,
  env.CERTIFICATE_SECRET ??
    crypto.createHash('sha256').update(`${env.TWILIO_AUTH_TOKEN}:certificates`).digest('hex'),
);

/** Tell a learner their payment arrived (free text, so only inside the 24-hour window). */
async function notifyPaymentGranted(grant: { orgId: number; userId: string; courseId: number }): Promise<void> {
  const lastSeen = await inbound.lastSeenAt(grant.userId);
  if (!lastSeen || Date.now() - new Date(lastSeen).getTime() > 24 * 60 * 60 * 1000) return;
  const course = await courses.getCourse(grant.orgId, grant.courseId);
  const { message } = await outbound.create({
    idempotencyKey: `payment-granted:${grant.userId}:${grant.courseId}`,
    orgId: grant.orgId,
    userId: grant.userId,
    kind: 'system',
    messages: [{ text: `✅ Payment received${course ? ` for *${course.title}*` : ''}. Send *START COURSE* to begin.` }],
  });
  await jobs.enqueue({
    kind: 'outbound_send',
    dedupeKey: `outbound:${message.id}`,
    refType: 'outbound_messages',
    refId: message.id,
    payload: { messageId: message.id },
  });
}

async function buildApp() {
  if (shouldRunMigrationsAtStartup(env)) {
    // Migrations run under an advisory lock; a failure aborts startup before listening.
    await migratePostgres(pool, undefined, logger);
    await optOuts.backfillHashes();
    await optOuts.migrateToHmac();
    await optOuts.migrateToCurrentSecret();
  } else {
    logger.info('db.migration_job.required_before_start');
  }
  // Admin API is on when the bootstrap key is set or any users exist; otherwise 404 (off).
  const adminOn = env.ADMIN_API_KEY ? true : await auth.hasUsers();
  return createApp({
    env,
    db: pool,
    inbound,
    jobs,
    statusCallback: {
      reconcile: { db, outbound, enrollments, certificates },
      logger,
    },
    logger,
    mediaDir: env.MEDIA_DIR,
    courses,
    enrollments,
    learners,
    optOuts,
    outbound,
    orgs,
    certificates,
    ...(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET && { telegram: { secret: env.TELEGRAM_WEBHOOK_SECRET } }),
    ...(stripeConfig && { stripe: { payments, webhookSecret: stripeConfig.webhookSecret, onGranted: notifyPaymentGranted } }),
    ...(portalSecret && env.PUBLIC_BASE_URL && {
      portal: {
        // The page only renders what the bot answers, so it is the same bot the worker runs.
        bot: new CourseBot({
          courses,
          enrollments,
          optOuts,
          orgs,
          fallback: new Chatbot(),
          flows,
          handoffs,
          payments,
          tutor: portalTutor,
          learnerName: (u) => learners.getName(u),
        }),
        courses,
        enrollments,
        secret: portalSecret,
      },
    }),
    ...(adminOn && {
      admin: {
        db,
        courses,
        orgs,
        auth,
        enrollments,
        learners,
        optOuts,
        certificates,
        inbound,
        outbound,
        broadcasts,
        people,
        dashboard,
        payments,
        templates,
        chats: new ChatService(db, inbound, outbound, jobs),
        flows,
        handoffs,
        programs,
        schedules,
        deadLetters,
        mediaDir: env.MEDIA_DIR,
        publicBaseUrl: env.PUBLIC_BASE_URL,
        ...(env.ADMIN_API_KEY ? { bootstrapKey: env.ADMIN_API_KEY } : {}),
      },
    }),
  });
}

async function main(): Promise<void> {
  const app = await buildApp();

  if (!env.PUBLIC_BASE_URL) {
    logger.warn('certificates.no_public_url', {
      note: 'Set PUBLIC_BASE_URL so certificate links/PDFs can be sent to learners.',
    });
  }

  if (!env.ADMIN_API_KEY) {
    logger.warn('admin.disabled', { note: 'Set ADMIN_API_KEY to enable the /admin course API.' });
  }

  if (!env.TWILIO_WEBHOOK_VALIDATE) {
    logger.warn('twilio.signature.validation_disabled', {
      note: 'Incoming webhooks are NOT verified. Use only for local development.',
    });
  }

  const server = app.listen(env.PORT, () => {
    logger.info('server.started', {
      port: env.PORT,
      signatureValidation: env.TWILIO_WEBHOOK_VALIDATE,
    });
  });

  const shutdown = (signal: string): void => {
    logger.info('server.stopping', { signal });
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void main().catch((err: unknown) => {
  // Migration failure (or any boot error) aborts startup. Secret-free: never log env values.
  console.error(err instanceof Error ? err.message : err);
  void pool.end().finally(() => process.exit(1));
});
