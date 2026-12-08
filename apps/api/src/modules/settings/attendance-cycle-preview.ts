// Attendance cycle preview (spec 50, cycle transitions). The cycle a publish would produce is worked out by the shared
// timeline calculator, the same one attendance uses, so the popup, the API and attendance never disagree about boundaries.
import { attendancePeriodOnTimeline, firstCycleStartAfter, isCycleStart, type AttendancePeriodPreview, type AttendancePeriodTimelineEntry, type PolicyScopeType } from "@hrms/shared";
import { addDaysToIso, isoDateOf } from "../../lib/dates.js";
import type { PolicyReferenceReader } from "../../lib/policy/registry.js";
import { ATTENDANCE_PERIOD, ATTENDANCE_PERIOD_DEFAULTS, attendancePeriodSchema, type AttendancePeriodPolicy } from "../../lib/policy/types/attendance-rules.js";

type Scope = { scopeType: PolicyScopeType; scopeId: string };
type Reader = Pick<PolicyReferenceReader, "policyVersion">;

/** The live (published, not cancelled) attendance-period versions of one scope, oldest first, as timeline entries. */
export const attendancePeriodTimeline = async (db: Reader, scope: Scope, exceptId: string | null): Promise<AttendancePeriodTimelineEntry[]> => {
  const rows = await db.policyVersion.findMany({
    where: {
      policyType: ATTENDANCE_PERIOD,
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      status: { in: ["active", "superseded"] },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    orderBy: { effectiveFrom: "asc" },
  });
  return rows.map((row) => {
    const parsed = attendancePeriodSchema.safeParse(row.config);
    const config = parsed.success ? parsed.data : ATTENDANCE_PERIOD_DEFAULTS;
    return {
      effectiveFrom: isoDateOf(row.effectiveFrom),
      effectiveTo: row.effectiveTo ? isoDateOf(row.effectiveTo) : null,
      cycleStartDay: config.cycleStartDay,
      lockAfterDays: config.lockAfterDays,
    };
  });
};

/**
 * What the publish would do with this cycle, from `effectiveFrom`: the transition period (only when the cycle changes), the first
 * regular period after it, the planned lock date, and the next eligible date when the chosen date is not allowed.
 * `today` is in the tenant's time zone. Read-only.
 */
export const attendanceCyclePreview = async (
  db: Reader,
  config: AttendancePeriodPolicy,
  scope: Scope,
  effectiveFrom: string,
  exceptId: string | null,
  today: string,
): Promise<AttendancePeriodPreview> => {
  const live = await attendancePeriodTimeline(db, scope, exceptId);
  const dayBefore = addDaysToIso(effectiveFrom, -1);

  // The version in force just before the change sets the cycle being replaced.
  const priorEntry = live.filter((entry) => entry.effectiveFrom <= dayBefore && (entry.effectiveTo === null || entry.effectiveTo >= dayBefore)).pop();
  const currentCycleStartDay = priorEntry?.cycleStartDay ?? ATTENDANCE_PERIOD_DEFAULTS.cycleStartDay;
  const changesCycle = currentCycleStartDay !== config.cycleStartDay;

  // Earlier versions are cut where the new one starts; later versions are untouched (the new one ends before them).
  const laterEntries = live.filter((entry) => entry.effectiveFrom > effectiveFrom);
  const candidate: AttendancePeriodTimelineEntry = {
    effectiveFrom,
    effectiveTo: laterEntries[0] ? addDaysToIso(laterEntries[0].effectiveFrom, -1) : null,
    cycleStartDay: config.cycleStartDay,
    lockAfterDays: config.lockAfterDays,
  };
  const timeline: AttendancePeriodTimelineEntry[] = [
    ...live
      .filter((entry) => entry.effectiveFrom < effectiveFrom)
      .map((entry) => (entry.effectiveTo === null || entry.effectiveTo >= effectiveFrom ? { ...entry, effectiveTo: dayBefore } : entry)),
    candidate,
    ...laterEntries,
  ];

  const first = attendancePeriodOnTimeline(effectiveFrom, timeline);
  const next = changesCycle && first ? attendancePeriodOnTimeline(addDaysToIso(first.end, 1), timeline) : null;
  const allowed = effectiveFrom > today && (!changesCycle || isCycleStart(effectiveFrom, currentCycleStartDay));

  return {
    currentCycleStartDay,
    newCycleStartDay: config.cycleStartDay,
    changesCycle,
    transition: changesCycle && first?.transition ? { start: first.start, end: first.end } : null,
    nextPeriod: next ? { start: next.start, end: next.end } : null,
    plannedLockDate: first?.plannedLockDate ?? null,
    nextEligibleDate: changesCycle && !allowed ? firstCycleStartAfter(today, currentCycleStartDay) : null,
  };
};
