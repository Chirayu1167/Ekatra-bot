import express, { Router } from 'express';
import { maskPhone, type Logger } from '../logger';
import type { InboundEventService } from '../services/inboundEvents.service';
import type { JobService } from '../services/jobs.service';
import { parseTelegramUpdate, secretMatches, TELEGRAM_PREFIX } from '../services/telegram.service';

export interface TelegramRouterOptions {
  inbound: InboundEventService;
  jobs: JobService;
  logger: Logger;
  /** Shared secret Telegram echoes in `X-Telegram-Bot-Api-Secret-Token`. */
  secret: string;
}

/**
 * Telegram webhook. Same durable pattern as WhatsApp: verify, store the raw event (idempotent on
 * the update id), enqueue a job, answer 200. The worker builds and sends the reply.
 * Anything we do not handle (groups, stickers, edits) is acknowledged and dropped so Telegram
 * never retries it.
 */
export function createTelegramRouter({ inbound, jobs, logger, secret }: TelegramRouterOptions): Router {
  const router = Router();
  router.post('/', express.json({ limit: '64kb' }), async (req, res) => {
    if (!secretMatches(secret, req.header('x-telegram-bot-api-secret-token'))) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Invalid secret' } });
      return;
    }
    const parsed = parseTelegramUpdate(req.body);
    if (!parsed) {
      res.status(200).json({ ok: true });
      return;
    }
    const userId = `${TELEGRAM_PREFIX}${parsed.chatId}`;
    const messageSid = `tg-${parsed.updateId}`;
    logger.info('telegram.message.received', { messageSid, from: maskPhone(userId), bodyLength: parsed.text.length });
    await inbound.transaction(async (tx) => {
      await inbound.accept(
        { messageSid, fromUser: userId, toUser: `${TELEGRAM_PREFIX}bot`, body: parsed.text, raw: { update_id: parsed.updateId } },
        tx,
      );
      await jobs.enqueue(
        { kind: 'inbound_process', dedupeKey: messageSid, refType: 'inbound_events', payload: { messageSid } },
        tx,
      );
    });
    res.status(200).json({ ok: true });
  });
  return router;
}
