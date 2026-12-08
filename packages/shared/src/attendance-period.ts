export type AttendancePeriodConfig = { cycleStartDay: number; lockAfterDays: number };
export type AttendancePeriodRange = {
  start: string;
  end: string;
  plannedLockDate: string;
  /** True when the period is the first one under a new cycle: it starts on the policy's effective date, not on a cycle start. */
  transition: boolean;
};

/** One published attendance-period version on a scope's timeline. `effectiveTo` null = open-ended. */
export type AttendancePeriodTimelineEntry = AttendancePeriodConfig & {
  effectiveFrom: string;
  effectiveTo: string | null;
};

const parseDay = (value: string): { year: number; month: number; day: number } => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Use a calendar date in YYYY-MM-DD format");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error("Use a real calendar date");
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate() };
};

const isoOf = (year: number, month: number, day: number): string => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

const assertCycleStartDay = (cycleStartDay: number): void => {
  // Cycle boundaries use a day between 1 and 28, so every month (including February) has an unambiguous start.
  if (!Number.isInteger(cycleStartDay) || cycleStartDay < 1 || cycleStartDay > 28) throw new Error("Attendance cycle start day must be between 1 and 28");
};

/** The latest date on or before `date` that starts a cycle with this start day. */
export const latestCycleStartOnOrBefore = (date: string, cycleStartDay: number): string => {
  assertCycleStartDay(cycleStartDay);
  const parts = parseDay(date);
  return parts.day >= cycleStartDay ? isoOf(parts.year, parts.month, cycleStartDay) : isoOf(parts.year, parts.month - 1, cycleStartDay);
};

/** The first date strictly after `date` that starts a cycle with this start day. */
export const firstCycleStartAfter = (date: string, cycleStartDay: number): string => {
  assertCycleStartDay(cycleStartDay);
  const parts = parseDay(date);
  return parts.day < cycleStartDay ? isoOf(parts.year, parts.month, cycleStartDay) : isoOf(parts.year, parts.month + 1, cycleStartDay);
};

/** Whether a date is the first day of a period under this cycle start day. */
export const isCycleStart = (date: string, cycleStartDay: number): boolean => parseDay(date).day === cycleStartDay;

/**
 * The attendance period containing `date`, derived from the effective-dated timeline of one scope. This is the only period
 * calculation: the API and the web preview both receive its output.
 *
 * - The policy in force on `date` sets the cycle. Its regular period runs from the latest cycle start to the day before the next.
 * - If its first cycle start falls before the policy took effect, the period starts on the effective date: the transition period.
 * - The period never runs past the next version's effective date or the end of this version, so periods never overlap and
 *   no day is left without a period while a version covers it.
 * - Returns null when no version covers `date` (the policy has ended or has not started yet).
 */
export const attendancePeriodOnTimeline = (date: string, timeline: readonly AttendancePeriodTimelineEntry[]): AttendancePeriodRange | null => {
  parseDay(date);
  const current = timeline
    .filter((entry) => entry.effectiveFrom <= date && (entry.effectiveTo === null || entry.effectiveTo >= date))
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
  if (!current) return null;
  assertCycleStartDay(current.cycleStartDay);
  if (!Number.isInteger(current.lockAfterDays) || current.lockAfterDays < 0 || current.lockAfterDays > 90) throw new Error("Lock after days must be between 0 and 90");

  const nextVersionStart = timeline
    .filter((entry) => entry.effectiveFrom > date)
    .map((entry) => entry.effectiveFrom)
    .sort()[0];

  const regularStart = latestCycleStartOnOrBefore(date, current.cycleStartDay);
  const transition = regularStart < current.effectiveFrom;
  const start = transition ? current.effectiveFrom : regularStart;

  const ends = [addDays(firstCycleStartAfter(date, current.cycleStartDay), -1)];
  if (nextVersionStart) ends.push(addDays(nextVersionStart, -1));
  if (current.effectiveTo) ends.push(current.effectiveTo);
  const end = ends.sort()[0]!;

  return { start, end, plannedLockDate: addDays(end, current.lockAfterDays), transition };
};

/** Single-configuration form (no history): the period a cycle produces on its own. Kept for callers that have one policy. */
export const attendancePeriodForDate = (date: string, policy: AttendancePeriodConfig): AttendancePeriodRange => {
  const range = attendancePeriodOnTimeline(date, [{ ...policy, effectiveFrom: "1970-01-01", effectiveTo: null }]);
  if (!range) throw new Error("No attendance period for this date");
  return range;
};

export const previewAttendancePeriods = (
  date: string,
  timeline: readonly AttendancePeriodTimelineEntry[] | AttendancePeriodConfig,
  count = 3,
): AttendancePeriodRange[] => {
  if (!Number.isInteger(count) || count < 1 || count > 12) throw new Error("Preview 1 to 12 attendance periods");
  const entries: readonly AttendancePeriodTimelineEntry[] = Array.isArray(timeline)
    ? timeline
    : [{ ...(timeline as AttendancePeriodConfig), effectiveFrom: "1970-01-01", effectiveTo: null }];
  let cursor = date;
  const result: AttendancePeriodRange[] = [];
  for (let index = 0; index < count; index += 1) {
    const period = attendancePeriodOnTimeline(cursor, entries);
    if (!period) break;
    result.push(period);
    cursor = addDays(period.end, 1);
  }
  return result;
};
