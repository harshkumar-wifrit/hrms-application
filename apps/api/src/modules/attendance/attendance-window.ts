import { AppError } from "../../lib/errors.js";
import { todayInTimeZone } from "../../lib/dates.js";
import type { AttendanceRules } from "../../lib/policy/types/attendance-rules.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { scheduleForRange } from "../shifts/schedule-loader.js";
import type { ScheduleResult } from "../shifts/schedule-rules.js";
import { addIsoDays, zonedInstant } from "../shifts/zoned-time.js";
import { attendanceRulesFor } from "./attendance-policy.js";

// The attendance workday of a punch, and the window in which a workday accepts punches. One definition, read by the punch
// submission, My Attendance, the history, the daily processing and the review screens, so they always agree.
//
// Timing comes from two settings: Early Clock In (minutes before the shift start from which Clock In is accepted) and
// Automatic Clock Out (minutes after the shift end at which an open session is closed). The shift's own value wins; an
// empty one inherits the attendance rules policy; 0 is a real value. A workday whose settings are not configured keeps the
// behaviour it had before these settings existed: no Clock In restriction, no automatic closure, and the same 6-hour
// attribution margin around the shift (`LEGACY_WINDOW_MINUTES`), which applies only to such days.
//
// A punch saved through the web or mobile route records its workday (`clientMeta.attendanceDate`), and a Clock In records the
// automatic clock-out deadline in force when it was accepted (`clientMeta.autoClockOutAt`), so the attribution and the
// deadline never move when a roster or policy changes later. Older punches without a recorded workday are attributed by
// the window, as before.

/** The attribution margin of a workday whose timing is not configured (the behaviour before the settings existed). */
export const LEGACY_WINDOW_MINUTES = 360;
const MINUTE = 60_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export type PunchTiming = { earlyClockInMinutes: number | null; autoClockOutMinutes: number | null };

type TimingSchedule = Pick<ScheduleResult, "punchWindow">;
type TimingRules = Pick<AttendanceRules, "earlyClockInMinutes" | "autoClockOutMinutes"> | null;

/** The shift's value, else the policy's, else not configured (null). `??` keeps an explicit 0. */
export const punchTimingFor = (schedule: Partial<TimingSchedule>, rules: TimingRules): PunchTiming => ({
  earlyClockInMinutes: schedule.punchWindow?.earlyClockInMinutes ?? rules?.earlyClockInMinutes ?? null,
  autoClockOutMinutes: schedule.punchWindow?.autoClockOutMinutes ?? rules?.autoClockOutMinutes ?? null,
});

export type WorkdayWindow = {
  date: string;
  /** Punches between `start` and `end` (inclusive, epoch ms) belong to this workday when they recorded none. */
  start: number;
  end: number;
  shiftStart: number | null;
  shiftEnd: number | null;
  /** From when Clock In is accepted; null = not restricted. */
  clockInOpensAt: number | null;
  /** When an open session would be closed automatically; null = no automatic closure (not configured, or no shift). */
  autoClockOutAt: number | null;
};

type WindowSchedule = Pick<ScheduleResult, "date" | "status" | "zone" | "startAt" | "endAt">;

export const workdayWindow = (schedule: WindowSchedule, timing: PunchTiming): WorkdayWindow => {
  if (schedule.status === "scheduled" && schedule.startAt && schedule.endAt) {
    const shiftStart = Date.parse(schedule.startAt);
    const shiftEnd = Date.parse(schedule.endAt);
    const early = timing.earlyClockInMinutes;
    const auto = timing.autoClockOutMinutes;
    return {
      date: schedule.date,
      start: shiftStart - (early ?? LEGACY_WINDOW_MINUTES) * MINUTE,
      end: shiftEnd + (auto ?? LEGACY_WINDOW_MINUTES) * MINUTE,
      shiftStart,
      shiftEnd,
      clockInOpensAt: early === null ? null : shiftStart - early * MINUTE,
      autoClockOutAt: auto === null ? null : shiftEnd + auto * MINUTE,
    };
  }
  // No shift (off day, nothing scheduled): the local calendar day in the applicable zone, with no restriction and no closure.
  const start = zonedInstant(schedule.date, "00:00", schedule.zone).getTime();
  const end = zonedInstant(addIsoDays(schedule.date, 1), "00:00", schedule.zone).getTime() - 1;
  return { date: schedule.date, start, end, shiftStart: null, shiftEnd: null, clockInOpensAt: null, autoClockOutAt: null };
};

const metaOf = (meta: unknown): Record<string, unknown> | null =>
  meta !== null && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : null;

/** The workday a punch recorded when it was saved, if it did. */
export const storedAttendanceDate = (meta: unknown): string | null => {
  const value = metaOf(meta)?.attendanceDate;
  return typeof value === "string" && ISO_DAY.test(value) ? value : null;
};

/** The automatic clock-out deadline a Clock In recorded when it was accepted (epoch ms), if one applied. */
export const storedAutoClockOutAt = (meta: unknown): number | null => {
  const value = metaOf(meta)?.autoClockOutAt;
  if (typeof value !== "string") return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

export type WindowPunch = { punchedAt: Date; clientMeta?: unknown };

export const belongsToDay = (punch: WindowPunch, window: Pick<WorkdayWindow, "date" | "start" | "end">): boolean => {
  const stored = storedAttendanceDate(punch.clientMeta);
  if (stored) return stored === window.date;
  const at = punch.punchedAt.getTime();
  return at >= window.start && at <= window.end;
};

export type SessionPunch = WindowPunch & { id: string; direction: string; source: string };

export type SessionState = {
  clockIn: SessionPunch | null;
  clockOut: SessionPunch | null;
  /** Clocked in with no clock-out after it. */
  open: boolean;
  /** Clocked in and clocked out: no employee punch may follow on this workday. */
  completed: boolean;
  /** Closed by the automatic clock-out, not by the employee. */
  autoClosed: boolean;
  onBreak: boolean;
  /** The automatic clock-out deadline recorded on the Clock In, if one applied. */
  recordedAutoClockOutAt: number | null;
};

/** The single Clock In / Clock Out session of a workday, read from its punches (sorted or not). */
export const sessionStateOf = (punches: readonly SessionPunch[]): SessionState => {
  const sorted = [...punches].sort((a, b) => a.punchedAt.getTime() - b.punchedAt.getTime());
  const clockIn = sorted.filter((punch) => punch.direction === "in").at(-1) ?? null;
  const clockOut = clockIn ? sorted.find((punch) => punch.direction === "out" && punch.punchedAt.getTime() >= clockIn.punchedAt.getTime()) ?? null : null;
  let onBreak = false;
  if (clockIn && !clockOut) {
    for (const punch of sorted) {
      if (punch.punchedAt.getTime() < clockIn.punchedAt.getTime()) continue;
      if (punch.direction === "break_start") onBreak = true;
      if (punch.direction === "break_end") onBreak = false;
    }
  }
  return {
    clockIn, clockOut, open: clockIn !== null && clockOut === null, completed: clockIn !== null && clockOut !== null,
    autoClosed: clockOut?.source === "system", onBreak, recordedAutoClockOutAt: clockIn ? storedAutoClockOutAt(clockIn.clientMeta) : null,
  };
};

export type WorkdayCandidate = {
  date: string;
  schedule: ScheduleResult;
  timing: PunchTiming;
  window: WorkdayWindow;
  punches: SessionPunch[];
  state: SessionState;
};

/** `place`: where an older saved punch (with no recorded workday) belongs — the nearest shift start, whatever the session. */
export type WorkdayIntent = "in" | "out" | "break_start" | "break_end" | "view" | "place";

const anchorOf = (candidate: WorkdayCandidate): number => candidate.window.shiftStart ?? candidate.window.start;
const nearest = (list: readonly WorkdayCandidate[], at: number): WorkdayCandidate | null =>
  [...list].sort((a, b) => Math.abs(anchorOf(a) - at) - Math.abs(anchorOf(b) - at) || b.date.localeCompare(a.date))[0] ?? null;
const latest = (list: readonly WorkdayCandidate[]): WorkdayCandidate | null => [...list].sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;

/**
 * Which candidate workday an instant belongs to, for what is being done. Pure; the candidates carry their own punches.
 *  - Clock Out and breaks go to the open session (the latest one when windows overlap).
 *  - Clock In goes to a not-yet-started workday whose shift has already begun (the one in progress), else to the not-yet-started
 *    workday whose shift start is nearest; with none, to an open or completed one (and is then refused by the caller as a repeat).
 *  - The live view shows the open session, else the next workday that can still be clocked into, else the nearest one;
 *    between windows, the last workday that was worked.
 *  - Outside every window: the workday whose local date is the instant's local date.
 */
export const chooseWorkday = (candidates: readonly WorkdayCandidate[], at: number, intent: WorkdayIntent, fallbackDate: string): WorkdayCandidate | null => {
  const containing = candidates.filter((candidate) => at >= candidate.window.start && at <= candidate.window.end);
  const open = containing.filter((candidate) => candidate.state.open);
  const notStarted = containing.filter((candidate) => !candidate.state.clockIn);
  let chosen: WorkdayCandidate | null;
  // A Clock In belongs first to a workday whose shift has already begun and has no Clock In yet (the one the employee is
  // actually working, e.g. a full-day shift entered at 18:00); only then to the nearest upcoming workday.
  if (intent === "in") chosen = nearest(notStarted.filter((candidate) => anchorOf(candidate) <= at), at) ?? nearest(notStarted, at) ?? latest(open) ?? nearest(containing, at);
  else if (intent === "place") chosen = nearest(containing, at);
  else if (intent === "view") chosen = latest(open) ?? nearest(notStarted, at) ?? nearest(containing, at);
  else chosen = latest(open) ?? nearest(containing, at);
  // Between workdays the live view keeps showing the last one that was worked (completed, or closed automatically and
  // pending review) until the next workday's window opens.
  // A Clock Out (or break) attempted then is judged against that day too, so it is refused with the right reason.
  if (!chosen && intent !== "in" && intent !== "place") {
    const lastWorked = latest(candidates.filter((candidate) => candidate.window.end < at && candidate.state.clockIn));
    // The live view shows today's workday once its own window is still to open (a night shift starting this evening, a
    // morning shift before its Clock In window): a completed earlier day is not today's attendance. An earlier day closed
    // automatically and pending review stays on screen until it is reviewed.
    const todaysUpcoming = intent === "view" && lastWorked?.state.autoClosed !== true
      ? nearest(candidates.filter((candidate) => candidate.date === fallbackDate && !candidate.state.clockIn && candidate.window.start > at), at)
      : null;
    chosen = todaysUpcoming ?? lastWorked;
  }
  return chosen ?? candidates.find((candidate) => candidate.date === fallbackDate) ?? null;
};

type WindowDb = TenantTransactionClient | typeof tenantPrisma;

const tenantIdOf = (): string => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Attendance requires tenant context");
  return id;
};

/** The rules for a date, or null where no attendance policy is published (the window then falls back to the legacy margin). */
const rulesOrNull = async (employeeId: string, date: string, db: WindowDb): Promise<AttendanceRules | null> => {
  try {
    return (await attendanceRulesFor(employeeId, date, db)).config;
  } catch (error) {
    if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") return null;
    throw error;
  }
};

/** Punches of an employee broad enough to hold every punch of the given workdays (a window reaches 24 h past either side). */
export const punchesAround = (employeeId: string, from: string, to: string, db: WindowDb) =>
  db.punchLog.findMany({
    where: { employeeId, punchedAt: { gte: new Date(`${addIsoDays(from, -2)}T00:00:00Z`), lt: new Date(`${addIsoDays(to, 3)}T00:00:00Z`) } },
    orderBy: { punchedAt: "asc" },
  });

export type LoadedPunch = Awaited<ReturnType<typeof punchesAround>>[number];

/** The candidate workdays around an instant (the local day before, of and after it), each with its window and session. */
export const workdayCandidates = async (employeeId: string, at: Date, db: WindowDb = tenantPrisma): Promise<{ localDay: string; candidates: WorkdayCandidate[]; rows: LoadedPunch[] }> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantIdOf() }, select: { timezone: true } });
  const localDay = todayInTimeZone(tenant?.timezone ?? "UTC", at);
  const from = addIsoDays(localDay, -1);
  const to = addIsoDays(localDay, 1);
  const schedules = (await scheduleForRange([employeeId], from, to, db)).get(employeeId) ?? [];
  const rows = await punchesAround(employeeId, from, to, db);
  const candidates: WorkdayCandidate[] = [];
  for (const schedule of schedules) {
    // One query at a time: a transaction client does not take overlapping queries.
    const rules = await rulesOrNull(employeeId, schedule.date, db);
    const timing = punchTimingFor(schedule, rules);
    const window = workdayWindow(schedule, timing);
    const punches = rows.filter((row) => belongsToDay(row, window));
    candidates.push({ date: schedule.date, schedule, timing, window, punches, state: sessionStateOf(punches) });
  }
  return { localDay, candidates, rows };
};

/** The workday an instant belongs to for `intent`, with its window and session. */
export const resolveWorkday = async (employeeId: string, at: Date, intent: WorkdayIntent, db: WindowDb = tenantPrisma) => {
  const { localDay, candidates } = await workdayCandidates(employeeId, at, db);
  const local = candidates.find((candidate) => todayInTimeZone(candidate.schedule.zone, at) === candidate.date)?.date ?? localDay;
  const chosen = chooseWorkday(candidates, at.getTime(), intent, local);
  return { date: chosen?.date ?? local, candidate: chosen };
};

/**
 * The workday of a saved punch: the one it recorded, else the one whose window holds it (the nearest shift start when windows
 * overlap), else its local date. Used where a single punch is placed (review, exceptions, lock checks).
 */
export const attendanceDateOf = async (employeeId: string, punchedAt: Date, clientMeta: unknown, db: WindowDb = tenantPrisma): Promise<string> => {
  const stored = storedAttendanceDate(clientMeta);
  if (stored) return stored;
  const { date } = await resolveWorkday(employeeId, punchedAt, "place", db);
  return date;
};

/** A workday's window on its own (the live view, the history and the processing of one date). */
export const windowForDay = (schedule: WindowSchedule & Partial<TimingSchedule>, rules: TimingRules): { timing: PunchTiming; window: WorkdayWindow } => {
  const timing = punchTimingFor(schedule, rules);
  return { timing, window: workdayWindow(schedule, timing) };
};
