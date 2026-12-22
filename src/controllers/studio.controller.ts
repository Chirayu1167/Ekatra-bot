import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors';
import { principal } from '../middleware/adminAuth';
import type { AdminAuthService } from '../services/adminAuth.service';
import type { CourseService } from '../services/course.service';
import type { FlowService } from '../services/flow.service';
import type { HandoffService } from '../services/handoff.service';
import { normalizeImportPhone } from '../services/people.service';
import type { ProgramService } from '../services/program.service';
import { orgId } from './admin.controller';

/** Handoff inbox, keyword flows, learner archive, test runs and ongoing programs. */
export interface StudioControllerDeps {
  auth: AdminAuthService;
  courses: CourseService;
  flows?: FlowService | undefined;
  handoffs?: HandoffService | undefined;
  programs?: ProgramService | undefined;
}

const idOf = (req: Request, name = 'id'): number => {
  const raw = req.params[name];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new NotFoundError();
  return Number(raw);
};

function body<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    throw new BadRequestError(
      `Invalid request: ${r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ')}`,
    );
  }
  return r.data;
}

const stepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), text: z.string() }),
  z.object({ type: z.literal('ask'), text: z.string(), saveAs: z.string(), validate: z.enum(['text', 'number', 'email', 'phone']).optional() }),
  z.object({ type: z.literal('choice'), text: z.string(), saveAs: z.string(), options: z.array(z.string()) }),
  z.object({ type: z.literal('handoff'), text: z.string().optional() }),
]);
const flowSchema = z.object({
  name: z.string(),
  keywords: z.array(z.string()).default([]),
  steps: z.array(stepSchema).max(60),
});

export function createStudioController({ auth, courses, flows, handoffs, programs }: StudioControllerDeps) {
  const audit = (req: Request, action: string, target: string) => auth.recordAudit(principal(req).userId, orgId(req), action, target);
  const need = <T>(service: T | undefined): T => {
    if (!service) throw new NotFoundError();
    return service;
  };

  return {
    // ---- Flows -------------------------------------------------------------------------
    listFlows: (async (req, res) => {
      res.json({ flows: await need(flows).list(orgId(req)) });
    }) satisfies RequestHandler,
    getFlow: (async (req, res) => {
      res.json({ flow: await need(flows).get(orgId(req), idOf(req)) });
    }) satisfies RequestHandler,
    createFlow: (async (req, res) => {
      const flow = await need(flows).create(orgId(req), body(flowSchema, req.body), principal(req).userId);
      await audit(req, 'flow.create', `flow:${flow.id}`);
      res.status(201).json({ flow });
    }) satisfies RequestHandler,
    updateFlow: (async (req, res) => {
      const id = idOf(req);
      const flow = await need(flows).update(orgId(req), id, body(flowSchema, req.body));
      await audit(req, 'flow.update', `flow:${id}`);
      res.json({ flow });
    }) satisfies RequestHandler,
    publishFlow: (async (req, res) => {
      const id = idOf(req);
      const flow = await need(flows).setPublished(orgId(req), id, true);
      await audit(req, 'flow.publish', `flow:${id}`);
      res.json({ flow });
    }) satisfies RequestHandler,
    unpublishFlow: (async (req, res) => {
      const id = idOf(req);
      const flow = await need(flows).setPublished(orgId(req), id, false);
      await audit(req, 'flow.unpublish', `flow:${id}`);
      res.json({ flow });
    }) satisfies RequestHandler,
    deleteFlow: (async (req, res) => {
      const id = idOf(req);
      await need(flows).remove(orgId(req), id);
      await audit(req, 'flow.delete', `flow:${id}`);
      res.status(204).end();
    }) satisfies RequestHandler,
    flowResponses: (async (req, res) => {
      res.json(await need(flows).responses(orgId(req), idOf(req)));
    }) satisfies RequestHandler,
    flowResponsesCsv: (async (req, res) => {
      const csv = await need(flows).responsesCsv(orgId(req), idOf(req));
      res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="flow-responses.csv"');
      res.send(csv);
    }) satisfies RequestHandler,

    // ---- Inbox -------------------------------------------------------------------------
    listInbox: (async (req, res) => {
      const status = z.enum(['open', 'resolved', 'all']).catch('open').parse(req.query['status']);
      res.json({ requests: await need(handoffs).list(orgId(req), status) });
    }) satisfies RequestHandler,
    getInbox: (async (req, res) => {
      res.json(await need(handoffs).conversation(orgId(req), idOf(req)));
    }) satisfies RequestHandler,
    replyInbox: (async (req, res) => {
      const id = idOf(req);
      const { text } = body(z.object({ text: z.string() }), req.body);
      const result = await need(handoffs).reply(orgId(req), id, text, principal(req).userId);
      await audit(req, 'inbox.reply', `handoff:${id}`);
      res.status(201).json(result);
    }) satisfies RequestHandler,
    resolveInbox: (async (req, res) => {
      const id = idOf(req);
      await need(handoffs).resolve(orgId(req), id, principal(req).userId);
      await audit(req, 'inbox.resolve', `handoff:${id}`);
      res.json({ resolved: true });
    }) satisfies RequestHandler,

    // ---- Learners / programs -----------------------------------------------------------
    archiveLearner: (async (req, res) => {
      const id = idOf(req);
      await need(programs).setLearnerArchived(orgId(req), id, true, principal(req).userId);
      await audit(req, 'learner.archive', `enrollment:${id}`);
      res.json({ archived: true });
    }) satisfies RequestHandler,
    unarchiveLearner: (async (req, res) => {
      const id = idOf(req);
      await need(programs).setLearnerArchived(orgId(req), id, false, principal(req).userId);
      await audit(req, 'learner.unarchive', `enrollment:${id}`);
      res.json({ archived: false });
    }) satisfies RequestHandler,
    setOngoing: (async (req, res) => {
      const id = idOf(req);
      const { ongoing } = body(z.object({ ongoing: z.boolean() }), req.body);
      const course = await courses.setOngoing(orgId(req), id, ongoing);
      await audit(req, 'course.ongoing', `course:${id} ongoing:${ongoing}`);
      res.json({ course });
    }) satisfies RequestHandler,
    courseSettings: (async (req, res) => {
      const id = idOf(req);
      const patch = body(
        z.object({ quizRetry: z.boolean().optional(), dayPacing: z.boolean().optional() })
          .refine((v) => v.quizRetry !== undefined || v.dayPacing !== undefined, 'provide quizRetry and/or dayPacing'),
        req.body,
      );
      const course = await courses.setSettings(orgId(req), id, patch);
      await audit(req, 'course.settings', `course:${id} ${JSON.stringify(patch)}`);
      res.json({ course });
    }) satisfies RequestHandler,
    notifyNewLessons: (async (req, res) => {
      const id = idOf(req);
      const result = await need(programs).notifyNewLessons(orgId(req), id);
      await audit(req, 'course.notify_new_lessons', `course:${id} notified:${result.notified}`);
      res.json({ result });
    }) satisfies RequestHandler,
    testRun: (async (req, res) => {
      const id = idOf(req);
      const { phone, defaultCountryCode } = body(
        z.object({ phone: z.string(), defaultCountryCode: z.string().regex(/^\+?\d{1,3}$/).optional() }),
        req.body,
      );
      const normalized = normalizeImportPhone(phone, defaultCountryCode);
      if (!normalized.ok) throw new BadRequestError(normalized.reason);
      const result = await need(programs).startTestRun(orgId(req), id, normalized.phone, principal(req).userId);
      await audit(req, 'course.test_run', `course:${id}`);
      res.status(201).json({ ...result, instructions: 'From that phone, send "start course" to the bot to begin the test.' });
    }) satisfies RequestHandler,
  };
}
