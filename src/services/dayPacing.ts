/**
 * Day-based pacing (pure). A lesson marked "Day N" opens on the Nth calendar day after the
 * learner started, counted in the learner's time zone (day 1 = the day they started). Using
 * calendar days, not 24-hour blocks, means "Day 2" opens at local midnight however late on
 * day 1 the learner began.
 */
const ymd = (ms: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

const dayNumber = (isoDate: string): number => {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
};

export interface DayGate {
  unlocked: boolean;
  /** Local date (YYYY-MM-DD) the lesson opens on. */
  opensOn: string;
}

export function dayGate(startedAt: string | Date | null | undefined, day: number, timeZone: string, now: Date = new Date()): DayGate {
  if (!startedAt) return { unlocked: true, opensOn: '' };
  const startedMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startedMs)) return { unlocked: true, opensOn: '' };
  let zone = timeZone;
  try {
    ymd(startedMs, zone);
  } catch {
    zone = 'Asia/Kolkata';
  }
  const startDay = dayNumber(ymd(startedMs, zone));
  const today = dayNumber(ymd(now.getTime(), zone));
  const opens = startDay + (day - 1);
  const opensOn = new Date(opens * 86_400_000).toISOString().slice(0, 10);
  return { unlocked: today >= opens, opensOn };
}

/** "Tuesday, 23 December" for a YYYY-MM-DD local date. */
export function formatOpensOn(isoDate: string): string {
  if (!isoDate) return '';
  return new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T12:00:00Z`),
  );
}
