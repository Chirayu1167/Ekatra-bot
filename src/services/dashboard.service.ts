import { iso, query } from '../db/pg';
import type { PgDb } from '../db/pg';

/**
 * Staff overview / analytics (ported from MicroLearn's `staff_dashboard_summary`). One read-only
 * aggregate over this organisation's live tables: never mock data, and `null` (shown as "—")
 * when there is nothing to divide by, so an empty org never shows an invented number.
 */
export interface DashboardSummary {
  generatedAt: string;
  courses: { total: number; published: number; draft: number; archived: number };
  enrollments: {
    total: number;
    pending: number;
    active: number;
    paused: number;
    completed: number;
    learners: number;
    completionRate: number | null;
  };
  certificatesIssued: number;
  cohorts: number;
  optedOut: number;
  quiz: { answers: number; correct: number; correctRate: number | null };
  messages: {
    windowDays: number;
    total: number;
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    deliveryRate: number | null;
  };
  perCourse: {
    courseId: number;
    title: string;
    status: string;
    lessons: number;
    enrolled: number;
    active: number;
    completed: number;
    completionRate: number | null;
    averageProgress: number | null;
  }[];
  daily: { date: string; started: number; completed: number }[];
}

const num = (v: unknown): number => Number(v ?? 0);
const rate = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;

export const DASHBOARD_DAYS = 14;
export const MESSAGE_WINDOW_DAYS = 7;

export class DashboardService {
  constructor(private readonly db: PgDb) {}

  async summary(orgId: number, now: Date = new Date()): Promise<DashboardSummary> {
    const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T> => {
      const { rows } = await query<T>(this.db, sql, params);
      return (rows[0] ?? {}) as T;
    };

    const courses = await one(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE status = 'published') AS published,
              COUNT(*) FILTER (WHERE status = 'draft') AS draft,
              COUNT(*) FILTER (WHERE status = 'archived') AS archived
       FROM courses WHERE org_id = $1`,
      [orgId],
    );
    const enr = await one(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE status = 'pending') AS pending,
              COUNT(*) FILTER (WHERE status = 'active') AS active,
              COUNT(*) FILTER (WHERE status = 'paused') AS paused,
              COUNT(*) FILTER (WHERE status = 'completed') AS completed,
              COUNT(DISTINCT user_id) AS learners
       FROM enrollments WHERE org_id = $1 AND is_test = false`,
      [orgId],
    );
    const certs = await one(
      `SELECT COUNT(*) AS n FROM certificates cert
       JOIN enrollments e ON e.id = cert.enrollment_id WHERE e.org_id = $1 AND e.is_test = false`,
      [orgId],
    );
    const cohorts = await one('SELECT COUNT(*) AS n FROM cohorts WHERE org_id = $1', [orgId]);
    const optedOut = await one(
      `SELECT COUNT(DISTINCT e.user_id) AS n FROM enrollments e
       JOIN opt_outs o ON o.user_id = e.user_id WHERE e.org_id = $1 AND e.is_test = false`,
      [orgId],
    );
    const quiz = await one(
      `SELECT COUNT(*) AS answers, COUNT(*) FILTER (WHERE q.correct) AS correct
       FROM quiz_answers q JOIN enrollments e ON e.id = q.enrollment_id WHERE e.org_id = $1 AND e.is_test = false`,
      [orgId],
    );
    const since = new Date(now.getTime() - MESSAGE_WINDOW_DAYS * 86_400_000);
    const msgs = await one(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'read')) AS sent,
              COUNT(*) FILTER (WHERE status IN ('delivered', 'read')) AS delivered,
              COUNT(*) FILTER (WHERE status = 'read') AS read,
              COUNT(*) FILTER (WHERE status IN ('failed', 'dead_letter')) AS failed
       FROM outbound_messages WHERE org_id = $1 AND created_at >= $2`,
      [orgId, since],
    );

    const per = await query<Record<string, unknown>>(
      this.db,
      `SELECT c.id, c.title, c.status,
              (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lessons,
              COUNT(e.id) AS enrolled,
              COUNT(e.id) FILTER (WHERE e.status = 'active') AS active,
              COUNT(e.id) FILTER (WHERE e.status = 'completed') AS completed,
              AVG(LEAST(e.last_delivered_position::float /
                    NULLIF((SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id), 0), 1))
                FILTER (WHERE e.status <> 'pending') AS avg_progress
       FROM courses c LEFT JOIN enrollments e ON e.course_id = c.id AND e.is_test = false
       WHERE c.org_id = $1
       GROUP BY c.id ORDER BY enrolled DESC, c.id`,
      [orgId],
    );

    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    const first = new Date(dayStart.getTime() - (DASHBOARD_DAYS - 1) * 86_400_000);
    const started = await query<{ d: Date | string; n: string }>(
      this.db,
      `SELECT date_trunc('day', started_at AT TIME ZONE 'UTC') AS d, COUNT(*) AS n
       FROM enrollments WHERE org_id = $1 AND is_test = false AND status <> 'pending' AND started_at >= $2 GROUP BY 1`,
      [orgId, first],
    );
    const completed = await query<{ d: Date | string; n: string }>(
      this.db,
      `SELECT date_trunc('day', completed_at AT TIME ZONE 'UTC') AS d, COUNT(*) AS n
       FROM enrollments WHERE org_id = $1 AND is_test = false AND completed_at >= $2 GROUP BY 1`,
      [orgId, first],
    );
    const key = (d: Date | string) => iso(d).slice(0, 10);
    const startedBy = new Map(started.rows.map((r) => [key(r.d), num(r.n)]));
    const completedBy = new Map(completed.rows.map((r) => [key(r.d), num(r.n)]));
    const daily = Array.from({ length: DASHBOARD_DAYS }, (_, i) => {
      const date = new Date(first.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      return { date, started: startedBy.get(date) ?? 0, completed: completedBy.get(date) ?? 0 };
    });

    const quizAnswers = num(quiz['answers']);
    const sent = num(msgs['sent']);
    const enrollmentTotal = num(enr['total']) - num(enr['pending']);
    return {
      generatedAt: now.toISOString(),
      courses: {
        total: num(courses['total']),
        published: num(courses['published']),
        draft: num(courses['draft']),
        archived: num(courses['archived']),
      },
      enrollments: {
        total: num(enr['total']),
        pending: num(enr['pending']),
        active: num(enr['active']),
        paused: num(enr['paused']),
        completed: num(enr['completed']),
        learners: num(enr['learners']),
        completionRate: rate(num(enr['completed']), enrollmentTotal),
      },
      certificatesIssued: num(certs['n']),
      cohorts: num(cohorts['n']),
      optedOut: num(optedOut['n']),
      quiz: {
        answers: quizAnswers,
        correct: num(quiz['correct']),
        correctRate: rate(num(quiz['correct']), quizAnswers),
      },
      messages: {
        windowDays: MESSAGE_WINDOW_DAYS,
        total: num(msgs['total']),
        sent,
        delivered: num(msgs['delivered']),
        read: num(msgs['read']),
        failed: num(msgs['failed']),
        deliveryRate: rate(num(msgs['delivered']), sent),
      },
      perCourse: per.rows.map((r) => {
        const enrolled = num(r['enrolled']);
        const completedN = num(r['completed']);
        const started = enrolled; // pending rows count as enrolled but have made no progress
        return {
          courseId: num(r['id']),
          title: String(r['title']),
          status: String(r['status']),
          lessons: num(r['lessons']),
          enrolled,
          active: num(r['active']),
          completed: completedN,
          completionRate: rate(completedN, started),
          averageProgress: r['avg_progress'] == null ? null : Math.round(num(r['avg_progress']) * 1000) / 10,
        };
      }),
      daily,
    };
  }
}
