import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../lib/errors.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { parseChanges, projectionAsOf } from "../core-hr/employment-timeline.js";
import { scheduleFor } from "../shifts/schedule-loader.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { evaluateDay, type AttendancePunch } from "./evaluate-day.js";
import { belongsToDay, windowForDay } from "./attendance-window.js";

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
export async function processDays(from: string, to: string, employeeIds?: string[], reason: ProcessReason = "reprocess", actorUserId?: string) {
  const duration = Math.floor((dayDate(to).getTime() - dayDate(from).getTime()) / 86400000) + 1;
  if (!Number.isFinite(duration) || duration < 1 || duration > 62) throw new AppError(400, "VALIDATION_ERROR", "Choose 1 to 62 attendance dates");
  const employees = await tenantPrisma.employee.findMany({ where: { ...(employeeIds ? { id: { in: employeeIds } } : {}),
    ...(employeeIds ? {} : { status: "active" }) }, select: { id: true } });
  const result = { processed: 0, changed: 0, skipped: 0, blocked: 0, blockedSample: [] as { employeeId: string; date: string; reason: string }[] };
  for (let offset = 0; offset < duration; offset += 1) {
    const date = addIsoDays(from, offset);
    for (const employee of employees) {
      let outcome: Awaited<ReturnType<typeof processEmployeeDay>>;
      try {
        outcome = await processEmployeeDay(employee.id, date, reason, actorUserId);
      } catch (error) {
        if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") {
          result.blocked += 1;
          if (result.blockedSample.length < BLOCKED_SAMPLE_LIMIT) result.blockedSample.push({ employeeId: employee.id, date, reason: error.message });
          continue;
        }
        throw error;
      }
      result.processed += 1;
      if (outcome.changed) result.changed += 1; else result.skipped += 1;
    }
  }
  return result;
}
