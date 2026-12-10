import { randomUUID } from "node:crypto";
import { AppError } from "../../lib/errors.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { scheduleFor } from "../shifts/schedule-loader.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { evaluateDay, type AttendancePunch, type EvaluateDayResult } from "./evaluate-day.js";
import { liveAttendance } from "./live-status.js";
import { evaluatePunchLocation, locationEligibility, locationReadingSchema } from "./location-service.js";
import { enqueue } from "../../jobs/enqueue.js";
import { ATTENDANCE_PROCESS_JOB } from "./processing-job.js";
import { belongsToDay, punchesAround, resolveWorkday, sessionStateOf, storedAttendanceDate, windowForDay, type SessionState, type WorkdayCandidate } from "./attendance-window.js";

export type PunchKind = "in" | "out" | "break_start" | "break_end";
export type PunchRequest = { kind: PunchKind; idempotencyKey: string; capturedAt?: string; location?: unknown };
type PunchRow = { id: string; direction: PunchKind | "unknown"; punchedAt: Date; source: string; reviewFlags: string[]; clientMeta: unknown; receivedAt: Date };

/** Where an employee stands on one attendance workday: one Clock In, one Clock Out, then nothing more for that day. */
export type AttendanceLifecycle = "not_clocked_in" | "clocked_in" | "completed" | "auto_clocked_out";

const tenantId = (): string => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Attendance requires tenant context");
  return id;
};

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

const lifecycleOf = (state: SessionState): AttendanceLifecycle =>
  state.autoClosed ? "auto_clocked_out" : state.completed ? "completed" : state.open ? "clocked_in" : "not_clocked_in";

const momentLabel = (ms: number, zone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
};

/** A workday as people read it ("10 December 2026"), for refusal messages; the ISO date stays in the data. */
const dayLabel = (date: string): string =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/**
 * Why a punch was refused, for a client that must act on it (the offline queue tells a punch that is already recorded from
 * one whose time must be kept for a regularization). The message stays the text shown to the person.
 */
export type PunchConflictReason =
  | "already_clocked_in" | "attendance_completed" | "auto_clocked_out" | "clock_in_not_open" | "clock_in_closed"
  | "not_clocked_in" | "before_clock_in" | "clock_out_deadline_passed" | "breaks_not_tracked" | "already_on_break" | "not_on_break"
  | "request_key_reused";
export type PunchConflict = { reason: PunchConflictReason; message: string };

/**
 * Why an employee punch is refused on its workday, or null when it is accepted. The authoritative single Clock In / Clock
 * Out rule: Not Clocked In → Clocked In → Attendance Completed, nothing after that on the same workday. Pure.
 */
export const punchConflict = (kind: PunchKind, candidate: Pick<WorkdayCandidate, "date" | "state" | "window">, at: number, zone: string, breakMode: string): PunchConflict | null => {
  const { state, window } = candidate;
  const date = dayLabel(candidate.date);
  const conflict = (reason: PunchConflictReason, message: string): PunchConflict => ({ reason, message });
  const closedAutomatically = conflict("auto_clocked_out", `Attendance for ${date} was closed automatically and is pending HR review. If your times were different, request a correction from Attendance History.`);
  if (kind === "in") {
    if (state.completed) return state.autoClosed ? closedAutomatically : conflict("attendance_completed", `Attendance for ${date} is already completed. You can clock in again on your next working day.`);
    if (state.open) return conflict("already_clocked_in", "You are already clocked in.");
    if (window.clockInOpensAt !== null && at < window.clockInOpensAt) return conflict("clock_in_not_open", `Clock In opens at ${momentLabel(window.clockInOpensAt, zone)}.`);
    if (window.autoClockOutAt !== null && at > window.autoClockOutAt) return conflict("clock_in_closed", `Clock In for ${date} closed at ${momentLabel(window.autoClockOutAt, zone)}. Request a regularization if you worked that day.`);
    return null;
  }
  if (!state.clockIn) return conflict("not_clocked_in", "You have not clocked in. Clock in first.");
  if (state.completed) return state.autoClosed ? closedAutomatically : conflict("attendance_completed", `You have already clocked out. Attendance for ${date} is completed.`);
  if (at < state.clockIn.punchedAt.getTime()) return conflict("before_clock_in", "Clock Out cannot be earlier than your Clock In.");
  const deadline = state.recordedAutoClockOutAt;
  if (deadline !== null && at > deadline) return conflict("clock_out_deadline_passed", `Clock Out for ${date} was possible until ${momentLabel(deadline, zone)}. Your attendance is closed automatically for HR review; request a correction if needed.`);
  if (kind === "break_start" || kind === "break_end") {
    if (breakMode !== "tracked") return conflict("breaks_not_tracked", "Tracked breaks are not enabled by your attendance policy");
    if (kind === "break_start" && state.onBreak) return conflict("already_on_break", "You are already on a break.");
    if (kind === "break_end" && !state.onBreak) return conflict("not_on_break", "You are not on a break.");
  }
  return null;
};

/** The refusal message alone (see `punchConflict`). */
export const punchRejection = (...args: Parameters<typeof punchConflict>): string | null => punchConflict(...args)?.message ?? null;

const viewFor = async (employeeId: string, date: string, now: Date, db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma, extra?: PunchRow, withLocation = true) => {
  // One query at a time: a transaction client does not take overlapping queries.
  const schedule = await scheduleFor(employeeId, date, db);
  const rules = await attendanceRulesFor(employeeId, date, db);
  const rows = await punchesAround(employeeId, date, date, db);
  const leave = await db.leaveRequest.findFirst({ where: { employeeId, status: "approved", fromDate: { lte: new Date(`${date}T00:00:00Z`) }, toDate: { gte: new Date(`${date}T00:00:00Z`) } } });
  const { timing, window } = windowForDay(schedule, rules.config);
  const punches: PunchRow[] = [...rows, ...(extra ? [extra] : [])].filter((row) => belongsToDay(row, window))
    .sort((a, b) => a.punchedAt.getTime() - b.punchedAt.getTime());
  const state = sessionStateOf(punches);
  // The automatic clock-out is a system punch: it closes the session but is never evidence of working time, so the
  // evaluator sees only the employee's own punches (a closed-by-system day is a missing clock-out until it is reviewed).
  const evaluatorPunches: AttendancePunch[] = punches.filter((row) => row.source !== "system")
    .map((row) => ({ id: row.id, source: row.source, at: row.punchedAt.toISOString(), direction: row.direction }));
  const result: EvaluateDayResult = evaluateDay({
    schedule: { ...schedule, isWeeklyOff: schedule.isWeeklyOff ?? undefined, shift: schedule.shift ? { id: schedule.shift.id, name: schedule.shift.name, kind: schedule.shift.kind } : null },
    holiday: schedule.holiday ? { kind: schedule.holiday.kind, name: schedule.holiday.name } : null,
    punches: evaluatorPunches,
    leave: leave ? { approved: true, fraction: Number(leave.days) < 1 ? 0.5 : 1, name: leave.leaveType } : null,
    regularization: null,
    rules,
  });
  const action: PunchKind = state.open ? (state.onBreak ? "break_end" : "out") : "in";
  const visible = punches.map((row) => ({ id: row.id, kind: row.direction, punchedAt: row.punchedAt.toISOString(), reviewFlags: row.reviewFlags,
    automatic: row.source === "system" }));
  const lifecycle = lifecycleOf(state);
  const deadline = state.clockIn ? state.recordedAutoClockOutAt : window.autoClockOutAt;
  return {
    date, zone: schedule.zone, shift: schedule.shift ? { name: schedule.shift.name, startAt: schedule.startAt, endAt: schedule.endAt } : null,
    breakMode: rules.config.breakMode, webPunchEnabled: rules.config.webPunchEnabled,
    location: withLocation ? await locationEligibility(employeeId, date, db) : null,
    policy: { name: rules.policyName, version: rules.version },
    provisional: true as const, result, nextAction: action, lifecycle, punches: visible,
    // When this workday accepts Clock In, and when an open session closes automatically (the deadline recorded on the Clock
    // In once there is one). Null = not restricted / no automatic closure.
    timing: {
      earlyClockInMinutes: timing.earlyClockInMinutes, autoClockOutMinutes: timing.autoClockOutMinutes,
      clockInOpensAt: iso(window.clockInOpensAt), autoClockOutAt: iso(deadline), acceptsPunchesUntil: iso(window.end),
    },
    // Set only when the system closed the session: the scheduled deadline and when the closure actually ran.
    autoClockOut: state.autoClosed && state.clockOut ? { scheduledAt: state.clockOut.punchedAt.toISOString(), executedAt: (state.clockOut as PunchRow).receivedAt.toISOString() } : null,
    // Added for spec 51: the in-progress reading of `result` (current activity, on time / late, missing clock-out).
    live: liveAttendance({ punches: visible, nextAction: action, result, schedule, lateGraceMinutes: rules.config.lateGraceMinutes, now,
      autoClockedOut: state.autoClosed && state.clockOut ? { at: state.clockOut.punchedAt.toISOString() } : null,
      autoClockOutAt: state.open ? iso(state.recordedAutoClockOutAt) : null }),
  };
};

export const myAttendance = async (employeeId: string, now = new Date()) => {
  return tenantTransaction(async (tx) => {
    const { date } = await resolveWorkday(employeeId, now, "view", tx);
    return viewFor(employeeId, date, now, tx);
  });
};

/**
 * The same provisional reading an employee sees on My Attendance (workday, shift, policy, evaluation, live state), for
 * someone else who may read that employee's attendance. Read-only, never stored, no location eligibility.
 */
export const liveReadingFor = async (employeeId: string, now = new Date()) => {
  const { date } = await resolveWorkday(employeeId, now, "view");
  return viewFor(employeeId, date, now, tenantPrisma, undefined, false);
};

export type ProvisionalDayState = "in_progress" | "pending_processing" | "processing_blocked" | "auto_clocked_out";
const PROVISIONAL_LABEL: Record<ProvisionalDayState, string> = { in_progress: "In progress", pending_processing: "Pending processing", processing_blocked: "Processing blocked",
  auto_clocked_out: "Auto clocked out" };
export type ProvisionalDayView = {
  date: string; state: ProvisionalDayState; stateLabel: string; reason: string | null;
  firstInAt: string | null; lastOutAt: string | null; workedMinutes: number | null; netMinutes: number | null; breakMinutes: number | null;
  shift: { name: string; startAt: string | null; endAt: string | null } | null;
  punches: { id: string; kind: string; punchedAt: string; reviewFlags: string[]; automatic?: boolean }[];
  /** Pending review: the session was closed automatically and the actual departure time is not known. */
  reviewRequired?: boolean;
  provisional: true;
};

/**
 * Days in `[from, to]` that have saved punches but no processed attendance day, as the employee's history shows them: the same
 * reading My Attendance builds (`viewFor`), labelled by state. A day is in progress while it is today or it still accepts
 * punches, automatically clocked out (pending review) when the system closed it, pending processing otherwise, and blocked
 * when the attendance policy for it is not configured. Read-only, never stored, never payable. `processed` holds the dates
 * that already have a processed day, which are left to the register.
 */
export const provisionalDaysFor = async (employeeId: string, from: string, to: string, processed: ReadonlySet<string>, now = new Date()): Promise<ProvisionalDayView[]> => {
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId() }, select: { timezone: true } });
  const timezone = tenant?.timezone ?? "UTC";
  const today = todayInTimeZone(timezone, now);
  const rows = await tenantPrisma.punchLog.findMany({ where: { employeeId, punchedAt: { gte: new Date(`${addIsoDays(from, -2)}T00:00:00Z`), lt: new Date(`${addIsoDays(to, 3)}T00:00:00Z`) } },
    orderBy: { punchedAt: "asc" }, select: { id: true, direction: true, punchedAt: true, reviewFlags: true, clientMeta: true } });
  const candidates = new Set<string>();
  for (const row of rows) {
    const stored = storedAttendanceDate(row.clientMeta);
    const local = todayInTimeZone(timezone, row.punchedAt);
    // A punch that recorded its workday belongs there; an older one may belong to a night shift that began the day before.
    for (const date of stored ? [stored] : [local, addIsoDays(local, -1)]) if (date >= from && date <= to && !processed.has(date)) candidates.add(date);
  }
  const days: ProvisionalDayView[] = [];
  for (const date of [...candidates].sort()) {
    try {
      const view = await viewFor(employeeId, date, now, tenantPrisma, undefined, false);
      if (view.punches.length === 0) continue;
      const acceptsUntil = view.timing.acceptsPunchesUntil ? Date.parse(view.timing.acceptsPunchesUntil) : null;
      const inProgress = view.lifecycle !== "auto_clocked_out" && (date >= today || (acceptsUntil !== null && acceptsUntil > now.getTime()));
      const state: ProvisionalDayState = view.lifecycle === "auto_clocked_out" ? "auto_clocked_out" : inProgress ? "in_progress" : "pending_processing";
      days.push({ date, state, stateLabel: PROVISIONAL_LABEL[state], reason: null, firstInAt: view.result.firstInAt, lastOutAt: view.result.lastOutAt,
        workedMinutes: view.result.workedMinutes, netMinutes: view.result.netMinutes, breakMinutes: view.result.breakMinutes,
        shift: view.shift, punches: view.punches, reviewRequired: view.lifecycle === "auto_clocked_out", provisional: true });
    } catch (error) {
      if (!(error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED")) throw error;
      const punches = rows.filter((row) => (storedAttendanceDate(row.clientMeta) ?? todayInTimeZone(timezone, row.punchedAt)) === date)
        .map((row) => ({ id: row.id, kind: row.direction, punchedAt: row.punchedAt.toISOString(), reviewFlags: row.reviewFlags }));
      if (punches.length === 0) continue;
      days.push({ date, state: "processing_blocked", stateLabel: PROVISIONAL_LABEL.processing_blocked, reason: error.message, firstInAt: null, lastOutAt: null,
        workedMinutes: null, netMinutes: null, breakMinutes: null, shift: null, punches, provisional: true });
    }
  }
  return days;
};

/**
 * `available`: the employee's own attendance (My Attendance and history) can be shown, which needs a published policy.
 * `webPunchEnabled`: whether the policy also allows clocking in and out on the web. Turning it off stops punches only.
 */
export type AttendanceEligibility = { available: boolean; reason: "policy_not_configured" | null; webPunchEnabled: boolean };

/**
 * Whether the employee's own attendance is available right now: the same workday and the same policy resolution as
 * `myAttendance`, without reading punches or evaluating the day. Used to decide navigation; the punch route still
 * re-checks the policy itself.
 */
export const myAttendanceEligibility = async (employeeId: string, now = new Date()): Promise<AttendanceEligibility> => {
  return tenantTransaction(async (tx) => {
    const { date } = await resolveWorkday(employeeId, now, "view", tx);
    try {
      const rules = await attendanceRulesFor(employeeId, date, tx);
      return { available: true, reason: null, webPunchEnabled: rules.config.webPunchEnabled };
    } catch (error) {
      if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") return { available: false, reason: "policy_not_configured", webPunchEnabled: false };
      throw error;
    }
  });
};

export const submitPunch = async (employeeId: string, input: PunchRequest, receipt: Date, userAgent: string | undefined) => {
  const id = tenantId();
  return tenantTransaction(async (tx) => {
    // Every attendance write for this employee (punches, the automatic clock-out, processing) takes this row lock first, so
    // two tabs, devices, API instances or a manual and an automatic clock-out are decided one after the other, each seeing
    // what the previous one committed. PunchLog is append-only, so the lock is on the employee, not on a punch.
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} AND "tenantId" = ${id} FOR UPDATE`;
    const existing = await tx.punchLog.findUnique({ where: { tenantId_idempotencyKey: { tenantId: id, idempotencyKey: input.idempotencyKey } } });
    if (existing) {
      if (existing.employeeId !== employeeId) throw new AppError(409, "CONFLICT", "This request key has already been used", undefined, { reason: "request_key_reused" });
      return { response: existing.replayResponse, writeMs: 0 };
    }
    let at = receipt;
    const flags: string[] = [];
    const capturedAt = input.capturedAt ? new Date(input.capturedAt) : null;
    if (capturedAt) {
      const age = receipt.getTime() - capturedAt.getTime();
      if (age < 0) flags.push("clock_drift");
      else if (age > 60_000) { at = capturedAt; flags.push("offline_sync"); }
    }
    const { date: attendanceDate, candidate } = await resolveWorkday(employeeId, at, input.kind, tx);
    const rules = await attendanceRulesFor(employeeId, attendanceDate, tx);
    if (!rules.config.webPunchEnabled) throw new AppError(403, "FORBIDDEN", "Web attendance is disabled by your attendance policy");
    if (input.kind.startsWith("break_") && rules.config.breakMode !== "tracked") throw new AppError(400, "VALIDATION_ERROR", "Tracked breaks are not enabled by your attendance policy");
    if (capturedAt && receipt.getTime() - capturedAt.getTime() > rules.config.maxOfflineHours * 3_600_000) {
      throw new AppError(400, "VALIDATION_ERROR", `This attendance punch is older than the allowed ${rules.config.maxOfflineHours} hours. Please request attendance regularization.`);
    }
    if (candidate) {
      const rejection = punchConflict(input.kind, candidate, at.getTime(), candidate.schedule.zone, rules.config.breakMode);
      if (rejection) throw new AppError(409, "CONFLICT", rejection.message, undefined, { reason: rejection.reason });
    }
    const locationReading = locationReadingSchema.safeParse(input.location);
    const locationResult = await evaluatePunchLocation(tx, employeeId, attendanceDate, locationReading.success ? locationReading.data : null);
    if (locationResult?.flag) flags.push(locationResult.flag);
    const source = /\b(?:Android|iPhone|iPad|Mobile)\b/i.test(userAgent ?? "") ? "mobile" : "web";
    // The workday is recorded with the punch, and a Clock In records the automatic clock-out deadline in force now, so a later
    // roster or policy change never moves this punch to another day or changes the deadline of a session already started.
    const clientMeta = { userAgent: userAgent?.slice(0, 500) ?? null, attendanceDate,
      ...(input.kind === "in" ? { autoClockOutAt: iso(candidate?.window.autoClockOutAt ?? null) } : {}) };
    const row: PunchRow = { id: randomUUID(), direction: input.kind, punchedAt: at, source, reviewFlags: flags, clientMeta, receivedAt: receipt };
    const response = await viewFor(employeeId, attendanceDate, receipt, tx, row);
    const writeStart = performance.now();
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "PunchLog" ("id", "tenantId", "source", "employeeId", "direction", "punchedAt", "capturedAt", "idempotencyKey", "reviewFlags", "distanceBand", "clientMeta", "replayResponse", "receivedAt")
      VALUES (${row.id}, ${id}, ${source}::"PunchSource", ${employeeId}, ${input.kind}::"PunchDirection", ${at}, ${capturedAt}, ${input.idempotencyKey}, ${flags}, ${locationResult?.distanceBand ?? null}, ${JSON.stringify(clientMeta)}::jsonb, ${JSON.stringify(response)}::jsonb, ${receipt})
      ON CONFLICT ("tenantId", "idempotencyKey") DO NOTHING RETURNING "id"`;
    const writeMs = performance.now() - writeStart;
    if (inserted.length) {
      if (locationResult && locationResult.result !== "unavailable" && locationReading.success) {
        await tx.punchLocation.create({ data: {
          id: randomUUID(), tenantId: id, punchId: row.id,
          latitude: locationReading.data.latitude, longitude: locationReading.data.longitude,
          accuracyMeters: locationReading.data.accuracyMeters, distanceMeters: locationResult.distanceMeters,
          result: locationResult.result, distanceBand: locationResult.distanceBand,
        } });
      }
      const processed = await tx.attendanceDay.findUnique({ where: { tenantId_employeeId_date: { tenantId: id, employeeId, date: new Date(`${attendanceDate}T00:00:00Z`) } }, select: { id: true } });
      if (processed) await enqueue(tx, { tenantId: id, type: ATTENDANCE_PROCESS_JOB, payload: { from: attendanceDate, to: attendanceDate, employeeIds: [employeeId] },
        idempotencyKey: `punch-reprocess:${row.id}` });
      return { response, writeMs };
    }
    const previous = await tx.punchLog.findUnique({ where: { tenantId_idempotencyKey: { tenantId: id, idempotencyKey: input.idempotencyKey } } });
    if (!previous || previous.employeeId !== employeeId) throw new AppError(409, "CONFLICT", "This request key has already been used", undefined, { reason: "request_key_reused" });
    return { response: previous.replayResponse, writeMs };
  });
};
