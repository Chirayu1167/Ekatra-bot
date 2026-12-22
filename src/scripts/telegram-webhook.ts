/**
 * Register the Telegram webhook (run once after deploying, and again if PUBLIC_BASE_URL changes):
 *   npm run telegram:webhook
 * Needs TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and PUBLIC_BASE_URL.
 */
import { setTelegramWebhook } from '../services/telegram.service';

async function main(): Promise<void> {
  const token = process.env['TELEGRAM_BOT_TOKEN'];
  const secret = process.env['TELEGRAM_WEBHOOK_SECRET'];
  const base = process.env['PUBLIC_BASE_URL'];
  if (!token || !secret || !base) {
    console.error('Set TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and PUBLIC_BASE_URL first.');
    process.exit(1);
  }
  const url = `${base.replace(/\/$/u, '')}/webhooks/telegram`;
  await setTelegramWebhook(token, url, secret, (u, init) => fetch(u, init));
  console.log(`Telegram webhook set to ${url}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
