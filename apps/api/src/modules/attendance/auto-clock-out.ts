import { randomUUID } from "node:crypto";
import { z } from "zod";
import { loadAccess } from "../../lib/access/access.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { ATTENDANCE_RULES } from "../../lib/policy/types/attendance-rules.js";
import { can } from "../../lib/access/rbac.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { notify, resolveUsersWithPermission } from "../../lib/notify/notify.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { enqueue } from "../../jobs/enqueue.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { scheduleForRange } from "../shifts/schedule-loader.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { belongsToDay, punchesAround, sessionStateOf, storedAttendanceDate, storedAutoClockOutAt, windowForDay } from "./attendance-window.js";
import { activeAttendanceLock } from "./process-days.js";
import { ATTENDANCE_PROCESS_JOB } from "./processing-job.js";

// Automatic Clock Out. A Clock In accepted on the web or mobile records the closure deadline in force when it was accepted
// (scheduled shift end + the effective Automatic Clock Out duration). This job closes a session still open at that deadline.
//
//  - It runs on the server every few minutes for each subscribed company, whoever is signed in. Each scheduled run closes the
//    overdue sessions of the last `AUTO_CLOCK_OUT_RECENT_DAYS` days and queues that day's history sweep (once a day, by job
//    key), which walks every Clock In since automatic closure was first configured, in bounded slices. So no overdue session
//    is ever out of reach, however long the worker was down or however late an offline Clock In arrived.
//  - Every pass reads Clock Ins in (punchedAt, id) order from a cursor and stops at a bound (sessions examined, slices read,
//    time spent); its continuation job resumes at the cursor. A session that is skipped (locked, corrected) is passed by the
//    cursor, so a backlog larger than one batch cannot starve newer sessions.
//  - It appends a system clock-out punch (PunchLog stays append-only: nothing is edited, the Clock In is kept as it was),
//    keyed by the Clock In (`auto-clock-out:<clock-in id>`): a retried or concurrent run cannot close a session twice.
//  - It takes the employee row lock every punch takes, then re-reads the session, so a manual Clock Out that won the race
//    leaves nothing to close, and a closure that won makes the later manual Clock Out a refused repeat.
//  - The punch is flagged `auto_clock_out` for review. Its time is the deadline, not a departure: the evaluator ignores it,
//    so the day remains a missing clock-out (never full payable hours) until HR corrects it or a regularization is approved.
//  - Sessions without a recorded deadline (punches before this setting existed, or no deadline configured) are never closed,
//    nor are days in a locked period or days HR has corrected (pinned).

export const AUTO_CLOCK_OUT_JOB = "attendance.auto-clock-out";
export const autoClockOutSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: AUTO_CLOCK_OUT_JOB, cron: "*/5 * * * *", timezone });

/** The scheduled run's fast pass: Clock Ins of the last few days. Older ones are reached by the daily history sweep. */
export const AUTO_CLOCK_OUT_RECENT_DAYS = 8;

/**
 * The bounds of one job (operational limits, not policy; tests pass smaller ones). `batch`: overdue sessions examined;
 * `sliceDays`: the punch dates one query reads; `slicesPerRun`: queries per job; `timeBudgetMs`: time before handing over to
 * the continuation, well inside the job's 5-minute timeout.
 */
export type AutoClockOutLimits = { batch: number; sliceDays: number; slicesPerRun: number; timeBudgetMs: number };
export const AUTO_CLOCK_OUT_LIMITS: AutoClockOutLimits = { batch: 500, sliceDays: 8, slicesPerRun: 8, timeBudgetMs: 120_000 };

/** A Clock In the next pass resumes after (exclusive). `id: ""` resumes at the start of `at`. */
const cursorSchema = z.strictObject({ at: z.iso.datetime(), id: z.string().max(64) });
type ScanCursor = z.infer<typeof cursorSchema>;

/**
 * The job payload. `{}` is the scheduled run. `sweep` walks the history; `until` is the fixed end of a chain (the moment it
 * started), `after` the cursor a continuation resumes at, `chain` names the chain so its continuations have their own keys.
 */
export const autoClockOutPayload = z.strictObject({
  sweep: z.boolean().optional(),
  until: z.iso.datetime().optional(),
  after: cursorSchema.optional(),
  chain: z.string().max(40).optional(),
});
export type AutoClockOutPayload = z.infer<typeof autoClockOutPayload>;

export const AUTO_CLOCK_OUT_REASON = "No clock-out was recorded before the automatic clock-out deadline.";
export const autoClockOutKey = (clockInId: string): string => `auto-clock-out:${clockInId}`;

export type AutoClockOutOutcome = "closed" | "not_due" | "not_open" | "locked" | "corrected" | "duplicate" | "not_found";
export type AutoClockOutResult = {
  /** Overdue open sessions this pass examined. */
  due: number;
  closed: number;
  skipped: Partial<Record<Exclude<AutoClockOutOutcome, "closed">, number>>;
  /** Slices (punch-date ranges) read. */
  slices: number;
  /** Where the continuation resumes; null when the pass reached the end of its range. */
  nextCursor: ScanCursor | null;
};

const tenantIdOf = (): string => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Automatic clock-out requires tenant context");
  return id;
};

const moment = (at: Date | number | string | null, zone: string): string => {
  if (at === null) return "—";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
};

const longDay = (date: string): string =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/**
 * Who reviews an automatic clock-out: the company's attendance reviewers and correctors — HR, administrators, the owner, and
 * any custom role or individual Allow holding `attendance:approve` (the punch review) or `attendance:correct` (the day
 * correction) at company, entity or branch reach — resolved from effective access in this tenant (role grants, individual
 * Allows and Denies). Team and department reach (reporting managers) are left out. Each one must reach this employee under the
 * permission they hold. Never the employee themselves, and each user once, whatever roles they hold. Reviewers are sent to the
 * punch review; those who can only correct are sent to the attendance register.
 */
const ORGANISATION_SCOPES = new Set(["all", "entity", "branch"]);
const reviewersFor = async (tx: TenantTransactionClient, employeeId: string, employeeUserId: string | null): Promise<{ review: string[]; correct: string[] }> => {
  const candidates = new Set([...await resolveUsersWithPermission(tx, "attendance:approve"), ...await resolveUsersWithPermission(tx, "attendance:correct")]);
  const result = { review: [] as string[], correct: [] as string[] };
  for (const userId of candidates) {
    if (userId === employeeUserId) continue;
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
    if (!user) continue;
    const access = await loadAccess(tx, user);
    if (ORGANISATION_SCOPES.has(can(access, "attendance:approve")) && await canReachEmployee(tx, access, "attendance:approve", employeeId)) result.review.push(userId);
    else if (ORGANISATION_SCOPES.has(can(access, "attendance:correct")) && await canReachEmployee(tx, access, "attendance:correct", employeeId)) result.correct.push(userId);
  }
  return result;
};

/** Closes one overdue session (identified by its Clock In) if it is still open. One transaction; safe to repeat. */
export const closeOverdueSession = async (clockInId: string, now: Date = new Date()): Promise<AutoClockOutOutcome> => {
  const tenantId = tenantIdOf();
  return tenantTransaction(async (tx) => {
    const clockIn = await tx.punchLog.findUnique({ where: { id: clockInId } });
    if (!clockIn?.employeeId || clockIn.direction !== "in") return "not_found";
    const employeeId = clockIn.employeeId;
    // The same lock the punch route takes: a manual Clock Out and this closure are decided one after the other.
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const date = storedAttendanceDate(clockIn.clientMeta);
    const deadline = storedAutoClockOutAt(clockIn.clientMeta);
    if (!date || deadline === null || deadline > now.getTime()) return "not_due";

    const schedule = (await scheduleForRange([employeeId], date, date, tx)).get(employeeId)?.[0];
    if (!schedule) return "not_found";
    let rules: Awaited<ReturnType<typeof attendanceRulesFor>>["config"] | null = null;
    try { rules = (await attendanceRulesFor(employeeId, date, tx)).config; } catch (error) { if (!(error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED")) throw error; }
    const { window } = windowForDay(schedule, rules);
    const punches = (await punchesAround(employeeId, date, date, tx)).filter((row) => belongsToDay(row, window));
    const state = sessionStateOf(punches);
    if (!state.open || state.clockIn?.id !== clockIn.id) return "not_open";

    const placement = await policyScopeFor(employeeId, date, tx);
    if (await activeAttendanceLock(tx, placement.entityId, date)) return "locked";
    const day = await tx.attendanceDay.findUnique({ where: { tenantId_employeeId_date: { tenantId, employeeId, date: new Date(`${date}T00:00:00Z`) } }, select: { id: true, isCorrected: true } });
    if (day?.isCorrected) return "corrected";

    const id = randomUUID();
    const scheduledAt = new Date(deadline);
    const clientMeta = { attendanceDate: date, automatic: true, reason: AUTO_CLOCK_OUT_REASON, clockInPunchId: clockIn.id,
      scheduledShiftEndAt: schedule.endAt, scheduledAt: scheduledAt.toISOString(), executedAt: now.toISOString() };
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "PunchLog" ("id", "tenantId", "source", "employeeId", "direction", "punchedAt", "idempotencyKey", "reviewFlags", "clientMeta", "receivedAt")
      VALUES (${id}, ${tenantId}, 'system'::"PunchSource", ${employeeId}, 'out'::"PunchDirection", ${scheduledAt}, ${autoClockOutKey(clockIn.id)}, ${["auto_clock_out"]}, ${JSON.stringify(clientMeta)}::jsonb, ${now})
      ON CONFLICT ("tenantId", "idempotencyKey") DO NOTHING RETURNING "id"`;
    if (inserted.length === 0) return "duplicate";

    await writeAudit(tx, { tenantId, actorUserId: SYSTEM_ACTOR, action: "attendance.auto_clock_out", recordType: "PunchLog", recordId: id,
      reason: AUTO_CLOCK_OUT_REASON,
      diff: { attendanceDate: { from: null, to: date }, clockInAt: { from: null, to: clockIn.punchedAt.toISOString() },
        scheduledShiftEndAt: { from: null, to: schedule.endAt }, autoClockOutAt: { from: null, to: scheduledAt.toISOString() },
        executedAt: { from: null, to: now.toISOString() } } });
    if (day) await enqueue(tx, { tenantId, type: ATTENDANCE_PROCESS_JOB, payload: { from: date, to: date, employeeIds: [employeeId] }, idempotencyKey: `punch-reprocess:${id}` });

    // Notified in the same transaction: exactly once per closure, and the emails are retried by their own jobs.
    const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { name: true, code: true, user: { select: { id: true } } } });
    const zone = schedule.zone;
    const data = {
      employeeName: employee?.name ?? "Employee", employeeCode: employee?.code ?? "—", attendanceDate: longDay(date),
      shiftName: schedule.shift?.name ?? "No shift", clockInTime: moment(clockIn.punchedAt, zone), shiftEndTime: moment(schedule.endAt, zone),
      autoClockOutTime: moment(scheduledAt, zone), reason: AUTO_CLOCK_OUT_REASON,
    };
    const employeeUserId = employee?.user?.id ?? null;
    const reviewers = await reviewersFor(tx, employeeId, employeeUserId);
    if (reviewers.review.length) {
      await notify(tx, { tenantId, type: "ATTENDANCE-AUTO-CLOCK-OUT", recipients: reviewers.review, data,
        link: `/attendance/review?flag=auto_clock_out&employeeId=${encodeURIComponent(employeeId)}`, visibility: { permission: "attendance:approve", employeeId } });
    }
    if (reviewers.correct.length) {
      await notify(tx, { tenantId, type: "ATTENDANCE-AUTO-CLOCK-OUT", recipients: reviewers.correct, data,
        link: `/attendance?view=daily&employeeId=${encodeURIComponent(employeeId)}&from=${date}&to=${date}`, visibility: { permission: "attendance:correct", employeeId } });
    }
    if (employeeUserId) {
      await notify(tx, { tenantId, type: "ATTENDANCE-AUTO-CLOCK-OUT-SELF", recipients: [employeeUserId],
        data: { attendanceDate: data.attendanceDate, autoClockOutTime: data.autoClockOutTime }, link: "/ess/attendance" });
    }
    return "closed";
  });
};

const DAY_MS = 86_400_000;

/**
 * Overdue open sessions among the Clock Ins punched in `[from, to)`, after `after`, in (punchedAt, id) order. Reads only that
 * slice of the (tenantId, punchedAt) index, so the cost is bounded by the slice, not by the history. Only Clock Ins that
 * recorded a deadline are candidates (a legacy session never is). A day HR corrected is left out here as well as in
 * `closeOverdueSession`, so it is not re-examined by every pass. The ISO checks keep a malformed value from failing the query.
 */
const overdueInSlice = (tenantId: string, from: Date, to: Date, after: ScanCursor | null, now: Date, limit: number) => {
  const afterAt = after ? new Date(after.at) : new Date(0);
  const afterId = after?.id ?? "";
  return tenantTransaction((tx) => tx.$queryRaw<{ id: string; punchedAt: Date }[]>`
    SELECT p."id", p."punchedAt" FROM "PunchLog" p
    WHERE p."tenantId" = ${tenantId} AND p."direction" = 'in' AND p."employeeId" IS NOT NULL
      AND p."punchedAt" >= ${from} AND p."punchedAt" < ${to}
      AND (p."punchedAt", p."id") > (${afterAt}, ${afterId})
      AND CASE WHEN jsonb_typeof(p."clientMeta" -> 'autoClockOutAt') = 'string' AND (p."clientMeta" ->> 'autoClockOutAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
        THEN (p."clientMeta" ->> 'autoClockOutAt')::timestamptz <= ${now} ELSE false END
      AND NOT EXISTS (
        SELECT 1 FROM "PunchLog" o
        WHERE o."tenantId" = p."tenantId" AND o."employeeId" = p."employeeId" AND o."direction" = 'out'
          AND o."punchedAt" >= p."punchedAt" AND o."clientMeta" ->> 'attendanceDate' = p."clientMeta" ->> 'attendanceDate')
      AND NOT EXISTS (
        SELECT 1 FROM "AttendanceDay" d
        WHERE d."tenantId" = p."tenantId" AND d."employeeId" = p."employeeId" AND d."isCorrected"
          AND d."date" = CASE WHEN (p."clientMeta" ->> 'attendanceDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN (p."clientMeta" ->> 'attendanceDate')::date END)
    ORDER BY p."punchedAt" ASC, p."id" ASC
    LIMIT ${limit}`);
};

/**
 * One bounded pass over the Clock Ins punched in `[from, until]`, resuming after `after`. It stops when it has examined
 * `batch` sessions, read `slicesPerRun` slices or spent `timeBudgetMs`, and returns the cursor to resume at; otherwise the
 * cursor is null. Each session is closed (or skipped) in its own transaction by `closeOverdueSession`.
 */
export const scanOverdueSessions = async (range: { from: Date; until: Date; after?: ScanCursor | null }, now: Date,
  limits: AutoClockOutLimits = AUTO_CLOCK_OUT_LIMITS): Promise<AutoClockOutResult> => {
  const tenantId = tenantIdOf();
  const started = Date.now();
  const end = range.until.getTime() + 1;
  const result: AutoClockOutResult = { due: 0, closed: 0, skipped: {}, slices: 0, nextCursor: null };
  let after: ScanCursor | null = range.after ?? null;
  let sliceStart = Math.max(range.from.getTime(), after ? Date.parse(after.at) : range.from.getTime());
  while (sliceStart < end) {
    if (result.slices >= limits.slicesPerRun || result.due >= limits.batch || Date.now() - started >= limits.timeBudgetMs) {
      result.nextCursor = after ?? { at: new Date(sliceStart).toISOString(), id: "" };
      return result;
    }
    const sliceEnd = Math.min(sliceStart + limits.sliceDays * DAY_MS, end);
    const rows = await overdueInSlice(tenantId, new Date(sliceStart), new Date(sliceEnd), after, now, limits.batch - result.due);
    result.slices += 1;
    for (const row of rows) {
      const outcome = await closeOverdueSession(row.id, now);
      result.due += 1;
      if (outcome === "closed") result.closed += 1;
      else result.skipped[outcome] = (result.skipped[outcome] ?? 0) + 1;
      after = { at: row.punchedAt.toISOString(), id: row.id };
      if (Date.now() - started >= limits.timeBudgetMs) break;
    }
    // A full page (or the time budget) may have left rows in this slice: resume inside it, at the cursor.
    if (result.due >= limits.batch || Date.now() - started >= limits.timeBudgetMs) continue;
    sliceStart = sliceEnd;
    after = null;
  }
  return result;
};

/** The frequent pass: overdue sessions among the last `AUTO_CLOCK_OUT_RECENT_DAYS` days of Clock Ins. */
export const runAutoClockOuts = async (now: Date = new Date(), limits: AutoClockOutLimits = AUTO_CLOCK_OUT_LIMITS, after?: ScanCursor | null, until: Date = now): Promise<AutoClockOutResult> =>
  scanOverdueSessions({ from: new Date(until.getTime() - AUTO_CLOCK_OUT_RECENT_DAYS * DAY_MS), until, after }, now, limits);

/** How far a punch can precede its receipt: the largest offline limit the attendance rules allow (720 h), plus a day. */
const MAX_PUNCH_LAG_DAYS = 31;

/**
 * The earliest punch that can carry an automatic clock-out deadline, from the attendance rules versions (published or
 * superseded) and shift versions that configured Automatic Clock Out. Two independent lower bounds, the later one is used:
 *  - two days before the first effective date: a Clock In precedes its workday by at most the Early Clock In window (≤ 24 h);
 *  - `MAX_PUNCH_LAG_DAYS` before the first of those versions was saved: a deadline is recorded only when a Clock In is
 *    accepted, which needs the version to exist, and an accepted punch is at most the offline limit older than its receipt.
 *    So a version back-dated by years does not make every sweep read years of history.
 * Null when automatic closure was never configured: no session can be due, and the sweep reads nothing.
 */
export const autoClockOutCoverageStart = async (): Promise<Date | null> => {
  const versions = await tenantPrisma.policyVersion.findMany({ where: { policyType: ATTENDANCE_RULES, status: { in: ["active", "superseded"] } },
    select: { effectiveFrom: true, createdAt: true, config: true } });
  const policies = versions.filter((version) => {
    const config = version.config;
    return config !== null && typeof config === "object" && !Array.isArray(config) && typeof (config as Record<string, unknown>).autoClockOutMinutes === "number";
  });
  const shifts = await tenantPrisma.shiftVersion.findMany({ where: { autoClockOutMinutes: { not: null } }, select: { effectiveFrom: true, createdAt: true } });
  const sources = [...policies, ...shifts];
  if (sources.length === 0) return null;
  const byEffect = Math.min(...sources.map((source) => source.effectiveFrom.getTime())) - 2 * DAY_MS;
  const bySaving = Math.min(...sources.map((source) => source.createdAt.getTime())) - MAX_PUNCH_LAG_DAYS * DAY_MS;
  return new Date(Math.max(byEffect, bySaving));
};

const sweepKey = (chain: string) => `${AUTO_CLOCK_OUT_JOB}:sweep:${chain}`;

const queueContinuation = (payload: AutoClockOutPayload & { after: ScanCursor; chain: string }) =>
  tenantTransaction((tx) => enqueue(tx, { type: AUTO_CLOCK_OUT_JOB, tenantId: tenantIdOf(), runAt: new Date(), payload,
    // A duplicate delivery of the same slice queues the same key, so a chain never forks.
    idempotencyKey: `${AUTO_CLOCK_OUT_JOB}:${payload.sweep ? "sweep" : "recent"}:${payload.chain}:${payload.after.at}:${payload.after.id}` }));

export type AutoClockOutJobResult = AutoClockOutResult & { mode: "scheduled" | "recent" | "sweep"; sweepQueued: boolean };

/**
 * The job handler. The scheduled run (`{}`) closes the recent sessions and queues today's history sweep (one per company and
 * local day, by job key: repeated runs, overlapping workers and a restart the same day queue it once). A sweep walks from
 * `autoClockOutCoverageStart` to the moment its chain started. Any pass that stops at a bound queues its continuation.
 */
export const runAutoClockOutJob = async (payload: AutoClockOutPayload, now: Date = new Date(), limits: AutoClockOutLimits = AUTO_CLOCK_OUT_LIMITS): Promise<AutoClockOutJobResult> => {
  const tenantId = tenantIdOf();
  if (payload.sweep) {
    const chain = payload.chain ?? now.toISOString().slice(0, 16);
    const until = payload.until ? new Date(payload.until) : now;
    const from = await autoClockOutCoverageStart();
    const result: AutoClockOutResult = from
      ? await scanOverdueSessions({ from, until, after: payload.after ?? null }, now, limits)
      : { due: 0, closed: 0, skipped: {}, slices: 0, nextCursor: null };
    if (result.nextCursor) await queueContinuation({ sweep: true, until: until.toISOString(), after: result.nextCursor, chain });
    return { ...result, mode: "sweep", sweepQueued: false };
  }
  if (payload.after) {
    const until = payload.until ? new Date(payload.until) : now;
    const chain = payload.chain ?? now.toISOString().slice(0, 16);
    const result = await runAutoClockOuts(now, limits, payload.after, until);
    if (result.nextCursor) await queueContinuation({ until: until.toISOString(), after: result.nextCursor, chain });
    return { ...result, mode: "recent", sweepQueued: false };
  }
  const chain = now.toISOString().slice(0, 16);
  const result = await runAutoClockOuts(now, limits);
  if (result.nextCursor) await queueContinuation({ until: now.toISOString(), after: result.nextCursor, chain });
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const day = todayInTimeZone(tenant?.timezone ?? "UTC", now);
  await tenantTransaction((tx) => enqueue(tx, { type: AUTO_CLOCK_OUT_JOB, tenantId, runAt: now, idempotencyKey: sweepKey(day),
    payload: { sweep: true, until: now.toISOString(), chain: day } }));
  return { ...result, mode: "scheduled", sweepQueued: true };
};
