import { createHmac } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { Chatbot } from '../src/bot/chatbot';
import { CourseBot } from '../src/bot/courseBot';
import { query } from '../src/db/pg';
import { silentLogger } from '../src/logger';
import { AdminAuthService } from '../src/services/adminAuth.service';
import { CourseService } from '../src/services/course.service';
import { EnrollmentService } from '../src/services/enrollment.service';
import { InboundEventService } from '../src/services/inboundEvents.service';
import { JobService } from '../src/services/jobs.service';
import { OptOutService } from '../src/services/optout.service';
import { OrganisationsService } from '../src/services/organisations.service';
import { OutboundService } from '../src/services/outbound.service';
import { CourseTutor } from '../src/services/courseTutor';
import { PaymentService, verifyStripeSignature } from '../src/services/payment.service';
import { chatToHtml, createPortalToken, verifyPortalToken } from '../src/services/portal';
import { parseTelegramUpdate, RoutingSender, TelegramSender, type FetchLike } from '../src/services/telegram.service';
import { TemplateService, validateTemplate } from '../src/services/templates.service';
import { BroadcastService } from '../src/services/broadcast.service';
import { drainJobs } from '../src/worker/processor';
import { harness } from './journey.helpers';
import { pgFileContext, resetDb } from './pg.helpers';

const pgx = pgFileContext('channels');
const KEY = 'channels-bootstrap-key-0123456789';
const TG_SECRET = 'telegram-secret-0123456789';
const WHSEC = 'whsec_test_secret_value';
const PORTAL = 'portal-secret-0123456789abcdef';
const WA = 'whatsapp:+919876543210';
const TG = 'telegram:555001';

interface Call { url: string; method?: string; headers?: Record<string, string>; body?: string }
function fakeFetch(respond: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const fn: FetchLike = async (url, init) => {
    const call = { url, ...init };
    calls.push(call);
    const r = respond(call);
    const status = r.status ?? 200;
    const text = JSON.stringify(r.body);
    return { ok: status < 400, status, text: async () => text, json: async () => r.body };
  };
  return { fn, calls };
}

describe('telegram', () => {
  it('parses private text updates, maps /start to hi, and ignores everything else', () => {
    expect(parseTelegramUpdate({ update_id: 1, message: { chat: { id: 9, type: 'private' }, text: '/start' } })).toEqual({ updateId: 1, chatId: 9, text: 'hi' });
    expect(parseTelegramUpdate({ update_id: 2, message: { chat: { id: 9, type: 'private' }, text: '/next@mybot' } })?.text).toBe('next');
    expect(parseTelegramUpdate({ update_id: 3, message: { chat: { id: 9, type: 'group' }, text: 'x' } })).toBeNull();
    expect(parseTelegramUpdate({ update_id: 4, message: { chat: { id: 9, type: 'private' } } })).toBeNull();
    expect(parseTelegramUpdate({ message: {} })).toBeNull();
  });

  it('sender: text, media, button templates fall back, and failures throw', async () => {
    const { fn, calls } = fakeFetch(() => ({ body: { ok: true, result: { message_id: 7 } } }));
    const sender = new TelegramSender('123456:ABCDEFGHIJKLMNOPQRST', fn, silentLogger);
    expect((await sender.sendWhatsAppMessage({ to: TG, body: 'Hello' })).sid).toBe('tg:555001:7');
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ chat_id: '555001', text: 'Hello' });
    await sender.sendWhatsAppMessage({ to: TG, body: 'cap', mediaUrl: 'https://x.test/a.png' });
    expect(calls[1]!.url).toContain('/sendPhoto');
    await sender.sendWhatsAppMessage({ to: TG, body: 'doc', mediaUrl: 'https://x.test/a.pdf' });
    expect(calls[2]!.url).toContain('/sendDocument');
    await expect(sender.sendWhatsAppMessage({ to: TG, body: '', contentSid: 'HX' + 'a'.repeat(32) })).rejects.toThrow(/button/);
    const bad = new TelegramSender('123456:ABCDEFGHIJKLMNOPQRST', fakeFetch(() => ({ status: 400, body: { ok: false, description: 'chat not found' } })).fn, silentLogger);
    await expect(bad.sendWhatsAppMessage({ to: TG, body: 'x' })).rejects.toThrow(/chat not found/);
  });

  it('RoutingSender sends telegram: ids to Telegram and others to WhatsApp', async () => {
    const sent: string[] = [];
    const wa = { sendWhatsAppMessage: async (m: { to: string }) => (sent.push(`wa:${m.to}`), { sid: 'SM1' }) };
    const tg = { sendWhatsAppMessage: async (m: { to: string }) => (sent.push(`tg:${m.to}`), { sid: 'tg1' }) };
    const router = new RoutingSender(wa, tg);
    await router.sendWhatsAppMessage({ to: TG, body: 'x' });
    await router.sendWhatsAppMessage({ to: WA, body: 'x' });
    expect(sent).toEqual([`tg:${TG}`, `wa:${WA}`]);
    await expect(new RoutingSender(wa, undefined).sendWhatsAppMessage({ to: TG, body: 'x' })).rejects.toThrow(/not configured/);
  });
});

describe('web learning page tokens and rendering', () => {
  it('signs, verifies, expires and rejects tampering', () => {
    const token = createPortalToken(PORTAL, { userId: WA, orgId: 3 }, 1_000);
    expect(verifyPortalToken(PORTAL, token, 2_000)).toEqual({ userId: WA, orgId: 3 });
    expect(verifyPortalToken(PORTAL, token, 1_000 + 31 * 86_400_000)).toBeNull();
    expect(verifyPortalToken('another-secret-0123456789ab', token, 2_000)).toBeNull();
    const [payload, sig] = token.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ u: 'whatsapp:+10000000000', o: 3, e: 9e15 })).toString('base64url');
    expect(verifyPortalToken(PORTAL, `${forged}.${sig}`, 2_000)).toBeNull();
    expect(verifyPortalToken(PORTAL, `${payload}.${sig}.x`, 2_000)).toBeNull();
    expect(verifyPortalToken(PORTAL, 'garbage', 2_000)).toBeNull();
  });
  it('renders chat text as safe html', () => {
    expect(chatToHtml('*Hi* <script>alert(1)</script>')).toBe('<strong>Hi</strong> &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(chatToHtml('see https://a.test/x_y*z?q=1&b=2 now')).toContain('<a href="https://a.test/x_y*z?q=1&amp;b=2"');
    expect(chatToHtml('a\nb')).toBe('a<br>b');
  });
});

describe('stripe signature', () => {
  const body = Buffer.from('{"id":"evt_1"}');
  const sign = (t: number, secret = WHSEC) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')}`;
  it('accepts a valid signature, rejects wrong secret, stale timestamp, and tampering', () => {
    const now = 1_700_000_000_000;
    const t = Math.floor(now / 1000);
    expect(verifyStripeSignature(body, sign(t), WHSEC, now)).toBe(true);
    expect(verifyStripeSignature(body, sign(t, 'other_secret_value'), WHSEC, now)).toBe(false);
    expect(verifyStripeSignature(body, sign(t - 4000), WHSEC, now)).toBe(false);
    expect(verifyStripeSignature(Buffer.from('{"id":"evt_2"}'), sign(t), WHSEC, now)).toBe(false);
    expect(verifyStripeSignature(body, undefined, WHSEC, now)).toBe(false);
    expect(verifyStripeSignature(body, 'v1=abc', WHSEC, now)).toBe(false);
  });
});

describe('twilio templates', () => {
  it('validates definitions in plain English', () => {
    expect(validateTemplate({ name: 'Bad Name', body: 'x' }).join(' ')).toMatch(/lower-case/);
    expect(validateTemplate({ name: 'ok', body: 'Hi {{2}}', examples: ['a', 'b'] }).join(' ')).toMatch(/in order/);
    expect(validateTemplate({ name: 'ok', body: 'Hi {{1}}' }).join(' ')).toMatch(/example value/);
    expect(validateTemplate({ name: 'ok', body: '{{1}} hi', examples: ['a'] }).join(' ')).toMatch(/start or end/);
    expect(validateTemplate({ name: 'class_reminder', body: 'Hi {{1}}, class at {{2}} today.', examples: ['Asha', '5pm'] })).toEqual([]);
  });
  it('lists with approval status, creates, and submits for approval', async () => {
    const { fn, calls } = fakeFetch((c) => {
      if (c.url.includes('ContentAndApprovals')) {
        return { body: { contents: [{ sid: 'HX' + '1'.repeat(32), friendly_name: 'reminder', language: 'en', variables: { '1': 'Asha' }, types: { 'twilio/text': { body: 'Hi {{1}}' } }, approval_requests: { whatsapp: { status: 'approved', name: 'reminder', category: 'UTILITY' } } }] } };
      }
      if (c.url.endsWith('/Content')) return { status: 201, body: { sid: 'HX' + '2'.repeat(32) } };
      return { status: 201, body: { status: 'received' } };
    });
    const svc = new TemplateService({ accountSid: 'ACtest', authToken: 'tok' }, fn);
    const [t] = await svc.list();
    expect(t).toMatchObject({ name: 'reminder', body: 'Hi {{1}}', variables: ['1'], approval: { status: 'approved', category: 'UTILITY' } });
    expect(calls[0]!.headers!['Authorization']).toBe(`Basic ${Buffer.from('ACtest:tok').toString('base64')}`);
    const created = await svc.create({ name: 'class_reminder', body: 'Hi {{1}}, class at {{2}} today.', examples: ['Asha', '5pm'] });
    expect(JSON.parse(calls[1]!.body!)).toMatchObject({ friendly_name: 'class_reminder', variables: { '1': 'Asha', '2': '5pm' } });
    expect(await svc.submit(created.sid, { name: 'class_reminder', category: 'UTILITY' })).toEqual({ status: 'received' });
    await expect(svc.submit('nope', { name: 'x', category: 'UTILITY' })).rejects.toThrow(/Invalid template id/);
    await expect(new TemplateService(undefined, fn).list()).rejects.toThrow(/not configured/);
    const failing = new TemplateService({ accountSid: 'AC', authToken: 't' }, fakeFetch(() => ({ status: 401, body: { message: 'Authenticate' } })).fn);
    await expect(failing.list()).rejects.toThrow(/Twilio: Authenticate/);
  });
});

async function setup(makeTutor?: (courses: CourseService) => CourseTutor) {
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
  const stripeFetch = fakeFetch(() => ({ body: { id: `cs_test_${Math.random().toString(36).slice(2)}`, url: 'https://checkout.stripe.test/pay/abc' } }));
  const payments = new PaymentService(db, { secretKey: 'sk_test_123456', webhookSecret: WHSEC, publicBaseUrl: 'https://example.test' }, stripeFetch.fn);
  const granted: unknown[] = [];
  const tutor = makeTutor?.(courses);
  const bot = new CourseBot({
    courses, enrollments, optOuts, orgs, fallback: new Chatbot(), payments,
    ...(tutor ? { tutor } : {}),
    portalUrl: (u, o) => `https://example.test/learn/${createPortalToken(PORTAL, { userId: u, orgId: o })}`,
  });
  const app = createApp({
    env: { TWILIO_AUTH_TOKEN: 't', TWILIO_WEBHOOK_VALIDATE: false, PUBLIC_BASE_URL: 'https://example.test' },
    db, inbound, jobs,
    statusCallback: { reconcile: { db, outbound, enrollments }, logger: silentLogger },
    telegram: { secret: TG_SECRET },
    stripe: { payments, webhookSecret: WHSEC, onGranted: async (g) => { granted.push(g); } },
    portal: { bot, courses, enrollments, secret: PORTAL },
    admin: {
      db, courses, orgs, auth: new AdminAuthService(db), enrollments, optOuts, inbound, outbound, payments,
      templates: new TemplateService(undefined, stripeFetch.fn), bootstrapKey: KEY,
    },
  });
  const course = await courses.createCourse(orgId, {
    title: 'Paid Course', description: 'd',
    lessons: [{ title: 'L1', items: [{ kind: 'text', text: 'lesson one' }] }, { title: 'L2', items: [{ kind: 'text', text: 'lesson two' }] }],
  });
  await courses.publish(orgId, course.id);
  const say = async (text: string, user = WA) => {
    const r = await bot.handleMessage({ userId: user, text, messageId: `m-${Math.random()}` });
    await r.onDelivered?.();
    return Object.assign(r, { all: [r.text, ...(r.followUps ?? []).map((f) => f.text)].join('\n') });
  };
  return { db, orgId, app, courses, enrollments, payments, granted, bot, say, course, stripeFetch, inbound, jobs };
}

describe('learner course tutor page', () => {
  it('only answers after a lesson is delivered and shows the answer in the learning page', async () => {
    let questions = 0;
    const h = await setup((courses) => new CourseTutor({
      courses,
      llm: { complete: async () => { questions += 1; return 'Lesson one introduces the course.'; } },
    }));
    const token = createPortalToken(PORTAL, { userId: WA, orgId: h.orgId });

    const beforeLesson = await request(h.app).post(`/learn/${token}`).type('form')
      .send({ action: 'ask_tutor', question: 'What is in lesson one?' });
    expect(beforeLesson.status).toBe(400);
    expect(questions).toBe(0);

    await h.say(`START ${h.course.id}`);
    expect((await request(h.app).get(`/learn/${token}`)).text).toContain('Ask about your course');
    const answer = await request(h.app).post(`/learn/${token}`).type('form')
      .send({ action: 'ask_tutor', question: 'What is in lesson one?' });
    expect(answer.status).toBe(200);
    expect(answer.text).toContain('Lesson one introduces the course.');
    expect(questions).toBe(1);
  });
});

describe('telegram webhook (integration)', () => {
  it('requires the secret, stores the message and enqueues a job once, and ignores non-text', async () => {
    const { app, db } = await setup();
    const update = { update_id: 42, message: { chat: { id: 555001, type: 'private' }, text: 'courses' } };
    expect((await request(app).post('/webhooks/telegram').send(update)).status).toBe(401);
    expect((await request(app).post('/webhooks/telegram').set('X-Telegram-Bot-Api-Secret-Token', 'wrong-secret-value-123').send(update)).status).toBe(401);
    const ok = await request(app).post('/webhooks/telegram').set('X-Telegram-Bot-Api-Secret-Token', TG_SECRET).send(update);
    expect(ok.status).toBe(200);
    await request(app).post('/webhooks/telegram').set('X-Telegram-Bot-Api-Secret-Token', TG_SECRET).send(update); // retry
    const events = await query<{ from_user: string; body: string }>(db, 'SELECT from_user, body FROM inbound_events');
    expect(events.rows).toEqual([{ from_user: TG, body: 'courses' }]);
    expect(Number((await query<{ n: string }>(db, "SELECT COUNT(*) AS n FROM jobs WHERE kind = 'inbound_process'")).rows[0]!.n)).toBe(1);
    const ignored = await request(app).post('/webhooks/telegram').set('X-Telegram-Bot-Api-Secret-Token', TG_SECRET).send({ update_id: 43, edited_message: {} });
    expect(ignored.status).toBe(200);
  });
  it('a Telegram learner uses the normal bot', async () => {
    const { say, course } = await setup();
    expect((await say('courses', TG)).text).toContain('Paid Course');
    expect((await say(`START ${course.id}`, TG)).all).toContain('lesson one');
  });
});

describe('paid courses', () => {
  const stripeEvent = (sessionId: string, status = 'paid', type = 'checkout.session.completed') => JSON.stringify({ type, data: { object: { id: sessionId, payment_status: status } } });
  const signed = (body: string) => {
    const t = Math.floor(Date.now() / 1000);
    return `t=${t},v1=${createHmac('sha256', WHSEC).update(`${t}.${body}`).digest('hex')}`;
  };

  it('sets and validates prices (admin API)', async () => {
    const { app, course } = await setup();
    const admin = await request(app).post('/admin/orgs').set('Authorization', `Bearer ${KEY}`).send({ slug: 'x', name: 'X' });
    expect(admin.status).toBe(201);
    const auth = { Authorization: `Bearer ${KEY}` };
    expect((await request(app).post(`/admin/courses/${course.id}/price`).set(auth).send({ priceCents: 49900, currency: 'INR' })).status).toBe(200);
    expect((await request(app).post(`/admin/courses/${course.id}/price`).set(auth).send({ priceCents: 10 })).status).toBe(400);
    expect((await request(app).post(`/admin/courses/${course.id}/price`).set(auth).send({ priceCents: 500, currency: 'xyz' })).status).toBe(400);
    expect((await request(app).post('/admin/courses/999999/price').set(auth).send({ priceCents: 500 })).status).toBe(404);
    expect((await request(app).get('/admin/payments').set(auth)).body.enabled).toBe(true);
  });

  it('gates a paid course behind Checkout, grants access only on the signed paid webhook, and is replay-safe', async () => {
    const h = await setup();
    await h.payments.setPrice(h.orgId, h.course.id, 49900, 'inr');
    const link = await h.say(`START ${h.course.id}`);
    expect(link.text).toContain('₹499.00');
    expect(link.text).toContain('https://checkout.stripe.test/pay/abc');
    expect(link.text).not.toContain('lesson one');
    const form = new URLSearchParams(h.stripeFetch.calls[0]!.body!);
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('49900');
    expect(form.get('metadata[user_id]')).toBe(WA);
    expect(h.stripeFetch.calls[0]!.headers!['Authorization']).toBe('Bearer sk_test_123456');

    const session = (await query<{ stripe_session_id: string }>(h.db, 'SELECT stripe_session_id FROM payments')).rows[0]!.stripe_session_id;
    // unsigned / badly signed / unpaid / unknown sessions never grant anything
    const body = stripeEvent(session);
    expect((await request(h.app).post('/webhooks/stripe').set('Content-Type', 'application/json').send(body)).status).toBe(400);
    expect((await request(h.app).post('/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', 't=1,v1=abc').send(body)).status).toBe(400);
    const unpaid = stripeEvent(session, 'unpaid');
    await request(h.app).post('/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', signed(unpaid)).send(unpaid);
    const stranger = stripeEvent('cs_not_ours');
    await request(h.app).post('/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', signed(stranger)).send(stranger);
    expect(Number((await query<{ n: string }>(h.db, 'SELECT COUNT(*) AS n FROM enrollments')).rows[0]!.n)).toBe(0);
    expect(h.granted).toHaveLength(0);

    const paid = await request(h.app).post('/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', signed(body)).send(body);
    expect(paid.status).toBe(200);
    expect(h.granted).toEqual([{ orgId: h.orgId, userId: WA, courseId: h.course.id }]);
    await request(h.app).post('/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', signed(body)).send(body); // replay
    expect(h.granted).toHaveLength(1);
    expect((await query<{ status: string }>(h.db, 'SELECT status FROM enrollments')).rows).toEqual([{ status: 'pending' }]);
    expect(await h.payments.hasPaid(h.orgId, WA, h.course.id)).toBe(true);
    expect((await h.say('START COURSE')).all).toContain('lesson one');
    expect((await h.payments.list(h.orgId))[0]).toMatchObject({ status: 'paid', amountCents: 49900 });
    expect((await h.payments.list(h.orgId))[0]!.phone).not.toContain('9876543210');
  });

  it('without Stripe configured a paid course says so and free courses are unaffected', async () => {
    const h = await setup();
    const off = new PaymentService(h.db, undefined, async () => { throw new Error('offline'); });
    await off.setPrice(h.orgId, h.course.id, 49900);
    const bot = new CourseBot({ courses: h.courses, enrollments: h.enrollments, optOuts: new OptOutService(h.db), orgs: new OrganisationsService(h.db), fallback: new Chatbot(), payments: off });
    expect((await bot.handleMessage({ userId: WA, text: `START ${h.course.id}`, messageId: 'm1' })).text).toMatch(/payments are not set up/);
    await off.setPrice(h.orgId, h.course.id, 0);
    const free = await bot.handleMessage({ userId: WA, text: `START ${h.course.id}`, messageId: 'm2' });
    expect([free.text, ...(free.followUps ?? []).map((f) => f.text)].join('\n')).toContain('lesson one');
  });
});

describe('web learning page', () => {
  it('LINK returns a personal link; the page lists courses, starts, advances and answers via the bot', async () => {
    const { say, app, course, courses, orgId } = await setup();
    const quizCourse = await courses.createCourse(orgId, { title: 'Quizzy', description: 'd', lessons: [{ title: 'Q1', items: [{ kind: 'text', text: 'read me' }, { kind: 'quiz', caption: 'Pick two', options: [{ label: 'One' }, { label: 'Two', correct: true }] }] }, { title: 'Q2', items: [{ kind: 'text', text: 'second' }] }] });
    await courses.publish(orgId, quizCourse.id);

    const link = (await say('LINK')).text;
    const url = /https:\/\/example\.test(\/learn\/\S+)/u.exec(link)![1]!;
    const home = await request(app).get(url);
    expect(home.status).toBe(200);
    expect(home.text).toContain('Paid Course');
    expect(home.headers['cache-control']).toBe('no-store');
    expect(home.headers['content-security-policy']).toContain("default-src 'none'");

    const post = (action: string) => request(app).post(url).type('form').send({ action: 'say', value: action });
    const started = await post(`START ${quizCourse.id}`);
    expect(started.text).toContain('read me');
    expect(started.text).toContain('Pick two');
    expect(started.text).toContain('A. One'); // quiz buttons with the real options
    expect((await post('NEXT')).text).toMatch(/answer the quiz/i);
    expect((await post('B')).text).toMatch(/Correct/);
    expect((await post('NEXT')).text).toContain('second');
    expect((await post('rm -rf')).status).toBe(400); // only known commands
    void course;
  });

  it('rejects forged, expired and missing tokens, and never reveals another learner', async () => {
    const { app } = await setup();
    expect((await request(app).get('/learn/garbage')).status).toBe(404);
    const expired = createPortalToken(PORTAL, { userId: WA, orgId: 1 }, Date.now() - 40 * 86_400_000);
    expect((await request(app).get(`/learn/${expired}`)).status).toBe(404);
    const other = createPortalToken('wrong-secret-0123456789abcdef', { userId: WA, orgId: 1 });
    expect((await request(app).post(`/learn/${other}`).type('form').send({ action: 'say', value: 'NEXT' })).status).toBe(404);
  });
});

describe('telegram end to end through the worker', () => {
  it('a Telegram message is answered through the Telegram API, a WhatsApp one through Twilio', async () => {
    const h = await harness(pgx.pool);
    const tgApi = fakeFetch(() => ({ body: { ok: true, result: { message_id: 1 } } }));
    const routed = {
      ...h.processor,
      rawSender: new RoutingSender(h.sender, new TelegramSender('123456:ABCDEFGHIJKLMNOPQRST', tgApi.fn, silentLogger)),
    };
    const app = createApp({
      env: { TWILIO_AUTH_TOKEN: 'x', TWILIO_WEBHOOK_VALIDATE: false, PUBLIC_BASE_URL: 'https://ekatra.test' },
      db: pgx.pool, inbound: h.inbound, jobs: h.jobs,
      statusCallback: { reconcile: { db: pgx.pool, outbound: h.outbound, enrollments: h.enrollments }, logger: silentLogger },
      telegram: { secret: TG_SECRET },
    });
    await request(app).post('/webhooks/telegram').set('X-Telegram-Bot-Api-Secret-Token', TG_SECRET)
      .send({ update_id: 7, message: { chat: { id: 555001, type: 'private' }, text: 'courses' } });
    await drainJobs(routed);
    expect(tgApi.calls.length).toBeGreaterThan(0);
    const sent = tgApi.calls.map((c) => JSON.parse(c.body!) as { chat_id: string; text: string });
    expect(sent.every((m) => m.chat_id === '555001')).toBe(true);
    expect(sent.map((m) => m.text).join('\n')).toContain('Study Habits');
    expect(h.sender.sent).toHaveLength(0); // nothing went to Twilio

    // a WhatsApp learner still goes through Twilio, not Telegram
    const before = tgApi.calls.length;
    await h.request(h.app).post('/webhooks/whatsapp').type('form')
      .send({ MessageSid: 'IN-wa-1', From: 'whatsapp:+919876543210', To: 'whatsapp:+14155238886', Body: 'courses' });
    await drainJobs(routed);
    expect(h.sender.text()).toContain('Study Habits');
    expect(tgApi.calls).toHaveLength(before);
  });
});

describe('broadcasts reach Telegram learners', () => {
  it('a Telegram learner inside the 24-hour window is included and addressed by telegram: id', async () => {
    const h = await setup();
    await query(h.db, `INSERT INTO learners (user_id, name) VALUES ($1, 'Tara') ON CONFLICT DO NOTHING`, [TG]);
    await query(h.db, `INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position) VALUES ($1, $2, $3, 'active', 1)`, [h.orgId, TG, h.course.id]);
    await h.inbound.accept({ messageSid: 'tg-900', fromUser: TG, toUser: 'telegram:bot', body: 'hi' });
    const bc = new BroadcastService(h.db, new OptOutService(h.db), h.inbound, new OutboundService(h.db), h.jobs);
    const preview = await bc.preview({ orgId: h.orgId, actorId: null as unknown as number, audience: 'all_learners', message: 'Hello {first_name}', phoneNumbers: [] });
    expect(preview.acceptedCount).toBe(1);
    await bc.queue(h.orgId, preview.id);
    const rows = await query<{ user_id: string; m: string }>(h.db, `SELECT user_id, messages::text AS m FROM outbound_messages WHERE kind = 'system'`);
    expect(rows.rows[0]).toMatchObject({ user_id: TG });
    expect(rows.rows[0]!.m).toContain('Hello Tara');
  });
});
