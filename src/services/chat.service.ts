import { randomUUID } from 'node:crypto';
import { iso, query } from '../db/pg';
import type { PgDb } from '../db/pg';
import { BadRequestError, ConflictError, NotFoundError } from '../errors';
import { maskPhone } from '../logger';
import { isTelegramUser } from './telegram.service';
import type { InboundEventService } from './inboundEvents.service';
import type { JobService } from './jobs.service';
import type { OutboundService } from './outbound.service';

/**
 * Chat history for the admin console (ported from MicroLearn's "Chat History" page): every
 * learner of the organisation with their latest message, a "needs attention" filter for people
 * who asked for a person, the full conversation, and staff replies. A chat is addressed by the
 * learner's numeric id; phone numbers are always masked. Free-text replies follow WhatsApp's
 * 24-hour window (Telegram has none).
 */
const WINDOW_MS = 24 * 60 * 60 * 1000;
export const CHAT_REPLY_MAX = 1000;

export interface ChatSummary {
  id: number;
  name: string;
  phone: string;
  platform: 'whatsapp' | 'telegram';
  lastMessage: { direction: 'in' | 'out'; text: string; at: string } | null;
  needsAttention: boolean;
  windowOpen: boolean;
}
export interface ChatMessage {
  direction: 'in' | 'out';
  text: string;
  at: string;
  status: string;
}

interface ListRow {
  id: number;
  user_id: string;
  name: string | null;
  last_in_at: Date | string | null;
  last_in_text: string | null;
  last_out_at: Date | string | null;
  last_out_text: string | null;
  open_handoff: boolean;
}

const INBOUND_SCOPE = `(
  EXISTS (SELECT 1 FROM enrollments e WHERE e.org_id = $1 AND e.user_id = l.user_id)
  OR EXISTS (SELECT 1 FROM handoffs h WHERE h.org_id = $1 AND h.user_id = l.user_id)
  OR EXISTS (SELECT 1 FROM cohort_members m JOIN cohorts c ON c.id = m.cohort_id WHERE c.org_id = $1 AND m.user_id = l.user_id)
)`;

const outboundText = (messages: unknown): string =>
  (Array.isArray(messages) ? (messages as Array<{ text?: string }>) : []).map((m) => m.text ?? '').filter(Boolean).join('\n\n');

export class ChatService {
  constructor(
    private readonly db: PgDb,
    private readonly inbound: InboundEventService,
    private readonly outbound: OutboundService,
    private readonly jobs: JobService,
  ) {}

  /** Chats that have at least one message, newest activity first. */
  async list(
    orgId: number,
    opts: { search?: string; attention?: boolean; platform?: 'whatsapp' | 'telegram'; limit?: number; offset?: number } = {},
  ): Promise<{ chats: ChatSummary[]; total: number }> {
    const search = (opts.search ?? '').trim().slice(0, 60);
    const params: unknown[] = [orgId];
    const filters: string[] = [INBOUND_SCOPE];
    if (search) {
      params.push(`%${search.replace(/[\\%_]/gu, (c) => `\\${c}`)}%`);
      filters.push(`(l.name ILIKE $${params.length} OR l.user_id ILIKE $${params.length})`);
    }
    if (opts.platform === 'telegram') filters.push(`l.user_id LIKE 'telegram:%'`);
    if (opts.platform === 'whatsapp') filters.push(`l.user_id NOT LIKE 'telegram:%'`);
    if (opts.attention) filters.push(`EXISTS (SELECT 1 FROM handoffs h WHERE h.org_id = $1 AND h.user_id = l.user_id AND h.status = 'open')`);
    const where = filters.join(' AND ');
    const base = `
      FROM learners l
      LEFT JOIN LATERAL (SELECT body, created_at FROM inbound_events WHERE from_user = l.user_id ORDER BY created_at DESC, id DESC LIMIT 1) li ON true
      LEFT JOIN LATERAL (SELECT messages, created_at FROM outbound_messages WHERE user_id = l.user_id ORDER BY created_at DESC, id DESC LIMIT 1) lo ON true
      WHERE ${where} AND (li.created_at IS NOT NULL OR lo.created_at IS NOT NULL)`;
    const total = await query<{ n: string }>(this.db, `SELECT COUNT(*) AS n ${base}`, params);
    const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    const { rows } = await query<ListRow>(
      this.db,
      `SELECT l.id, l.user_id, l.name, li.created_at AS last_in_at, li.body AS last_in_text,
              lo.created_at AS last_out_at, lo.messages AS last_out_text,
              EXISTS (SELECT 1 FROM handoffs h WHERE h.org_id = $1 AND h.user_id = l.user_id AND h.status = 'open') AS open_handoff
       ${base}
       ORDER BY GREATEST(COALESCE(li.created_at, 'epoch'), COALESCE(lo.created_at, 'epoch')) DESC, l.id DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    return { chats: rows.map((r) => this.toSummary(r)), total: Number(total.rows[0]?.n ?? 0) };
  }

  async conversation(orgId: number, chatId: number, limit = 100): Promise<{ chat: ChatSummary; messages: ChatMessage[]; handoffId: number | null }> {
    const row = await this.mustGet(orgId, chatId);
    const messages = await this.messagesFor(row.user_id, Math.min(Math.max(limit, 1), 300));
    const handoff = await query<{ id: number }>(this.db, `SELECT id FROM handoffs WHERE org_id = $1 AND user_id = $2 AND status = 'open'`, [orgId, row.user_id]);
    return { chat: await this.summaryFor(orgId, row), messages, handoffId: handoff.rows[0] ? Number(handoff.rows[0].id) : null };
  }

  /** Staff reply. WhatsApp: only within 24 hours of the learner's last message. */
  async reply(orgId: number, chatId: number, text: string): Promise<{ messageId: number }> {
    const body = text.trim();
    if (!body) throw new BadRequestError('Write a message first');
    if (body.length > CHAT_REPLY_MAX) throw new BadRequestError(`A reply can be at most ${CHAT_REPLY_MAX} characters`);
    const row = await this.mustGet(orgId, chatId);
    const optedOut = await query(this.db, 'SELECT 1 FROM opt_outs WHERE user_id = $1', [row.user_id]);
    if ((optedOut.rowCount ?? 0) > 0) throw new ConflictError('This person has opted out and cannot be messaged');
    if (!isTelegramUser(row.user_id)) {
      const lastSeen = await this.inbound.lastSeenAt(row.user_id);
      if (!lastSeen || Date.now() - new Date(lastSeen).getTime() > WINDOW_MS) {
        throw new ConflictError('The 24-hour reply window has closed. WhatsApp only lets you reply within 24 hours of the learner’s last message.');
      }
    }
    const { message } = await this.outbound.create({
      idempotencyKey: `staff-chat:${chatId}:${randomUUID()}`,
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
      payload: { messageId: message.id },
    });
    return { messageId: message.id };
  }

  /** Mark the learner's "talk to a person" request as handled. */
  async resolve(orgId: number, chatId: number, adminId: number | null): Promise<void> {
    const row = await this.mustGet(orgId, chatId);
    const { rowCount } = await query(
      this.db,
      `UPDATE handoffs SET status = 'resolved', resolved_at = now(), resolved_by = $3
       WHERE org_id = $1 AND user_id = $2 AND status = 'open'`,
      [orgId, row.user_id, adminId],
    );
    if (rowCount === 0) throw new ConflictError('Nothing to resolve: this learner has no open request');
  }

  private async mustGet(orgId: number, chatId: number): Promise<ListRow> {
    const { rows } = await query<ListRow>(
      this.db,
      `SELECT l.id, l.user_id, l.name, NULL::timestamptz AS last_in_at, NULL::text AS last_in_text,
              NULL::timestamptz AS last_out_at, NULL::jsonb AS last_out_text, false AS open_handoff
       FROM learners l WHERE l.id = $2 AND ${INBOUND_SCOPE}`,
      [orgId, chatId],
    );
    const row = rows[0];
    if (!row) throw new NotFoundError('Chat not found');
    return row;
  }

  private async summaryFor(orgId: number, row: ListRow): Promise<ChatSummary> {
    const messages = await this.messagesFor(row.user_id, 1);
    const last = messages[messages.length - 1] ?? null;
    const open = await query(this.db, `SELECT 1 FROM handoffs WHERE org_id = $1 AND user_id = $2 AND status = 'open'`, [orgId, row.user_id]);
    return {
      id: Number(row.id),
      name: row.name ?? '',
      phone: maskPhone(row.user_id),
      platform: isTelegramUser(row.user_id) ? 'telegram' : 'whatsapp',
      lastMessage: last ? { direction: last.direction, text: last.text, at: last.at } : null,
      needsAttention: (open.rowCount ?? 0) > 0,
      windowOpen: await this.windowOpen(row.user_id),
    };
  }

  private toSummary(r: ListRow): ChatSummary {
    const inAt = r.last_in_at ? iso(r.last_in_at) : null;
    const outAt = r.last_out_at ? iso(r.last_out_at) : null;
    const lastIsIn = inAt !== null && (outAt === null || inAt >= outAt);
    const at = lastIsIn ? inAt : outAt;
    return {
      id: Number(r.id),
      name: r.name ?? '',
      phone: maskPhone(r.user_id),
      platform: isTelegramUser(r.user_id) ? 'telegram' : 'whatsapp',
      lastMessage: at
        ? { direction: lastIsIn ? 'in' : 'out', text: lastIsIn ? (r.last_in_text ?? '') : outboundText(r.last_out_text), at }
        : null,
      needsAttention: r.open_handoff === true,
      // In the list this is approximate (the last message was theirs, within 24 hours); the conversation view is exact.
      windowOpen: lastIsIn && inAt !== null && Date.now() - new Date(inAt).getTime() <= WINDOW_MS,
    };
  }

  private async windowOpen(userId: string): Promise<boolean> {
    if (isTelegramUser(userId)) return true;
    const lastSeen = await this.inbound.lastSeenAt(userId);
    return lastSeen !== undefined && Date.now() - new Date(lastSeen).getTime() <= WINDOW_MS;
  }

  private async messagesFor(userId: string, limit: number): Promise<ChatMessage[]> {
    const inbound = await query<{ body: string; created_at: Date | string }>(
      this.db,
      'SELECT body, created_at FROM inbound_events WHERE from_user = $1 ORDER BY created_at DESC, id DESC LIMIT $2',
      [userId, limit],
    );
    const outbound = await query<{ messages: unknown; status: string; created_at: Date | string }>(
      this.db,
      'SELECT messages, status, created_at FROM outbound_messages WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2',
      [userId, limit],
    );
    return [
      ...inbound.rows.map((r): ChatMessage => ({ direction: 'in', text: r.body, at: iso(r.created_at), status: 'received' })),
      ...outbound.rows.map((r): ChatMessage => ({ direction: 'out', text: outboundText(r.messages), at: iso(r.created_at), status: r.status })),
    ]
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-limit);
  }
}
