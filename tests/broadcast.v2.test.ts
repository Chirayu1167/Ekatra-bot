import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { query } from '../src/db/pg';
import { silentLogger } from '../src/logger';
import { AdminAuthService } from '../src/services/adminAuth.service';
import { BroadcastService, personalize } from '../src/services/broadcast.service';
import { CourseService } from '../src/services/course.service';
import { EnrollmentService } from '../src/services/enrollment.service';
import { InboundEventService } from '../src/services/inboundEvents.service';
import { JobService } from '../src/services/jobs.service';
import { OptOutService } from '../src/services/optout.service';
import { OrganisationsService } from '../src/services/organisations.service';
import { OutboundService } from '../src/services/outbound.service';
import { PeopleService } from '../src/services/people.service';
import { TemplateService } from '../src/services/templates.service';
import { pgFileContext, resetDb } from './pg.helpers';

const pgx = pgFileContext('broadcast-v2');
const KEY = 'broadcast-v2-bootstrap-key-0123456';
const auth = { Authorization: `Bearer ${KEY}` };
const ASHA = 'whatsapp:+919876543210';
const RAVI = 'whatsapp:+919123456789';
const BROADCAST_TEMPLATE = `HX${'a'.repeat(32)}`;
const PERSONALIZED_TEMPLATE = `HX${'b'.repeat(32)}`;

async function setup() {
  await resetDb(pgx.pool);
  const db = pgx.pool;
  const orgs = new OrganisationsService(db);
  const inbound = new InboundEventService(db);
  const jobs = new JobService(db);
  const outbound = new OutboundService(db);
  const optOuts = new OptOutService(db);
  const broadcasts = new BroadcastService(db, optOuts, inbound, outbound, jobs);
  const people = new PeopleService(db);
  const orgId = await orgs.getDefaultId();
  const templates = new TemplateService(
    { accountSid: 'ACtest', authToken: 'test-token' },
    async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          contents: [
            {
              sid: BROADCAST_TEMPLATE,
              friendly_name: 'class_reminder',
              language: 'en',
              variables: { '1': 'Asha', '2': '10:00 AM' },
              types: { 'twilio/text': { body: 'Reminder for {{1}} at {{2}}.' } },
              approval_requests: { whatsapp: { status: 'approved' } },
            },
            {
              sid: PERSONALIZED_TEMPLATE,
              friendly_name: 'announcement',
              language: 'en',
              variables: { '1': 'Asha' },
              types: { 'twilio/text': { body: 'Hello {{1}}.' } },
              approval_requests: { whatsapp: { status: 'approved' } },
            },
          ],
        }),
      json: async () => ({}),
    }),
  );
  const app = createApp({
    env: { TWILIO_AUTH_TOKEN: 't', TWILIO_WEBHOOK_VALIDATE: false, PUBLIC_BASE_URL: 'https://example.test' },
    db,
    inbound,
    jobs,
    statusCallback: { reconcile: { db, outbound, enrollments: new EnrollmentService(db) }, logger: silentLogger },
    admin: {
      db, courses: new CourseService(db), orgs, auth: new AdminAuthService(db),
      enrollments: new EnrollmentService(db), optOuts, inbound, outbound, broadcasts, people, templates, bootstrapKey: KEY,
    },
  });
  const cohort = await people.createCohort(orgId, { name: 'Batch 1' }, null);
  await people.addMembers(orgId, cohort.id, [{ phone: ASHA, name: 'Asha Rao' }, { phone: RAVI }], null);
  for (const [i, user] of [ASHA, RAVI].entries()) {
    await inbound.accept({ messageSid: `SM-v2-${i}`, fromUser: user, toUser: 'whatsapp:+14155238886', body: 'hi' });
  }
  return { db, app, orgId, broadcasts, optOuts, cohortId: cohort.id };
}

const texts = async (db: typeof pgx.pool) =>
  (await query<{ user_id: string; m: string }>(db, 'SELECT user_id, messages::text AS m FROM outbound_messages ORDER BY id')).rows;

describe('personalize', () => {
  it('fills name and first_name with a safe fallback', () => {
    expect(personalize('Hi {name} / {first_name}', 'Asha  Rao')).toBe('Hi Asha Rao / Asha');
    expect(personalize('Hi {name}!', '')).toBe('Hi there!');
    expect(personalize('{other}', 'A')).toBe('{other}');
  });

  it('preserves paragraphs and removes escaped WhatsApp punctuation', () => {
    expect(personalize('Hi\n\n\\~{first_name}\n\nThanks', 'Asha Rao')).toBe('Hi\n\n~Asha\n\nThanks');
  });
});

describe('one-step, cohort and scheduled broadcasts', () => {
  it('sends polished text and photos/videos in the selected order', async () => {
    const { app, db, cohortId } = await setup();
    const res = await request(app).post('/admin/broadcasts/send').set(auth)
      .send({
        audience: 'cohort',
        cohortId,
        message: 'Hi\n\n\\~{first_name}',
        mediaPosition: 'after',
        media: [
          { kind: 'image', url: 'https://example.test/photo.png' },
          { kind: 'video', url: 'https://example.test/video.mp4' },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.acceptedCount).toBe(2);
    const rows = await query<{ messages: Array<{ text: string; mediaUrl?: string }> }>(
      db,
      `SELECT om.messages FROM outbound_messages om
       JOIN broadcast_recipients br ON br.outbound_message_id = om.id
       WHERE br.broadcast_id = $1`,
      [res.body.id],
    );
    expect(rows.rows).toHaveLength(2);
    for (const row of rows.rows) {
      expect(row.messages[0]).toMatchObject({ text: expect.stringContaining('~') });
      expect(row.messages.slice(1).map((message) => message.mediaUrl)).toEqual([
        'https://example.test/photo.png',
        'https://example.test/video.mp4',
      ]);
    }
  });

  it('sends to a cohort in one call and personalises per learner', async () => {
    const { app, db, cohortId } = await setup();
    const res = await request(app).post('/admin/broadcasts/send').set(auth)
      .send({ audience: 'cohort', cohortId, message: 'Hello {first_name}, class at 5pm' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'queued', acceptedCount: 2, queuedCount: 2 });
    const rows = await texts(db);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.user_id === ASHA)!.m).toContain('Hello Asha, class at 5pm');
    expect(rows.find((r) => r.user_id === RAVI)!.m).toContain('Hello there, class at 5pm');
  });

  it('uses a selected approved template and personalizes each variable per learner', async () => {
    const { app, db, cohortId } = await setup();
    await query(db, "UPDATE inbound_events SET created_at = now() - interval '25 hours'");
    const unapproved = await request(app).post('/admin/broadcasts/send').set(auth).send({
      audience: 'cohort',
      cohortId,
      message: 'Class reminder',
      templateSid: `HX${'f'.repeat(32)}`,
      templateVariables: { '1': 'Asha', '2': '10am' },
    });
    expect(unapproved.status).toBe(400);

    const res = await request(app).post('/admin/broadcasts/send').set(auth).send({
      audience: 'cohort',
      cohortId,
      message: 'Class reminder',
      templateSid: BROADCAST_TEMPLATE,
      templateVariables: { '1': 'Reminder for {first_name}', '2': '10:30 AM' },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'queued', acceptedCount: 2, templateCount: 2 });

    const rows = await query<{
      user_id: string;
      messages: Array<{ contentSid?: string; contentVariables?: Record<string, string> }>;
    }>(
      db,
      `SELECT om.user_id, om.messages FROM outbound_messages om
       JOIN broadcast_recipients br ON br.outbound_message_id = om.id
       WHERE br.broadcast_id = $1`,
      [res.body.id],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.find((row) => row.user_id === ASHA)?.messages[0]).toMatchObject({
      contentSid: BROADCAST_TEMPLATE,
      contentVariables: { '1': 'Reminder for Asha', '2': '10:30 AM' },
    });
    expect(rows.rows.find((row) => row.user_id === RAVI)?.messages[0]).toMatchObject({
      contentSid: BROADCAST_TEMPLATE,
      contentVariables: { '1': 'Reminder for there', '2': '10:30 AM' },
    });
  });

  it('skips opted-out cohort members', async () => {
    const { app, optOuts, cohortId } = await setup();
    await optOuts.optOut(RAVI);
    const res = await request(app).post('/admin/broadcasts/send').set(auth)
      .send({ audience: 'cohort', cohortId, message: 'Notice' });
    expect(res.body.acceptedCount).toBe(1);
    expect(res.body.rejected).toEqual([{ reason: 'opted_out', count: 1 }]);
  });

  it('rejects an unknown cohort and a past send time', async () => {
    const { app, cohortId } = await setup();
    expect((await request(app).post('/admin/broadcasts/send').set(auth).send({ audience: 'cohort', cohortId: 999999, message: 'x' })).status).toBe(404);
    const past = await request(app).post('/admin/broadcasts/send').set(auth)
      .send({ audience: 'cohort', cohortId, message: 'x', sendAt: new Date(Date.now() - 1000).toISOString() });
    expect(past.status).toBe(400);
  });

  it('schedules, lists, sends when due, and cancels', async () => {
    const { app, db, broadcasts, cohortId } = await setup();
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await request(app).post('/admin/broadcasts/send').set(auth)
      .send({ audience: 'cohort', cohortId, message: 'Later {name}', sendAt: at });
    expect(scheduled.status).toBe(201);
    expect(scheduled.body).toMatchObject({ status: 'scheduled', queuedCount: null });
    expect(await texts(db)).toHaveLength(0);

    // not due yet -> nothing happens
    expect(await broadcasts.queueDue()).toEqual({ queued: 0, failed: 0 });

    const list = await request(app).get('/admin/broadcasts').set(auth);
    expect(list.body.broadcasts[0]).toMatchObject({ status: 'scheduled', cohortName: 'Batch 1', recipients: 2 });

    await query(db, "UPDATE broadcasts SET scheduled_for = now() - interval '1 minute' WHERE id = $1", [scheduled.body.id]);
    expect(await broadcasts.queueDue()).toEqual({ queued: 1, failed: 0 });
    expect(await texts(db)).toHaveLength(2);
    expect((await texts(db))[0]!.m).toMatch(/Later (Asha Rao|there)/);
    expect(await broadcasts.queueDue()).toEqual({ queued: 0, failed: 0 });
    expect((await request(app).post(`/admin/broadcasts/${scheduled.body.id}/cancel`).set(auth)).status).toBe(409);

    const second = await request(app).post('/admin/broadcasts/send').set(auth)
      .send({ audience: 'cohort', cohortId, message: 'Never', sendAt: at });
    expect((await request(app).post(`/admin/broadcasts/${second.body.id}/cancel`).set(auth)).status).toBe(200);
    await query(db, "UPDATE broadcasts SET scheduled_for = now() - interval '1 minute' WHERE id = $1", [second.body.id]);
    expect(await broadcasts.queueDue()).toEqual({ queued: 0, failed: 0 });
    expect((await request(app).post('/admin/broadcasts/999999/cancel').set(auth)).status).toBe(404);
  });
});
