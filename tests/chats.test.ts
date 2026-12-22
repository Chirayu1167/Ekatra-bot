import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { query } from '../src/db/pg';
import { silentLogger } from '../src/logger';
import { AdminAuthService } from '../src/services/adminAuth.service';
import { ChatService } from '../src/services/chat.service';
import { CourseService } from '../src/services/course.service';
import { EnrollmentService } from '../src/services/enrollment.service';
import { HandoffService } from '../src/services/handoff.service';
import { InboundEventService } from '../src/services/inboundEvents.service';
import { JobService } from '../src/services/jobs.service';
import { OptOutService } from '../src/services/optout.service';
import { OrganisationsService } from '../src/services/organisations.service';
import { OutboundService } from '../src/services/outbound.service';
import { pgFileContext, resetDb } from './pg.helpers';

const pgx = pgFileContext('chats');
const KEY = 'chats-bootstrap-key-0123456789abcd';
const ASHA = 'whatsapp:+919876543210';
const RAVI = 'whatsapp:+919123456789';
const TARA = 'telegram:555001';

async function setup() {
  await resetDb(pgx.pool);
  const db = pgx.pool;
  const orgs = new OrganisationsService(db);
  const orgId = await orgs.getDefaultId();
  const inbound = new InboundEventService(db);
  const outbound = new OutboundService(db);
  const jobs = new JobService(db);
  const enrollments = new EnrollmentService(db);
  const optOuts = new OptOutService(db);
  const courses = new CourseService(db);
  const handoffs = new HandoffService(db, inbound, outbound, jobs);
  const app = createApp({
    env: { TWILIO_AUTH_TOKEN: 't', TWILIO_WEBHOOK_VALIDATE: false, PUBLIC_BASE_URL: 'https://example.test' },
    db, inbound, jobs,
    statusCallback: { reconcile: { db, outbound, enrollments }, logger: silentLogger },
    admin: { db, courses, orgs, auth: new AdminAuthService(db), enrollments, optOuts, inbound, outbound, chats: new ChatService(db, inbound, outbound, jobs), bootstrapKey: KEY },
  });
  const course = await courses.createCourse(orgId, { title: 'C', description: 'd', lessons: [{ title: 'L', items: [{ kind: 'text', text: 'x' }] }] });
  await courses.publish(orgId, course.id);
  const learner = async (user: string, name: string) => {
    await query(db, `INSERT INTO learners (user_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user, name]);
    await query(db, `INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position) VALUES ($1, $2, $3, 'active', 0)`, [orgId, user, course.id]);
  };
  const auth = { Authorization: `Bearer ${KEY}` };
  const say = (sid: string, user: string, body: string) => inbound.accept({ messageSid: sid, fromUser: user, toUser: 'whatsapp:+14155238886', body });
  return { db, app, orgId, auth, learner, say, handoffs, optOuts, orgs, outbound };
}

describe('chat history API', () => {
  it('lists learners with their latest message, searches, filters by platform and attention', async () => {
    const h = await setup();
    await h.learner(ASHA, 'Asha Rao'); await h.learner(RAVI, 'Ravi Kumar'); await h.learner(TARA, 'Tara');
    await h.learner('whatsapp:+910000000009', 'Silent Sam'); // never wrote: not listed
    await h.say('SM-1', ASHA, 'first'); await h.say('SM-2', ASHA, 'second'); await h.say('SM-3', RAVI, 'hello');
    await h.say('SM-4', TARA, 'hi from telegram');
    await h.handoffs.open(h.orgId, RAVI, 'test');

    const all = await request(h.app).get('/admin/chats').set(h.auth);
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    expect(JSON.stringify(all.body)).not.toContain('9876543210');
    const byName = Object.fromEntries(all.body.chats.map((c: { name: string }) => [c.name, c]));
    expect(byName['Asha Rao'].lastMessage).toMatchObject({ direction: 'in', text: 'second' });
    expect(byName['Ravi Kumar'].needsAttention).toBe(true);
    expect(byName['Tara'].platform).toBe('telegram');
    expect(byName['Silent Sam']).toBeUndefined();

    expect((await request(h.app).get('/admin/chats?filter=attention').set(h.auth)).body.chats.map((c: { name: string }) => c.name)).toEqual(['Ravi Kumar']);
    expect((await request(h.app).get('/admin/chats?platform=telegram').set(h.auth)).body.total).toBe(1);
    expect((await request(h.app).get('/admin/chats?search=ravi').set(h.auth)).body.total).toBe(1);
    expect((await request(h.app).get('/admin/chats?search=%25').set(h.auth)).body.total).toBe(0); // wildcard is literal
    expect((await request(h.app).get('/admin/chats?page=0').set(h.auth)).status).toBe(400);
  });

  it('opens a conversation (both directions), replies inside the window, and resolves', async () => {
    const h = await setup();
    await h.learner(ASHA, 'Asha Rao');
    await h.say('SM-1', ASHA, 'need help');
    await h.handoffs.open(h.orgId, ASHA, 'help');
    const id = (await request(h.app).get('/admin/chats').set(h.auth)).body.chats[0].id as number;

    const reply = await request(h.app).post(`/admin/chats/${id}/reply`).set(h.auth).send({ text: 'Sure, how can I help?' });
    expect(reply.status).toBe(201);
    const convo = await request(h.app).get(`/admin/chats/${id}`).set(h.auth);
    expect(convo.body.messages.map((m: { direction: string; text: string }) => [m.direction, m.text])).toEqual([['in', 'need help'], ['out', 'Sure, how can I help?']]);
    expect(convo.body.chat).toMatchObject({ needsAttention: true, windowOpen: true });
    expect(convo.body.handoffId).toEqual(expect.any(Number));

    expect((await request(h.app).post(`/admin/chats/${id}/reply`).set(h.auth).send({ text: '  ' })).status).toBe(400);
    expect((await request(h.app).post(`/admin/chats/${id}/resolve`).set(h.auth)).status).toBe(200);
    expect((await request(h.app).post(`/admin/chats/${id}/resolve`).set(h.auth)).status).toBe(409);
    expect((await request(h.app).get(`/admin/chats/${id}`).set(h.auth)).body.handoffId).toBeNull();
  });

  it('refuses a WhatsApp reply outside the 24-hour window and to opted-out people; Telegram has no window', async () => {
    const h = await setup();
    await h.learner(ASHA, 'Asha'); await h.learner(TARA, 'Tara');
    await query(h.db, `INSERT INTO inbound_events (message_sid, from_user, body, created_at) VALUES ('SM-old', $1, 'old', now() - interval '30 hours')`, [ASHA]);
    await query(h.db, `INSERT INTO inbound_events (message_sid, from_user, body, created_at) VALUES ('tg-old', $1, 'old', now() - interval '30 hours')`, [TARA]);
    const chats = (await request(h.app).get('/admin/chats').set(h.auth)).body.chats as Array<{ id: number; name: string }>;
    const asha = chats.find((c) => c.name === 'Asha')!.id;
    const tara = chats.find((c) => c.name === 'Tara')!.id;
    expect((await request(h.app).post(`/admin/chats/${asha}/reply`).set(h.auth).send({ text: 'hi' })).status).toBe(409);
    expect((await request(h.app).post(`/admin/chats/${tara}/reply`).set(h.auth).send({ text: 'hi' })).status).toBe(201);
    await h.say('SM-new', ASHA, 'back');
    await h.optOuts.optOut(ASHA);
    expect((await request(h.app).post(`/admin/chats/${asha}/reply`).set(h.auth).send({ text: 'hi' })).status).toBe(409);
  });

  it('is scoped to the organisation and ids are not guessable across orgs', async () => {
    const h = await setup();
    await h.learner(ASHA, 'Asha'); await h.say('SM-1', ASHA, 'hello');
    const id = (await request(h.app).get('/admin/chats').set(h.auth)).body.chats[0].id as number;
    await request(h.app).post('/admin/orgs').set(h.auth).send({ slug: 'other', name: 'Other' });
    const u = await request(h.app).post('/admin/users').set(h.auth).send({ org: 'other', name: 'O', role: 'org_admin' });
    const other = { Authorization: `Bearer ${u.body.apiKey}` };
    expect((await request(h.app).get('/admin/chats').set(other)).body.total).toBe(0);
    expect((await request(h.app).get(`/admin/chats/${id}`).set(other)).status).toBe(404);
    expect((await request(h.app).post(`/admin/chats/${id}/reply`).set(other).send({ text: 'x' })).status).toBe(404);
    expect((await request(h.app).get('/admin/chats/abc').set(h.auth)).status).toBe(404);
  });
});
