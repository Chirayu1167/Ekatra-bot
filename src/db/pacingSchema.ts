/**
 * v13 (append-only): quiz retry and day-based pacing (ported from MicroLearn).
 *  - courses.quiz_retry: a wrong first answer gets one more try before the answer is revealed.
 *  - quiz_answers.attempts / resolved: a first wrong answer under retry is stored unresolved, so
 *    it does not unlock NEXT; every pre-existing row stays resolved (one attempt).
 *  - courses.day_pacing + lessons.day: "Day N" lessons open on calendar day N after the learner
 *    starts (in the learner's time zone). A lesson without a day opens with the one before it.
 */
export const PACING_SQL = `
ALTER TABLE courses ADD COLUMN quiz_retry BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE courses ADD COLUMN day_pacing BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE lessons ADD COLUMN day INTEGER CHECK (day IS NULL OR (day >= 1 AND day <= 365));
ALTER TABLE quiz_answers ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;
ALTER TABLE quiz_answers ADD COLUMN resolved BOOLEAN NOT NULL DEFAULT true;
`;
