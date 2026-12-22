import { describe, expect, it } from 'vitest';
import { Chatbot } from '../src/bot/chatbot';
import { CourseBot } from '../src/bot/courseBot';
import { query } from '../src/db/pg';
import { CourseService } from '../src/services/course.service';
import { dayGate, formatOpensOn } from '../src/services/dayPacing';
import { EnrollmentService } from '../src/services/enrollment.service';
import { OptOutService } from '../src/services/optout.service';
import { OrganisationsService } from '../src/services/organisations.service';
import { pgFileContext, resetDb } from './pg.helpers';

const pgx = pgFileContext('pacing');
const USER = 'whatsapp:+919876543210';

describe('dayGate (pure)', () => {
  // 20 Dec 2026 23:30 in Kolkata = 18:00 UTC
  const started = '2026-12-20T18:00:00Z';
  it('Day 1 is open immediately; Day 2 opens at local midnight, not 24 hours later', () => {
    expect(dayGate(started, 1, 'Asia/Kolkata', new Date('2026-12-20T18:05:00Z')).unlocked).toBe(true);
    const closed = dayGate(started, 2, 'Asia/Kolkata', new Date('2026-12-20T18:25:00Z')); // 23:55 IST
    expect(closed).toEqual({ unlocked: false, opensOn: '2026-12-21' });
    expect(dayGate(started, 2, 'Asia/Kolkata', new Date('2026-12-20T18:31:00Z')).unlocked).toBe(true); // 00:01 IST
  });
  it('uses the learner time zone', () => {
    // 18:00 UTC is 13:00 on 20 Dec in New York (UTC-5): Day 2 opens at 05:00 UTC, not at 00:00 UTC
    expect(dayGate(started, 2, 'America/New_York', new Date('2026-12-21T04:59:00Z')).unlocked).toBe(false);
    expect(dayGate(started, 2, 'America/New_York', new Date('2026-12-21T05:00:00Z')).unlocked).toBe(true);
  });
  it('never blocks without a start time or with a bad zone', () => {
    expect(dayGate(null, 5, 'Asia/Kolkata').unlocked).toBe(true);
    expect(dayGate(started, 1, 'Not/AZone', new Date('2026-12-21T00:00:00Z')).unlocked).toBe(true);
  });
  it('formats the opening date', () => {
    expect(formatOpensOn('2026-12-23')).toBe('Wednesday, 23 December');
  });
});

async function setup() {
  await resetDb(pgx.pool);
  const db = pgx.pool;
  const orgs = new OrganisationsService(db);
  const orgId = await orgs.getDefaultId();
  const courses = new CourseService(db);
  const enrollments = new EnrollmentService(db);
  const bot = new CourseBot({ courses, enrollments, optOuts: new OptOutService(db), orgs, fallback: new Chatbot() });
  const say = async (text: string) => {
    const r = await bot.handleMessage({ userId: USER, text, messageId: `m-${Math.random()}` });
    await r.onDelivered?.();
    return r;
  };
  return { db, orgId, courses, say };
}

const quizLesson = (title: string) => ({
  title,
  items: [
    { kind: 'text' as const, text: 'Read this.' },
    {
      kind: 'quiz' as const,
      caption: 'Pick the right one',
      explanation: 'B is right.',
      options: [{ label: 'One' }, { label: 'Two', correct: true as const }, { label: 'Three' }],
    },
  ],
});

describe('quiz retry', () => {
  async function course(retry: boolean) {
    const h = await setup();
    const c = await h.courses.createCourse(h.orgId, { title: 'Q', description: 'd', lessons: [quizLesson('L1'), { title: 'L2', items: [{ kind: 'text', text: 'two' }] }] });
    await h.courses.publish(h.orgId, c.id);
    if (retry) await h.courses.setSettings(h.orgId, c.id, { quizRetry: true });
    await h.say('START 1');
    return h;
  }

  it('is off by default: a wrong answer reveals the answer straight away', async () => {
    const h = await course(false);
    const r = await h.say('A');
    expect(r.text).toContain('The correct answer is *B) Two*');
    expect((await h.say('NEXT')).text).toContain('two');
  });

  it('gives one more try, keeps NEXT locked, then reveals after a second miss', async () => {
    const h = await course(true);
    expect((await h.say('A')).text).toMatch(/one more try/);
    expect((await h.say('NEXT')).text).toMatch(/answer the quiz/i);
    const second = await h.say('C');
    expect(second.text).toContain('The correct answer is *B) Two*');
    const row = (await query<{ attempts: number; resolved: boolean; correct: boolean }>(h.db, 'SELECT attempts, resolved, correct FROM quiz_answers')).rows[0]!;
    expect(row).toMatchObject({ attempts: 2, resolved: true, correct: false });
    expect((await h.say('NEXT')).text).toContain('two');
  });

  it('a right answer on the second try counts as correct', async () => {
    const h = await course(true);
    await h.say('A');
    expect((await h.say('B')).text).toMatch(/Correct/);
    expect((await query<{ correct: boolean }>(h.db, 'SELECT correct FROM quiz_answers')).rows[0]!.correct).toBe(true);
    expect((await h.say('A')).text).toBeDefined(); // late re-answer is ignored, never throws
    expect((await query<{ n: string }>(h.db, 'SELECT COUNT(*) AS n FROM quiz_answers')).rows[0]!.n).toBeTruthy();
  });
});

describe('day-based pacing', () => {
  it('holds a Day 2 lesson until its day, then lets NEXT through', async () => {
    const h = await setup();
    const c = await h.courses.createCourse(h.orgId, {
      title: 'Paced', description: 'd',
      lessons: [
        { title: 'L1', day: 1, items: [{ kind: 'text', text: 'one' }] },
        { title: 'L2', day: 2, items: [{ kind: 'text', text: 'two' }] },
        { title: 'L3', items: [{ kind: 'text', text: 'three' }] }, // no day: opens with Day 2
      ],
    });
    await h.courses.publish(h.orgId, c.id);
    await h.courses.setSettings(h.orgId, c.id, { dayPacing: true });
    expect(await h.courses.unlockDay(h.orgId, c.id, 3)).toBe(2);
    expect(await h.courses.unlockDay(h.orgId, c.id, 1)).toBe(1);

    expect((await h.say('START 1')).text).toContain('one');
    const early = await h.say('NEXT');
    expect(early.text).toMatch(/Day 2 of \*Paced\* opens on/);
    expect(early.text).not.toContain('two');

    await query(h.db, "UPDATE enrollments SET started_at = now() - interval '2 days'");
    expect((await h.say('NEXT')).text).toContain('two');
    expect((await h.say('NEXT')).text).toContain('three'); // same day as lesson 2
  });

  it('a course without day pacing ignores lesson days', async () => {
    const h = await setup();
    const c = await h.courses.createCourse(h.orgId, { title: 'Free', description: 'd', lessons: [{ title: 'L1', day: 1, items: [{ kind: 'text', text: 'one' }] }, { title: 'L2', day: 9, items: [{ kind: 'text', text: 'two' }] }] });
    await h.courses.publish(h.orgId, c.id);
    await h.say('START 1');
    expect((await h.say('NEXT')).text).toContain('two');
  });

  it('validates days and copies them when duplicating a course', async () => {
    const h = await setup();
    await expect(h.courses.createCourse(h.orgId, { title: 'Bad', description: 'd', lessons: [{ title: 'L', day: 0 as never, items: [{ kind: 'text', text: 'x' }] }] } as never)).rejects.toBeDefined();
    const c = await h.courses.createCourse(h.orgId, { title: 'Dup', description: 'd', lessons: [{ title: 'L', day: 3, items: [{ kind: 'text', text: 'x' }] }] });
    const copy = await h.courses.duplicateCourse(h.orgId, c.id);
    expect(copy.lessons[0]!.day).toBe(3);
  });
});
