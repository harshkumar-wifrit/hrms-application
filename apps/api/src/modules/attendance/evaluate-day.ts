import type { AttendanceRules } from "../../lib/policy/types/attendance-rules.js";

export type DayStatus = "present" | "late" | "half_day" | "absent" | "missing_punch" | "on_leave" | "holiday" | "weekly_off" | "corrected";
export type DayFlag =
  | "late"
  | "late_cutoff"
  | "early_exit"
  | "missing_check_in"
  | "missing_check_out"
  | "duplicate_punch_merged"
  | "duplicate_in_ignored"
  | "unmatched_out_ignored"
  | "incomplete_break"
  | "unmatched_break_end"
  | "flex_arrival_compensated"
  | "flex_arrival_exceeded"
  | "flex_compensation_incomplete"
  | "incomplete_compensation_action"
  | "flex_shift_uses_window_rules"
  | "worked_on_holiday"
  | "worked_on_weekly_off"
  | "leave_on_non_working_day"
  | "partial_leave"
  | "hr_corrected"
  | "regularization_approved"
  | "auto_clock_out";

export type AttendancePunch = {
  id?: string;
  source: string;
  at: string;
  direction: "in" | "out" | "unknown" | "break_start" | "break_end";
};

export type AttendanceSchedule = {
  date: string;
  status: "scheduled" | "off" | "missing";
  zone: string;
  shift: { id: string; name: string; kind: "fixed" | "flexible" } | null;
  shiftVersionId?: string | null;
  startAt: string | null;
  endAt: string | null;
  flexible: { windowStartAt: string; windowEndAt: string; requiredMinutes: number; coreStartAt: string | null; coreEndAt: string | null } | null;
  hours: { scheduledMinutes: number; breakMinutes: number; netWorkingMinutes: number } | null;
  breakPaid?: boolean;
  thresholds?: {
    graceInMinutes: number | null;
    graceOutMinutes: number | null;
    halfDayMinutes: number | null;
    fullDayMinutes: number | null;
  };
  isWeeklyOff?: boolean;
  weeklyOffSource?: "policy" | "roster" | "not_configured";
  weeklyOffPolicyVersion?: number | null;
};

export type AttendanceHoliday = { kind: "holiday" | "optional_picked" | "none"; name: string | null } | null;
export type ApprovedLeave = { approved: boolean; fraction: 0.5 | 1; name?: string | null } | null;
export type ApprovedRegularization = {
  approved: boolean;
  source?: "hr" | "employee";
  reason?: string | null;
  punches?: AttendancePunch[];
  statusOverride?: DayStatus;
  workedMinutesOverride?: number;
  firstInAt?: string | null;
  lastOutAt?: string | null;
} | null;

export type AttendanceRulesForDay = {
  config: AttendanceRules;
  policyName: string;
  version: number | null;
  versionId?: string | null;
  scope: string;
};

export type EvaluateDayInput = {
  schedule: AttendanceSchedule;
  holiday: AttendanceHoliday;
  punches: AttendancePunch[];
  leave: ApprovedLeave;
  regularization: ApprovedRegularization;
  rules: AttendanceRulesForDay;
};

export type EvaluateDayResult = {
  status: DayStatus;
  flags: DayFlag[];
  firstInAt: string | null;
  lastOutAt: string | null;
  workedMinutes: number;
  breakMinutes: number;
  netMinutes: number;
  lateMinutes: number;
  earlyExitMinutes: number;
  leaveFraction: number;
  lopFraction: number;
  payableFraction: number;
  explanation: { primary: string; detail: string[] };
};

type WorkInterval = { start: number; end: number };
type ComputedPunches = {
  intervals: WorkInterval[];
  breaks: WorkInterval[];
  firstInAt: string | null;
  lastOutAt: string | null;
  flags: DayFlag[];
  missingIn: boolean;
  missingOut: boolean;
  workPunchCount: number;
};

const validInstant = (value: string): number => {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`Invalid punch timestamp: ${value}`);
  return time;
};

const stablePunches = (punches: readonly AttendancePunch[]): AttendancePunch[] => [...punches].sort((a, b) =>
  validInstant(a.at) - validInstant(b.at) || a.direction.localeCompare(b.direction) || a.source.localeCompare(b.source) || (a.id ?? "").localeCompare(b.id ?? ""),
);

/** Identical-direction punches from different sources within 60 seconds are represented by the earlier punch. */
export const mergeDuplicatePunches = (punches: readonly AttendancePunch[]): { punches: AttendancePunch[]; merged: boolean } => {
  const sorted = stablePunches(punches);
  const kept: AttendancePunch[] = [];
  let merged = false;
  for (const punch of sorted) {
    const time = validInstant(punch.at);
    const duplicate = kept.find((prior) => prior.direction === punch.direction && prior.source !== punch.source && time - validInstant(prior.at) <= 60_000);
    if (duplicate) {
      merged = true;
      continue;
    }
    kept.push(punch);
  }
  return { punches: kept, merged };
};

const computePunches = (punches: readonly AttendancePunch[]): ComputedPunches => {
  const merged = mergeDuplicatePunches(punches);
  const flags: DayFlag[] = merged.merged ? ["duplicate_punch_merged"] : [];
  const workPunches = merged.punches.filter((punch) => punch.direction === "in" || punch.direction === "out" || punch.direction === "unknown");
  const breakPunches = merged.punches.filter((punch) => punch.direction === "break_start" || punch.direction === "break_end");
  const intervals: WorkInterval[] = [];
  let openIn: number | null = null;
  let firstInAt: string | null = null;
  let lastOutAt: string | null = null;
  let inferredNext: "in" | "out" = "in";
  for (const punch of workPunches) {
    const at = validInstant(punch.at);
    const direction: "in" | "out" = punch.direction === "unknown"
      ? inferredNext
      : punch.direction === "in" || punch.direction === "out" ? punch.direction : inferredNext;
    inferredNext = direction === "in" ? "out" : "in";
    if (direction === "in") {
      if (openIn !== null) {
        flags.push("duplicate_in_ignored");
        continue;
      }
      openIn = at;
      firstInAt ??= new Date(at).toISOString();
      continue;
    }
    if (openIn === null) {
      flags.push("unmatched_out_ignored");
      continue;
    }
    if (at > openIn) {
      intervals.push({ start: openIn, end: at });
      lastOutAt = new Date(at).toISOString();
    }
    openIn = null;
  }

  const breaks: WorkInterval[] = [];
  let openBreak: number | null = null;
  for (const punch of breakPunches) {
    const at = validInstant(punch.at);
    if (punch.direction === "break_start") {
      if (openBreak !== null) flags.push("incomplete_break");
      else openBreak = at;
    } else if (openBreak === null) {
      flags.push("unmatched_break_end");
    } else if (at > openBreak) {
      breaks.push({ start: openBreak, end: at });
      openBreak = null;
    }
  }
  if (openBreak !== null) flags.push("incomplete_break");
  return {
    intervals,
    breaks,
    firstInAt,
    lastOutAt,
    flags,
    missingIn: workPunches.length > 0 && firstInAt === null,
    missingOut: openIn !== null,
    workPunchCount: workPunches.length,
  };
};

const sumMinutes = (intervals: readonly WorkInterval[]): number => intervals.reduce((sum, interval) => sum + Math.max(0, Math.floor((interval.end - interval.start) / 60_000)), 0);

const overlapMinutes = (left: WorkInterval, right: WorkInterval): number => Math.max(0, Math.floor((Math.min(left.end, right.end) - Math.max(left.start, right.start)) / 60_000));

const applyRounding = (value: number, mode: AttendanceRules["roundingMode"], interval: number): number => {
  if (mode === "none") return value;
  const units = value / interval;
  const rounded = mode === "floor" ? Math.floor(units) : mode === "ceil" ? Math.ceil(units) : Math.round(units);
  return rounded * interval;
};

const formatHours = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : hours === 0 ? `${rest} minutes` : `${hours} ${hours === 1 ? "hour" : "hours"} ${rest} minutes`;
};

const formatTime = (iso: string, zone: string): string => {
  try {
    return new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso));
  } catch {
    return iso;
  }
};

const pushFlag = (flags: DayFlag[], flag: DayFlag): void => {
  if (!flags.includes(flag)) flags.push(flag);
};

const weeklyOffLabel = (date: string): string => new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00.000Z`));

const scopeAndVersion = (rules: AttendanceRulesForDay): string => {
  const version = rules.version === null ? "starter default" : `v${rules.version}`;
  return `${rules.policyName} ${version} · ${rules.scope}`;
};

/** Pure day calculation: all dates, applicable policy versions and approved inputs are supplied by the caller. */
export const evaluateDay = (input: EvaluateDayInput): EvaluateDayResult => {
  const { schedule, holiday, leave, regularization, rules } = input;
  const config = rules.config;
  const correction = regularization?.approved === true;
  const hasCorrectionOverride = correction && (
    regularization.workedMinutesOverride !== undefined
    || regularization.statusOverride !== undefined
    || (regularization.firstInAt !== undefined && regularization.lastOutAt !== undefined)
  );
  const activePunches = correction && regularization.punches ? regularization.punches : input.punches;
  const punchResult = computePunches(activePunches);
  const flags = [...punchResult.flags];
  let firstInAt = punchResult.firstInAt;
  let lastOutAt = punchResult.lastOutAt;
  let workedMinutes = sumMinutes(punchResult.intervals);
  let breakMinutes = 0;
  let unpaidBreakMinutes = 0;

  if (correction) {
    pushFlag(flags, regularization.source === "employee" ? "regularization_approved" : "hr_corrected");
    if (regularization.firstInAt !== undefined) firstInAt = regularization.firstInAt;
    if (regularization.lastOutAt !== undefined) lastOutAt = regularization.lastOutAt;
    if (regularization.workedMinutesOverride !== undefined) workedMinutes = Math.max(0, Math.round(regularization.workedMinutesOverride));
    else if (regularization.firstInAt && regularization.lastOutAt && punchResult.intervals.length === 0) {
      workedMinutes = Math.max(0, Math.floor((validInstant(regularization.lastOutAt) - validInstant(regularization.firstInAt)) / 60_000));
    }
  }

  if (config.breakMode === "fixed" && schedule.status === "scheduled" && schedule.hours) {
    breakMinutes = Math.min(workedMinutes, schedule.hours.breakMinutes);
    unpaidBreakMinutes = schedule.breakPaid ? 0 : breakMinutes;
  } else if (config.breakMode === "tracked") {
    const overlappingBreaks = punchResult.breaks.flatMap((breakInterval) => punchResult.intervals.map((workInterval) => ({
      start: Math.max(breakInterval.start, workInterval.start),
      end: Math.min(breakInterval.end, workInterval.end),
    })).filter((interval) => interval.end > interval.start));
    breakMinutes = sumMinutes(overlappingBreaks);
    unpaidBreakMinutes = schedule.breakPaid ? 0 : breakMinutes;
  }

  const rawNetMinutes = Math.max(0, workedMinutes - unpaidBreakMinutes);
  // Calculation order: merge and pair punches → compute gross minutes → deduct unpaid breaks → round net minutes → apply thresholds.
  const netMinutes = applyRounding(rawNetMinutes, config.roundingMode, config.roundingIntervalMinutes);

  const isFlexibleShift = schedule.shift?.kind === "flexible";
  const expectedStart = isFlexibleShift
    ? schedule.flexible?.coreStartAt ?? null
    : schedule.startAt;
  const lateMinutes = firstInAt && expectedStart ? Math.max(0, Math.floor((validInstant(firstInAt) - validInstant(expectedStart)) / 60_000)) : 0;
  // Flexible arrival applies to a fixed shift that started late but not after the window. Beyond the window nothing is
  // compensated (checkout stays put, no compensation flags); the half-day arrival cutoff still applies to that arrival.
  const flexArrivalPossible = config.flexibleArrivalEnabled && !isFlexibleShift && schedule.status === "scheduled" && lateMinutes > 0;
  const flexCompensationApplies = flexArrivalPossible && lateMinutes <= config.flexibleArrivalMaxMinutes;
  let compensationMinutes = 0;
  if (isFlexibleShift && config.flexibleArrivalEnabled) pushFlag(flags, "flex_shift_uses_window_rules");
  if (flexArrivalPossible && !flexCompensationApplies) pushFlag(flags, "flex_arrival_exceeded");
  if (flexCompensationApplies) compensationMinutes = lateMinutes;

  const extendCheckout = flexCompensationApplies && config.flexibleArrivalExtendCheckout && compensationMinutes > 0;
  const requiredCheckout = isFlexibleShift
    ? schedule.flexible?.coreEndAt ?? null
    : schedule.endAt && extendCheckout
      ? new Date(validInstant(schedule.endAt) + compensationMinutes * 60_000).toISOString()
      : schedule.endAt;
  const compensationComplete = flexCompensationApplies
    && config.flexibleArrivalSameDayRequired
    && lastOutAt !== null
    && requiredCheckout !== null
    && validInstant(lastOutAt) >= validInstant(requiredCheckout);
  const earlyExitMinutes = lastOutAt && requiredCheckout ? Math.max(0, Math.floor((validInstant(requiredCheckout) - validInstant(lastOutAt)) / 60_000)) : 0;
  if (earlyExitMinutes > (schedule.thresholds?.graceOutMinutes ?? config.earlyExitGraceMinutes)) pushFlag(flags, "early_exit");
  if (lateMinutes > (schedule.thresholds?.graceInMinutes ?? config.lateGraceMinutes)) pushFlag(flags, "late");

  const hasExactlyOnePunch = punchResult.workPunchCount === 1 && (punchResult.missingIn || punchResult.missingOut);
  if (!hasCorrectionOverride) {
    if (punchResult.missingIn) pushFlag(flags, "missing_check_in");
    if (punchResult.missingOut) pushFlag(flags, "missing_check_out");
  }

  let status: DayStatus;
  let attendanceFraction: number;
  const fullDayMinutes = schedule.thresholds?.fullDayMinutes ?? config.fullDayMinutes;
  const halfDayMinutes = schedule.thresholds?.halfDayMinutes ?? config.halfDayMinutes;
  if (schedule.status === "missing") {
    status = "absent";
    attendanceFraction = 0;
  } else if (schedule.status === "off") {
    status = "weekly_off";
    attendanceFraction = 1;
  } else if (!hasCorrectionOverride && (hasExactlyOnePunch || punchResult.missingOut || punchResult.missingIn)) {
    status = "missing_punch";
    attendanceFraction = config.singlePunchHandling === "half_day" ? 0.5 : 0;
  } else if (netMinutes < halfDayMinutes) {
    status = "absent";
    attendanceFraction = 0;
  } else if (netMinutes < fullDayMinutes) {
    status = "half_day";
    attendanceFraction = 0.5;
  } else {
    status = flags.includes("late") && !compensationComplete ? "late" : "present";
    attendanceFraction = 1;
  }

  const cutoff = flexArrivalPossible && config.flexibleArrivalHalfDayCutoffMinutes !== null
    ? config.flexibleArrivalHalfDayCutoffMinutes
    : config.halfDayIfLateBeyondMinutes;
  if (schedule.status === "scheduled" && cutoff !== null && lateMinutes > cutoff && status !== "absent" && status !== "missing_punch") {
    status = "half_day";
    attendanceFraction = 0.5;
    pushFlag(flags, "late_cutoff");
  }

  const compensationIncomplete = flexCompensationApplies
    && config.flexibleArrivalSameDayRequired
    && lastOutAt !== null
    && requiredCheckout !== null
    && validInstant(lastOutAt) < validInstant(requiredCheckout);
  if (compensationComplete) pushFlag(flags, "flex_arrival_compensated");
  if (compensationIncomplete) {
    pushFlag(flags, "flex_compensation_incomplete");
    if (config.incompleteCompensationAction !== "standard_rules") {
      pushFlag(flags, "incomplete_compensation_action");
      status = config.incompleteCompensationAction;
      attendanceFraction = config.incompleteCompensationAction === "half_day" ? 0.5 : 0;
    }
  }

  let leaveFraction = leave?.approved ? leave.fraction : 0;
  if (correction) {
    if (regularization.statusOverride) {
      status = regularization.statusOverride;
      attendanceFraction = status === "present" || status === "late" || status === "holiday" || status === "weekly_off" || status === "on_leave" || status === "corrected" ? 1 : status === "half_day" ? 0.5 : 0;
    } else {
      status = "corrected";
    }
    leaveFraction = 0;
  } else if (leave?.approved) {
    if (leave.fraction === 1) {
      status = "on_leave";
      attendanceFraction = 0;
    } else {
      pushFlag(flags, "partial_leave");
      if (attendanceFraction === 0) status = "half_day";
    }
  } else if (holiday?.kind === "holiday" || holiday?.kind === "optional_picked") {
    status = "holiday";
    attendanceFraction = 1;
    if (workedMinutes > 0) pushFlag(flags, "worked_on_holiday");
    if (leaveFraction > 0) pushFlag(flags, "leave_on_non_working_day");
    leaveFraction = 0;
  } else if (schedule.isWeeklyOff === true || schedule.status === "off") {
    status = "weekly_off";
    attendanceFraction = 1;
    if (workedMinutes > 0) pushFlag(flags, "worked_on_weekly_off");
    if (leaveFraction > 0) pushFlag(flags, "leave_on_non_working_day");
    leaveFraction = 0;
  }

  const coveredFraction = Math.min(1, attendanceFraction + leaveFraction);
  const payableFraction = coveredFraction;
  const lopFraction = Math.max(0, 1 - coveredFraction);
  const primary = primaryExplanation(status, netMinutes, fullDayMinutes, halfDayMinutes, lateMinutes, config.lateGraceMinutes, schedule, holiday, leave, flags);
  const detail = [
    `Rule: ${scopeAndVersion(rules)}.`,
    `Shift: ${schedule.shift?.name ?? "No assigned shift"}${schedule.shiftVersionId ? ` (version ${schedule.shiftVersionId})` : ""}; shift thresholds override policy values where set.`,
    ...(schedule.weeklyOffSource ? [`Weekly off source: ${schedule.weeklyOffSource}${schedule.weeklyOffPolicyVersion ? ` v${schedule.weeklyOffPolicyVersion}` : ""}.`] : []),
    `Calculation: ${workedMinutes} worked min − ${unpaidBreakMinutes} unpaid break min = ${rawNetMinutes} net min; ${config.roundingMode === "none" ? "no rounding" : `${config.roundingMode} to ${config.roundingIntervalMinutes}-min intervals`} gives ${netMinutes} min.`,
    `Hours thresholds: ${halfDayMinutes} min half day; ${fullDayMinutes} min full day. Late grace ${schedule.thresholds?.graceInMinutes ?? config.lateGraceMinutes} min; early-exit grace ${schedule.thresholds?.graceOutMinutes ?? config.earlyExitGraceMinutes} min.`,
    `Scope date ${schedule.date}; timezone ${schedule.zone}; leave fraction ${leaveFraction}; LOP fraction ${lopFraction}; payable fraction ${payableFraction}.`,
    ...(lateMinutes > 0 && firstInAt ? [`Arrival: ${formatTime(firstInAt, schedule.zone)}; ${lateMinutes} min after the applicable shift start.`] : []),
    ...(requiredCheckout && compensationMinutes > 0 ? [`Flexible arrival compensation: ${compensationMinutes} min; required checkout ${formatTime(requiredCheckout, schedule.zone)}${compensationIncomplete ? ", incomplete" : ", complete"}.`] : []),
    ...flags.map((flag) => `Flag: ${flag.replaceAll("_", " ")}.`),
    ...(correction && regularization.reason ? [`HR correction: ${regularization.reason}.`] : []),
  ];
  return {
    status,
    flags,
    firstInAt,
    lastOutAt,
    workedMinutes,
    breakMinutes,
    netMinutes,
    lateMinutes,
    earlyExitMinutes,
    leaveFraction,
    lopFraction,
    payableFraction,
    explanation: { primary, detail },
  };
};

const primaryExplanation = (
  status: DayStatus,
  netMinutes: number,
  fullDayMinutes: number,
  halfDayMinutes: number,
  lateMinutes: number,
  graceMinutes: number,
  schedule: AttendanceSchedule,
  holiday: AttendanceHoliday,
  leave: ApprovedLeave,
  flags: readonly DayFlag[],
): string => {
  if (status === "corrected") return "Attendance corrected by HR.";
  if (status === "holiday") return `Holiday${holiday?.name ? ` — ${holiday.name}` : ""}.`;
  if (status === "weekly_off") return `Weekly off — ${weeklyOffLabel(schedule.date)}.`;
  if (status === "on_leave") return "On approved leave.";
  if (status === "missing_punch") return flags.includes("missing_check_out") ? "Missing punch — check-out is missing." : "Missing punch — check-in is missing.";
  if (status === "absent") return `Absent — worked less than ${formatHours(halfDayMinutes)}.`;
  if (status === "half_day") return leave?.approved && leave.fraction === 0.5 && netMinutes < halfDayMinutes
    ? "Half day — approved half-day leave; the remaining time was not worked."
    : `Half day — worked ${formatHours(netMinutes)}. Required full-day hours: ${formatHours(fullDayMinutes)}.`;
  if (flags.includes("flex_arrival_compensated")) return "Present — arrival delay compensated on the same day.";
  if (status === "late") return `Late — arrived ${lateMinutes} minutes after shift start. Allowed grace: ${graceMinutes} minutes.`;
  if (status === "present") return `Present — completed ${formatHours(netMinutes)} working time.`;
  return "Attendance evaluated.";
};

/** True for a configured weekday or nth weekday pattern. The caller must apply roster overrides separately. */
export const isConfiguredWeeklyOff = (date: string, rules: AttendanceRules): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Use YYYY-MM-DD for a weekly-off calculation");
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  const weekday = (["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const)[day]!;
  if (rules.weeklyOffMode === "fixed_weekdays") return rules.weeklyOffDays.includes(weekday);
  if (rules.weeklyOffMode !== "monthly_pattern") return false;
  const parts = date.split("-").map(Number);
  const occurrence = Math.floor(((parts[2] ?? 1) - 1) / 7) + 1;
  const code = `${["first", "second", "third", "fourth", "fifth"][occurrence - 1]}_${weekday}`;
  return rules.monthlyOffPatterns.includes(code as (typeof rules.monthlyOffPatterns)[number]);
};
