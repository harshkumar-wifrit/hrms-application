import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../lib/errors.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { parseChanges, projectionAsOf } from "../core-hr/employment-timeline.js";
import { scheduleFor, scheduleForRange } from "../shifts/schedule-loader.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { ATTENDANCE_PERIOD, ATTENDANCE_RULES } from "../../lib/policy/types/attendance-rules.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { evaluateDay, type AttendancePunch } from "./evaluate-day.js";
import { belongsToDay, storedAttendanceDate, windowForDay } from "./attendance-window.js";

export type ProcessReason = "nightly" | "reprocess" | "regularization" | "leave" | "policy_change" | "roster_change" | "holiday_change" | "mapping" | "unpin";
const id = () => getTenantContext()?.tenantId ?? "";
const dayDate = (date: string) => new Date(`${date}T00:00:00.000Z`);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function activeAttendanceLock(tx: TenantTransactionClient, legalEntityId: string, date: string) {
  return tx.periodLock.findFirst({ where: { kind: "attendance", reopenedAt: null, periodStart: { lte: dayDate(date) }, periodEnd: { gte: dayDate(date) },
    OR: [{ legalEntityId }, { legalEntityId: null }] }, orderBy: { lockedAt: "desc" } });
}
export async function assertAttendanceOpen(tx: TenantTransactionClient, legalEntityId: string, date: string) {
  const lock = await activeAttendanceLock(tx, legalEntityId, date);
  if (lock) throw new AppError(409, "CONFLICT", `Attendance for ${date} is finalized in the period ending ${lock.periodEnd.toISOString().slice(0, 10)}. Ask HR about an override.`);
}

/** Recompute a single employee-day inside one tenant transaction. Raw punch flags never influence pay. */
export async function processEmployeeDay(employeeId: string, date: string, reason: ProcessReason, actorUserId?: string) {
  return tenantTransaction(async (tx) => {
    const tenant = await tx.tenant.findUnique({ where: { id: id() }, select: { timezone: true } });
    if (date >= todayInTimeZone(tenant?.timezone ?? "UTC")) return { changed: false, skipped: "incomplete_day" as const };
    const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { id: true, joinedAt: true,
      legalEntityId: true, branchId: true, departmentId: true, designationId: true, managerId: true, status: true } });
    if (!employee || employee.joinedAt.toISOString().slice(0, 10) > date) return { changed: false, skipped: "outside_employment" as const };
    const events = await tx.employmentEvent.findMany({ where: { employeeId }, select: { id: true, type: true, effectiveDate: true, changes: true, createdAt: true } });
    const placed = projectionAsOf(events.map((event) => ({ id: event.id, type: event.type, effectiveDate: event.effectiveDate.toISOString().slice(0, 10),
      changes: parseChanges(event.changes), createdAt: event.createdAt })), date, employee);
    if (placed.status === "exited") return { changed: false, skipped: "outside_employment" as const };
    const placement = await policyScopeFor(employeeId, date, tx);
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${placement.entityId} AND "tenantId" = ${id()} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} AND "tenantId" = ${id()} FOR UPDATE`;
    if (await activeAttendanceLock(tx, placement.entityId, date)) return { changed: false, skipped: "locked" as const };
    // One transaction takes its queries one at a time: the driver rejects overlapping queries on one transaction.
    const schedule = await scheduleFor(employeeId, date, tx);
    const rules = await attendanceRulesFor(employeeId, date, tx);
    const raw = await tx.punchLog.findMany({ where: { employeeId, punchedAt: { gte: new Date(`${addIsoDays(date, -2)}T00:00:00Z`), lt: new Date(`${addIsoDays(date, 3)}T00:00:00Z`) } }, orderBy: { punchedAt: "asc" }, select: { id: true, source: true, direction: true, punchedAt: true, clientMeta: true } });
    const approvedRegularization = await tx.attendanceRegularization.findFirst({ where: { employeeId, date: dayDate(date), status: "approved" }, orderBy: { updatedAt: "desc" } });
    const leave = await tx.leaveRequest.findFirst({ where: { employeeId, status: "approved", fromDate: { lte: dayDate(date) }, toDate: { gte: dayDate(date) } } });
    // The same workday window My Attendance and the punch route use: the day is complete once it no longer accepts punches.
    const { window } = windowForDay(schedule, rules.config);
    if (schedule.endAt && window.end > Date.now()) return { changed: false, skipped: "incomplete_shift" as const };
    const dayPunches = raw.filter((punch) => belongsToDay(punch, window));
    // A system (automatic) clock-out closes the session but is not working time: the day stays a missing clock-out, flagged
    // for review, until HR corrects it or a regularization supplies the actual time.
    const autoClosed = dayPunches.some((punch) => punch.source === "system" && punch.direction === "out");
    const punches: AttendancePunch[] = dayPunches.filter((punch) => punch.source !== "system")
      .map((punch) => ({ id: punch.id, source: punch.source, direction: punch.direction, at: punch.punchedAt.toISOString() }));
    const amendedPunches = [...punches];
    if (approvedRegularization?.requestedInAt) {
      const index = amendedPunches.findIndex((punch) => punch.direction === "in");
      const corrected: AttendancePunch = { id: approvedRegularization.id, source: "regularization", direction: "in", at: approvedRegularization.requestedInAt.toISOString() };
      if (index >= 0) amendedPunches[index] = corrected; else amendedPunches.push(corrected);
    }
    if (approvedRegularization?.requestedOutAt) {
      const index = amendedPunches.map((punch) => punch.direction).lastIndexOf("out");
      const corrected: AttendancePunch = { id: approvedRegularization.id, source: "regularization", direction: "out", at: approvedRegularization.requestedOutAt.toISOString() };
      if (index >= 0) amendedPunches[index] = corrected; else amendedPunches.push(corrected);
    }
    const regularization = approvedRegularization ? { id: approvedRegularization.id, kind: approvedRegularization.kind,
      requestedInAt: approvedRegularization.requestedInAt?.toISOString() ?? null,
      requestedOutAt: approvedRegularization.requestedOutAt?.toISOString() ?? null } : null;
    const evaluation = evaluateDay({ schedule: { ...schedule, isWeeklyOff: schedule.isWeeklyOff ?? undefined },
      holiday: schedule.holiday ? { kind: schedule.holiday.kind, name: schedule.holiday.name } : null,
      punches: amendedPunches, leave: leave ? { approved: true, fraction: Number(leave.days) < 1 ? 0.5 : 1, name: leave.leaveType } : null,
      regularization: approvedRegularization?.kind === "on_duty" ? { approved: true, source: "employee", reason: approvedRegularization.reason,
        statusOverride: "present", workedMinutesOverride: schedule.hours?.scheduledMinutes ?? rules.config.fullDayMinutes } : null, rules });
    if (autoClosed && !approvedRegularization) {
      if (!evaluation.flags.includes("auto_clock_out")) evaluation.flags.push("auto_clock_out");
      evaluation.explanation.detail.push("The session was closed by the automatic clock-out; the actual departure time needs review.");
    }
    if (approvedRegularization) {
      evaluation.explanation.detail.push(`Approved regularization: ${approvedRegularization.kind.replaceAll("_", " ")}.`);
      // Every applied regularization marks the day (not only on-duty), so registers and filters can tell it apart.
      if (!evaluation.flags.includes("regularization_approved")) evaluation.flags.push("regularization_approved");
    }
    const inputsHash = hash({ date, employeeId, schedule, policy: rules.versionId, punches, regularization, leave: leave?.id ?? null, evaluation });
    const previous = await tx.attendanceDay.findUnique({ where: { tenantId_employeeId_date: { tenantId: id(), employeeId, date: dayDate(date) } } });
    if (previous?.inputsHash === inputsHash) return { changed: false, skipped: "same_inputs" as const };
    const after = { status: evaluation.status, firstInAt: evaluation.firstInAt ? new Date(evaluation.firstInAt) : null,
      lastOutAt: evaluation.lastOutAt ? new Date(evaluation.lastOutAt) : null, workedMinutes: evaluation.workedMinutes,
      netMinutes: evaluation.netMinutes, breakMinutes: evaluation.breakMinutes, lateMinutes: evaluation.lateMinutes,
      earlyExitMinutes: evaluation.earlyExitMinutes, flags: evaluation.flags, leaveFraction: evaluation.leaveFraction,
      lopFraction: evaluation.lopFraction, payableFraction: evaluation.payableFraction, policyVersionId: rules.versionId,
      shiftVersionId: schedule.shiftVersionId, explanation: evaluation.explanation, computedAt: new Date(), inputsHash,
      shiftId: schedule.shift?.id ?? null };
    if (previous?.isCorrected) {
      const lastProposal = await tx.attendanceDayRevision.findFirst({ where: { dayId: previous.id }, orderBy: { createdAt: "desc" }, select: { after: true } });
      if (lastProposal?.after && typeof lastProposal.after === "object" && !Array.isArray(lastProposal.after) &&
        lastProposal.after.inputsHash === inputsHash) return { changed: false, skipped: "pinned_same_proposal" as const };
      await tx.attendanceDayRevision.create({ data: { id: randomUUID(), tenantId: id(), dayId: previous.id, reason,
        actorUserId: actorUserId ?? null, before: { pinned: true, inputsHash: previous.inputsHash },
        after: { proposedStatus: evaluation.status, proposedPayableFraction: evaluation.payableFraction, inputsHash } } });
      return { changed: false, skipped: "pinned" as const };
    }
    const day = previous
      ? await tx.attendanceDay.update({ where: { id: previous.id }, data: after })
      : await tx.attendanceDay.create({ data: { id: randomUUID(), tenantId: id(), employeeId, date: dayDate(date), ...after } });
    await tx.attendanceDayRevision.create({ data: { id: randomUUID(), tenantId: id(), dayId: day.id, reason,
      actorUserId: actorUserId ?? null, before: previous ? { status: previous.status, netMinutes: previous.netMinutes,
        payableFraction: previous.payableFraction, inputsHash: previous.inputsHash } : undefined,
      after: { status: evaluation.status, netMinutes: evaluation.netMinutes, payableFraction: evaluation.payableFraction, inputsHash } } });
    return { changed: true, dayId: day.id };
  });
}

/** How many blocked employee-days a run lists by name; the count is always exact. */
const BLOCKED_SAMPLE_LIMIT = 50;

/**
 * Bounded per-day transactions avoid a global attendance lock and preserve progress across a large range.
 *
 * A day whose required configuration is missing (`POLICY_NOT_CONFIGURED`: no published attendance rules or period for
 * that date) is BLOCKED, not failed: the run continues with every other employee-day, nothing is written for the blocked
 * day (its transaction rolled back, so no AttendanceDay, no fabricated payable fraction), and the day is reported with its
 * reason. It stays unresolved until a policy is published and the day is reprocessed, and an unresolved day blocks period
 * finalisation. Any other error (database, security, infrastructure) is not a configuration problem and still stops the run.
 */
export type ProcessResult = { processed: number; changed: number; skipped: number; blocked: number; blockedSample: { employeeId: string; date: string; reason: string }[] };

/** Processes the given employee-days in order. A blocked day is counted and skipped; any other error still stops the run. */
export async function processEmployeeDays(pairs: readonly { employeeId: string; date: string }[], reason: ProcessReason, actorUserId?: string): Promise<ProcessResult> {
  const result: ProcessResult = { processed: 0, changed: 0, skipped: 0, blocked: 0, blockedSample: [] };
  for (const { employeeId, date } of pairs) {
    let outcome: Awaited<ReturnType<typeof processEmployeeDay>>;
    try {
      outcome = await processEmployeeDay(employeeId, date, reason, actorUserId);
    } catch (error) {
      if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") {
        result.blocked += 1;
        if (result.blockedSample.length < BLOCKED_SAMPLE_LIMIT) result.blockedSample.push({ employeeId, date, reason: error.message });
        continue;
      }
      throw error;
    }
    result.processed += 1;
    if (outcome.changed) result.changed += 1; else result.skipped += 1;
  }
  return result;
}

export async function processDays(from: string, to: string, employeeIds?: string[], reason: ProcessReason = "reprocess", actorUserId?: string) {
  const duration = Math.floor((dayDate(to).getTime() - dayDate(from).getTime()) / 86400000) + 1;
  if (!Number.isFinite(duration) || duration < 1 || duration > 62) throw new AppError(400, "VALIDATION_ERROR", "Choose 1 to 62 attendance dates");
  const employees = await tenantPrisma.employee.findMany({ where: { ...(employeeIds ? { id: { in: employeeIds } } : {}),
    ...(employeeIds ? {} : { status: "active" }) }, select: { id: true } });
  const pairs: { employeeId: string; date: string }[] = [];
  for (let offset = 0; offset < duration; offset += 1) {
    const date = addIsoDays(from, offset);
    for (const employee of employees) pairs.push({ employeeId: employee.id, date });
  }
  return processEmployeeDays(pairs, reason, actorUserId);
}


/** The bounds of one catch-up run. The defaults are operational limits, not policy; tests pass smaller ones. */
export type CatchUpLimits = { windowDays: number; windowsPerRun: number; pairsPerRun: number };
export const CATCH_UP_LIMITS: CatchUpLimits = { windowDays: 62, windowsPerRun: 4, pairsPerRun: 2000 };

export type CatchUpResult = ProcessResult & {
  /** Employee-days the run found eligible and unprocessed (before the per-run budget). */
  candidates: number;
  /** Date windows read by this run. */
  windows: number;
  /** The first date any attendance policy covers; days before it are never candidates. Null when none is published. */
  coverageStart: string | null;
  /** Where the next run must resume (inclusive). Null when the catch-up has reached yesterday. */
  nextCursor: string | null;
};

type EmploymentBounds = { employeeId: string; from: string; to: string | null };

/**
 * The first date from which attendance is configured: the later of the earliest attendance-rules and the earliest
 * attendance-period version (active or superseded, never a draft). Before that date a day is blocked for good, so it is
 * never a catch-up candidate; it is reported as blocked by the visible state, and becomes eligible when HR publishes an
 * earlier policy. Null when either policy has never been published.
 */
export async function attendanceCoverageStart(): Promise<string | null> {
  const earliest = await Promise.all([ATTENDANCE_RULES, ATTENDANCE_PERIOD].map((policyType) => tenantPrisma.policyVersion.findFirst({
    where: { policyType, status: { in: ["active", "superseded"] } }, orderBy: { effectiveFrom: "asc" }, select: { effectiveFrom: true } })));
  if (earliest.some((row) => row === null)) return null;
  return earliest.map((row) => row!.effectiveFrom.toISOString().slice(0, 10)).sort().at(-1) ?? null;
}

/**
 * Each employee's employment window: from the join date, to the day before a recorded exit. An exited employee with no
 * recorded exit date has no known window, so none of their days are candidates (the date is not invented).
 */
async function employmentBounds(): Promise<EmploymentBounds[]> {
  const employees = await tenantPrisma.employee.findMany({ select: { id: true, joinedAt: true, status: true } });
  const exitedIds = employees.filter((employee) => employee.status === "exited").map((employee) => employee.id);
  const exitEvents = exitedIds.length === 0 ? [] : await tenantPrisma.employmentEvent.findMany({ where: { employeeId: { in: exitedIds } },
    select: { employeeId: true, effectiveDate: true, changes: true } });
  const exitDate = new Map<string, string>();
  for (const event of exitEvents) {
    if (parseChanges(event.changes).status?.to !== "exited") continue;
    const date = event.effectiveDate.toISOString().slice(0, 10);
    const known = exitDate.get(event.employeeId);
    if (!known || date < known) exitDate.set(event.employeeId, date);
  }
  const bounds: EmploymentBounds[] = [];
  for (const employee of employees) {
    const from = employee.joinedAt.toISOString().slice(0, 10);
    if (employee.status !== "exited") { bounds.push({ employeeId: employee.id, from, to: null }); continue; }
    const exit = exitDate.get(employee.id);
    if (exit) bounds.push({ employeeId: employee.id, from, to: addIsoDays(exit, -1) });
  }
  return bounds;
}

/**
 * The eligible candidates in `[from, to]`: a day with saved punches (its local date, and the day before for a night shift's
 * early punch), or a scheduled day, inside the employee's employment window, with no processed record yet. Sorted by date.
 * Reads only rows inside the window, so the cost is bounded by the window, not by the history.
 */
async function catchUpCandidates(from: string, to: string, timezone: string, bounds: readonly EmploymentBounds[]): Promise<{ employeeId: string; date: string }[]> {
  const inWindow = new Map<string, EmploymentBounds>();
  for (const bound of bounds) if (bound.from <= to && (bound.to ?? to) >= from) inWindow.set(bound.employeeId, bound);
  const employeeIds = [...inWindow.keys()];
  const [punches, schedules, processed] = await Promise.all([
    employeeIds.length === 0 ? [] : tenantPrisma.punchLog.findMany({ where: { employeeId: { in: employeeIds },
      punchedAt: { gte: new Date(`${addIsoDays(from, -1)}T00:00:00Z`), lt: new Date(`${addIsoDays(to, 2)}T00:00:00Z`) } },
    select: { employeeId: true, punchedAt: true, clientMeta: true } }),
    employeeIds.length === 0 ? new Map<string, { status: string; date: string }[]>() : scheduleForRange(employeeIds, from, to),
    tenantPrisma.attendanceDay.findMany({ where: { date: { gte: dayDate(from), lte: dayDate(to) } }, select: { employeeId: true, date: true } }),
  ]);
  const candidates = new Set<string>();
  const add = (employeeId: string, date: string) => {
    const bound = inWindow.get(employeeId);
    if (bound && date >= from && date <= to && date >= bound.from && (bound.to === null || date <= bound.to)) candidates.add(`${employeeId}\u0000${date}`);
  };
  for (const punch of punches) {
    if (!punch.employeeId) continue;
    const stored = storedAttendanceDate(punch.clientMeta);
    if (stored) { add(punch.employeeId, stored); continue; }
    const local = todayInTimeZone(timezone, punch.punchedAt);
    add(punch.employeeId, local); add(punch.employeeId, addIsoDays(local, -1));
  }
  for (const [employeeId, entries] of schedules) for (const entry of entries) if (entry.status === "scheduled") add(employeeId, entry.date);
  const done = new Set(processed.map((row) => `${row.employeeId}\u0000${row.date.toISOString().slice(0, 10)}`));
  return [...candidates].filter((key) => !done.has(key)).map((key) => {
    const [employeeId, date] = key.split("\u0000") as [string, string];
    return { employeeId, date };
  }).sort((a, b) => (a.date === b.date ? a.employeeId.localeCompare(b.employeeId) : a.date.localeCompare(b.date)));
}

/**
 * Recovers every eligible employee-day that no processed run has reached, however old. The history is read in bounded date
 * windows from yesterday backwards to the coverage start, so the most recent gaps are recovered first and the oldest last.
 * One run reads at most `windowsPerRun` windows and processes at most `pairsPerRun` employee-days; when a limit stops it
 * early it returns `nextCursor` (the latest date still to do, inclusive), and the caller enqueues a continuation there.
 * Each employee-day is its own transaction, through `processEmployeeDays`, so the locking, pinned-correction, locked-period
 * and blocked-day rules are the ones the nightly run uses. A repeated run changes nothing: a processed day is not a
 * candidate, and an unchanged day writes nothing.
 */
export async function catchUpAttendance(now = new Date(), actorUserId?: string, cursor?: string, limits: CatchUpLimits = CATCH_UP_LIMITS): Promise<CatchUpResult> {
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: id() }, select: { timezone: true } });
  const timezone = tenant?.timezone ?? "UTC";
  const last = addIsoDays(todayInTimeZone(timezone, now), -1);
  const result: CatchUpResult = { processed: 0, changed: 0, skipped: 0, blocked: 0, blockedSample: [], candidates: 0, windows: 0, coverageStart: null, nextCursor: null };
  const coverageStart = await attendanceCoverageStart();
  result.coverageStart = coverageStart;
  if (!coverageStart) return result;
  const bounds = await employmentBounds();
  let windowEnd = cursor && cursor <= last ? cursor : last;
  let budget = limits.pairsPerRun;
  while (windowEnd >= coverageStart) {
    if (result.windows >= limits.windowsPerRun || budget <= 0) { result.nextCursor = windowEnd; break; }
    const windowStart = addIsoDays(windowEnd, -(limits.windowDays - 1)) > coverageStart ? addIsoDays(windowEnd, -(limits.windowDays - 1)) : coverageStart;
    // Newest first: the day before yesterday and yesterday are reached before anything older.
    const pairs = (await catchUpCandidates(windowStart, windowEnd, timezone, bounds)).reverse();
    result.windows += 1;
    result.candidates += pairs.length;
    const batch = pairs.slice(0, budget);
    const part = await processEmployeeDays(batch, "nightly", actorUserId);
    result.processed += part.processed; result.changed += part.changed; result.skipped += part.skipped; result.blocked += part.blocked;
    result.blockedSample.push(...part.blockedSample.slice(0, BLOCKED_SAMPLE_LIMIT - result.blockedSample.length));
    budget -= batch.length;
    if (batch.length < pairs.length) { result.nextCursor = pairs[batch.length]!.date; break; }
    windowEnd = addIsoDays(windowStart, -1);
  }
  return result;
}
