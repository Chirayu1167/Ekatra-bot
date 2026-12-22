import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Web learning page links. A link is a capability URL: `/learn/<token>` where the token carries
 * the learner and organisation and an expiry, signed with an HMAC. Anyone holding the link acts
 * as that learner, exactly like the WhatsApp chat itself, so links expire (30 days) and are only
 * ever sent to the learner's own chat.
 */
export const PORTAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const b64 = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');
const sign = (secret: string, payload: string) => createHmac('sha256', secret).update(`portal.v1.${payload}`).digest('base64url');

export interface PortalClaims {
  userId: string;
  orgId: number;
}

export function createPortalToken(secret: string, claims: PortalClaims, nowMs = Date.now()): string {
  const payload = b64(JSON.stringify({ u: claims.userId, o: claims.orgId, e: nowMs + PORTAL_TTL_MS }));
  return `${payload}.${sign(secret, payload)}`;
}

export function verifyPortalToken(secret: string, token: string, nowMs = Date.now()): PortalClaims | null {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const expected = sign(secret, payload);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: unknown; o?: unknown; e?: unknown };
    if (typeof data.u !== 'string' || typeof data.o !== 'number' || typeof data.e !== 'number') return null;
    if (data.e < nowMs) return null;
    return { userId: data.u, orgId: data.o };
  } catch {
    return null;
  }
}

const escapeHtml = (text: string): string =>
  text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&#39;');

/** Chat text to safe HTML: *bold*, _italic_, links and line breaks. Everything else is escaped. */
export function chatToHtml(text: string): string {
  // Links are cut out first so formatting characters inside a URL are never touched.
  return text
    .split(/(https?:\/\/[^\s<>"']+)/gu)
    .map((part, index) => {
      if (index % 2 === 1) {
        const safe = escapeHtml(part);
        return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${safe}</a>`;
      }
      return escapeHtml(part)
        .replace(/\*([^*\n]+)\*/gu, '<strong>$1</strong>')
        .replace(/(^|\s)_([^_\n]+)_(?=\s|$|[.,!?])/gu, '$1<em>$2</em>')
        .replace(/\n/gu, '<br>');
    })
    .join('');
}

export { escapeHtml };
