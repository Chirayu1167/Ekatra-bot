import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { query } from '../src/db/pg';
import { silentLogger } from '../src/logger';
import { AdminAuthService } from '../src/services/adminAuth.service';
import { CertificateService } from '../src/services/certificate.service';
import { CourseService } from '../src/services/course.service';
import { DashboardService } from '../src/services/dashboard.service';
import { DeadLetterService } from '../src/services/deadLetters.service';
import { EnrollmentService } from '../src/services/enrollment.service';
import { InboundEventService } from '../src/services/inboundEvents.service';
import { JobService } from '../src/services/jobs.service';
import { LearnerService } from '../src/services/learner.service';
import { OptOutService } from '../src/services/optout.service';
import { OrganisationsService } from '../src/services/organisations.service';
import { OutboundService } from '../src/services/outbound.service';
import { normalizeImportPhone, parseLearnerCsv, PeopleService } from '../src/services/people.service';
import { parseCourseCsv, COURSE_CSV_TEMPLATE } from '../src/services/courseImport';
import { parseCsv, toCsv } from '../src/services/csv';
import { SchedulerService } from '../src/services/scheduler.service';
import { pgFileContext, resetDb } from './pg.helpers';

const pgx = pgFileContext('microlearn-parity');
const KEY = 'test-bootstrap-key-0123456789abcdef';

async function setup() {
  await resetDb(pgx.pool);
  const db = pgx.pool;
  const learners = new LearnerService(db);
  const courses = new CourseService(db);
  const enrollments = new EnrollmentService(db);
  const optOuts = new OptOutService(db);
  const outbound = new OutboundService(db);
  const certificates = new CertificateService(db, learners, 'test-secret-test-secret');
  const inbound = new InboundEventService(db);
  const jobs = new JobService(db);
  const app = createApp({
    env: { TWILIO_AUTH_TOKEN: 't', TWILIO_WEBHOOK_VALIDATE: false, PUBLIC_BASE_URL: 'https://example.test' },
    db,
    inbound,
    jobs,
    statusCallback: { reconcile: { db, outbound, enrollments, certificates }, logger: silentLogger },
    logger: silentLogger,
    certificates,
    admin: {
      db, courses, orgs: new OrganisationsService(db), auth: new AdminAuthService(db), enrollments, learners,
      optOuts, certificates, schedules: new SchedulerService(db),
      deadLetters: new DeadLetterService(db, outbound, jobs, optOuts, enrollments, courses),
      inbound, outbound, people: new PeopleService(db), dashboard: new DashboardService(db),
      bootstrapKey: KEY,
    },
  });
  const org = await request(app).post('/admin/orgs').set('Authorization', `Bearer ${KEY}`).send({ slug: 'a', name: 'A' });
  expect(org.status).toBe(201);
  const orgRow = await query<{ id: number }>(db, "SELECT id FROM organisations WHERE slug = 'a'");
  const u = await request(app).post('/admin/users').set('Authorization', `Bearer ${KEY}`).send({ org: 'a', name: 'Boss', role: 'org_admin' });
  const key = u.body.apiKey as string;
  const as = (m: 'get' | 'post' | 'patch' | 'delete', path: string) =>
    request(app)[m](path).set('Authorization', `Bearer ${key}`);
  return { app, db, orgId: orgRow.rows[0]!.id, as, learners, certificates };
}

describe('csv helpers', () => {
  it('parses quotes, commas, newlines, BOM, CRLF', () => {
    expect(parseCsv('\ufeffa,"b,1","c ""q""\nx"\r\n1,2,3')).toEqual([['a', 'b,1', 'c "q"\nx'], ['1', '2', '3']]);
  });
  it('neutralises formulas on export', () => {
    expect(toCsv([['=1+1', 'ok']])).toBe("'=1+1,ok\r\n");
  });
});

describe('phone normalisation', () => {
  it('handles default country code and rejects junk', () => {
    expect(normalizeImportPhone('98765 43210', '91')).toEqual({ ok: true, phone: 'whatsapp:+919876543210' });
    expect(normalizeImportPhone('+1 (415) 555-0100')).toEqual({ ok: true, phone: 'whatsapp:+14155550100' });
    expect(normalizeImportPhone('9876543210').ok).toBe(false);
    expect(normalizeImportPhone('abc').ok).toBe(false);
  });
  it('dedupes learner rows and reports rejects without leaking numbers', () => {
    const r = parseLearnerCsv('name,phone\nA,+919876543210\nB,+919876543210\nC,12', '91');
    expect(r.rows).toHaveLength(1);
    expect(r.rejected.map((x) => x.line)).toEqual([3, 4]);
    expect(JSON.stringify(r.rejected)).not.toContain('9876543210');
  });
});

describe('course CSV import', () => {
  it('the shipped template is valid', () => {
    const r = parseCourseCsv(COURSE_CSV_TEMPLATE);
    expect(r.fatal).toBeNull();
    expect(r.errors).toEqual([]);
    expect(r.lessons).toHaveLength(3);
    expect(r.lessons[0]!.title).toBe('Why short messages work');
    expect(r.lessons.map((l) => l.day)).toEqual([1, 1, 2]);
  });
  it('rejects the whole file on any bad row', () => {
    const r = parseCourseCsv('lesson_title,lesson_text,quiz_question,option_a,option_b,correct\nOK,hi,,,,\nBad,hi,Q?,x,y,z');
    expect(r.lessons).toEqual([]);
    expect(r.errors[0]!.line).toBe(3);
  });
});

describe('admin API: course tools', () => {
  it('imports, duplicates, archives and unarchives', async () => {
    const { as } = await setup();
    const dry = await as('post', '/admin/courses/import').send({ csv: COURSE_CSV_TEMPLATE, title: 'T', dryRun: true });
    expect(dry.body).toEqual({ valid: true, lessons: 3 });
    const bad = await as('post', '/admin/courses/import').send({ csv: 'lesson_title,lesson_text\n,some text', title: 'T' });
    expect(bad.status).toBe(422);
    const imp = await as('post', '/admin/courses/import').send({ csv: COURSE_CSV_TEMPLATE, title: 'Imported' });
    expect(imp.status).toBe(201);
    expect(imp.body.course.status).toBe('draft');
    const id = imp.body.course.id as number;

    const dup = await as('post', `/admin/courses/${id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.course.title).toBe('Copy of Imported');
    expect(dup.body.course.status).toBe('draft');
    expect(dup.body.course.lessons).toHaveLength(3);
    const quiz = dup.body.course.lessons[0].items.find((i: { kind: string }) => i.kind === 'quiz');
    expect(quiz.options.filter((o: { correct?: boolean }) => o.correct)).toHaveLength(1);

    await as('post', `/admin/courses/${id}/publish`);
    const arch = await as('post', `/admin/courses/${id}/archive`);
    expect(arch.body.course.status).toBe('archived');
    expect((await as('post', `/admin/courses/${id}/unarchive`)).body.course.status).toBe('draft');
    expect((await as('post', '/admin/courses/999999/duplicate')).status).toBe(404);
    const tpl = await as('get', '/admin/templates/learners.csv');
    expect(tpl.headers['content-type']).toContain('text/csv');
  });
});

describe('admin API: cohorts', () => {
  it('imports learners into cohorts, enrolls them and respects opt-outs/active courses', async () => {
    const { as, db, orgId } = await setup();
    const noConsent = await as('post', '/admin/learners/import').send({ csv: 'name,phone\nA,+919876543210' });
    expect(noConsent.status).toBe(400);

    const csv = 'name,phone,cohort\nAsha,+919876543210,Batch 1\nRavi,9123456789,Batch 1\nMeena,+919000000001,Batch 2\nBad,12,Batch 2';
    const imp = await as('post', '/admin/learners/import').send({ csv, defaultCountryCode: '91', consent: true });
    expect(imp.status).toBe(201);
    expect(imp.body.result).toMatchObject({ total: 4, imported: 3, cohortsCreated: 2 });
    expect(imp.body.result.rejected).toHaveLength(1);

    const list = await as('get', '/admin/cohorts');
    expect(list.body.cohorts.map((c: { name: string; memberCount: number }) => [c.name, c.memberCount])).toEqual([['Batch 1', 2], ['Batch 2', 1]]);
    const b1 = list.body.cohorts[0].id as number;
    const detail = await as('get', `/admin/cohorts/${b1}`);
    expect(JSON.stringify(detail.body)).not.toContain('919876543210');
    expect(detail.body.cohort.members[0].phone).toMatch(/\*|•|x/i);

    const dup = await as('post', '/admin/cohorts').send({ name: 'batch 1' });
    expect(dup.status).toBe(409);

    // course + opt-out + active course
    const course = await as('post', '/admin/courses').send({ title: 'C', description: 'd', lessons: [{ title: 'L', items: [{ kind: 'text', text: 'x' }] }] });
    const cid = course.body.course.id as number;
    expect((await as('post', `/admin/cohorts/${b1}/enroll`).send({ courseId: cid, consent: true })).status).toBe(409);
    await as('post', `/admin/courses/${cid}/publish`);
    await query(db, "INSERT INTO opt_outs (user_id) VALUES ('whatsapp:+919123456789') ON CONFLICT DO NOTHING").catch(() => undefined);
    const other = await as('post', '/admin/courses').send({ title: 'O', description: 'd', lessons: [{ title: 'L', items: [{ kind: 'text', text: 'x' }] }] });
    await as('post', `/admin/courses/${other.body.course.id}/publish`);
    await query(db, "INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position) VALUES ($1,'whatsapp:+919876543210',$2,'active',0)", [orgId, other.body.course.id]);

    const enr = await as('post', `/admin/cohorts/${b1}/enroll`).send({ courseId: cid, consent: true });
    expect(enr.status).toBe(200);
    expect(enr.body.result.total).toBe(2);
    expect(enr.body.result.skippedActiveCourse).toBe(1);
    expect(enr.body.result.enrolled + enr.body.result.skippedOptedOut).toBe(1);
    const again = await as('post', `/admin/cohorts/${b1}/enroll`).send({ courseId: cid, consent: true });
    expect(again.body.result.alreadyEnrolled + again.body.result.skippedOptedOut).toBeGreaterThanOrEqual(1);

    const m = detail.body.cohort.members[0].id as number;
    expect((await as('delete', `/admin/cohorts/${b1}/members/${m}`)).status).toBe(204);
    const exp = await as('get', `/admin/cohorts/${b1}/export.csv`);
    expect(exp.text).toContain('name,phone');
    expect((await as('delete', `/admin/cohorts/${b1}`)).status).toBe(204);
    expect((await as('get', `/admin/cohorts/${b1}`)).status).toBe(404);
  });

  it('is scoped per organisation', async () => {
    const { as, app } = await setup();
    const c = await as('post', '/admin/cohorts').send({ name: 'Mine' });
    await request(app).post('/admin/orgs').set('Authorization', `Bearer ${KEY}`).send({ slug: 'b', name: 'B' });
    const u = await request(app).post('/admin/users').set('Authorization', `Bearer ${KEY}`).send({ org: 'b', name: 'Other', role: 'org_admin' });
    const r = await request(app).get(`/admin/cohorts/${c.body.cohort.id}`).set('Authorization', `Bearer ${u.body.apiKey}`);
    expect(r.status).toBe(404);
  });
});

describe('dashboard summary and certificate verification', () => {
  it('summarises live data with null rates when empty', async () => {
    const { as } = await setup();
    const s = await as('get', '/admin/summary');
    expect(s.status).toBe(200);
    expect(s.body.summary.enrollments.completionRate).toBeNull();
    expect(s.body.summary.daily).toHaveLength(14);
  });

  it('verifies a real certificate publicly without exposing the phone', async () => {
    const { as, app, db, orgId, certificates, learners } = await setup();
    const course = await as('post', '/admin/courses').send({ title: 'Verified Course', description: 'd', lessons: [{ title: 'L', items: [{ kind: 'text', text: 'x' }] }] });
    const cid = course.body.course.id as number;
    await as('post', `/admin/courses/${cid}/publish`);
    const userId = 'whatsapp:+919876543210';
    await learners.upsert(userId, 'Asha Rao').catch(() => undefined);
    const e = await query<{ id: number }>(db, "INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position, completed_at) VALUES ($1,$2,$3,'completed',1, now()) RETURNING id", [orgId, userId, cid]);
    const cert = await certificates.issue(orgId, e.rows[0]!.id);
    expect(cert).toBeTruthy();
    const page = await request(app).get(`/verify/${cert!.code}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Verified Course');
    expect(page.text).not.toContain('919876543210');
    const json = await request(app).get(`/verify/${cert!.code}?format=json`);
    expect(json.body.valid).toBe(true);
    expect((await request(app).get('/verify/not-a-code')).status).toBe(404);
    const s = await as('get', '/admin/summary');
    expect(s.body.summary.certificatesIssued).toBe(1);
    expect(s.body.summary.enrollments.completionRate).toBe(100);
  });
});
