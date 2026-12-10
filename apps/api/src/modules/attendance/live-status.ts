import type { AttendanceSchedule, DayStatus, EvaluateDayResult } from "./evaluate-day.js";

// Spec 51: what the employee sees while a workday is still in progress. This is presentation only. It calculates nothing
// the Spec 50 evaluator does not already calculate: lateness and the late flag come from `evaluateDay`, the shift times
// and grace from the resolved schedule and policy. The evaluator's own result (and its explanation) is unchanged and
// stays in the response next to this.

export type LiveActivity = "not_clocked_in" | "clocked_in" | "on_break" | "clocked_out";
export type LiveState = "on_time" | "late" | "missing_clock_out" | "not_clocked_in" | "no_shift" | "day_result" | "auto_clock_out";

export type LiveAttendance = {
  activity: LiveActivity;
  activityLabel: string;
  state: LiveState;
  stateLabel: string;
  explanation: string;
  /** A missing clock-out that needs the employee's attention (the scheduled shift has ended and they are still clocked in). */
  attention: boolean;
  review: { required: boolean; reasons: string[] };
  provisional: true;
};

type LivePunch = { kind: string; reviewFlags: readonly string[] };

export type LiveAttendanceInput = {
  punches: readonly LivePunch[];
  nextAction: "in" | "out" | "break_start" | "break_end";
  result: Pick<EvaluateDayResult, "status" | "flags" | "lateMinutes" | "explanation">;
  schedule: Pick<AttendanceSchedule, "status" | "zone" | "startAt" | "endAt" | "flexible" | "thresholds"> & { shift: { kind: "fixed" | "flexible" } | null };
  lateGraceMinutes: number;
  now: Date;
  /** The session was closed by the automatic clock-out (its system punch), not by the employee. */
  autoClockedOut?: { at: string } | null;
  /** While clocked in: when the session will be closed automatically, if a deadline applies. */
  autoClockOutAt?: string | null;
};

const ACTIVITY_LABEL: Record<LiveActivity, string> = {
  not_clocked_in: "Not Clocked In",
  clocked_in: "Clocked In",
  on_break: "On Break",
  clocked_out: "Attendance Completed",
};

const DAY_LABEL: Record<DayStatus, string> = {
  present: "Present",
  late: "Late",
  half_day: "Half Day",
  absent: "Absent",
  missing_punch: "Missing Punch",
  on_leave: "On Leave",
  holiday: "Holiday",
  weekly_off: "Weekly Off",
  corrected: "Corrected",
};

/** Days whose meaning does not depend on the clock: leave, holidays, weekly offs and HR corrections speak for themselves. */
const SETTLED_DAY: ReadonlySet<DayStatus> = new Set(["on_leave", "holiday", "weekly_off", "corrected"]);

const AUTO_CLOCK_OUT_REASON = "You were clocked out automatically. HR will review the actual departure time.";

const REVIEW_REASON: Record<string, string> = {
  auto_clock_out: AUTO_CLOCK_OUT_REASON,
  offline_sync: "A punch was recorded offline. HR will review it.",
  clock_drift: "Your device clock did not match. The server time was used and HR will review it.",
};

const time = (iso: string, zone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: zone }).format(new Date(iso));
  } catch {
    return iso;
  }
};

const minutesLabel = (minutes: number): string => `${minutes}-minute`;

/** Current activity, read from the punches the workday resolved (never from the device). */
const activityOf = (punches: readonly LivePunch[], nextAction: LiveAttendanceInput["nextAction"]): LiveActivity => {
  if (!punches.some((punch) => punch.kind === "in" || punch.kind === "out" || punch.kind === "unknown")) return "not_clocked_in";
  if (nextAction === "break_end") return "on_break";
  if (nextAction === "out") return "clocked_in";
  return "clocked_out";
};

const shiftStartExplanation = (input: LiveAttendanceInput, grace: number): string | null => {
  const { schedule } = input;
  if (schedule.shift?.kind === "flexible" && schedule.flexible) {
    return schedule.flexible.coreStartAt
      ? `Core hours start at ${time(schedule.flexible.coreStartAt, schedule.zone)} with a ${minutesLabel(grace)} grace period.`
      : `Flexible shift between ${time(schedule.flexible.windowStartAt, schedule.zone)} and ${time(schedule.flexible.windowEndAt, schedule.zone)}.`;
  }
  return schedule.startAt ? `Shift starts at ${time(schedule.startAt, schedule.zone)} with a ${minutesLabel(grace)} grace period.` : null;
};

/** When the scheduled day ends: the fixed shift end, or the end of a flexible shift's window. */
const shiftEnd = (schedule: LiveAttendanceInput["schedule"]): string | null =>
  schedule.shift?.kind === "flexible" ? schedule.flexible?.windowEndAt ?? schedule.endAt : schedule.endAt;

export const liveAttendance = (input: LiveAttendanceInput): LiveAttendance => {
  const { result, schedule, now } = input;
  const activity = activityOf(input.punches, input.nextAction);
  const flags = [...new Set(input.punches.flatMap((punch) => punch.reviewFlags))];
  // One reason per distinct message: flags without their own wording share the fallback text, which must be listed once.
  const review = { required: flags.length > 0, reasons: [...new Set(flags.map((flag) => REVIEW_REASON[flag] ?? "A punch needs HR review."))] };
  // The same grace the evaluator applied: the shift's own threshold wins over the policy value.
  const grace = schedule.thresholds?.graceInMinutes ?? input.lateGraceMinutes;
  const base = { activity, activityLabel: ACTIVITY_LABEL[activity], attention: false, review, provisional: true as const };

  if (SETTLED_DAY.has(result.status)) {
    return { ...base, state: "day_result", stateLabel: DAY_LABEL[result.status], explanation: result.explanation.primary };
  }
  if (activity === "clocked_out" && input.autoClockedOut) {
    // The system closed the session: the employee's departure time is unknown, so no day status is claimed.
    const end = shiftEnd(schedule);
    return {
      ...base, activityLabel: "Automatically Clocked Out", state: "auto_clock_out", stateLabel: "Pending Review",
      review: { required: true, reasons: [...new Set([...review.reasons, AUTO_CLOCK_OUT_REASON])] },
      explanation: `No clock-out was recorded${end ? ` after your shift ended at ${time(end, schedule.zone)}` : ""}, so the system closed your attendance at ${time(input.autoClockedOut.at, schedule.zone)}. This is not counted as your working time until HR reviews it. If your departure time was different, request a correction from Attendance History.`,
    };
  }
  if (activity === "clocked_out") {
    return { ...base, state: "day_result", stateLabel: DAY_LABEL[result.status], explanation: result.explanation.primary };
  }
  if (schedule.status !== "scheduled") {
    return { ...base, state: "no_shift", stateLabel: "No Shift", explanation: "No shift is scheduled for this day. HR will review any time you record." };
  }
  const startExplanation = shiftStartExplanation(input, grace) ?? "";
  if (activity === "not_clocked_in") {
    return { ...base, state: "not_clocked_in", stateLabel: "Not Clocked In", explanation: startExplanation };
  }
  const end = shiftEnd(schedule);
  if (end && now.getTime() > Date.parse(end)) {
    return {
      ...base, state: "missing_clock_out", stateLabel: "Missing Clock Out", attention: true,
      explanation: `Your shift ended at ${time(end, schedule.zone)}. Please clock out${input.autoClockOutAt ? ` before ${time(input.autoClockOutAt, schedule.zone)}, when you will be clocked out automatically for HR review` : ", or ask HR to correct your attendance"}.`,
    };
  }
  if (result.flags.includes("late")) {
    return { ...base, state: "late", stateLabel: `Late by ${result.lateMinutes} min`, explanation: startExplanation };
  }
  return { ...base, state: "on_time", stateLabel: "On Time", explanation: startExplanation };
};
