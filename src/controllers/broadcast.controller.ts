import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors';
import { principal } from '../middleware/adminAuth';
import type { AdminAuthService } from '../services/adminAuth.service';
import type { BroadcastService } from '../services/broadcast.service';
import { BROADCAST_ENROLLMENT_STATUSES, MAX_BROADCAST_RECIPIENTS } from '../services/broadcast.service';
import type { TemplateService } from '../services/templates.service';
import { orgId } from './admin.controller';

const previewBody = z.object({
  audience: z.enum(['course', 'numbers', 'all_learners', 'cohort']).optional(),
  courseId: z.number().int().positive().optional(),
  cohortId: z.number().int().positive().optional(),
  statuses: z.array(z.enum(BROADCAST_ENROLLMENT_STATUSES)).max(BROADCAST_ENROLLMENT_STATUSES.length).optional(),
  message: z.string().trim().max(1024).default(''),
  phoneNumbers: z.array(z.string().max(64)).max(MAX_BROADCAST_RECIPIENTS).default([]),
  media: z
    .array(
      z.object({
        kind: z.enum(['image', 'video']),
        url: z.string().url().regex(/^https:\/\/.+/).max(2048),
      }),
    )
    .max(5)
    .default([]),
  mediaPosition: z.enum(['before', 'after']).optional(),
  templateSid: z.string().regex(/^HX[0-9a-fA-F]{32}$/u).optional(),
  templateVariables: z.record(z.string(), z.string().max(1024)).optional(),
});

const sendBody = previewBody.extend({
  /** ISO time in the future. Omit to send right away. */
  sendAt: z.string().datetime({ offset: true }).optional(),
});

function idParam(req: Request): number {
  const raw = req.params['id'];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new NotFoundError('Broadcast not found');
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new NotFoundError('Broadcast not found');
  return id;
}

export function createBroadcastController({
  broadcasts,
  auth,
  templates,
}: {
  broadcasts: BroadcastService;
  auth: AdminAuthService;
  templates?: TemplateService | undefined;
}) {
  const validateTemplateSelection = async (input: {
    templateSid?: string;
    templateVariables?: Record<string, string>;
  }) => {
    if (!input.templateSid) {
      if (input.templateVariables && Object.keys(input.templateVariables).length > 0) {
        throw new BadRequestError('Choose a template before entering template values');
      }
      return;
    }
    if (!templates) throw new BadRequestError('WhatsApp template selection is unavailable');
    const template = (await templates.list()).find((candidate) => candidate.sid === input.templateSid);
    if (template?.approval?.status.toLowerCase() !== 'approved') {
      throw new BadRequestError('Choose a WhatsApp template that has been approved');
    }
    const expected = [...template.variables].sort((a, b) => Number(a) - Number(b));
    if (expected.some((key, index) => key !== String(index + 1))) {
      throw new BadRequestError('This template has unsupported variable numbering');
    }
    const supplied = Object.keys(input.templateVariables ?? {}).sort((a, b) => Number(a) - Number(b));
    if (expected.join(',') !== supplied.join(',')) {
      throw new BadRequestError('Enter a value for every variable in the selected template');
    }
    if (Object.values(input.templateVariables ?? {}).some((value) => !value.trim())) {
      throw new BadRequestError('Template values cannot be blank');
    }
  };

  const audit = async (req: Request, action: string, target: string) => {
    const actor = principal(req);
    await auth.recordAudit(actor.userId, orgId(req), action, target);
  };

  return {
    preview: (async (req, res) => {
      const parsed = previewBody.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError(
          `Provide a message (up to 1024 characters), choose who receives it, and keep manual numbers to ${MAX_BROADCAST_RECIPIENTS} or fewer.`,
        );
      }
      await validateTemplateSelection(parsed.data);
      const actor = principal(req);
      const result = await broadcasts.preview({
        orgId: orgId(req),
        actorId: actor.userId,
        ...parsed.data,
        ...(parsed.data.templateSid && { templateVariables: parsed.data.templateVariables ?? {} }),
      });
      await audit(
        req,
        'broadcast.preview',
        `broadcast:${result.id} accepted:${result.acceptedCount} rejected:${result.rejected.reduce((sum, item) => sum + item.count, 0)}`,
      );
      res.status(201).json(result);
    }) satisfies RequestHandler,

    send: (async (req, res) => {
      const parsed = sendBody.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError(
          `Provide a message (up to 1024 characters), choose who receives it, and keep manual numbers to ${MAX_BROADCAST_RECIPIENTS} or fewer. A send time must be an ISO date-time.`,
        );
      }
      await validateTemplateSelection(parsed.data);
      const { sendAt, ...rest } = parsed.data;
      const result = await broadcasts.send({
        orgId: orgId(req),
        actorId: principal(req).userId,
        ...rest,
        ...(rest.templateSid && { templateVariables: rest.templateVariables ?? {} }),
        ...(sendAt && { sendAt: new Date(sendAt) }),
      });
      await audit(
        req,
        result.status === 'scheduled' ? 'broadcast.schedule' : 'broadcast.send',
        `broadcast:${result.id} accepted:${result.acceptedCount}${result.scheduledFor ? ` at:${result.scheduledFor}` : ''}`,
      );
      res.status(201).json(result);
    }) satisfies RequestHandler,

    list: (async (req, res) => {
      res.json({ broadcasts: await broadcasts.list(orgId(req)) });
    }) satisfies RequestHandler,

    cancel: (async (req, res) => {
      await broadcasts.cancel(orgId(req), idParam(req));
      await audit(req, 'broadcast.cancel', `broadcast:${idParam(req)}`);
      res.json({ cancelled: true });
    }) satisfies RequestHandler,

    audience: (async (req, res) => {
      const raw = req.query['courseId'];
      let courseId: number | undefined;
      if (typeof raw === 'string' && raw !== '') {
        if (!/^\d+$/.test(raw)) throw new BadRequestError('Invalid course');
        courseId = Number(raw);
      }
      res.json(await broadcasts.audienceCounts(orgId(req), courseId));
    }) satisfies RequestHandler,

    queue: (async (req, res) => {
      const result = await broadcasts.queue(orgId(req), idParam(req));
      await audit(
        req,
        'broadcast.queue',
        `broadcast:${idParam(req)} queued:${result.queuedCount} skipped:${result.skippedCount}`,
      );
      res.json({ queued: true, ...result });
    }) satisfies RequestHandler,

    status: (async (req, res) => {
      res.json(await broadcasts.status(orgId(req), idParam(req)));
    }) satisfies RequestHandler,
  };
}
