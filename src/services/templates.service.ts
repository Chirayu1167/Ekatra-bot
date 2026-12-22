import { BadRequestError, ConflictError } from '../errors';
import type { FetchLike } from './telegram.service';

/**
 * WhatsApp message templates through Twilio's Content API (the Twilio equivalent of Meta template
 * management): list templates with their WhatsApp approval status, create a text template, and
 * submit it for approval. Credentials are the same Twilio account the bot already uses.
 */
export const TEMPLATE_CATEGORIES = ['UTILITY', 'MARKETING', 'AUTHENTICATION'] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export interface TemplateInfo {
  sid: string;
  name: string;
  language: string;
  body: string;
  variables: string[];
  approval: { status: string; name: string | null; category: string | null; rejectionReason: string | null } | null;
  createdAt: string | null;
}

export interface TemplateInput {
  name: string;
  body: string;
  language?: string;
  /** One example value per {{n}} variable, in order. Required by WhatsApp review. */
  examples?: string[];
}

const BASE = 'https://content.twilio.com/v1';

/** Plain-English problems with a template definition (empty list = valid). */
export function validateTemplate(input: TemplateInput): string[] {
  const problems: string[] = [];
  if (!/^[a-z0-9_]{1,60}$/u.test(input.name)) problems.push('The name must be lower-case letters, digits or _ (up to 60 characters).');
  const body = input.body.trim();
  if (!body) problems.push('Write the message text.');
  if (body.length > 1024) problems.push('The message can be at most 1024 characters.');
  const vars = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/gu)].map((m) => Number(m[1]));
  const unique = [...new Set(vars)].sort((a, b) => a - b);
  if (unique.some((n, i) => n !== i + 1)) problems.push('Variables must be {{1}}, {{2}}, … in order with no gaps.');
  if (/^\s*\{\{|\}\}\s*$/u.test(body)) problems.push('A template cannot start or end with a variable.');
  if (unique.length > 0 && (input.examples?.length ?? 0) < unique.length) {
    problems.push(`Give an example value for each of the ${unique.length} variable(s): WhatsApp review needs them.`);
  }
  if (input.language && !/^[a-z]{2}(_[A-Z]{2})?$/u.test(input.language)) problems.push('Language must look like en or en_GB.');
  return problems;
}

export class TemplateService {
  constructor(
    private readonly creds: { accountSid: string; authToken: string } | undefined,
    private readonly fetchFn: FetchLike,
  ) {}

  private async call(path: string, method: 'GET' | 'POST', body?: unknown): Promise<unknown> {
    if (!this.creds) throw new ConflictError('Twilio is not configured');
    const auth = Buffer.from(`${this.creds.accountSid}:${this.creds.authToken}`).toString('base64');
    const response = await this.fetchFn(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const message = (parsed as { message?: string }).message ?? `Twilio returned ${response.status}`;
      throw new BadRequestError(`Twilio: ${message}`);
    }
    return parsed;
  }

  async list(): Promise<TemplateInfo[]> {
    const data = (await this.call('/ContentAndApprovals?PageSize=50', 'GET')) as {
      contents?: Array<{
        sid: string;
        friendly_name?: string;
        language?: string;
        variables?: Record<string, string>;
        types?: Record<string, { body?: string }>;
        date_created?: string;
        approval_requests?: { whatsapp?: { status?: string; name?: string; category?: string; rejection_reason?: string } } | null;
      }>;
    };
    return (data.contents ?? []).map((c) => {
      const wa = c.approval_requests?.whatsapp;
      const body = Object.values(c.types ?? {}).find((t) => typeof t?.body === 'string')?.body ?? '';
      return {
        sid: c.sid,
        name: c.friendly_name ?? c.sid,
        language: c.language ?? 'en',
        body,
        variables: Object.keys(c.variables ?? {}),
        approval: wa
          ? { status: wa.status ?? 'unknown', name: wa.name ?? null, category: wa.category ?? null, rejectionReason: wa.rejection_reason || null }
          : null,
        createdAt: c.date_created ?? null,
      };
    });
  }

  async create(input: TemplateInput): Promise<{ sid: string }> {
    const problems = validateTemplate(input);
    if (problems.length > 0) throw new BadRequestError(problems.join(' '));
    const count = new Set([...input.body.matchAll(/\{\{\s*(\d+)\s*\}\}/gu)].map((m) => m[1])).size;
    const variables = Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), input.examples?.[i] ?? 'example']));
    const created = (await this.call('/Content', 'POST', {
      friendly_name: input.name,
      language: input.language ?? 'en',
      variables,
      types: { 'twilio/text': { body: input.body.trim() } },
    })) as { sid?: string };
    if (!created.sid) throw new BadRequestError('Twilio did not return a template id');
    return { sid: created.sid };
  }

  /** Ask WhatsApp to approve a template. Approval itself happens on WhatsApp's side, usually within a day. */
  async submit(sid: string, input: { name: string; category: TemplateCategory }): Promise<{ status: string }> {
    if (!/^HX[0-9a-fA-F]{32}$/u.test(sid)) throw new BadRequestError('Invalid template id');
    if (!/^[a-z0-9_]{1,512}$/u.test(input.name)) throw new BadRequestError('The WhatsApp template name must be lower-case letters, digits or _.');
    if (!TEMPLATE_CATEGORIES.includes(input.category)) throw new BadRequestError('Category must be UTILITY, MARKETING or AUTHENTICATION.');
    const result = (await this.call(`/Content/${sid}/ApprovalRequests/whatsapp`, 'POST', input)) as { status?: string };
    return { status: result.status ?? 'received' };
  }
}
