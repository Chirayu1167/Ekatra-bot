# Channels and payments: Telegram, web learning page, Stripe, WhatsApp templates

All four are optional and **off until their environment variables are set**. Set variables on the API service **and** the worker service (the worker sends messages and runs the bot).

## Telegram
1. In Telegram, talk to **@BotFather** → `/newbot` → copy the token.
2. Set `TELEGRAM_BOT_TOKEN` (the token) and `TELEGRAM_WEBHOOK_SECRET` (any 16–256 characters: letters, digits, `_`, `-`) and make sure `PUBLIC_BASE_URL` is your public https URL.
3. Redeploy, then run once: `npm run telegram:webhook` (or `npm run telegram:webhook:prod` from the built image). It registers `PUBLIC_BASE_URL/webhooks/telegram` with Telegram.
4. Open your bot in Telegram and send `/start`.

A Telegram learner is stored as `telegram:<chat id>` and uses the same bot, flows, inbox, scheduler, certificates and broadcasts as a WhatsApp learner. Differences: no button templates (learners type the commands, the bot already shows them), and Telegram has no 24-hour window or template rules. Only private chats are handled.

## Web learning page
Set `PORTAL_SECRET` (16+ characters; if unset, `CERTIFICATE_SECRET` is used) and `PUBLIC_BASE_URL`. A learner sends **LINK** (or WEB) to the bot and gets a personal link (valid 30 days) to `/learn/<token>`: progress, the lessons so far, Next lesson, quiz answers, pause/resume, certificate and a course list. The page only renders what the bot answers, so quiz rules, day pacing, ongoing programs and payments behave exactly as in chat. Treat the link like a password; it is only ever sent to the learner's own chat.

## Paid courses (Stripe Checkout)
1. Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (and `PUBLIC_BASE_URL`).
2. In the Stripe dashboard add a webhook endpoint `PUBLIC_BASE_URL/webhooks/stripe` for the events `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `checkout.session.expired`; copy its signing secret into `STRIPE_WEBHOOK_SECRET`.
3. In the console: Courses → a course → Program tools → **Price** (and currency). Empty = free. Minimum 50 in the smallest unit (e.g. ₹0.50).
4. A learner who starts a paid course gets a Checkout link in chat. Access is granted **only** when Stripe's signed webhook says the payment is paid; replays are harmless. They then send `START COURSE`. Payments page lists every payment (phones masked). Admin-enrolled learners do not pay.

## WhatsApp templates (Twilio Content API)
Console → **Templates**: list templates with their WhatsApp approval status, create a text template (`{{1}}`, `{{2}}` variables with example values), and submit it for approval (Utility / Marketing / Authentication). Uses the existing `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN`. In **Broadcasts**, choose any approved template for recipients outside the 24-hour window and fill in each variable; `{first_name}` and `{name}` are personalized per learner. `TWILIO_CONTENT_SID_BROADCAST` remains an optional default when no template is selected.

## Environment variables
| Variable | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | Telegram channel |
| `PORTAL_SECRET` | Signs web learning-page links (falls back to `CERTIFICATE_SECRET`) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Paid courses |
