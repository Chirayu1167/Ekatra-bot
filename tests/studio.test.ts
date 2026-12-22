import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { Chatbot } from '../src/bot/chatbot';
import { CourseBot } from '../src/bot/courseBot';
import { query } from '../src/db/pg';
import { silentLogger } from '../src/logger';
import { BroadcastService } from '../src/services/broadcast.service';
import { AdminAuthService } from '../src/services/adminAuth.service';
import { CourseService } from '../src/services/course.service';
import { DashboardService } from '../src/services/dashboard.service';
import { EnrollmentService } from '../src/services/enrollment.service';
import { advanceFlow, startFlow, validateFlow, type FlowStep } from '../src/services/flowEngine';
import { FlowService } from '../src/services/flow.service';
import { HandoffService } from '../src/services/handoff.service';
import { InboundEventService } from '../src/services/inboundEvents.service';
import { JobService } from '../src/services/jobs.service';
import { LearnerService } from '../src/services/learner.service';
import { OptOutService } from '../src/services/optout.service';
import { OrganisationsService } from '../src/services/organisations.service';
import { OutboundService } from '../src/services/outbound.service';
import { PeopleService } from '../src/services/people.service';
import { ProgramService } from '../src/services/program.service';
import { pgFileContext, resetDb } from './pg.helpers';

const pgx = pgFileContext('studio');
const KEY = 'studio-bootstrap-key-0123456789abc';
const ASHA = 'whatsapp:+919876543210';

const SURVEY: FlowStep[] = [
  { type: 'message', text: 'Hi {first_name}! Quick survey.' },
  { type: 'ask', text: 'Which city are you in?', saveAs: 'city' },
  { type: 'ask', text: 'Your age?', saveAs: 'age', validate: 'number' },
  { type: 'choice', text: 'How did you hear about us?', saveAs: 'source', options: ['Friend', 'Social media', 'Other'] },
  { type: 'message', text: 'Thanks!' },
];

describe('flow engine (pure)', () => {
  it('runs messages, waits on asks, validates numbers and choices, then ends', () => {
    let r = startFlow(SURVEY, 'Asha Rao');
    expect(r.messages).toEqual(['Hi Asha! Quick survey.', 'Which city are you in?']);
    expect(r.done).toBe(false);
    r = advanceFlow(SURVEY, r.state, 'Indore', 'Asha');
    expect(r.messages).toEqual(['Your age?']);
    const bad = advanceFlow(SURVEY, r.state, 'twenty', 'Asha');
    expect(bad.messages[0]).toMatch(/number/);
    expect(bad.state).toEqual(r.state);
    r = advanceFlow(SURVEY, r.state, '25', 'Asha');
    expect(r.messages[0]).toContain('1. Friend');
    expect(advanceFlow(SURVEY, r.state, '9', 'Asha').messages[0]).toMatch(/1 to 3/);
    const end = advanceFlow(SURVEY, r.state, 'social media', 'Asha');
    expect(end.done).toBe(true);
    expect(end.messages).toEqual(['Thanks!']);
    expect(end.state.answers).toEqual({ city: 'Indore', age: '25', source: 'Social media' });
  });
  it('handoff ends the flow and asks for a person', () => {
    const r = startFlow([{ type: 'handoff', text: 'Connecting you.' }]);
    expect(r).toMatchObject({ done: true, handoff: true, messages: ['Connecting you.'] });
  });
  it('validates definitions in plain English', () => {
    expect(validateFlow('F', ['next'], [{ type: 'message', text: 'x' }]).join(' ')).toMatch(/already used/);
    expect(validateFlow('F', ['go'], [])[0]).toMatch(/at least one step/);
    expect(validateFlow('F', ['go'], [{ type: 'handoff' }, { type: 'message', text: 'x' }]).join(' ')).toMatch(/last step/);
    expect(validateFlow('F', ['go'], [{ type: 'ask', text: 'q', saveAs: 'Bad Key' }]).join(' ')).toMatch(/answer name/);
    expect(validateFlow('F', ['go'], SURVEY)).toEqual([]);
  });
});

async function setup() {
  await resetDb(pgx.pool);
  const db = pgx.pool;
  const orgs = new OrganisationsService(db);
  const orgId = await orgs.getDefaultId();
  const courses = new CourseService(db);
  const enrollments = new EnrollmentService(db);
  const optOuts = new OptOutService(db);
  const inbound = new InboundEventService(db);
  const outbound = new OutboundService(db);
  const jobs = new JobService(db);
  const learners = new LearnerService(db);
  const flows = new FlowService(db);
  const handoffs = new HandoffService(db, inbound, outbound, jobs);
  const programs = new ProgramService(db, inbound, outbound, jobs);
  const bot = new CourseBot({
    courses, enrollments, optOuts, orgs, fallback: new Chatbot(), flows, handoffs,
    learnerName: (u) => learners.getName(u),
  });
  const app = createApp({
    env: { TWILIO_AUTH_TOKEN: 't', TWILIO_WEBHOOK_VALIDATE: false, PUBLIC_BASE_URL: 'https://example.test' },
    db, inbound, jobs,
    statusCallback: { reconcile: { db, outbound, enrollments }, logger: silentLogger },
    admin: {
      db, courses, orgs, auth: new AdminAuthService(db), enrollments, learners, optOuts, inbound, outbound,
      people: new PeopleService(db), dashboard: new DashboardService(db), flows, handoffs, programs, bootstrapKey: KEY,
    },
  });
  const auth = { Authorization: `Bearer ${KEY}` };
  const say = (text: string, user = ASHA) => bot.handleMessage({ userId: user, text, messageId: `m-${Math.random()}` });
  return { db, orgId, courses, enrollments, optOuts, flows, handoffs, programs, inbound, learners, app, auth, say, bot };
}

describe('flows through the bot', () => {
  it('a keyword starts a published flow, answers are saved, and responses export', async () => {
    const { flows, orgId, say, learners, db } = await setup();
    await learners.upsert(ASHA, 'Asha Rao');
    const flow = await flows.create(orgId, { name: 'Survey', keywords: ['Survey!'], steps: SURVEY }, null);
    expect((await say('survey')).text).not.toContain('Quick survey'); // draft: not live
    await flows.setPublished(orgId, flow.id, true);
    const first = await say('SURVEY');
    expect(first.text).toBe('Hi Asha! Quick survey.');
    expect(first.followUps?.[0]?.text).toBe('Which city are you in?');
    expect((await say('Indore')).text).toBe('Your age?');
    expect((await say('abc')).text).toMatch(/number/);
    await say('30');
    const last = await say('1');
    expect(last.text).toBe('Thanks!');
    const responses = await flows.responses(orgId, flow.id);
    expect(responses.rows[0]!.answers).toEqual({ city: 'Indore', age: '30', source: 'Friend' });
    expect(responses.rows[0]!.phone).not.toContain('9876543210');
    expect(await flows.responsesCsv(orgId, flow.id)).toContain('city,age,source');
    expect(Number((await query<{ n: string }>(db, "SELECT COUNT(*) AS n FROM flow_sessions WHERE status = 'active'")).rows[0]!.n)).toBe(0);
  });

  it('EXIT leaves a flow; STOP still opts out first; keywords are unique per organisation', async () => {
    const { flows, orgId, say, optOuts } = await setup();
    const a = await flows.create(orgId, { name: 'A', keywords: ['go'], steps: SURVEY }, null);
    await flows.setPublished(orgId, a.id, true);
    await expect(flows.create(orgId, { name: 'B', keywords: ['GO'], steps: SURVEY }, null)).rejects.toThrow(/already used/);
    await say('go');
    expect((await say('exit')).text).toMatch(/stopped/);
    await say('go');
    await say('stop');
    expect(await optOuts.isOptedOut(ASHA)).toBe(true);
  });
});

describe('talk to a person', () => {
  it('opens a request, silences the bot, lets staff reply within 24h, and BOT hands back', async () => {
    const { say, handoffs, orgId, inbound, db } = await setup();
    await inbound.accept({ messageSid: 'SM-h1', fromUser: ASHA, toUser: 'whatsapp:+14155238886', body: 'human' });
    const ack = await say('HUMAN');
    expect(ack.text).toMatch(/person from our team/);
    const quiet = await say('hello?');
    expect(quiet.noSend).toBe(true);

    const [req] = await handoffs.list(orgId, 'open');
    expect(req).toMatchObject({ status: 'open', windowOpen: true });
    expect(req!.phone).not.toContain('9876543210');
    const convo = await handoffs.conversation(orgId, req!.id);
    expect(convo.messages[0]).toMatchObject({ direction: 'in', text: 'human' });

    await handoffs.reply(orgId, req!.id, 'Hi, how can I help?', null);
    const sent = await query<{ messages: Array<{ text: string }> }>(db, "SELECT messages FROM outbound_messages WHERE kind = 'system'");
    expect(sent.rows[0]!.messages[0]!.text).toBe('Hi, how can I help?');
    await expect(handoffs.reply(orgId, req!.id, '  ', null)).rejects.toThrow(/Write a message/);

    expect((await say('bot')).text).toMatch(/back with the course assistant/);
    expect((await say('courses')).noSend).not.toBe(true);
    await expect(handoffs.reply(orgId, req!.id, 'x', null)).rejects.toThrow(/resolved/);
  });

  it('refuses a free-text reply when the 24-hour window has closed', async () => {
    const { handoffs, orgId, db } = await setup();
    const { id } = await handoffs.open(orgId, ASHA, 'test');
    await expect(handoffs.reply(orgId, id, 'hello', null)).rejects.toThrow(/24-hour/);
    await query(db, `INSERT INTO inbound_events (message_sid, from_user, body, created_at) VALUES ('SM-old', $1, 'hi', now() - interval '30 hours')`, [ASHA]);
    await expect(handoffs.reply(orgId, id, 'hello', null)).rejects.toThrow(/24-hour/);
  });
});

describe('ongoing programs, test runs and archive', () => {
  async function course(h: Awaited<ReturnType<typeof setup>>, lessons: number, ongoing: boolean) {
    const c = await h.courses.createCourse(h.orgId, {
      title: 'Prog', description: 'd',
      lessons: Array.from({ length: lessons }, (_, i) => ({ title: `L${i + 1}`, items: [{ kind: 'text' as const, text: `t${i + 1}` }] })),
    });
    await h.courses.publish(h.orgId, c.id);
    if (ongoing) await h.courses.setOngoing(h.orgId, c.id, true);
    return c;
  }

  it('an ongoing program waits at the end, is not completed, and is notified when lessons are added', async () => {
    const h = await setup();
    const c = await course(h, 2, true);
    await h.db.query(`INSERT INTO learners (user_id, name) VALUES ($1, 'Asha') ON CONFLICT DO NOTHING`, [ASHA]);
    await (await h.say('START 1')).onDelivered?.();
    for (let i = 0; i < 2; i++) {
      const r = await h.say('next');
      await r.onDelivered?.();
    }
    const e = (await query<{ status: string; caught_up_at: string | null; pos: number }>(h.db, 'SELECT status, caught_up_at, last_delivered_position AS pos FROM enrollments'))
      .rows[0]!;
    expect(e).toMatchObject({ status: 'active', pos: 2 });
    expect(e.caught_up_at).not.toBeNull();
    expect((await h.say('next')).text).toMatch(/caught up/);

    // new lessons arrive
    await h.courses.addLesson(h.orgId, c.id, { title: 'L3', items: [{ kind: 'text', text: 't3' }] });
    await h.inbound.accept({ messageSid: 'SM-p1', fromUser: ASHA, toUser: 'whatsapp:+14155238886', body: 'next' });
    expect(await h.programs.notifyNewLessons(h.orgId, c.id)).toEqual({ notified: 1, outsideWindow: 0, optedOut: 0 });
    expect(await h.programs.notifyNewLessons(h.orgId, c.id)).toEqual({ notified: 0, outsideWindow: 0, optedOut: 0 });
    const r = await h.say('next');
    expect(r.text).toContain('t3');
    await r.onDelivered?.();
    // switching ongoing off finishes the program on the next NEXT
    await h.courses.setOngoing(h.orgId, c.id, false);
    await h.say('next');
    expect((await query<{ status: string }>(h.db, 'SELECT status FROM enrollments')).rows[0]!.status).toBe('completed');
  });

  it('a test run can be started on a draft, is excluded from statistics, and restarts when repeated', async () => {
    const h = await setup();
    const draft = await h.courses.createCourse(h.orgId, { title: 'Draft', description: 'd', lessons: [{ title: 'L1', items: [{ kind: 'text', text: 'hello' }] }] });
    const run = await h.programs.startTestRun(h.orgId, draft.id, ASHA, null);
    const again = await h.programs.startTestRun(h.orgId, draft.id, ASHA, null);
    expect(again.enrollmentId).not.toBe(run.enrollmentId);
    const start = await h.say('start course');
    expect(start.text).not.toMatch(/not available|couldn't/i);
    const summary = await new DashboardService(h.db).summary(h.orgId);
    expect(summary.enrollments.total).toBe(0);
    expect(summary.enrollments.learners).toBe(0);
    await expect(h.programs.startTestRun(h.orgId, 999999, ASHA, null)).rejects.toThrow(/not found/i);
  });

  it('archived learners disappear from the list and from broadcasts, and come back on unarchive', async () => {
    const h = await setup();
    const c = await course(h, 1, false);
    const created = await request(h.app).post('/admin/enrollments').set(h.auth)
      .send({ phone: '+919876543210', courseId: c.id, consent: true });
    expect(created.status).toBe(201);
    const eid = (await query<{ id: number }>(h.db, 'SELECT id FROM enrollments')).rows[0]!.id;
    const list = async (q = '') => (await request(h.app).get(`/admin/learners${q}`).set(h.auth)).body.learners as unknown[];
    expect(await list()).toHaveLength(1);
    const bc = new BroadcastService(h.db, h.optOuts, h.inbound, new OutboundService(h.db), new JobService(h.db));
    const toAll = () => bc.preview({ orgId: h.orgId, actorId: null as unknown as number, audience: 'all_learners', message: 'hello', phoneNumbers: [] });
    await expect(toAll()).resolves.toMatchObject({ id: expect.any(Number) });
    expect((await request(h.app).post(`/admin/learners/${eid}/archive`).set(h.auth)).status).toBe(200);
    await expect(toAll()).rejects.toThrow(); // nobody left to send to
    expect(await list()).toHaveLength(0);
    expect(await list('?archived=true')).toHaveLength(1);
    expect((await request(h.app).post(`/admin/learners/${eid}/unarchive`).set(h.auth)).status).toBe(200);
    expect(await list()).toHaveLength(1);
  });
});

describe('admin API: flows and inbox', () => {
  it('creates, validates, publishes and deletes a flow, and serves the inbox', async () => {
    const { app, auth, db } = await setup();
    const bad = await request(app).post('/admin/flows').set(auth).send({ name: 'X', keywords: ['next'], steps: [{ type: 'message', text: 'hi' }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/already used/);
    const ok = await request(app).post('/admin/flows').set(auth).send({ name: 'Welcome', keywords: ['welcome'], steps: SURVEY });
    expect(ok.status).toBe(201);
    const id = ok.body.flow.id as number;
    expect((await request(app).post('/admin/flows').set(auth).send({ name: 'welcome', keywords: ['w2'], steps: SURVEY })).status).toBe(409);
    const noKeyword = await request(app).post('/admin/flows').set(auth).send({ name: 'NoKw', keywords: [], steps: SURVEY });
    expect((await request(app).post(`/admin/flows/${noKeyword.body.flow.id}/publish`).set(auth)).status).toBe(400);
    expect((await request(app).post(`/admin/flows/${id}/publish`).set(auth)).body.flow.status).toBe('published');
    expect((await request(app).get('/admin/flows').set(auth)).body.flows).toHaveLength(2);
    expect((await request(app).get(`/admin/flows/${id}/responses.csv`).set(auth)).headers['content-type']).toContain('text/csv');
    expect((await request(app).put(`/admin/flows/${id}`).set(auth).send({ name: 'Welcome 2', keywords: ['welcome'], steps: SURVEY })).body.flow.name).toBe('Welcome 2');
    expect((await request(app).delete(`/admin/flows/${id}`).set(auth)).status).toBe(204);

    await query(db, `INSERT INTO handoffs (org_id, user_id, reason) VALUES ((SELECT id FROM organisations LIMIT 1), $1, 'x')`, [ASHA]);
    const inbox = await request(app).get('/admin/inbox').set(auth);
    expect(inbox.body.requests).toHaveLength(1);
    const hid = inbox.body.requests[0].id as number;
    expect((await request(app).post(`/admin/inbox/${hid}/reply`).set(auth).send({ text: 'hi' })).status).toBe(409);
    expect((await request(app).post(`/admin/inbox/${hid}/resolve`).set(auth)).status).toBe(200);
    expect((await request(app).post(`/admin/inbox/${hid}/resolve`).set(auth)).status).toBe(409);
    expect((await request(app).post('/admin/courses/999/ongoing').set(auth).send({ ongoing: true })).status).toBe(404);
  });
});
