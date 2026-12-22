import { isUniqueViolation, iso, query, transactional } from '../db/pg';
import type { PgDb } from '../db/pg';
import { BadRequestError, ConflictError, NotFoundError } from '../errors';
import { maskPhone } from '../logger';
import { columnIndex, parseCsv, toCsv } from './csv';

/**
 * Cohorts and the learner CSV import (ported from MicroLearn's "People" area).
 *
 * Every method takes the org scope first; another org's cohort is invisible (NotFoundError).
 * Staff attest to consent when they add people (`consent_at`, `consent_admin_id`), and enrolling
 * a cohort records the same attestation on each enrollment, like the single-learner admin route.
 */

export const IMPORT_MAX_ROWS = 2000;
export const IMPORT_MAX_BYTES = 200 * 1024;
export const COHORT_NAME_MAX = 80;
export const COHORT_DESCRIPTION_MAX = 300;
const MAX_NEW_COHORTS = 50;

export const LEARNERS_CSV_TEMPLATE = [
  'name,phone,cohort',
  'Asha Rao,+91 98765 43210,Batch 1',
  'Ravi Kumar,9123456789,Batch 1',
  '',
].join('\r\n');

/**
 * Turn what staff typed into `whatsapp:+<digits>`. `defaultCountryCode` ("91") is added only to
 * national numbers of exactly 10 digits written without "+" or "00".
 */
export function normalizeImportPhone(
  raw: string,
  defaultCountryCode?: string,
): { ok: true; phone: string } | { ok: false; reason: string } {
  const text = raw.trim();
  if (!text) return { ok: false, reason: 'phone is missing' };
  if (/[^\d\s\-.()+]/.test(text)) return { ok: false, reason: 'phone has invalid characters' };
  let digits = text.replace(/[\s\-.()]/g, '');
  let international = false;
  if (digits.startsWith('+')) {
    international = true;
    digits = digits.slice(1);
  } else if (digits.startsWith('00')) {
    international = true;
    digits = digits.slice(2);
  }
  if (!/^\d+$/.test(digits)) return { ok: false, reason: 'phone has invalid characters' };
  const code = (defaultCountryCode ?? '').replace(/\D/g, '');
  if (!international && code && digits.length === 10) digits = code + digits;
  else if (!international && !code) {
    return { ok: false, reason: 'phone needs a country code (write +91…) or set a default country code' };
  }
  if (!/^[1-9]\d{6,14}$/.test(digits)) {
    return {
      ok: false,
      reason: international || code
        ? 'phone is not a valid international number'
        : 'phone needs a country code (write +91…) or set a default country code',
    };
  }
  return { ok: true, phone: `whatsapp:+${digits}` };
}

export interface ImportRow {
  line: number;
  name: string;
  phone: string;
  cohort: string;
}
export interface RejectedRow {
  line: number;
  value: string;
  reason: string;
}
export interface ParsedLearnerImport {
  fatal: string | null;
  rows: ImportRow[];
  rejected: RejectedRow[];
}

/** Pure: parse and validate a learner CSV. Duplicate numbers keep the first row. */
export function parseLearnerCsv(text: string, defaultCountryCode?: string): ParsedLearnerImport {
  const fail = (fatal: string): ParsedLearnerImport => ({ fatal, rows: [], rejected: [] });
  if (Buffer.byteLength(text, 'utf8') > IMPORT_MAX_BYTES) {
    return fail(`The file is larger than ${IMPORT_MAX_BYTES / 1024} KB.`);
  }
  const all = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''));
  const header = all[0];
  if (!header) return fail('The file is empty.');
  const phoneCol = columnIndex(header, ['phone', 'phone_number', 'whatsapp', 'mobile', 'number']);
  if (phoneCol < 0) return fail('The file needs a "phone" column.');
  const nameCol = columnIndex(header, ['name', 'full_name', 'learner_name']);
  const cohortCol = columnIndex(header, ['cohort', 'group', 'batch']);
  const body = all.slice(1);
  if (body.length === 0) return fail('The file has a header but no learners.');
  if (body.length > IMPORT_MAX_ROWS) {
    return fail(`At most ${IMPORT_MAX_ROWS} learners per file; this one has ${body.length}.`);
  }

  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  const seen = new Set<string>();
  body.forEach((record, i) => {
    const line = i + 2;
    const rawPhone = (record[phoneCol] ?? '').trim();
    const phone = normalizeImportPhone(rawPhone, defaultCountryCode);
    if (!phone.ok) {
      rejected.push({ line, value: maskPhone(rawPhone) || rawPhone, reason: phone.reason });
      return;
    }
    const name = (nameCol < 0 ? '' : (record[nameCol] ?? '')).trim().replace(/\s+/g, ' ');
    if (name.length > 60) {
      rejected.push({ line, value: maskPhone(phone.phone), reason: 'name is longer than 60 characters' });
      return;
    }
    const cohort = (cohortCol < 0 ? '' : (record[cohortCol] ?? '')).trim().replace(/\s+/g, ' ');
    if (cohort.length > COHORT_NAME_MAX) {
      rejected.push({ line, value: maskPhone(phone.phone), reason: `cohort name is longer than ${COHORT_NAME_MAX} characters` });
      return;
    }
    if (seen.has(phone.phone)) {
      rejected.push({ line, value: maskPhone(phone.phone), reason: 'duplicate of an earlier row' });
      return;
    }
    seen.add(phone.phone);
    rows.push({ line, name, phone: phone.phone, cohort });
  });
  return { fatal: null, rows, rejected };
}

export interface CohortSummary {
  id: number;
  name: string;
  description: string;
  memberCount: number;
  createdAt: string;
}
export interface CohortMember {
  id: number;
  phone: string;
  name: string;
  addedAt: string;
  optedOut: boolean;
}
export interface CohortDetail extends CohortSummary {
  members: CohortMember[];
}

export interface ImportResult {
  total: number;
  imported: number;
  alreadyInCohort: number;
  cohortsCreated: number;
  rejected: RejectedRow[];
}
export interface CohortEnrollResult {
  total: number;
  enrolled: number;
  alreadyEnrolled: number;
  skippedOptedOut: number;
  skippedActiveCourse: number;
}

interface CohortRow {
  id: number;
  name: string;
  description: string;
  created_at: Date | string;
  member_count: number | string;
}

const toCohort = (r: CohortRow): CohortSummary => ({
  id: r.id,
  name: r.name,
  description: r.description,
  memberCount: Number(r.member_count),
  createdAt: iso(r.created_at),
});

const cleanName = (value: string): string => {
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) throw new BadRequestError('Cohort name is required');
  if (name.length > COHORT_NAME_MAX) {
    throw new BadRequestError(`Cohort name must be at most ${COHORT_NAME_MAX} characters`);
  }
  return name;
};

export class PeopleService {
  constructor(private readonly db: PgDb) {}

  async listCohorts(orgId: number): Promise<CohortSummary[]> {
    const { rows } = await query<CohortRow>(
      this.db,
      `SELECT c.id, c.name, c.description, c.created_at,
              (SELECT COUNT(*) FROM cohort_members m WHERE m.cohort_id = c.id) AS member_count
       FROM cohorts c WHERE c.org_id = $1 ORDER BY lower(c.name), c.id`,
      [orgId],
    );
    return rows.map(toCohort);
  }

  async getCohort(orgId: number, id: number): Promise<CohortDetail> {
    const { rows } = await query<CohortRow>(
      this.db,
      `SELECT c.id, c.name, c.description, c.created_at,
              (SELECT COUNT(*) FROM cohort_members m WHERE m.cohort_id = c.id) AS member_count
       FROM cohorts c WHERE c.org_id = $1 AND c.id = $2`,
      [orgId, id],
    );
    const row = rows[0];
    if (!row) throw new NotFoundError('Cohort not found');
    const members = await query<{
      id: number;
      user_id: string;
      name: string | null;
      added_at: Date | string;
      opted_out: boolean;
    }>(
      this.db,
      `SELECT m.id, m.user_id, l.name, m.added_at,
              EXISTS (SELECT 1 FROM opt_outs o WHERE o.user_id = m.user_id) AS opted_out
       FROM cohort_members m LEFT JOIN learners l ON l.user_id = m.user_id
       WHERE m.cohort_id = $1 ORDER BY m.id`,
      [id],
    );
    return {
      ...toCohort(row),
      members: members.rows.map((m) => ({
        id: m.id,
        phone: maskPhone(m.user_id),
        name: m.name ?? '',
        addedAt: iso(m.added_at),
        optedOut: m.opted_out,
      })),
    };
  }

  async createCohort(
    orgId: number,
    input: { name: string; description?: string },
    adminId: number | null,
  ): Promise<CohortDetail> {
    const name = cleanName(input.name);
    const description = (input.description ?? '').trim();
    if (description.length > COHORT_DESCRIPTION_MAX) {
      throw new BadRequestError(`Description must be at most ${COHORT_DESCRIPTION_MAX} characters`);
    }
    try {
      const { rows } = await query<{ id: number }>(
        this.db,
        'INSERT INTO cohorts (org_id, name, description, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
        [orgId, name, description, adminId],
      );
      return this.getCohort(orgId, (rows[0] as { id: number }).id);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError(`A cohort named "${name}" already exists`);
      throw err;
    }
  }

  async updateCohort(
    orgId: number,
    id: number,
    patch: { name?: string; description?: string },
  ): Promise<CohortDetail> {
    const existing = await this.getCohort(orgId, id);
    const name = patch.name === undefined ? existing.name : cleanName(patch.name);
    const description = patch.description === undefined ? existing.description : patch.description.trim();
    if (description.length > COHORT_DESCRIPTION_MAX) {
      throw new BadRequestError(`Description must be at most ${COHORT_DESCRIPTION_MAX} characters`);
    }
    try {
      await query(this.db, 'UPDATE cohorts SET name = $1, description = $2 WHERE id = $3 AND org_id = $4', [
        name,
        description,
        id,
        orgId,
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError(`A cohort named "${name}" already exists`);
      throw err;
    }
    return this.getCohort(orgId, id);
  }

  /** Deletes the group only; learners, enrollments and progress are untouched. */
  async deleteCohort(orgId: number, id: number): Promise<void> {
    const { rowCount } = await query(this.db, 'DELETE FROM cohorts WHERE id = $1 AND org_id = $2', [id, orgId]);
    if (rowCount === 0) throw new NotFoundError('Cohort not found');
  }

  /** Add (or re-add) people to a cohort. Names fill in blanks only; they never overwrite. */
  async addMembers(
    orgId: number,
    cohortId: number,
    contacts: { phone: string; name?: string }[],
    adminId: number | null,
  ): Promise<{ added: number; alreadyMembers: number }> {
    await this.getCohort(orgId, cohortId);
    return transactional(this.db, async (tx) => {
      let added = 0;
      let alreadyMembers = 0;
      for (const contact of contacts) {
        await this.upsertLearnerName(tx, contact.phone, contact.name ?? '');
        const { rowCount } = await query(
          tx,
          `INSERT INTO cohort_members (cohort_id, user_id, consent_admin_id) VALUES ($1, $2, $3)
           ON CONFLICT (cohort_id, user_id) DO NOTHING`,
          [cohortId, contact.phone, adminId],
        );
        if (rowCount === 1) added++;
        else alreadyMembers++;
      }
      return { added, alreadyMembers };
    });
  }

  async removeMember(orgId: number, cohortId: number, memberId: number): Promise<void> {
    const { rowCount } = await query(
      this.db,
      `DELETE FROM cohort_members m USING cohorts c
       WHERE m.id = $1 AND m.cohort_id = $2 AND c.id = m.cohort_id AND c.org_id = $3`,
      [memberId, cohortId, orgId],
    );
    if (rowCount === 0) throw new NotFoundError('Cohort member not found');
  }

  /**
   * Import a learner CSV. `consent` must be true: staff attest they hold the learners' consent
   * to be contacted on WhatsApp. The rows are validated first; valid rows are written in one
   * transaction, invalid rows are reported and skipped. A `cohort` column creates cohorts
   * on the fly (at most 50 per import); `cohortId` puts every valid row in one existing cohort.
   */
  async importLearners(
    orgId: number,
    csv: string,
    options: { defaultCountryCode?: string; cohortId?: number },
    adminId: number | null,
  ): Promise<ImportResult> {
    const parsed = parseLearnerCsv(csv, options.defaultCountryCode);
    if (parsed.fatal) throw new BadRequestError(parsed.fatal);
    if (options.cohortId !== undefined) await this.getCohort(orgId, options.cohortId);

    const newNames = new Set<string>();
    const existing = new Map<string, number>();
    for (const c of await this.listCohorts(orgId)) existing.set(c.name.toLowerCase(), c.id);
    for (const row of parsed.rows) {
      if (row.cohort && !existing.has(row.cohort.toLowerCase())) newNames.add(row.cohort.toLowerCase());
    }
    if (newNames.size > MAX_NEW_COHORTS) {
      throw new BadRequestError(`This file would create ${newNames.size} cohorts; the limit is ${MAX_NEW_COHORTS}.`);
    }

    return transactional(this.db, async (tx) => {
      const ids = new Map(existing);
      let cohortsCreated = 0;
      const cohortFor = async (label: string): Promise<number> => {
        const key = label.toLowerCase();
        const known = ids.get(key);
        if (known !== undefined) return known;
        const { rows } = await query<{ id: number }>(
          tx,
          'INSERT INTO cohorts (org_id, name, created_by) VALUES ($1, $2, $3) RETURNING id',
          [orgId, label, adminId],
        );
        const id = (rows[0] as { id: number }).id;
        ids.set(key, id);
        cohortsCreated++;
        return id;
      };

      let imported = 0;
      let alreadyInCohort = 0;
      for (const row of parsed.rows) {
        await this.upsertLearnerName(tx, row.phone, row.name);
        const targets: number[] = [];
        if (options.cohortId !== undefined) targets.push(options.cohortId);
        if (row.cohort) targets.push(await cohortFor(row.cohort));
        if (targets.length === 0) {
          imported++;
          continue;
        }
        let addedToAny = false;
        for (const cohortId of new Set(targets)) {
          const { rowCount } = await query(
            tx,
            `INSERT INTO cohort_members (cohort_id, user_id, consent_admin_id) VALUES ($1, $2, $3)
             ON CONFLICT (cohort_id, user_id) DO NOTHING`,
            [cohortId, row.phone, adminId],
          );
          if (rowCount === 1) addedToAny = true;
        }
        if (addedToAny) imported++;
        else alreadyInCohort++;
      }
      return {
        total: parsed.rows.length + parsed.rejected.length,
        imported,
        alreadyInCohort,
        cohortsCreated,
        rejected: parsed.rejected,
      };
    });
  }

  /**
   * Create a pending enrollment (with admin-attested consent) for every cohort member who can
   * take the course. Opted-out people and people who already have an active course are skipped
   * and counted; nobody is messaged here: pending learners start the course from WhatsApp.
   */
  async enrollCohort(
    orgId: number,
    cohortId: number,
    courseId: number,
    adminId: number | null,
  ): Promise<CohortEnrollResult> {
    await this.getCohort(orgId, cohortId);
    const course = await query<{ status: string }>(
      this.db,
      'SELECT status FROM courses WHERE id = $1 AND org_id = $2',
      [courseId, orgId],
    );
    const status = course.rows[0]?.status;
    if (!status) throw new NotFoundError('Course not found');
    if (status !== 'published') throw new ConflictError('Only published courses can be assigned to a cohort');

    const members = await query<{ user_id: string }>(
      this.db,
      'SELECT user_id FROM cohort_members WHERE cohort_id = $1 ORDER BY id',
      [cohortId],
    );
    const result: CohortEnrollResult = {
      total: members.rows.length,
      enrolled: 0,
      alreadyEnrolled: 0,
      skippedOptedOut: 0,
      skippedActiveCourse: 0,
    };
    for (const { user_id: userId } of members.rows) {
      await transactional(this.db, async (tx) => {
        const optedOut = await query(
          tx,
          `SELECT 1 FROM opt_outs WHERE user_id = $1
           UNION ALL SELECT 1 FROM learner_archives WHERE org_id = $2 AND user_id = $1`,
          [userId, orgId],
        );
        if ((optedOut.rowCount ?? 0) > 0) {
          result.skippedOptedOut++;
          return;
        }
        const has = await query(
          tx,
          'SELECT 1 FROM enrollments WHERE org_id = $1 AND user_id = $2 AND course_id = $3',
          [orgId, userId, courseId],
        );
        if ((has.rowCount ?? 0) > 0) {
          result.alreadyEnrolled++;
          return;
        }
        const active = await query(
          tx,
          `SELECT 1 FROM enrollments WHERE org_id = $1 AND user_id = $2 AND status = 'active'`,
          [orgId, userId],
        );
        if ((active.rowCount ?? 0) > 0) {
          result.skippedActiveCourse++;
          return;
        }
        await query(
          tx,
          `INSERT INTO enrollments (org_id, user_id, course_id, status, last_delivered_position,
                                    consent_at, consent_source, consent_admin_id)
           VALUES ($1, $2, $3, 'pending', 0, now(), 'admin_attestation', $4)`,
          [orgId, userId, courseId, adminId],
        );
        result.enrolled++;
      });
    }
    return result;
  }

  /** CSV of a cohort for staff: masked phones only, so an export never leaks full numbers. */
  async exportCohortCsv(orgId: number, cohortId: number): Promise<string> {
    const cohort = await this.getCohort(orgId, cohortId);
    return toCsv([
      ['name', 'phone', 'added_at', 'opted_out'],
      ...cohort.members.map((m) => [m.name, m.phone, m.addedAt, m.optedOut ? 'yes' : 'no']),
    ]);
  }

  private async upsertLearnerName(tx: PgDb, userId: string, name: string): Promise<void> {
    // Blank names never overwrite; an existing non-empty name is kept.
    await query(
      tx,
      `INSERT INTO learners (user_id, name) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE
         SET name = CASE WHEN learners.name = '' THEN excluded.name ELSE learners.name END,
             updated_at = now()`,
      [userId, name],
    );
  }
}
