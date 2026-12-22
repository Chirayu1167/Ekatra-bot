import { randomUUID } from 'node:crypto';
import { isUniqueViolation, iso, query } from '../db/pg';
import type { PgDb } from '../db/pg';
import { BadRequestError, ConflictError, NotFoundError } from '../errors';
import { maskPhone } from '../logger';
import type { InboundEventService } from './inboundEvents.service';
import type { JobService } from './jobs.service';
import type { OutboundService } from './outbound.service';

/**
 * "Talk to a person" requests and the staff inbox (ported from MicroLearn's help menu and chat
 * inbox). While a request is open the bot stays quiet for that learner so staff and bot never
 * talk over each other; the learner (or staff) can hand the chat back. A staff reply is
 * ordinary free text, so it can only reach a learner who wrote in during the last 24 hours.
 */
const WINDOW_MS = 24 * 60 * 60 * 1000;
export const HANDOFF_REPLY_MAX = 1000;

export interface HandoffSummary {
  id: number;
  status: 'open' | 'resolved';
  phone: string;
  name: string;
  reason: string;
  requestedAt: string;
  resolvedAt: string | null;
  lastMessage: { direction: 'in' | 'out'; text: string; at: string } | null;
  windowOpen: boolean;
}

export interface ConversationMessage {
  direction: 'in' | 'out';
  text: string;
  at: string;
  status: string;
}

interface HandoffRow {
  id: number;
  org_id: number;
  user_id: string;
  status: 'open' | 'resolved';
  reason: string;
  requested_at: Date | string;
  resolved_at: Date | string | null;
}

export class HandoffService {
  constructor(
    private readonly db: PgDb,
    private readonly inbound: InboundEventService,
    private readonly outbound: OutboundService,
    private readonly jobs: JobService,
  ) {}

  async hasOpen(orgId: number, userId: string): Promise<boolean> {
    const { rowCount } = await query(
      this.db,
      `SELECT 1 FROM handoffs WHERE org_id = $1 AND user_id = $2 AND status = 'open'`,
      [orgId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Open a request. Asking twice does not create a second one. */
  async open(orgId: number, userId: string, reason = ''): Promise<{ id: number; created: boolean }> {
    // The chat list is built from learners, so the requester must have a learner row.
    await query(this.db, `INSERT INTO learners (user_id, name) VALUES ($1, '') ON CONFLICT (user_id) DO NOTHING`, [userId]);
    try {
      const { rows } = await query<{ id: number }>(
        this.db,
        `INSERT INTO handoffs (org_id, user_id, reason) VALUES ($1, $2, $3) RETURNING id`,
        [orgId, userId, reason.slice(0, 200)],
      );
      return { id: (rows[0] as { id: number }).id, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const { rows } = await query<{ id: number }>(
        this.db,
        `SELECT id FROM handoffs WHERE org_id = $1 AND user_id = $2 AND status = 'open'`,
        [orgId, userId],
      );
      return { id: (rows[0] as { id: number }).id, created: false };
    }
  }

  /** The learner hands the chat back to the bot (types BOT). */
  async closeForUser(orgId: number, userId: string): Promise<boolean> {
    const { rowCount } = await query(
      this.db,
      `UPDATE handoffs SET status = 'resolved', resolved_at = now()
       WHERE org_id = $1 AND user_id = $2 AND status = 'open'`,
      [orgId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  async resolve(orgId: number, id: number, adminId: number | null): Promise<void> {
    const { rowCount } = await query(
      this.db,
      `UPDATE handoffs SET status = 'resolved', resolved_at = now(), resolved_by = $3
       WHERE id = $1 AND org_id = $2 AND status = 'open'`,
      [id, orgId, adminId],
    );
    if (rowCount === 0) {
      await this.mustGet(orgId, id);
      throw new ConflictError('This request is already resolved');
    }
  }

  async list(orgId: number, status: 'open' | 'resolved' | 'all' = 'open', limit = 50): Promise<HandoffSummary[]> {
    const { rows } = await query<HandoffRow & { name: string | null }>(
      this.db,
      `SELECT h.*, l.name FROM handoffs h LEFT JOIN learners l ON l.user_id = h.user_id
       WHERE h.org_id = $1 AND ($2 = 'all' OR h.status = $2)
       ORDER BY (h.status = 'open') DESC, h.requested_at DESC LIMIT $3`,
      [orgId, status, Math.min(Math.max(limit, 1), 100)],
    );
    const out: HandoffSummary[] = [];
    for (const row of rows) {
      const messages = await this.messagesFor(row.user_id, orgId, 1);
      out.push(await this.toSummary(row, row.name ?? '', messages[messages.length - 1] ?? null));
    }
    return out;
  }

  async conversation(orgId: number, id: number, limit = 60): Promise<{ handoff: HandoffSummary; messages: ConversationMessage[] }> {
    const row = await this.mustGet(orgId, id);
    const name = (
      await query<{ name: string | null }>(this.db, 'SELECT name FROM learners WHERE user_id = $1', [row.user_id])
    ).rows[0]?.name;
    const messages = await this.messagesFor(row.user_id, orgId, Math.min(Math.max(limit, 1), 200));
    return { handoff: await this.toSummary(row, name ?? '', messages[messages.length - 1] ?? null), messages };
  }

  /** Staff reply. Free text, so the 24-hour window applies. */
  async reply(orgId: number, id: number, text: string, adminId: number | null): Promise<{ messageId: number }> {
    const body = text.trim();
    if (!body) throw new BadRequestError('Write a message first');
    if (body.length > HANDOFF_REPLY_MAX) throw new BadRequestError(`A reply can be at most ${HANDOFF_REPLY_MAX} characters`);
    const row = await this.mustGet(orgId, id);
    if (row.status !== 'open') throw new ConflictError('This request is resolved. Reopen the chat by asking the learner to send HUMAN.');
    const optedOut = await query(this.db, 'SELECT 1 FROM opt_outs WHERE user_id = $1', [row.user_id]);
    if ((optedOut.rowCount ?? 0) > 0) throw new ConflictError('This person has opted out and cannot be messaged');
    const lastSeen = await this.inbound.lastSeenAt(row.user_id);
    if (!lastSeen || Date.now() - new Date(lastSeen).getTime() > WINDOW_MS) {
      throw new ConflictError('The 24-hour reply window has closed. WhatsApp only lets you reply within 24 hours of the learner’s last message.');
    }
    const { message } = await this.outbound.create({
      idempotencyKey: `staff:${id}:${randomUUID()}`,
      orgId,
      userId: row.user_id,
      kind: 'system',
      messages: [{ text: body }],
    });
    await this.jobs.enqueue({
      kind: 'outbound_send',
      dedupeKey: `outbound:${message.id}`,
      refType: 'outbound_messages',
      refId: message.id,
      payload: { messageId: message.id, staffAdminId: adminId },
    });
    return { messageId: message.id };
  }

  private async mustGet(orgId: number, id: number): Promise<HandoffRow> {
    const { rows } = await query<HandoffRow>(this.db, 'SELECT * FROM handoffs WHERE id = $1 AND org_id = $2', [id, orgId]);
    const row = rows[0];
    if (!row) throw new NotFoundError('Request not found');
    return row;
  }

  private async toSummary(row: HandoffRow, name: string, last: ConversationMessage | null): Promise<HandoffSummary> {
    const lastSeen = await this.inbound.lastSeenAt(row.user_id);
    return {
      id: row.id,
      status: row.status,
      phone: maskPhone(row.user_id),
      name,
      reason: row.reason,
      requestedAt: iso(row.requested_at),
      resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
      lastMessage: last ? { direction: last.direction, text: last.text, at: last.at } : null,
      windowOpen: lastSeen !== undefined && Date.now() - new Date(lastSeen).getTime() <= WINDOW_MS,
    };
  }

  /** Oldest-first merge of what the learner wrote and what we sent. */
  private async messagesFor(userId: string, orgId: number, limit: number): Promise<ConversationMessage[]> {
    const inbound = await query<{ body: string; created_at: Date | string }>(
      this.db,
      `SELECT body, created_at FROM inbound_events WHERE from_user = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [userId, limit],
    );
    const outbound = await query<{ messages: Array<{ text?: string }>; status: string; created_at: Date | string }>(
      this.db,
      `SELECT messages, status, created_at FROM outbound_messages
       WHERE user_id = $1 AND (org_id = $2 OR org_id IS NULL) ORDER BY created_at DESC, id DESC LIMIT $3`,
      [userId, orgId, limit],
    );
    const merged: ConversationMessage[] = [
      ...inbound.rows.map((r): ConversationMessage => ({ direction: 'in', text: r.body, at: iso(r.created_at), status: 'received' })),
      ...outbound.rows.map((r): ConversationMessage => ({
        direction: 'out',
        text: (Array.isArray(r.messages) ? r.messages : []).map((m) => m.text ?? '').filter(Boolean).join('\n\n'),
        at: iso(r.created_at),
        status: r.status,
      })),
    ];
    return merged.sort((a, b) => a.at.localeCompare(b.at)).slice(-limit);
  }
}
