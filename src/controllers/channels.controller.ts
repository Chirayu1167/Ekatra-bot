import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors';
import { principal } from '../middleware/adminAuth';
import type { AdminAuthService } from '../services/adminAuth.service';
import type { PaymentService } from '../services/payment.service';
import { TEMPLATE_CATEGORIES, type TemplateService } from '../services/templates.service';
import { orgId } from './admin.controller';

/** Admin API for paid courses and WhatsApp message templates. */
export interface ChannelsControllerDeps {
  auth: AdminAuthService;
  payments?: PaymentService | undefined;
  templates?: TemplateService | undefined;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    throw new BadRequestError(`Invalid request: ${r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ')}`);
  }
  return r.data;
}

const idOf = (req: Request): number => {
  const raw = req.params['id'];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new NotFoundError();
  return Number(raw);
};

export function createChannelsController({ auth, payments, templates }: ChannelsControllerDeps) {
  const audit = (req: Request, action: string, target: string) => auth.recordAudit(principal(req).userId, orgId(req), action, target);
  const needPayments = (): PaymentService => {
    if (!payments) throw new NotFoundError();
    return payments;
  };
  const needTemplates = (): TemplateService => {
    if (!templates) throw new NotFoundError();
    return templates;
  };

  return {
    setPrice: (async (req, res) => {
      const id = idOf(req);
      const body = parse(z.object({ priceCents: z.number().int().nullable(), currency: z.string().optional() }), req.body);
      await needPayments().setPrice(orgId(req), id, body.priceCents, body.currency);
      await audit(req, 'course.price', `course:${id} cents:${body.priceCents ?? 0}`);
      res.json({ priceCents: body.priceCents === 0 ? null : body.priceCents, enabled: needPayments().enabled });
    }) satisfies RequestHandler,

    listPayments: (async (req, res) => {
      res.json({ enabled: needPayments().enabled, payments: await needPayments().list(orgId(req)) });
    }) satisfies RequestHandler,

    listTemplates: (async (_req, res) => {
      res.json({ templates: await needTemplates().list() });
    }) satisfies RequestHandler,

    createTemplate: (async (req, res) => {
      const body = parse(
        z.object({
          name: z.string(),
          body: z.string(),
          language: z.string().optional(),
          examples: z.array(z.string()).max(10).optional(),
        }),
        req.body,
      );
      const created = await needTemplates().create(body);
      await audit(req, 'template.create', `template:${created.sid}`);
      res.status(201).json(created);
    }) satisfies RequestHandler,

    submitTemplate: (async (req, res) => {
      const sid = String(req.params['sid'] ?? '');
      const body = parse(z.object({ name: z.string(), category: z.enum(TEMPLATE_CATEGORIES) }), req.body);
      const result = await needTemplates().submit(sid, body);
      await audit(req, 'template.submit', `template:${sid} category:${body.category}`);
      res.status(202).json(result);
    }) satisfies RequestHandler,
  };
}
