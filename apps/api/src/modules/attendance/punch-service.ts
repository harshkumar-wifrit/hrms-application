import { randomUUID } from "node:crypto";
import { AppError } from "../../lib/errors.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { scheduleFor, scheduleForRange } from "../shifts/schedule-loader.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { evaluateDay, type AttendancePunch, type EvaluateDayResult } from "./evaluate-day.js";
import { liveAttendance } from "./live-status.js";
import { evaluatePunchLocation, locationEligibility, locationReadingSchema } from "./location-service.js";
import { enqueue } from "../../jobs/enqueue.js";
import { ATTENDANCE_PROCESS_JOB } from "./processing-job.js";

export type PunchKind = "in" | "out" | "break_start" | "break_end";
export type PunchRequest = { kind: PunchKind; idempotencyKey: string; capturedAt?: string; location?: unknown };
type PunchRow = { id: string; direction: PunchKind | "unknown"; punchedAt: Date; source: string; reviewFlags: string[] };

const tenantId = (): string => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Attendance requires tenant context");
  return id;
};

const workdayFor = async (employeeId: string, at: Date, db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma): Promise<string> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId() }, select: { timezone: true } });
  const localDay = todayInTimeZone(tenant?.timezone ?? "UTC", at);
  const candidates = [addIsoDays(localDay, -1), localDay, addIsoDays(localDay, 1)];
  const schedules = (await scheduleForRange([employeeId], candidates[0]!, candidates[2]!, db)).get(employeeId) ?? [];
  const matching = schedules.filter((schedule) => schedule.status === "scheduled" && schedule.startAt && schedule.endAt
    && at.getTime() >= Date.parse(schedule.startAt) && at.getTime() <= Date.parse(schedule.endAt) + 6 * 60 * 60 * 1000)
    .sort((a, b) => Date.parse(b.startAt!) - Date.parse(a.startAt!));
  if (matching[0]) return matching[0].date;
  const inZone = schedules.find((schedule) => todayInTimeZone(schedule.zone, at) === schedule.date);
  return inZone?.date ?? localDay;
};

const nextAction = (punches: readonly PunchRow[], breakMode: string): PunchKind => {
  let state: "out" | "in" | "break" = "in";
  for (const punch of punches) {
    if (punch.direction === "in") state = "out";
    if (punch.direction === "out") state = "in";
    if (breakMode === "tracked" && punch.direction === "break_start") state = "break";
    if (breakMode === "tracked" && punch.direction === "break_end") state = "out";
  }
  return state === "break" ? "break_end" : state;
};

const viewFor = async (employeeId: string, date: string, now: Date, db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma, extra?: PunchRow, withLocation = true) => {
  const [schedule, rules, rows, leave] = await Promise.all([
    scheduleFor(employeeId, date, db),
    attendanceRulesFor(employeeId, date, db),
    db.punchLog.findMany({ where: { employeeId, punchedAt: { gte: new Date(`${addIsoDays(date, -1)}T00:00:00Z`), lt: new Date(`${addIsoDays(date, 2)}T00:00:00Z`) } }, orderBy: { punchedAt: "asc" } }),
    db.leaveRequest.findFirst({ where: { employeeId, status: "approved", fromDate: { lte: new Date(`${date}T00:00:00Z`) }, toDate: { gte: new Date(`${date}T00:00:00Z`) } } }),
  ]);
  const from = schedule.startAt ? Date.parse(schedule.startAt) - 6 * 60 * 60 * 1000 : Date.parse(`${date}T00:00:00Z`) - 12 * 60 * 60 * 1000;
  const to = schedule.endAt ? Date.parse(schedule.endAt) + 6 * 60 * 60 * 1000 : from + 48 * 60 * 60 * 1000;
  const punches = [...rows, ...(extra ? [extra] : [])].filter((row) => row.punchedAt.getTime() >= from && row.punchedAt.getTime() <= to)
    .sort((a, b) => a.punchedAt.getTime() - b.punchedAt.getTime());
  const evaluatorPunches: AttendancePunch[] = punches.map((row) => ({ id: row.id, source: row.source, at: row.punchedAt.toISOString(), direction: row.direction }));
  const result: EvaluateDayResult = evaluateDay({
    schedule: { ...schedule, isWeeklyOff: schedule.isWeeklyOff ?? undefined, shift: schedule.shift ? { id: schedule.shift.id, name: schedule.shift.name, kind: schedule.shift.kind } : null },
    holiday: schedule.holiday ? { kind: schedule.holiday.kind, name: schedule.holiday.name } : null,
    punches: evaluatorPunches,
    leave: leave ? { approved: true, fraction: Number(leave.days) < 1 ? 0.5 : 1, name: leave.leaveType } : null,
    regularization: null,
    rules,
  });
  const action = nextAction(punches, rules.config.breakMode);
  const visible = punches.map((row) => ({ id: row.id, kind: row.direction, punchedAt: row.punchedAt.toISOString(), reviewFlags: row.reviewFlags }));
  return {
    date, zone: schedule.zone, shift: schedule.shift ? { name: schedule.shift.name, startAt: schedule.startAt, endAt: schedule.endAt } : null,
    breakMode: rules.config.breakMode, webPunchEnabled: rules.config.webPunchEnabled,
    location: withLocation ? await locationEligibility(employeeId, date, db) : null,
    policy: { name: rules.policyName, version: rules.version },
    provisional: true as const, result, nextAction: action, punches: visible,
    // Added for spec 51: the in-progress reading of `result` (current activity, on time / late, missing clock-out).
    live: liveAttendance({ punches: visible, nextAction: action, result, schedule, lateGraceMinutes: rules.config.lateGraceMinutes, now }),
  };
};

export const myAttendance = async (employeeId: string, now = new Date()) => {
  return tenantTransaction(async (tx) => {
    const date = await workdayFor(employeeId, now, tx);
    return viewFor(employeeId, date, now, tx);
  });
};

/**
 * The same provisional reading an employee sees on My Attendance (workday, shift, policy, evaluation, live state), for
 * someone else who may read that employee's attendance. Read-only, never stored, no location eligibility.
 */
export const liveReadingFor = async (employeeId: string, now = new Date()) => {
  const date = await workdayFor(employeeId, now);
  return viewFor(employeeId, date, now, tenantPrisma, undefined, false);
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
    const date = await workdayFor(employeeId, now, tx);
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
    const existing = await tx.punchLog.findUnique({ where: { tenantId_idempotencyKey: { tenantId: id, idempotencyKey: input.idempotencyKey } } });
    if (existing) {
      if (existing.employeeId !== employeeId) throw new AppError(409, "CONFLICT", "This request key has already been used");
      return { response: existing.replayResponse, writeMs: 0 };
    }
    let at = receipt;
    const flags: string[] = [];
    const capturedAt = input.capturedAt ? new Date(input.capturedAt) : null;
    const candidate = capturedAt && capturedAt.getTime() <= receipt.getTime() - 60_000 ? capturedAt : receipt;
    const date = await workdayFor(employeeId, candidate, tx);
    const rules = await attendanceRulesFor(employeeId, date, tx);
    if (!rules.config.webPunchEnabled) throw new AppError(403, "FORBIDDEN", "Web attendance is disabled by your attendance policy");
    if (input.kind.startsWith("break_") && rules.config.breakMode !== "tracked") throw new AppError(400, "VALIDATION_ERROR", "Tracked breaks are not enabled by your attendance policy");
    if (capturedAt) {
      const age = receipt.getTime() - capturedAt.getTime();
      if (age > rules.config.maxOfflineHours * 3_600_000) throw new AppError(400, "VALIDATION_ERROR", `This attendance punch is older than the allowed ${rules.config.maxOfflineHours} hours. Please request attendance regularization.`);
      if (age < 0) flags.push("clock_drift");
      else if (age > 60_000) { at = capturedAt; flags.push("offline_sync"); }
    }
    const locationReading = locationReadingSchema.safeParse(input.location);
    const locationResult = await evaluatePunchLocation(tx, employeeId, date, locationReading.success ? locationReading.data : null);
    if (locationResult?.flag) flags.push(locationResult.flag);
    const source = /\b(?:Android|iPhone|iPad|Mobile)\b/i.test(userAgent ?? "") ? "mobile" : "web";
    const row: PunchRow = { id: randomUUID(), direction: input.kind, punchedAt: at, source, reviewFlags: flags };
    const attendanceDate = await workdayFor(employeeId, at, tx);
    const response = await viewFor(employeeId, attendanceDate, receipt, tx, row);
    const writeStart = performance.now();
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "PunchLog" ("id", "tenantId", "source", "employeeId", "direction", "punchedAt", "capturedAt", "idempotencyKey", "reviewFlags", "distanceBand", "clientMeta", "replayResponse", "receivedAt")
      VALUES (${row.id}, ${id}, ${source}::"PunchSource", ${employeeId}, ${input.kind}::"PunchDirection", ${at}, ${capturedAt}, ${input.idempotencyKey}, ${flags}, ${locationResult?.distanceBand ?? null}, ${JSON.stringify({ userAgent: userAgent?.slice(0, 500) ?? null })}::jsonb, ${JSON.stringify(response)}::jsonb, ${receipt})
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
    if (!previous || previous.employeeId !== employeeId) throw new AppError(409, "CONFLICT", "This request key has already been used");
    return { response: previous.replayResponse, writeMs };
  });
};
