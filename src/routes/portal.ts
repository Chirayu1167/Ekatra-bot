import express, { Router } from 'express';
import type { CourseBot } from '../bot/courseBot';
import type { Logger } from '../logger';
import type { CourseService } from '../services/course.service';
import type { EnrollmentService } from '../services/enrollment.service';
import { chatToHtml, escapeHtml, verifyPortalToken } from '../services/portal';

export interface PortalRouterOptions {
  bot: CourseBot;
  courses: CourseService;
  enrollments: EnrollmentService;
  secret: string;
  logger: Logger;
}

const PAGE_CSS = `:root{--blue:#0056D2;--ink:#0F1114;--muted:#6A7380;--line:#D5E3FA;--bg:#F0F6FF;--card:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#EEF2F7;--muted:#9AA5B4;--line:#2A3038;--bg:#0F1114;--card:#171A1F;--blue:#7FB0FF}}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5}
main{max-width:640px;margin:0 auto;padding:20px 16px 60px}h1{font-size:20px;margin:8px 0 16px}h2{font-size:16px;margin:0 0 8px}
.brand{font-size:12px;font-weight:800;letter-spacing:.3em;color:var(--blue)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:0 0 14px}
.msg{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--blue);border-radius:8px;padding:12px;margin:0 0 10px}
.muted{color:var(--muted);font-size:13px}.bar{height:8px;background:var(--line);border-radius:99px;overflow:hidden;margin:8px 0}.bar>i{display:block;height:100%;background:var(--blue)}
button{font:inherit;cursor:pointer;border:0;border-radius:8px;padding:10px 16px;background:var(--blue);color:#fff;font-weight:600;margin:4px 6px 4px 0}
button.alt{background:transparent;color:var(--blue);border:1px solid var(--blue)}
details{margin:6px 0}summary{cursor:pointer;font-weight:600}img{max-width:100%;border-radius:8px}`;

const layout = (title: string, body: string) =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style></head><body><main><div class="brand">EKATRA</div>${body}</main></body></html>`;

const isImage = (url: string) => /\.(jpe?g|png|gif|webp)(\?|$)/iu.test(url);

function renderMessage(text: string, mediaUrl?: string): string {
  const media = mediaUrl
    ? isImage(mediaUrl)
      ? `<p><img alt="" src="${escapeHtml(mediaUrl)}" loading="lazy"></p>`
      : `<p><a href="${escapeHtml(mediaUrl)}" target="_blank" rel="noopener noreferrer">Open attachment</a></p>`
    : '';
  return `<div class="msg">${chatToHtml(text)}${media}</div>`;
}

const form = (token: string, action: string, value: string, label: string, alt = false) =>
  `<form method="post" action="/learn/${escapeHtml(token)}" style="display:inline"><input type="hidden" name="action" value="${escapeHtml(action)}"><input type="hidden" name="value" value="${escapeHtml(value)}"><button type="submit"${alt ? ' class="alt"' : ''}>${escapeHtml(label)}</button></form>`;

/**
 * The web learning page (a skin over the WhatsApp bot). Every action is sent to the same bot
 * the chat uses, so quiz rules, day pacing, ongoing programs, payments and certificates behave
 * identically. The page only renders what the bot answers.
 */
export function createPortalRouter({ bot, courses, enrollments, secret, logger }: PortalRouterOptions): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    next();
  });

  const invalid = (res: express.Response) =>
    res.status(404).type('html').send(layout('Link expired', '<div class="card"><h1>This link has expired</h1><p class="muted">Send LINK to the bot on WhatsApp or Telegram to get a new one.</p></div>'));

  async function render(token: string, userId: string, orgId: number, replies: Array<{ text: string; mediaUrl?: string }>): Promise<string> {
    const active = await enrollments.findActive(orgId, userId);
    const latest = active ?? (await enrollments.listForUser(orgId, userId, 5))[0];
    const published = (await courses.listCourses(orgId, { status: 'published' })).filter((c) => c.lessonCount > 0);
    const parts: string[] = ['<h1>Your learning page</h1>'];
    for (const reply of replies) parts.push(renderMessage(reply.text, reply.mediaUrl));

    if (latest) {
      const pct = latest.lessonCount > 0 ? Math.min(100, Math.round((latest.lastDeliveredPosition / latest.lessonCount) * 100)) : 0;
      parts.push(
        `<div class="card"><h2>${escapeHtml(latest.courseTitle)}</h2><div class="muted">${latest.status === 'completed' ? 'Completed' : latest.status === 'paused' ? 'Paused' : latest.status === 'pending' ? 'Ready to start' : 'In progress'} · ${latest.lastDeliveredPosition} of ${latest.lessonCount} lessons</div><div class="bar"><i style="width:${pct}%"></i></div>`,
      );
      let quizCard = '';
      if (latest.status === 'active' && latest.lastDeliveredPosition >= 1) {
        const current = await courses.getLessonAt(orgId, latest.courseId, latest.lastDeliveredPosition);
        const quiz = current?.items.find((i): i is Extract<typeof i, { kind: 'quiz' }> => i.kind === 'quiz');
        if (quiz && !(await enrollments.hasQuizAnswer(orgId, latest.id, latest.lastDeliveredPosition))) {
          quizCard = `<p><strong>Quiz:</strong> ${escapeHtml(quiz.caption)}</p>${quiz.options
            .map((option, i) => form(token, 'say', String.fromCharCode(65 + i), `${String.fromCharCode(65 + i)}. ${option.label}`))
            .join('')}`;
        }
      }
      if (latest.status === 'pending') parts.push(form(token, 'say', 'START COURSE', 'Start course'));
      else if (latest.status === 'active') parts.push(quizCard || form(token, 'say', 'NEXT', 'Next lesson'), form(token, 'say', 'PAUSE', 'Pause', true));
      else if (latest.status === 'paused') parts.push(form(token, 'say', 'RESUME', 'Resume'));
      else if (latest.status === 'completed') parts.push(form(token, 'say', 'CERTIFICATE', 'Get my certificate'));
      parts.push('</div>');
      if (active && active.lastDeliveredPosition > 0) {
        parts.push(
          `<div class="card"><h2>Ask about your course</h2><p class="muted">Get help with lessons you have received so far.</p><form method="post" action="/learn/${escapeHtml(token)}"><input type="hidden" name="action" value="ask_tutor"><label for="learner-question">Your question</label><textarea id="learner-question" name="question" maxlength="500" required style="display:block;width:100%;min-height:88px;margin:8px 0;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);font:inherit"></textarea><button type="submit">Ask tutor</button></form></div>`,
        );
      }

      // Review: lessons already delivered, newest first.
      const delivered: string[] = [];
      for (let position = latest.lastDeliveredPosition; position >= 1 && delivered.length < 10; position--) {
        const lesson = await courses.getLessonAt(orgId, latest.courseId, position);
        if (!lesson) continue;
        const items = lesson.items
          .map((item) => {
            if (item.kind === 'text') return `<p>${chatToHtml(item.text)}</p>`;
            if (item.kind === 'link') return `<p><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.url)}</a></p>`;
            if (item.kind === 'quiz') return `<p><em>Quiz: ${escapeHtml(item.caption)}</em></p>`;
            return isImage(item.url) ? `<p><img alt="" src="${escapeHtml(item.url)}" loading="lazy"></p>` : `<p><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open ${escapeHtml(item.kind)}</a></p>`;
          })
          .join('');
        delivered.push(`<details${position === latest.lastDeliveredPosition ? ' open' : ''}><summary>Lesson ${position}: ${escapeHtml(lesson.title)}</summary>${items}</details>`);
      }
      if (delivered.length > 0) parts.push(`<div class="card"><h2>Your lessons</h2>${delivered.join('')}</div>`);
    }

    if (!active) {
      const rows = published.slice(0, 20).map((c) => `<div class="card"><h2>${escapeHtml(c.title)}</h2><p class="muted">${escapeHtml(c.description.slice(0, 140))} · ${c.lessonCount} lesson${c.lessonCount === 1 ? '' : 's'}</p>${form(token, 'say', `START ${c.id}`, 'Start')}</div>`);
      if (rows.length > 0) parts.push(`<h2>Courses</h2>${rows.join('')}`);
    }
    return layout('Your learning page', parts.join(''));
  }

  router.get('/:token', async (req, res) => {
    const claims = verifyPortalToken(secret, String(req.params['token']));
    if (!claims) return invalid(res);
    res.type('html').send(await render(String(req.params['token']), claims.userId, claims.orgId, []));
  });

  router.post('/:token', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
    const token = String(req.params['token']);
    const claims = verifyPortalToken(secret, token);
    if (!claims) return invalid(res);
    const action = typeof req.body?.action === 'string' ? req.body.action : '';
    const isTutorQuestion = action === 'ask_tutor';
    const value = isTutorQuestion
      ? typeof req.body?.question === 'string' ? req.body.question.trim() : ''
      : typeof req.body?.value === 'string' ? req.body.value.trim().slice(0, 200) : '';
    // The learner can only ask about lessons already delivered; the tutor enforces course scope.
    const active = isTutorQuestion ? await enrollments.findActive(claims.orgId, claims.userId) : null;
    const validTutorQuestion =
      isTutorQuestion && Boolean(active && active.lastDeliveredPosition > 0) && value.length >= 3 && value.length <= 500;
    // Bot commands and quiz letters retain their narrow allowlist.
    if (
      (!isTutorQuestion && !/^(START COURSE|START \d{1,9}|NEXT|PAUSE|RESUME|CERTIFICATE|[A-D])$/u.test(value)) ||
      (isTutorQuestion && !validTutorQuestion)
    ) {
      res.status(400).type('html').send(layout('Not allowed', '<div class="card"><h1>That action is not allowed</h1></div>'));
      return;
    }
    const reply = await bot.handleMessage({ userId: claims.userId, text: value, messageId: `web-${Date.now()}-${Math.random().toString(36).slice(2)}` });
    if (!reply.noSend) await reply.onDelivered?.();
    logger.info('portal.action', { action: isTutorQuestion ? 'ask_tutor' : value.split(' ')[0] });
    const replies: Array<{ text: string; mediaUrl?: string }> = reply.noSend
      ? []
      : [{ text: reply.fallbackText && reply.contentSid ? reply.fallbackText : reply.text, ...(reply.mediaUrl ? { mediaUrl: reply.mediaUrl } : {}) }, ...(reply.followUps ?? []).map((f) => ({ text: f.text, ...(f.mediaUrl ? { mediaUrl: f.mediaUrl } : {}) }))];
    const html = await render(token, claims.userId, claims.orgId, replies);
    res.type('html').send(html);
  });
  return router;
}
