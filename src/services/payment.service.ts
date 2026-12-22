import { createHmac, timingSafeEqual } from 'node:crypto';
import { iso, query, transactional } from '../db/pg';
import type { PgDb } from '../db/pg';
import { BadRequestError, ConflictError, NotFoundError } from '../errors';
import type { FetchLike } from './telegram.service';

/**
 * Paid courses through Stripe Checkout, using Stripe's REST API directly (no SDK).
 *  - a learner asking to start a paid course gets a one-time Checkout link in chat;
 *  - the signed webhook (checkout.session.completed, payment_status "paid") marks the payment
 *    paid and creates the pending enrollment, so the learner can then start the course;
 *  - replayed webhooks are harmless: the session id is unique and enrollment creation is guarded.
 */
export const CURRENCIES = new Set(['inr', 'usd', 'eur', 'gbp', 'aed', 'sgd', 'aud', 'cad']);
export const MAX_PRICE_CENTS = 100_000_000;
const TOLERANCE_SECONDS = 300;

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  publicBaseUrl: string;
}

export interface PaymentRow {
  id: number;
  courseId: number;
  courseTitle: string;
  phone: string;
  amountCents: number;
  currency: string;
  status: 'pending' | 'paid' | 'expired';
  createdAt: string;
  paidAt: string | null;
}

/** Verify a `Stripe-Signature` header: `t=<unix>,v1=<hmac sha256 of "<t>.<raw body>">`. */
export function verifyStripeSignature(rawBody: Buffer, header: string | undefined, secret: string, nowMs = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const [k, ...v] = kv.trim().split('=');
      return [k, v.join('=')] as const;
    }),
  );
  const timestamp = parts['t'];
  const signatures = header.split(',').filter((kv) => kv.trim().startsWith('v1=')).map((kv) => kv.trim().slice(3));
  if (!timestamp || signatures.length === 0 || !/^\d+$/u.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return signatures.some((sig) => sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
}

export class PaymentService {
  constructor(
    private readonly db: PgDb,
    private readonly config: StripeConfig | undefined,
    private readonly fetchFn: FetchLike,
  ) {}

  get enabled(): boolean {
    return this.config !== undefined;
  }

  async setPrice(orgId: number, courseId: number, priceCents: number | null, currency?: string): Promise<void> {
    if (priceCents !== null && (!Number.isInteger(priceCents) || priceCents < 0 || priceCents > MAX_PRICE_CENTS)) {
      throw new BadRequestError('Price must be a whole number of the smallest currency unit (for example paise or cents)');
    }
    const cur = currency?.toLowerCase();
    if (cur !== undefined && !CURRENCIES.has(cur)) throw new BadRequestError(`Currency must be one of: ${[...CURRENCIES].join(', ')}`);
    if (priceCents !== null && priceCents > 0 && priceCents < 50) {
      throw new BadRequestError('Stripe needs a price of at least 50 (smallest currency unit)');
    }
    const { rowCount } = await query(
      this.db,
      'UPDATE courses SET price_cents = $1, currency = COALESCE($2, currency), updated_at = now() WHERE id = $3 AND org_id = $4',
      [priceCents === 0 ? null : priceCents, cur ?? null, courseId, orgId],
    );
    if (rowCount === 0) throw new NotFoundError('Course not found');
  }

  /** The course price, or null when it is free. */
  async priceOf(orgId: number, courseId: number): Promise<{ cents: number; currency: string; title: string } | null> {
    const { rows } = await query<{ price_cents: number | null; currency: string; title: string }>(
      this.db,
      'SELECT price_cents, currency, title FROM courses WHERE id = $1 AND org_id = $2',
      [courseId, orgId],
    );
    const row = rows[0];
    if (!row || !row.price_cents || row.price_cents <= 0) return null;
    return { cents: Number(row.price_cents), currency: row.currency, title: row.title };
  }

  async hasPaid(orgId: number, userId: string, courseId: number): Promise<boolean> {
    const { rowCount } = await query(
      this.db,
      `SELECT 1 FROM payments WHERE org_id = $1 AND user_id = $2 AND course_id = $3 AND status = 'paid'`,
      [orgId, userId, courseId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Create a one-time Checkout link for this learner and course. */
  async createCheckoutLink(orgId: number, userId: string, courseId: number): Promise<string> {
    if (!this.config) throw new ConflictError('Payments are not set up');
    const price = await this.priceOf(orgId, courseId);
    if (!price) throw new BadRequestError('This course is free');
    const base = this.config.publicBaseUrl.replace(/\/$/u, '');
    const form = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': price.currency,
      'line_items[0][price_data][unit_amount]': String(price.cents),
      'line_items[0][price_data][product_data][name]': price.title.slice(0, 120),
      success_url: `${base}/pay/success`,
      cancel_url: `${base}/pay/cancelled`,
      client_reference_id: `${orgId}:${courseId}`,
      'metadata[org_id]': String(orgId),
      'metadata[course_id]': String(courseId),
      'metadata[user_id]': userId,
    });
    const response = await this.fetchFn('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const body = (await response.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
    if (!response.ok || !body.id || !body.url) throw new Error(`Stripe checkout failed: ${body.error?.message ?? response.status}`);
    await query(
      this.db,
      `INSERT INTO payments (org_id, user_id, course_id, stripe_session_id, amount_cents, currency)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (stripe_session_id) DO NOTHING`,
      [orgId, userId, courseId, body.id, price.cents, price.currency],
    );
    return body.url;
  }

  /**
   * Handle a verified webhook event. Returns what happened, so the caller can message the learner.
   * Only `checkout.session.completed` with `payment_status = paid` grants access.
   */
  async handleEvent(event: unknown): Promise<{ granted: boolean; orgId?: number; userId?: string; courseId?: number }> {
    const e = event as { type?: string; data?: { object?: { id?: string; payment_status?: string } } };
    const session = e.data?.object;
    if (!session?.id) return { granted: false };
    if (e.type === 'checkout.session.expired') {
      await query(this.db, `UPDATE payments SET status = 'expired' WHERE stripe_session_id = $1 AND status = 'pending'`, [session.id]);
      return { granted: false };
    }
    if (e.type !== 'checkout.session.completed' && e.type !== 'checkout.session.async_payment_succeeded') return { granted: false };
    if (session.payment_status !== 'paid') return { granted: false };
    return transactional(this.db, async (tx) => {
      const { rows } = await query<{ id: number; org_id: number; user_id: string; course_id: number; status: string }>(
        tx,
        'SELECT id, org_id, user_id, course_id, status FROM payments WHERE stripe_session_id = $1 FOR UPDATE',
        [session.id],
      );
      const payment = rows[0];
      if (!payment) return { granted: false }; // a session we did not create
      const orgId = Number(payment.org_id);
      const courseId = Number(payment.course_id);
      const firstTime = payment.status !== 'paid';
      if (firstTime) {
        await query(tx, `UPDATE payments SET status = 'paid', paid_at = now() WHERE id = $1`, [payment.id]);
      }
      const existing = await query(tx, 'SELECT 1 FROM enrollments WHERE org_id = $1 AND user_id = $2 AND course_id = $3', [orgId, payment.user_id, courseId]);
      if ((existing.rowCount ?? 0) === 0) {
        await query(tx, `INSERT INTO learners (user_id, name) VALUES ($1, '') ON CONFLICT (user_id) DO NOTHING`, [payment.user_id]);
        await query(
          tx,
          `INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position, consent_at, consent_source)
           VALUES ($1, $2, $3, 'pending', 0, now(), 'whatsapp_bot')`,
          [orgId, payment.user_id, courseId],
        );
      }
      return { granted: firstTime, orgId, userId: payment.user_id, courseId };
    });
  }

  async list(orgId: number, limit = 100): Promise<PaymentRow[]> {
    const { rows } = await query<{
      id: number; course_id: number; title: string; user_id: string; amount_cents: number; currency: string;
      status: 'pending' | 'paid' | 'expired'; created_at: Date | string; paid_at: Date | string | null;
    }>(
      this.db,
      `SELECT p.id, p.course_id, c.title, p.user_id, p.amount_cents, p.currency, p.status, p.created_at, p.paid_at
       FROM payments p JOIN courses c ON c.id = p.course_id
       WHERE p.org_id = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT $2`,
      [orgId, Math.min(Math.max(limit, 1), 200)],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      courseId: Number(r.course_id),
      courseTitle: r.title,
      phone: maskId(r.user_id),
      amountCents: Number(r.amount_cents),
      currency: r.currency,
      status: r.status,
      createdAt: iso(r.created_at),
      paidAt: r.paid_at ? iso(r.paid_at) : null,
    }));
  }
}

const maskId = (userId: string): string => (userId.length <= 4 ? '****' : `${userId.slice(0, userId.indexOf(':') + 1)}***${userId.slice(-4)}`);
