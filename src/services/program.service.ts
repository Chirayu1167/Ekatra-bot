import { randomUUID } from 'node:crypto';
import { query, transactional } from '../db/pg';
import type { PgDb } from '../db/pg';
import { ConflictError, NotFoundError } from '../errors';
import type { InboundEventService } from './inboundEvents.service';
import type { JobService } from './jobs.service';
import type { OutboundService } from './outbound.service';

const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Staff tools around learners and ongoing programs (ported from MicroLearn):
 *  - learner archive: hide a learner from lists and from future broadcasts, delete nothing;
 *  - test runs: staff try a course on their own phone, excluded from every statistic;
 *  - "new lessons are ready": tell learners who caught up on an ongoing program.
 */
export class ProgramService {
  constructor(
    private readonly db: PgDb,
    private readonly inbound: InboundEventService,
    private readonly outbound: OutboundService,
    private readonly jobs: JobService,
  ) {}

  /** `enrollmentId` identifies the learner (the admin API never exposes a phone). */
  async setLearnerArchived(orgId: number, enrollmentId: number, archived: boolean, adminId: number | null): Promise<void> {
    const found = await query<{ user_id: string }>(this.db, 'SELECT user_id FROM enrollments WHERE id = $1 AND org_id = $2', [enrollmentId, orgId]);
    const userId = found.rows[0]?.user_id;
    if (!userId) throw new NotFoundError('Learner not found');
    if (archived) {
      await query(
        this.db,
        `INSERT INTO learner_archives (org_id, user_id, archived_by) VALUES ($1, $2, $3) ON CONFLICT (org_id, user_id) DO NOTHING`,
        [orgId, userId, adminId],
      );
    } else {
      await query(this.db, 'DELETE FROM learner_archives WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
    }
  }

  /**
   * Start a test run: a pending enrollment flagged `is_test` for a staff phone. The staff member
   * then sends "start course" from that phone. Repeating a test run restarts it. Works on drafts
   * too, so a course can be checked before it is published.
   */
  async startTestRun(orgId: number, courseId: number, phone: string, adminId: number | null): Promise<{ enrollmentId: number }> {
    const course = await query<{ lessons: number | string }>(
      this.db,
      `SELECT (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lessons FROM courses c WHERE c.id = $1 AND c.org_id = $2`,
      [courseId, orgId],
    );
    if (!course.rows[0]) throw new NotFoundError('Course not found');
    if (Number(course.rows[0].lessons) < 1) throw new ConflictError('Add at least one lesson before testing');
    return transactional(this.db, async (tx) => {
      await query(tx, `INSERT INTO learners (user_id, name) VALUES ($1, '') ON CONFLICT (user_id) DO NOTHING`, [phone]);
      const real = await query(
        tx,
        `SELECT 1 FROM enrollments WHERE org_id = $1 AND user_id = $2 AND course_id = $3 AND is_test = false`,
        [orgId, phone, courseId],
      );
      if ((real.rowCount ?? 0) > 0) throw new ConflictError('This number is already a real learner in this course. Use a different number for tests.');
      const busy = await query(
        tx,
        `SELECT 1 FROM enrollments WHERE org_id = $1 AND user_id = $2 AND status = 'active' AND NOT (course_id = $3 AND is_test)`,
        [orgId, phone, courseId],
      );
      if ((busy.rowCount ?? 0) > 0) throw new ConflictError('This number is busy with another course. Pause or finish it first.');
      await query(tx, `DELETE FROM enrollments WHERE org_id = $1 AND user_id = $2 AND course_id = $3 AND is_test = true`, [orgId, phone, courseId]);
      const { rows } = await query<{ id: number }>(
        tx,
        `INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position, is_test,
                                  consent_at, consent_source, consent_admin_id)
         VALUES ($1, $2, $3, 'pending', 0, true, now(), 'admin_attestation', $4) RETURNING id`,
        [orgId, phone, courseId, adminId],
      );
      return { enrollmentId: Number((rows[0] as { id: number }).id) };
    });
  }

  /**
   * Message learners who reached the end of an ongoing program and now have new lessons waiting.
   * Free text, so only people who wrote in during the last 24 hours get it now; the others are
   * counted and will find the new lessons when they next send NEXT.
   */
  async notifyNewLessons(orgId: number, courseId: number): Promise<{ notified: number; outsideWindow: number; optedOut: number }> {
    const course = await query<{ title: string; lessons: number | string }>(
      this.db,
      `SELECT c.title, (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lessons FROM courses c WHERE c.id = $1 AND c.org_id = $2`,
      [courseId, orgId],
    );
    const info = course.rows[0];
    if (!info) throw new NotFoundError('Course not found');
    const lessons = Number(info.lessons);
    const waiting = await query<{ id: number; user_id: string; opted_out: boolean }>(
      this.db,
      `SELECT e.id, e.user_id, EXISTS (SELECT 1 FROM opt_outs o WHERE o.user_id = e.user_id) AS opted_out
       FROM enrollments e
       WHERE e.org_id = $1 AND e.course_id = $2 AND e.status = 'active' AND e.is_test = false
         AND e.caught_up_at IS NOT NULL AND e.last_delivered_position < $3
         AND NOT EXISTS (SELECT 1 FROM learner_archives a WHERE a.org_id = e.org_id AND a.user_id = e.user_id)`,
      [orgId, courseId, lessons],
    );
    const result = { notified: 0, outsideWindow: 0, optedOut: 0 };
    for (const row of waiting.rows) {
      if (row.opted_out) {
        result.optedOut++;
        continue;
      }
      const lastSeen = await this.inbound.lastSeenAt(row.user_id);
      if (!lastSeen || Date.now() - new Date(lastSeen).getTime() > WINDOW_MS) {
        result.outsideWindow++;
        continue;
      }
      const { message } = await this.outbound.create({
        idempotencyKey: `newlessons:${row.id}:${lessons}:${randomUUID()}`,
        orgId,
        userId: row.user_id,
        enrollmentId: row.id,
        courseId,
        kind: 'system',
        messages: [{ text: `🎉 New lessons are ready in *${info.title}*!\n\nSend NEXT to continue.` }],
      });
      await this.jobs.enqueue({
        kind: 'outbound_send',
        dedupeKey: `outbound:${message.id}`,
        refType: 'outbound_messages',
        refId: message.id,
        payload: { messageId: message.id },
      });
      await query(this.db, 'UPDATE enrollments SET caught_up_at = NULL WHERE id = $1', [row.id]);
      result.notified++;
    }
    return result;
  }
}
