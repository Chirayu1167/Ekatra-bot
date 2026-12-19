/**
 * v11 (append-only): easier, custom broadcasts.
 *  - audience `cohort`: send to a saved group of learners (see cohorts, v10).
 *  - status `scheduled` / `cancelled`: send later at a chosen time, or cancel before it goes.
 * The old inline CHECK constraints are found by definition rather than by name, so this also
 * works on a database where Postgres named them differently.
 */
export const BROADCAST_V2_SQL = `
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'broadcasts'::regclass AND contype = 'c'
      AND (pg_get_constraintdef(oid) LIKE '%status%' OR pg_get_constraintdef(oid) LIKE '%audience%')
  LOOP
    EXECUTE format('ALTER TABLE broadcasts DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_status_check
  CHECK (status IN ('draft', 'scheduled', 'queued', 'cancelled'));
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_audience_check
  CHECK (audience IN ('course', 'numbers', 'all_learners', 'cohort'));
ALTER TABLE broadcasts ADD COLUMN cohort_id BIGINT REFERENCES cohorts(id) ON DELETE SET NULL;
ALTER TABLE broadcasts ADD COLUMN scheduled_for TIMESTAMPTZ;
CREATE INDEX broadcasts_due ON broadcasts (scheduled_for) WHERE status = 'scheduled';
`;
