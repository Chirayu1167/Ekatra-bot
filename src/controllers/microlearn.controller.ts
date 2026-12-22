import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors';
import { principal } from '../middleware/adminAuth';
import type { AdminAuthService } from '../services/adminAuth.service';
import type { CourseService } from '../services/course.service';
import { COURSE_CSV_TEMPLATE, parseCourseCsv } from '../services/courseImport';
import type { DashboardService } from '../services/dashboard.service';
import { LEARNERS_CSV_TEMPLATE, parseLearnerCsv, normalizeImportPhone } from '../services/people.service';
import type { PeopleService } from '../services/people.service';
import { orgId } from './admin.controller';

/** Features ported from MicroLearn: course tools, cohorts, CSV imports and the staff summary. */
export interface MicrolearnControllerDeps {
  auth: AdminAuthService;
  courses: CourseService;
  people?: PeopleService | undefined;
  dashboard?: DashboardService | undefined;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
    throw new BadRequestError(`Invalid request: ${problems}`);
  }
  return result.data;
}

function idParam(req: Request, name: string): number {
  const raw = req.params[name];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new NotFoundError();
  return Number(raw);
}

const consent = z.literal(true, { error: 'consent must be true: confirm you hold the learners\' consent' });
const countryCode = z.string().trim().regex(/^\+?\d{1,3}$/, 'defaultCountryCode must look like 91').optional();

const importCourseSchema = z.object({
  csv: z.string().min(1),
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
  dryRun: z.boolean().default(false),
});
const importLearnersSchema = z.object({
  csv: z.string().min(1),
  defaultCountryCode: countryCode,
  cohortId: z.coerce.number().int().positive().optional(),
  consent: consent.optional(),
  dryRun: z.boolean().default(false),
});
const cohortSchema = z.object({ name: z.string(), description: z.string().optional() });
const cohortPatchSchema = z
  .object({ name: z.string().optional(), description: z.string().optional() })
  .refine((v) => v.name !== undefined || v.description !== undefined, 'provide name and/or description');
const addMembersSchema = z.object({
  contacts: z.array(z.object({ phone: z.string(), name: z.string().max(60).optional() })).min(1).max(500),
  defaultCountryCode: countryCode,
  consent,
});
const enrollCohortSchema = z.object({ courseId: z.coerce.number().int().positive(), consent });

export function createMicrolearnController({ auth, courses, people, dashboard }: MicrolearnControllerDeps) {
  const audit = (req: Request, action: string, target: string) =>
    auth.recordAudit(principal(req).userId, orgId(req), action, target);
  const needPeople = (): PeopleService => {
    if (!people) throw new NotFoundError();
    return people;
  };

  return {
    duplicateCourse: (async (req, res) => {
      const id = idParam(req, 'id');
      const course = await courses.duplicateCourse(orgId(req), id);
      await audit(req, 'course.duplicate', `course:${id} copy:${course.id}`);
      res.status(201).location(`/admin/courses/${course.id}`).json({ course });
    }) satisfies RequestHandler,

    archiveCourse: (async (req, res) => {
      const id = idParam(req, 'id');
      const course = await courses.archive(orgId(req), id);
      await audit(req, 'course.archive', `course:${id}`);
      res.json({ course });
    }) satisfies RequestHandler,

    unarchiveCourse: (async (req, res) => {
      const id = idParam(req, 'id');
      const course = await courses.unarchive(orgId(req), id);
      await audit(req, 'course.unarchive', `course:${id}`);
      res.json({ course });
    }) satisfies RequestHandler,

    importCourse: (async (req, res) => {
      const body = parseBody(importCourseSchema, req.body);
      const parsed = parseCourseCsv(body.csv);
      if (parsed.fatal) throw new BadRequestError(parsed.fatal);
      if (parsed.errors.length > 0) {
        res.status(422).json({
          error: {
            code: 'invalid_csv',
            message: `${parsed.errors.length} problem(s) found; nothing was imported. ${parsed.errors
              .slice(0, 5)
              .map((e) => `Line ${e.line}: ${e.message}.`)
              .join(' ')}`,
          },
          errors: parsed.errors.slice(0, 100),
        });
        return;
      }
      if (body.dryRun) {
        res.json({ valid: true, lessons: parsed.lessons.length });
        return;
      }
      const course = await courses.createCourse(orgId(req), {
        title: body.title,
        description: body.description,
        lessons: parsed.lessons,
      });
      // A sheet with more than one distinct "day" is a day-paced course: switch pacing on.
      const days = new Set(parsed.lessons.map((l) => l.day).filter((d) => d != null));
      const finished = days.size > 1 ? await courses.setSettings(orgId(req), course.id, { dayPacing: true }) : course;
      await audit(req, 'course.import', `course:${course.id} lessons:${parsed.lessons.length}`);
      res.status(201).location(`/admin/courses/${course.id}`).json({ course: finished });
    }) satisfies RequestHandler,

    courseTemplate: ((_req, res) => {
      res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="course-template.csv"');
      res.send(COURSE_CSV_TEMPLATE);
    }) satisfies RequestHandler,

    learnersTemplate: ((_req, res) => {
      res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="learners-template.csv"');
      res.send(LEARNERS_CSV_TEMPLATE);
    }) satisfies RequestHandler,

    importLearners: (async (req, res) => {
      const p = needPeople();
      const body = parseBody(importLearnersSchema, req.body);
      if (body.dryRun) {
        const parsed = parseLearnerCsv(body.csv, body.defaultCountryCode);
        if (parsed.fatal) throw new BadRequestError(parsed.fatal);
        res.json({
          valid: parsed.rows.length,
          cohorts: [...new Set(parsed.rows.map((r) => r.cohort).filter(Boolean))],
          rejected: parsed.rejected.slice(0, 100),
          rejectedCount: parsed.rejected.length,
        });
        return;
      }
      if (body.consent !== true) throw new BadRequestError('Invalid request: consent must be true');
      const result = await p.importLearners(
        orgId(req),
        body.csv,
        {
          ...(body.defaultCountryCode && { defaultCountryCode: body.defaultCountryCode }),
          ...(body.cohortId !== undefined && { cohortId: body.cohortId }),
        },
        principal(req).userId,
      );
      await audit(req, 'learners.import', `imported:${result.imported} rejected:${result.rejected.length} consent:true`);
      res.status(201).json({ result: { ...result, rejected: result.rejected.slice(0, 100) } });
    }) satisfies RequestHandler,

    listCohorts: (async (req, res) => {
      res.json({ cohorts: await needPeople().listCohorts(orgId(req)) });
    }) satisfies RequestHandler,

    getCohort: (async (req, res) => {
      res.json({ cohort: await needPeople().getCohort(orgId(req), idParam(req, 'id')) });
    }) satisfies RequestHandler,

    createCohort: (async (req, res) => {
      const body = parseBody(cohortSchema, req.body);
      const cohort = await needPeople().createCohort(orgId(req), body, principal(req).userId);
      await audit(req, 'cohort.create', `cohort:${cohort.id}`);
      res.status(201).json({ cohort });
    }) satisfies RequestHandler,

    updateCohort: (async (req, res) => {
      const id = idParam(req, 'id');
      const cohort = await needPeople().updateCohort(orgId(req), id, parseBody(cohortPatchSchema, req.body));
      await audit(req, 'cohort.update', `cohort:${id}`);
      res.json({ cohort });
    }) satisfies RequestHandler,

    deleteCohort: (async (req, res) => {
      const id = idParam(req, 'id');
      await needPeople().deleteCohort(orgId(req), id);
      await audit(req, 'cohort.delete', `cohort:${id}`);
      res.status(204).end();
    }) satisfies RequestHandler,

    addMembers: (async (req, res) => {
      const id = idParam(req, 'id');
      const body = parseBody(addMembersSchema, req.body);
      const valid: { phone: string; name: string }[] = [];
      const rejected: { index: number; reason: string }[] = [];
      body.contacts.forEach((c, index) => {
        const phone = normalizeImportPhone(c.phone, body.defaultCountryCode);
        if (phone.ok) valid.push({ phone: phone.phone, name: (c.name ?? '').trim() });
        else rejected.push({ index, reason: phone.reason });
      });
      const result = await needPeople().addMembers(orgId(req), id, valid, principal(req).userId);
      await audit(req, 'cohort.members.add', `cohort:${id} added:${result.added} consent:true`);
      res.status(201).json({ ...result, rejected });
    }) satisfies RequestHandler,

    removeMember: (async (req, res) => {
      const id = idParam(req, 'id');
      await needPeople().removeMember(orgId(req), id, idParam(req, 'memberId'));
      await audit(req, 'cohort.members.remove', `cohort:${id}`);
      res.status(204).end();
    }) satisfies RequestHandler,

    enrollCohort: (async (req, res) => {
      const id = idParam(req, 'id');
      const body = parseBody(enrollCohortSchema, req.body);
      const result = await needPeople().enrollCohort(orgId(req), id, body.courseId, principal(req).userId);
      await audit(req, 'cohort.enroll', `cohort:${id} course:${body.courseId} enrolled:${result.enrolled} consent:true`);
      res.json({ result });
    }) satisfies RequestHandler,

    exportCohort: (async (req, res) => {
      const csv = await needPeople().exportCohortCsv(orgId(req), idParam(req, 'id'));
      res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="cohort.csv"');
      res.send(csv);
    }) satisfies RequestHandler,

    summary: (async (req, res) => {
      if (!dashboard) throw new NotFoundError();
      res.json({ summary: await dashboard.summary(orgId(req)) });
    }) satisfies RequestHandler,
  };
}
