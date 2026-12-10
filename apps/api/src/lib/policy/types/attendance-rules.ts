import { z } from "zod";
import { firstCycleStartAfter, isCycleStart, type PolicyScopeType } from "@hrms/shared";
import { registerPolicyType, type PolicyPublishContext, type PolicyReferenceReader } from "../registry.js";
import { addDaysToIso, dateOfIso, isoDateOf } from "../../dates.js";

export const ATTENDANCE_RULES = "attendance_rules";
export const ATTENDANCE_PERIOD = "attendance_period";

export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export const MONTHLY_OFF_PATTERNS = [
  "first_monday", "second_monday", "third_monday", "fourth_monday", "fifth_monday",
  "first_tuesday", "second_tuesday", "third_tuesday", "fourth_tuesday", "fifth_tuesday",
  "first_wednesday", "second_wednesday", "third_wednesday", "fourth_wednesday", "fifth_wednesday",
  "first_thursday", "second_thursday", "third_thursday", "fourth_thursday", "fifth_thursday",
  "first_friday", "second_friday", "third_friday", "fourth_friday", "fifth_friday",
  "first_saturday", "second_saturday", "third_saturday", "fourth_saturday", "fifth_saturday",
  "first_sunday", "second_sunday", "third_sunday", "fourth_sunday", "fifth_sunday",
] as const;

const minutes = (label: string, max = 1440) => z.number().int(`${label} must be a whole number of minutes`).min(0, `${label} cannot be negative`)
  .max(max, max % 60 === 0 ? `${label} cannot be more than ${max / 60} hours` : `${label} cannot be more than ${max} minutes`);

const scheduleMinutes = (startTime: string, endTime: string, crossesMidnight: boolean): number => {
  const toMinutes = (value: string): number => {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (!match) return 0;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  let result = end - start;
  if (crossesMidnight || result <= 0) result += 1440;
  return result;
};

const checkScheduledHours = async (
  db: PolicyReferenceReader,
  config: AttendanceRules,
  scope: { scopeType: PolicyScopeType; scopeId: string },
  effectiveFrom: string,
): Promise<{ field: string; message: string } | null> => {
  // The schedule service owns employee assignment and shift overrides. Validate against active
  // shift versions available on the effective date; tenants without shifts can configure policies first.
  void scope;
  const day = new Date(`${effectiveFrom}T00:00:00.000Z`);
  const versions = await db.shiftVersion.findMany({
    where: {
      effectiveFrom: { lte: day },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
      shift: { status: "active" },
    },
    select: { startTime: true, endTime: true, crossesMidnight: true, scheduledBreakMinutes: true, breakPaid: true },
  });
  if (versions.length === 0) return null;
  const maxNetMinutes = Math.max(...versions.map((version) => {
    const scheduled = scheduleMinutes(version.startTime, version.endTime, version.crossesMidnight);
    const unpaidBreak = config.breakMode !== "none" && !version.breakPaid ? version.scheduledBreakMinutes : 0;
    return Math.max(0, scheduled - unpaidBreak);
  }));
  if (config.fullDayMinutes > maxNetMinutes) {
    return {
      field: "config.fullDayMinutes",
      message: `Full-day hours exceed the longest scheduled working time after unpaid breaks (${maxNetMinutes} minutes). Adjust the policy or the shift schedule.`,
    };
  }
  if (config.halfDayMinutes > maxNetMinutes) {
    return {
      field: "config.halfDayMinutes",
      message: `Half-day hours exceed the longest scheduled working time after unpaid breaks (${maxNetMinutes} minutes). Adjust the policy or the shift schedule.`,
    };
  }
  return null;
};

export const attendanceRulesSchema = z.strictObject({
  schemaVersion: z.literal(1),
  policyName: z.string().trim().min(1).max(100).meta({ title: "Policy Name" }),
  description: z.string().trim().max(1000).meta({ title: "Description (Optional)" }),
  fullDayMinutes: minutes("Full-day hours").min(1).meta({ title: "Full-Day Hours", description: "Hours worked for a full day." }),
  halfDayMinutes: minutes("Half-day hours").min(1).meta({ title: "Half-Day Hours", description: "Less than this worked is absent." }),
  lateGraceMinutes: minutes("Late grace", 240).meta({ title: "Late Grace", description: "Minutes" }),
  halfDayIfLateBeyondMinutes: minutes("Half-day late cutoff", 720).nullable().meta({ title: "Half-Day Cutoff", description: "Arriving later than this counts as a half day." }),
  earlyExitGraceMinutes: minutes("Early-exit grace", 240).meta({ title: "Early Exit Grace", description: "Minutes" }),
  flexibleArrivalEnabled: z.boolean().meta({ title: "Enable Flexible Arrival" }),
  flexibleArrivalMaxMinutes: minutes("Maximum flexible arrival", 240).meta({ title: "Arrival Window", description: "Minutes after shift start that still count." }),
  flexibleArrivalSameDayRequired: z.boolean().meta({ title: "Same-Day Compensation", description: "Compensation must be completed the same day." }),
  flexibleArrivalExtendCheckout: z.boolean().meta({ title: "Extend Required Checkout" }),
  flexibleArrivalHalfDayCutoffMinutes: minutes("Flexible-arrival half-day cutoff", 720).nullable().meta({ title: "Half-Day Arrival Cutoff", description: "Arriving later than this is a half day." }),
  incompleteCompensationAction: z.enum(["standard_rules", "half_day", "absent"]).meta({ title: "If Compensation Is Incomplete" }),
  breakMode: z.enum(["none", "fixed", "tracked"]).meta({ title: "Break Type" }),
  weeklyOffMode: z.enum(["fixed_weekdays", "monthly_pattern", "roster", "none"]).meta({ title: "Weekly Off Pattern" }),
  weeklyOffDays: z.array(z.enum(WEEKDAYS)).max(7).meta({ title: "Weekly Offs" }),
  monthlyOffPatterns: z.array(z.enum(MONTHLY_OFF_PATTERNS)).max(35).meta({ title: "Monthly Pattern" }),
  roundingMode: z.enum(["none", "nearest", "floor", "ceil"]).meta({ title: "Rounding Type" }),
  roundingIntervalMinutes: z.number().int().min(1).max(60).meta({ title: "Interval", description: "Minutes" }),
  singlePunchHandling: z.enum(["absent", "half_day"]).meta({ title: "Single Punch" }),
  webPunchEnabled: z.boolean().meta({ title: "Web Punch" }),
  geofenceMode: z.enum(["off", "flag"]).meta({ title: "Location Check" }),
  maxOfflineHours: z.number().int().min(0).max(720).meta({ title: "Offline Limit", description: "Hours" }),
  // Attendance lifecycle timing. Optional so versions published before these settings existed still parse; a missing or
  // empty value means "not configured": Clock In is not restricted before the shift and no automatic clock-out happens.
  // 0 is a real value (no early window; automatic clock-out exactly at the shift end). A shift may override both.
  earlyClockInMinutes: minutes("Early Clock In").nullable().optional().meta({ title: "Early Clock In", description: "Before shift start" }),
  autoClockOutMinutes: minutes("Automatic Clock Out").nullable().optional().meta({ title: "Automatic Clock Out", description: "After shift end" }),
}).superRefine((value, ctx) => {
  if (value.halfDayMinutes > value.fullDayMinutes) {
    ctx.addIssue({ code: "custom", path: ["halfDayMinutes"], message: "Half-day hours must not exceed full-day hours" });
  }
  if (value.weeklyOffMode === "fixed_weekdays" && value.weeklyOffDays.length === 0) {
    ctx.addIssue({ code: "custom", path: ["weeklyOffDays"], message: "Choose at least one weekly off day" });
  }
  if (value.weeklyOffMode !== "fixed_weekdays" && value.weeklyOffDays.length > 0) {
    ctx.addIssue({ code: "custom", path: ["weeklyOffDays"], message: "Clear weekday selections when another weekly-off schedule is chosen" });
  }
  if (value.weeklyOffMode === "monthly_pattern" && value.monthlyOffPatterns.length === 0) {
    ctx.addIssue({ code: "custom", path: ["monthlyOffPatterns"], message: "Choose at least one monthly pattern" });
  }
  if (value.weeklyOffMode !== "monthly_pattern" && value.monthlyOffPatterns.length > 0) {
    ctx.addIssue({ code: "custom", path: ["monthlyOffPatterns"], message: "Clear monthly patterns when another weekly-off schedule is chosen" });
  }
});

export type AttendanceRules = z.infer<typeof attendanceRulesSchema>;

export const ATTENDANCE_RULES_DEFAULTS: AttendanceRules = {
  schemaVersion: 1,
  policyName: "Standard Attendance Policy",
  description: "Editable starter draft. Review scheduled hours, unpaid breaks and local requirements before publishing.",
  fullDayMinutes: 480,
  halfDayMinutes: 240,
  lateGraceMinutes: 10,
  halfDayIfLateBeyondMinutes: 30,
  earlyExitGraceMinutes: 10,
  flexibleArrivalEnabled: false,
  flexibleArrivalMaxMinutes: 30,
  flexibleArrivalSameDayRequired: true,
  flexibleArrivalExtendCheckout: true,
  flexibleArrivalHalfDayCutoffMinutes: 30,
  incompleteCompensationAction: "standard_rules",
  breakMode: "fixed",
  weeklyOffMode: "fixed_weekdays",
  weeklyOffDays: ["sunday"],
  monthlyOffPatterns: [],
  roundingMode: "none",
  roundingIntervalMinutes: 1,
  singlePunchHandling: "absent",
  webPunchEnabled: true,
  geofenceMode: "off",
  maxOfflineHours: 48,
  earlyClockInMinutes: null,
  autoClockOutMinutes: null,
};

export const attendancePeriodSchema = z.strictObject({
  schemaVersion: z.literal(1),
  policyName: z.string().trim().min(1).max(100).meta({ title: "Policy Name" }),
  description: z.string().trim().max(1000).meta({ title: "Description (Optional)" }),
  cycleStartDay: z.number().int().min(1).max(28).meta({ title: "Cycle Start Day", description: "Day of the month the period starts (1–28)." }),
  lockAfterDays: z.number().int().min(0).max(90).meta({ title: "Lock After Days", description: "Days after the period ends." }),
});

export type AttendancePeriodPolicy = z.infer<typeof attendancePeriodSchema>;

export const ATTENDANCE_PERIOD_DEFAULTS: AttendancePeriodPolicy = {
  schemaVersion: 1,
  policyName: "Monthly Attendance Cycle",
  description: "Editable starter draft. No attendance locking is performed by this policy.",
  cycleStartDay: 1,
  lockAfterDays: 5,
};

registerPolicyType<AttendanceRules>({
  type: ATTENDANCE_RULES,
  label: "Attendance rules",
  scopes: ["none", "entity", "branch", "group"],
  schema: attendanceRulesSchema,
  defaults: ATTENDANCE_RULES_DEFAULTS,
  validateBeforePublish: checkScheduledHours,
  describe: (config) => `${config.policyName} · ${config.fullDayMinutes} min full day · ${config.lateGraceMinutes} min late grace`,
});

const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "1 January 2027" — the form the popup and messages use. Computed from the ISO date, never from the server's time zone. */
export const longDate = (iso: string): string => {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  return `${day} ${LONG_MONTHS[month - 1]} ${year}`;
};

/**
 * A change of cycle start day is valid only when it can be read off the timeline without overlaps or gaps (spec 50, cycle
 * transitions). The rules, all judged against the version in force just before the change:
 *  - it takes effect after today in the tenant's time zone, so no period that has started or locked is rewritten;
 *  - it takes effect on the first day of a period under the cycle in force until then (a cycle start), so the old cycle
 *    closes cleanly and the transition period from that date to the first new cycle start is derived, not stored;
 *  - a later scheduled version that changes the cycle again must still start on a cycle start of the new cycle.
 * Changes that keep the cycle start day (lock days, name) have no transition and are not restricted here.
 */
const checkCycleTransition = async (
  db: PolicyReferenceReader,
  config: AttendancePeriodPolicy,
  scope: { scopeType: PolicyScopeType; scopeId: string },
  effectiveFrom: string,
  context: PolicyPublishContext,
): Promise<{ field: string; message: string } | null> => {
  const day = dateOfIso(effectiveFrom);
  const live = {
    policyType: ATTENDANCE_PERIOD,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    status: { in: ["active" as const, "superseded" as const] },
    ...(context.replacingId ? { id: { not: context.replacingId } } : {}),
  };
  const previous = await db.policyVersion.findFirst({ where: { ...live, effectiveFrom: { lt: day } }, orderBy: { effectiveFrom: "desc" } });
  const runningOnDayBefore = previous && (!previous.effectiveTo || isoDateOf(previous.effectiveTo) >= addDaysToIso(effectiveFrom, -1));
  const prior = previous && runningOnDayBefore ? (parsePolicyConfigOrNull(previous.config) ?? ATTENDANCE_PERIOD_DEFAULTS) : ATTENDANCE_PERIOD_DEFAULTS;
  if (prior.cycleStartDay === config.cycleStartDay) return null;

  const nextEligible = firstCycleStartAfter(context.today, prior.cycleStartDay);
  if (effectiveFrom <= context.today) {
    return {
      field: "effectiveFrom",
      message: `A change of cycle start day must take effect after today. The next date it can take effect is ${longDate(nextEligible)}.`,
    };
  }
  if (!isCycleStart(effectiveFrom, prior.cycleStartDay)) {
    return {
      field: "effectiveFrom",
      message: `The cycle start day is currently day ${prior.cycleStartDay}, so a change can only take effect on day ${prior.cycleStartDay} of a month. The next eligible date is ${longDate(nextEligible)}.`,
    };
  }

  const after = await db.policyVersion.findFirst({ where: { ...live, effectiveFrom: { gt: day } }, orderBy: { effectiveFrom: "asc" } });
  if (after) {
    const laterConfig = parsePolicyConfigOrNull(after.config) ?? ATTENDANCE_PERIOD_DEFAULTS;
    const afterDate = isoDateOf(after.effectiveFrom);
    if (laterConfig.cycleStartDay !== config.cycleStartDay && !isCycleStart(afterDate, config.cycleStartDay)) {
      return {
        field: "effectiveFrom",
        message: `Version ${after.version} changes the cycle start day on ${longDate(afterDate)}, which is not a cycle start under the new day ${config.cycleStartDay}. Choose another date, or cancel version ${after.version} first.`,
      };
    }
  }
  return null;
};

const parsePolicyConfigOrNull = (raw: unknown): AttendancePeriodPolicy | null => {
  const parsed = attendancePeriodSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
};

registerPolicyType<AttendancePeriodPolicy>({
  type: ATTENDANCE_PERIOD,
  label: "Attendance period",
  scopes: ["none", "entity"],
  schema: attendancePeriodSchema,
  defaults: ATTENDANCE_PERIOD_DEFAULTS,
  validateBeforePublish: checkCycleTransition,
  describe: (config) => `${config.policyName} · cycle starts day ${config.cycleStartDay} · planned lock ${config.lockAfterDays} days after period end`,
});
