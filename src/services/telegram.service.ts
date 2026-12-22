import { timingSafeEqual } from 'node:crypto';
import type { Logger } from '../logger';
import type { OutgoingWhatsAppMessage, SendResult } from '../types/whatsapp';
import type { WhatsAppSender } from './whatsapp.service';

/**
 * Telegram channel. A Telegram learner is the user id `telegram:<chat id>`; everything after the
 * webhook (durable inbound, bot, flows, handoff, scheduler, broadcasts) is the same code path as
 * WhatsApp. Only the two ends differ: the webhook below, and the sender that
 * `RoutingSender` picks for `telegram:` ids.
 */
export const TELEGRAM_PREFIX = 'telegram:';
export const isTelegramUser = (userId: string): boolean => userId.startsWith(TELEGRAM_PREFIX);

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

export interface TelegramInbound {
  updateId: number;
  chatId: number;
  text: string;
}

/** A private text message, or null for anything we ignore (groups, edits, stickers…). */
export function parseTelegramUpdate(update: unknown): TelegramInbound | null {
  const u = update as { update_id?: unknown; message?: { chat?: { id?: unknown; type?: unknown }; text?: unknown } };
  if (typeof u?.update_id !== 'number') return null;
  const chat = u.message?.chat;
  if (!chat || chat.type !== 'private' || typeof chat.id !== 'number') return null;
  const text = typeof u.message?.text === 'string' ? u.message.text : '';
  if (!text.trim()) return null;
  // "/start" and "/start@botname" are what Telegram sends when someone opens the bot.
  const cleaned = /^\/start(@\w+)?(\s|$)/u.test(text) ? 'hi' : text.replace(/^\/(\w+)(@\w+)?/u, '$1');
  return { updateId: u.update_id, chatId: chat.id, text: cleaned.trim() };
}

/** Constant-time comparison for the webhook secret header. */
export function secretMatches(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

const MEDIA_METHOD: Array<[RegExp, string, string]> = [
  [/\.(jpe?g|png|webp)(\?|$)/iu, 'sendPhoto', 'photo'],
  [/\.(mp4|mov)(\?|$)/iu, 'sendVideo', 'video'],
  [/\.(mp3|m4a|ogg|oga|wav)(\?|$)/iu, 'sendAudio', 'audio'],
];

export class TelegramSender implements WhatsAppSender {
  constructor(
    private readonly token: string,
    private readonly fetchFn: FetchLike,
    private readonly logger: Logger,
  ) {}

  async sendWhatsAppMessage(message: OutgoingWhatsAppMessage): Promise<SendResult> {
    if (!isTelegramUser(message.to)) throw new Error('not a Telegram recipient');
    // Twilio button templates do not exist on Telegram: throwing makes the delivery layer send
    // the plain-text fallback (with the typed command) instead.
    if (message.contentSid) throw new Error('button templates are not available on Telegram');
    const chatId = message.to.slice(TELEGRAM_PREFIX.length);
    const media = message.mediaUrl ? MEDIA_METHOD.find(([re]) => re.test(message.mediaUrl ?? '')) : undefined;
    const method = message.mediaUrl ? (media?.[1] ?? 'sendDocument') : 'sendMessage';
    const payload: Record<string, unknown> = { chat_id: chatId };
    if (message.mediaUrl) {
      payload[media?.[2] ?? 'document'] = message.mediaUrl;
      if (message.body) payload['caption'] = message.body.slice(0, 1024);
    } else {
      payload['text'] = message.body || ' ';
      payload['disable_web_page_preview'] = false;
    }
    const response = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: { message_id?: number }; description?: string };
    if (!response.ok || body.ok !== true) {
      this.logger.warn('telegram.send.failed', { status: response.status });
      throw new Error(`telegram ${method} failed: ${body.description ?? response.status}`);
    }
    return { sid: `tg:${chatId}:${body.result?.message_id ?? Date.now()}` };
  }
}

/** Sends `telegram:` recipients through Telegram and everyone else through the WhatsApp sender. */
export class RoutingSender implements WhatsAppSender {
  constructor(
    private readonly whatsapp: WhatsAppSender,
    private readonly telegram: WhatsAppSender | undefined,
  ) {}

  sendWhatsAppMessage(message: OutgoingWhatsAppMessage): Promise<SendResult> {
    if (isTelegramUser(message.to)) {
      if (!this.telegram) return Promise.reject(new Error('Telegram is not configured'));
      return this.telegram.sendWhatsAppMessage(message);
    }
    return this.whatsapp.sendWhatsAppMessage(message);
  }
}

/** Register the webhook with Telegram (used by `npm run telegram:webhook`). */
export async function setTelegramWebhook(token: string, url: string, secret: string, fetchFn: FetchLike): Promise<void> {
  const response = await fetchFn(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, secret_token: secret, allowed_updates: ['message'], drop_pending_updates: false }),
  });
  const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
  if (!response.ok || body.ok !== true) throw new Error(`setWebhook failed: ${body.description ?? response.status}`);
}
