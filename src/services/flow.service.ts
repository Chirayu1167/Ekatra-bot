import { isUniqueViolation, iso, query, transactional } from '../db/pg';
import type { PgDb } from '../db/pg';
import { BadRequestError, ConflictError, NotFoundError } from '../errors';
import { maskPhone } from '../logger';
import { toCsv } from './csv';
import {
  advanceFlow,
  cleanSteps,
  normalizeKeyword,
  startFlow,
  validateFlow,
  type FlowAdvance,
  type FlowStep,
} from './flowEngine';

export interface FlowSummary {
  id: number;
  name: string;
  status: 'draft' | 'published';
  keywords: string[];
  stepCount: number;
  activeSessions: number;
  completedSessions: number;
  updatedAt: string;
}
export interface FlowDetail extends FlowSummary {
  steps: FlowStep[];
}
export interface FlowInput {
  name: string;
  keywords: string[];
  steps: FlowStep[];
}

const EXIT_WORDS = new Set(['exit', 'quit flow']);

interface FlowRow {
  id: number;
  org_id: number;
  name: string;
  status: 'draft' | 'published';
  steps: FlowStep[];
  updated_at: Date | string;
  keywords?: string[] | null;
  active?: number | string;
  completed?: number | string;
}

export class FlowService {
  constructor(private readonly db: PgDb) {}

  private async rows(orgId: number, id?: number): Promise<FlowRow[]> {
    const { rows } = await query<FlowRow>(
      this.db,
      `SELECT f.id, f.org_id, f.name, f.status, f.steps, f.updated_at,
              COALESCE((SELECT array_agg(k.keyword ORDER BY k.keyword) FROM flow_keywords k WHERE k.flow_id = f.id), '{}') AS keywords,
              (SELECT COUNT(*) FROM flow_sessions s WHERE s.flow_id = f.id AND s.status = 'active') AS active,
              (SELECT COUNT(*) FROM flow_sessions s WHERE s.flow_id = f.id AND s.status = 'completed') AS completed
       FROM flows f WHERE f.org_id = $1 AND ($2::bigint IS NULL OR f.id = $2)
       ORDER BY lower(f.name), f.id`,
      [orgId, id ?? null],
    );
    return rows;
  }

  private toSummary(r: FlowRow): FlowSummary {
    return {
      id: Number(r.id),
      name: r.name,
      status: r.status,
      keywords: r.keywords ?? [],
      stepCount: Array.isArray(r.steps) ? r.steps.length : 0,
      activeSessions: Number(r.active ?? 0),
      completedSessions: Number(r.completed ?? 0),
      updatedAt: iso(r.updated_at),
    };
  }

  async list(orgId: number): Promise<FlowSummary[]> {
    return (await this.rows(orgId)).map((r) => this.toSummary(r));
  }

  async get(orgId: number, id: number): Promise<FlowDetail> {
    const row = (await this.rows(orgId, id))[0];
    if (!row) throw new NotFoundError('Flow not found');
    return { ...this.toSummary(row), steps: row.steps };
  }

  private check(input: FlowInput): { name: string; keywords: string[]; steps: FlowStep[] } {
    const keywords = [...new Set(input.keywords.map(normalizeKeyword))].filter(Boolean);
    const problems = validateFlow(input.name, keywords, input.steps);
    if (problems.length > 0) throw new BadRequestError(problems.join(' '));
    return { name: input.name.trim().replace(/\s+/gu, ' '), keywords, steps: cleanSteps(input.steps) };
  }

  async create(orgId: number, input: FlowInput, adminId: number | null): Promise<FlowDetail> {
    const clean = this.check(input);
    try {
      const id = await transactional(this.db, async (tx) => {
        const { rows } = await query<{ id: number }>(
          tx,
          `INSERT INTO flows (org_id, name, steps, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
          [orgId, clean.name, JSON.stringify(clean.steps), adminId],
        );
        const flowId = Number((rows[0] as { id: number }).id);
        await this.saveKeywords(tx, orgId, flowId, clean.keywords);
        return flowId;
      });
      return this.get(orgId, id);
    } catch (err) {
      throw this.translate(err, clean.name);
    }
  }

  async update(orgId: number, id: number, input: FlowInput): Promise<FlowDetail> {
    await this.get(orgId, id);
    const clean = this.check(input);
    try {
      await transactional(this.db, async (tx) => {
        await query(tx, `UPDATE flows SET name = $3, steps = $4, updated_at = now() WHERE id = $1 AND org_id = $2`, [
          id, orgId, clean.name, JSON.stringify(clean.steps),
        ]);
        await this.saveKeywords(tx, orgId, id, clean.keywords);
        // Changing steps would leave in-flight conversations pointing at the wrong step.
        await query(tx, `UPDATE flow_sessions SET status = 'abandoned', updated_at = now() WHERE flow_id = $1 AND status = 'active'`, [id]);
      });
    } catch (err) {
      throw this.translate(err, clean.name);
    }
    return this.get(orgId, id);
  }

  async setPublished(orgId: number, id: number, published: boolean): Promise<FlowDetail> {
    const flow = await this.get(orgId, id);
    if (published) {
      if (flow.keywords.length === 0) throw new BadRequestError('Add at least one keyword before publishing, so learners can start this flow.');
      const problems = validateFlow(flow.name, flow.keywords, flow.steps);
      if (problems.length > 0) throw new BadRequestError(problems.join(' '));
    }
    await query(this.db, `UPDATE flows SET status = $3, updated_at = now() WHERE id = $1 AND org_id = $2`, [id, orgId, published ? 'published' : 'draft']);
    if (!published) {
      await query(this.db, `UPDATE flow_sessions SET status = 'abandoned', updated_at = now() WHERE flow_id = $1 AND status = 'active'`, [id]);
    }
    return this.get(orgId, id);
  }

  async remove(orgId: number, id: number): Promise<void> {
    const { rowCount } = await query(this.db, 'DELETE FROM flows WHERE id = $1 AND org_id = $2', [id, orgId]);
    if (rowCount === 0) throw new NotFoundError('Flow not found');
  }

  /** Completed conversations with their saved answers. Phones are masked. */
  async responses(orgId: number, id: number, limit = 200): Promise<{ keys: string[]; rows: Array<{ phone: string; name: string; completedAt: string; answers: Record<string, string> }> }> {
    const flow = await this.get(orgId, id);
    const { rows } = await query<{ user_id: string; name: string | null; answers: Record<string, string>; completed_at: Date | string }>(
      this.db,
      `SELECT s.user_id, l.name, s.answers, s.completed_at FROM flow_sessions s
       LEFT JOIN learners l ON l.user_id = s.user_id
       WHERE s.flow_id = $1 AND s.status = 'completed' ORDER BY s.completed_at DESC LIMIT $2`,
      [id, Math.min(Math.max(limit, 1), 1000)],
    );
    const keys = flow.steps.flatMap((s) => (s.type === 'ask' || s.type === 'choice' ? [s.saveAs] : []));
    return {
      keys,
      rows: rows.map((r) => ({ phone: maskPhone(r.user_id), name: r.name ?? '', completedAt: iso(r.completed_at), answers: r.answers })),
    };
  }

  async responsesCsv(orgId: number, id: number): Promise<string> {
    const { keys, rows } = await this.responses(orgId, id, 1000);
    return toCsv([['name', 'phone', 'completed_at', ...keys], ...rows.map((r) => [r.name, r.phone, r.completedAt, ...keys.map((k) => r.answers[k] ?? '')])]);
  }

  /**
   * Bot runtime. Returns null when this message is not part of a flow (the normal bot handles it).
   * An active conversation takes the message; otherwise an exact keyword starts a published flow.
   */
  async handleInbound(orgId: number, userId: string, text: string, learnerName: string): Promise<(FlowAdvance & { flowName: string }) | null> {
    const session = (
      await query<{ id: number; flow_id: number; step_index: number; answers: Record<string, string>; steps: FlowStep[]; status: string; name: string }>(
        this.db,
        `SELECT s.id, s.flow_id, s.step_index, s.answers, f.steps, f.status, f.name
         FROM flow_sessions s JOIN flows f ON f.id = s.flow_id
         WHERE s.org_id = $1 AND s.user_id = $2 AND s.status = 'active'`,
        [orgId, userId],
      )
    ).rows[0];

    if (session) {
      if (session.status !== 'published') {
        await query(this.db, `UPDATE flow_sessions SET status = 'abandoned', updated_at = now() WHERE id = $1`, [session.id]);
      } else if (EXIT_WORDS.has(normalizeKeyword(text))) {
        await query(this.db, `UPDATE flow_sessions SET status = 'abandoned', updated_at = now() WHERE id = $1`, [session.id]);
        return { messages: ['Okay, I\'ve stopped that. Send COURSES to see what you can learn.'], state: { stepIndex: 0, answers: {} }, done: true, handoff: false, flowName: session.name };
      } else {
        const result = advanceFlow(session.steps, { stepIndex: session.step_index, answers: session.answers }, text, learnerName);
        await query(
          this.db,
          `UPDATE flow_sessions SET step_index = $2, answers = $3, status = $4, updated_at = now(),
                  completed_at = CASE WHEN $4 = 'completed' THEN now() ELSE NULL END WHERE id = $1`,
          [session.id, result.state.stepIndex, JSON.stringify(result.state.answers), result.done ? 'completed' : 'active'],
        );
        return { ...result, flowName: session.name };
      }
    }

    const keyword = normalizeKeyword(text);
    if (!keyword) return null;
    const flow = (
      await query<{ id: number; name: string; steps: FlowStep[] }>(
        this.db,
        `SELECT f.id, f.name, f.steps FROM flow_keywords k JOIN flows f ON f.id = k.flow_id
         WHERE k.org_id = $1 AND k.keyword = $2 AND f.status = 'published'`,
        [orgId, keyword],
      )
    ).rows[0];
    if (!flow) return null;
    const result = startFlow(flow.steps, learnerName);
    await query(
      this.db,
      `INSERT INTO flow_sessions (flow_id, org_id, user_id, step_index, answers, status, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 = 'completed' THEN now() ELSE NULL END)`,
      [flow.id, orgId, userId, result.state.stepIndex, JSON.stringify(result.state.answers), result.done ? 'completed' : 'active'],
    );
    return { ...result, flowName: flow.name };
  }

  private async saveKeywords(tx: PgDb, orgId: number, flowId: number, keywords: string[]): Promise<void> {
    await query(tx, 'DELETE FROM flow_keywords WHERE flow_id = $1', [flowId]);
    for (const keyword of keywords) {
      await query(tx, 'INSERT INTO flow_keywords (org_id, keyword, flow_id) VALUES ($1, $2, $3)', [orgId, keyword, flowId]);
    }
  }

  private translate(err: unknown, name: string): unknown {
    if (isUniqueViolation(err)) {
      const detail = String((err as { constraint?: string }).constraint ?? '');
      return new ConflictError(
        detail.includes('keyword') || detail.includes('flow_keywords')
          ? 'One of those keywords is already used by another flow.'
          : `A flow named "${name}" already exists.`,
      );
    }
    return err;
  }
}
