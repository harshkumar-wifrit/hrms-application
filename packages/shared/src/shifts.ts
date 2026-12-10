// Shift master and roster (spec 49). Pure rules shared by the API and the web form: the timing and break rules, the
// calculated hours, and the rotation arithmetic. No database and no time zone here — a shift's start and end are
// wall-clock "HH:MM" in the branch's zone, and the API turns them into instants (apps/api/src/modules/shifts).
import { z } from "zod";

export const SHIFT_KINDS = ["fixed", "flexible"] as const;
export type ShiftKind = (typeof SHIFT_KINDS)[number];

export const SHIFT_STATUSES = ["active", "inactive"] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

export const ROTATION_STATUSES = ["draft", "published"] as const;
export type RotationStatus = (typeof ROTATION_STATUSES)[number];

export const MINUTES_PER_DAY = 24 * 60;
/** Longest allowed scheduled span: a shift cannot run for more than a day. */
export const MAX_SHIFT_MINUTES = MINUTES_PER_DAY - 1;
export const MAX_BREAK_MINUTES = 720;
export const MAX_THRESHOLD_MINUTES = 1440;
/** Early Clock In and Automatic Clock Out durations: 0 to 24 hours, in minutes. */
export const MAX_PUNCH_WINDOW_MINUTES = 1440;
export const MAX_ROTATION_STEPS = 60;
export const MAX_ROTATION_CYCLE_DAYS = 1000;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ShiftIssue = { field: string; message: string };

/** "HH:MM" → minutes after midnight. Assumes the format was checked. */
export const toMinutes = (time: string): number => {
  const [hours, minutes] = time.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
};

/** Minutes after midnight → "HH:MM". */
export const fromMinutes = (minutes: number): string => {
  const normalized = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
};

/** A shift that ends at a clock time earlier than (or, never, equal to) its start runs past midnight. */
export const crossesMidnight = (startTime: string, endTime: string): boolean => toMinutes(endTime) < toMinutes(startTime);

/** Minutes from `from` forward to `to` on the clock, 1..1439 when they differ. */
export const clockSpan = (from: string, to: string): number => (toMinutes(to) - toMinutes(from) + MINUTES_PER_DAY) % MINUTES_PER_DAY;

/** The version's timing fields as the rules see them. Shared by the Zod schemas and the pure validator. */
export type ShiftVersionFields = {
  startTime: string;
  endTime: string;
  scheduledBreakMinutes: number;
  breakPaid: boolean;
  breakStart?: string | null;
  breakEnd?: string | null;
  requiredMinutes?: number | null;
  coreStart?: string | null;
  coreEnd?: string | null;
  graceInMinutes?: number | null;
  graceOutMinutes?: number | null;
  halfDayMinutes?: number | null;
  fullDayMinutes?: number | null;
  /** Null inherits the attendance rules; 0 is a real value (no early window / closure at the shift end). */
  earlyClockInMinutes?: number | null;
  autoClockOutMinutes?: number | null;
};

/**
 * Every rule a shift version must satisfy, in plain code so the API and the form report the same problem. An empty
 * list means the version is valid. `field` is the form field the message belongs to.
 */
export const shiftVersionIssues = (version: ShiftVersionFields, kind: ShiftKind): ShiftIssue[] => {
  const issues: ShiftIssue[] = [];
  const add = (field: string, message: string) => issues.push({ field, message });

  if (!TIME_PATTERN.test(version.startTime)) add("startTime", "Enter a start time such as 09:00");
  if (!TIME_PATTERN.test(version.endTime)) add("endTime", "Enter an end time such as 18:00");
  if (issues.length > 0) return issues;

  if (version.startTime === version.endTime) {
    add("endTime", "Start and end cannot be the same time. A shift needs a different end time.");
    return issues;
  }

  const span = clockSpan(version.startTime, version.endTime);
  const offsetInShift = (time: string): number => clockSpan(version.startTime, time);

  if (span > MAX_SHIFT_MINUTES) add("endTime", "A shift cannot be longer than 24 hours");

  const breakMinutes = version.scheduledBreakMinutes;
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > MAX_BREAK_MINUTES) {
    add("scheduledBreakMinutes", `Break must be between 0 and ${MAX_BREAK_MINUTES} minutes`);
  } else if (breakMinutes >= span) {
    add("scheduledBreakMinutes", "Break must be shorter than the shift");
  }

  const hasBreakStart = Boolean(version.breakStart);
  const hasBreakEnd = Boolean(version.breakEnd);
  if (hasBreakStart !== hasBreakEnd) {
    add(hasBreakStart ? "breakEnd" : "breakStart", "Enter both the break start and the break end, or neither");
  } else if (hasBreakStart && hasBreakEnd) {
    if (!TIME_PATTERN.test(version.breakStart!) || !TIME_PATTERN.test(version.breakEnd!)) {
      add("breakStart", "Enter break times such as 13:00");
    } else {
      const from = offsetInShift(version.breakStart!);
      const to = offsetInShift(version.breakEnd!);
      if (from >= span || to > span || to <= from) {
        add("breakStart", "The break window must fall inside the shift");
      } else if (to - from < breakMinutes) {
        add("breakEnd", "The break window is shorter than the break duration");
      }
    }
  }

  if (kind === "fixed") {
    if (version.requiredMinutes != null) add("requiredMinutes", "Required hours apply to flexible shifts only");
    if (version.coreStart || version.coreEnd) add("coreStart", "Core hours apply to flexible shifts only");
  } else {
    if (version.requiredMinutes == null) {
      add("requiredMinutes", "Enter the hours an employee must work inside the window");
    } else if (!Number.isInteger(version.requiredMinutes) || version.requiredMinutes < 1 || version.requiredMinutes > MAX_SHIFT_MINUTES) {
      add("requiredMinutes", "Required hours must be at least one minute");
    } else if (version.requiredMinutes + Math.max(breakMinutes, 0) > span) {
      add("requiredMinutes", "Required hours plus the break do not fit inside the working window");
    }
    const hasCoreStart = Boolean(version.coreStart);
    const hasCoreEnd = Boolean(version.coreEnd);
    if (hasCoreStart !== hasCoreEnd) {
      add(hasCoreStart ? "coreEnd" : "coreStart", "Enter both core start and core end, or neither");
    } else if (hasCoreStart && hasCoreEnd) {
      if (!TIME_PATTERN.test(version.coreStart!) || !TIME_PATTERN.test(version.coreEnd!)) {
        add("coreStart", "Enter core times such as 11:00");
      } else {
        const from = offsetInShift(version.coreStart!);
        const to = offsetInShift(version.coreEnd!);
        if (from >= span || to > span || to <= from) add("coreStart", "Core hours must fall inside the working window");
      }
    }
  }

  const grace = (value: number | null | undefined, field: string) => {
    if (value != null && (!Number.isInteger(value) || value < 0 || value > 240)) add(field, "Grace must be between 0 and 240 minutes");
  };
  grace(version.graceInMinutes, "graceInMinutes");
  grace(version.graceOutMinutes, "graceOutMinutes");

  const punchWindow = (value: number | null | undefined, field: string) => {
    if (value != null && (!Number.isInteger(value) || value < 0 || value > MAX_PUNCH_WINDOW_MINUTES)) add(field, "Enter a duration between 0 and 24 hours");
  };
  punchWindow(version.earlyClockInMinutes, "earlyClockInMinutes");
  punchWindow(version.autoClockOutMinutes, "autoClockOutMinutes");

  const threshold = (value: number | null | undefined, field: string) => {
    if (value != null && (!Number.isInteger(value) || value < 1 || value > MAX_THRESHOLD_MINUTES)) {
      add(field, "Enter a number of minutes between 1 and 1440");
    }
  };
  threshold(version.halfDayMinutes, "halfDayMinutes");
  threshold(version.fullDayMinutes, "fullDayMinutes");
  if (version.halfDayMinutes != null && version.fullDayMinutes != null && version.halfDayMinutes >= version.fullDayMinutes) {
    add("halfDayMinutes", "Half-day hours must be less than full-day hours");
  }

  return issues;
};

/** Working hours a version gives, computed from its timing. Nothing here is typed in by hand. */
export type ShiftHours = {
  crossesMidnight: boolean;
  /** Start to end on the clock (the window for a flexible shift). */
  scheduledMinutes: number;
  breakMinutes: number;
  /** Hours the employee actually works: scheduled minus break, or the required hours for a flexible shift. */
  netWorkingMinutes: number;
  /** Hours the employee is paid for: an unpaid break is not paid, a paid break is. */
  paidScheduledMinutes: number;
};

export const shiftHours = (version: Pick<ShiftVersionFields, "startTime" | "endTime" | "scheduledBreakMinutes" | "breakPaid" | "requiredMinutes">, kind: ShiftKind): ShiftHours => {
  const scheduled = clockSpan(version.startTime, version.endTime);
  const breakMinutes = version.scheduledBreakMinutes;
  const netWorking = kind === "flexible" && version.requiredMinutes != null ? version.requiredMinutes : scheduled - breakMinutes;
  const paid = netWorking + (version.breakPaid ? breakMinutes : 0);
  return {
    crossesMidnight: crossesMidnight(version.startTime, version.endTime),
    scheduledMinutes: scheduled,
    breakMinutes,
    netWorkingMinutes: netWorking,
    paidScheduledMinutes: paid,
  };
};

/** "8 h 30 min" / "8 h" — the label the screens show for a minute count. */
export const formatMinutes = (minutes: number | null | undefined): string => {
  if (minutes == null) return "—";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return `${hours} h`;
  if (hours === 0) return `${rest} min`;
  return `${hours} h ${rest} min`;
};

// ─── Zod schemas (the request bodies) ─────────────────────────────────────────────────────────

const timeField = z.string().regex(TIME_PATTERN, "Enter a time such as 09:00");
const optionalTime = timeField.nullable().optional();
const dayField = z.string().regex(ISO_DATE, "Enter a date");
const minutesField = (max: number, label: string) =>
  z.number({ message: label }).int(label).min(0, label).max(max, label);

const versionShape = {
  effectiveFrom: dayField,
  startTime: timeField,
  endTime: timeField,
  scheduledBreakMinutes: minutesField(MAX_BREAK_MINUTES, `Break must be between 0 and ${MAX_BREAK_MINUTES} minutes`).default(0),
  breakPaid: z.boolean().default(false),
  breakStart: optionalTime,
  breakEnd: optionalTime,
  requiredMinutes: z.number().int().min(1).max(MAX_SHIFT_MINUTES).nullable().optional(),
  coreStart: optionalTime,
  coreEnd: optionalTime,
  graceInMinutes: z.number().int().min(0).max(240).nullable().optional(),
  graceOutMinutes: z.number().int().min(0).max(240).nullable().optional(),
  halfDayMinutes: z.number().int().min(1).max(MAX_THRESHOLD_MINUTES).nullable().optional(),
  fullDayMinutes: z.number().int().min(1).max(MAX_THRESHOLD_MINUTES).nullable().optional(),
  earlyClockInMinutes: z.number().int().min(0).max(MAX_PUNCH_WINDOW_MINUTES).nullable().optional(),
  autoClockOutMinutes: z.number().int().min(0).max(MAX_PUNCH_WINDOW_MINUTES).nullable().optional(),
  changeReason: z.string().trim().max(300, "Keep the reason under 300 characters").optional(),
};

const identityShape = {
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, "Code: 2–20 letters, digits or hyphens, starting with a letter or digit"),
  name: z.string().trim().min(1, "Enter a shift name").max(80, "Keep the name under 80 characters"),
  kind: z.enum(SHIFT_KINDS, { message: "Choose a shift type" }),
};

/** A new version of an existing shift: the timing, effective from a date. Its kind comes from the shift. */
export const shiftVersionSchema = z.object(versionShape);
/** A new shift (identity and its first version), with the timing rules applied across the whole form. */
export const shiftCreateSchema = z.object({ ...identityShape, ...versionShape }).superRefine((value, ctx) => {
  for (const issue of shiftVersionIssues(value, value.kind)) {
    ctx.addIssue({ code: "custom", path: [issue.field], message: issue.message });
  }
});
export const shiftUpdateSchema = z.object({ name: identityShape.name });
export const shiftStatusSchema = z.object({ status: z.enum(SHIFT_STATUSES) });

export type ShiftVersionInput = z.infer<typeof shiftVersionSchema>;
export type ShiftCreateInput = z.infer<typeof shiftCreateSchema>;

/** Validate a version against its shift's kind (used by the API when a new version is published). */
export const validateShiftVersionInput = (input: ShiftVersionInput, kind: ShiftKind): ShiftIssue[] => shiftVersionIssues(input, kind);

// ─── Rotation patterns ─────────────────────────────────────────────────────────────────────

export type RotationStepLike = { shiftId: string | null; days: number };

/** Whole days since 1970-01-01 for a `YYYY-MM-DD` date (no time zone involved). */
export const dayNumber = (isoDate: string): number => Math.round(Date.parse(`${isoDate}T00:00:00Z`) / 86_400_000);

/** The total length of one cycle, in days. */
export const rotationCycleDays = (steps: readonly RotationStepLike[]): number => steps.reduce((sum, step) => sum + step.days, 0);

/**
 * Which step applies on a date. Day 0 is the anchor date and the first day of step 1; the cycle repeats forwards and
 * backwards from the anchor. Returns null when there are no steps. `shiftId` null means a weekly off / rest step.
 */
export const rotationStepOn = (
  steps: readonly (RotationStepLike & { position: number })[],
  anchorDate: string,
  date: string,
): { position: number; shiftId: string | null; dayInCycle: number; cycleDays: number } | null => {
  const cycle = rotationCycleDays(steps);
  if (cycle <= 0) return null;
  const offset = dayNumber(date) - dayNumber(anchorDate);
  const dayInCycle = ((offset % cycle) + cycle) % cycle;
  let cursor = 0;
  for (const step of [...steps].sort((a, b) => a.position - b.position)) {
    if (dayInCycle < cursor + step.days) return { position: step.position, shiftId: step.shiftId, dayInCycle, cycleDays: cycle };
    cursor += step.days;
  }
  return null;
};

/** Structural rules for a rotation: steps in order, each 1–366 days, a cycle that is not empty or absurdly long. */
export const rotationIssues = (steps: readonly RotationStepLike[]): ShiftIssue[] => {
  const issues: ShiftIssue[] = [];
  if (steps.length === 0) issues.push({ field: "steps", message: "Add at least one step to the rotation" });
  if (steps.length > MAX_ROTATION_STEPS) issues.push({ field: "steps", message: `A rotation can have at most ${MAX_ROTATION_STEPS} steps` });
  steps.forEach((step, index) => {
    if (!Number.isInteger(step.days) || step.days < 1 || step.days > 366) {
      issues.push({ field: `steps.${index}.days`, message: "Each step must last between 1 and 366 days" });
    }
  });
  if (rotationCycleDays(steps) > MAX_ROTATION_CYCLE_DAYS) {
    issues.push({ field: "steps", message: `One cycle can be at most ${MAX_ROTATION_CYCLE_DAYS} days` });
  }
  return issues;
};

export const rotationPatternSchema = z.object({
  name: z.string().trim().min(1, "Enter a pattern name").max(80, "Keep the name under 80 characters"),
  anchorDate: dayField,
  steps: z
    .array(
      z.object({
        /** null = an off step (rest day). */
        shiftId: z.string().trim().min(1).nullable(),
        days: z.number().int("Enter whole days").min(1, "Each step must last at least 1 day").max(366, "Each step must last at most 366 days"),
      }),
    )
    .max(MAX_ROTATION_STEPS, `A rotation can have at most ${MAX_ROTATION_STEPS} steps`),
});

export type RotationPatternInput = z.infer<typeof rotationPatternSchema>;

// ─── My shift & roster (ESS, spec 49): the employee's own read model. Names and clock times only: no codes or ids. ───

export type MyRosterTiming = { startTime: string; endTime: string; crossesMidnight: boolean };

/** The arrangement in force for the employee: their assignment (a shift or a rotation), else the default for their branch. */
export type MyRosterArrangement = {
  source: "assignment" | "default";
  kind: "fixed" | "flexible" | "rotation";
  /** The shift's name, or the rotation's name for a rotation. */
  name: string;
  rotation: { name: string; cycleDays: number; todayStatus: "scheduled" | "off" | "missing" } | null;
  /** Clock times in force today (for a flexible shift, the window). Null on a rotation's off day. */
  timing: MyRosterTiming | null;
  /** Working hours and break for the shift in force today. */
  workingMinutes: number | null;
  breakMinutes: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type MyRosterUpcoming = {
  effectiveFrom: string;
  kind: "fixed" | "flexible" | "rotation";
  name: string;
  timing: MyRosterTiming | null;
};

export type MyRosterDay = {
  date: string;
  status: "scheduled" | "off" | "missing";
  shift: { name: string; kind: ShiftKind } | null;
  timing: MyRosterTiming | null;
  rotationName: string | null;
  /** A one-day roster change applies to this day. */
  adjusted: boolean;
  holiday: { kind: "holiday" | "optional_picked"; name: string } | null;
};

export type MyRoster = {
  today: string;
  view: "week" | "month";
  from: string;
  to: string;
  current: MyRosterArrangement | null;
  upcoming: MyRosterUpcoming | null;
  days: MyRosterDay[];
};
