import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Access } from "../../lib/access/rbac.js";
import { resolvedGrant } from "../../lib/access/rbac.js";
import { canReachHistoricalAttendance, historicalScopeResolver } from "./historical-access.js";
import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";
import { writeAudit } from "../../lib/audit.js";
import { dateOfIso } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { attendancePeriodFor } from "./attendance-policy.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { resolveAttendanceErrors } from "./error-report-service.js";
import { scheduleFor } from "../shifts/schedule-loader.js";
import { zonedInstant } from "../shifts/zoned-time.js";
import { attendanceDateForPunch } from "./punch-date.js";

const id = () => getTenantContext()?.tenantId ?? "";
const date = (value: string) => dateOfIso(value);
const notFound = () => new AppError(404, "NOT_FOUND", "Attendance period not found");
/**
 * The lock is one transaction (checklist, uniqueness and the frozen baseline must agree under the entity lock), and it
 * writes one baseline row per finalized day. Prisma's default interactive limit is too short for a larger entity: a
 * measured 500-employee month (15,531 days) took about 21 s and was rolled back. Sized from that measurement, like the
 * import commit (context/attendance-52-56-implementation-checklist.md).
 */
const LOCK_TRANSACTION = { maxWait: 10_000, timeout: 120_000 } as const;
const BASELINE_CHUNK = 1000;
export const lockRequestSchema = z.strictObject({ legalEntityId: z.string().min(1), onDate: z.iso.date(),
  acknowledgeUnreviewed: z.boolean(), acknowledgePendingRequests: z.boolean(), acknowledgePendingLeave: z.boolean(), acknowledgeAbsences: z.boolean(), acknowledgePinned: z.boolean(),
  reason: z.string().trim().min(1).max(2000) });
export const overrideSchema = z.strictObject({ status: z.enum(["present", "late", "half_day", "absent", "missing_punch", "on_leave", "holiday", "weekly_off", "corrected"]),
  payableFraction: z.number().min(0).max(1), firstInAt: z.iso.datetime({ offset: true }).nullable().optional(),
  lastOutAt: z.iso.datetime({ offset: true }).nullable().optional(),
  firstInLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  lastOutLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  reason: z.string().trim().min(1).max(2000) });

function assertEntityLockScope(access: Access, legalEntityId: string) {
  const grant = resolvedGrant(access, "attendance:lock");
  if (grant.scope !== "all" && !grant.entityIds.includes(legalEntityId)) throw new AppError(403, "FORBIDDEN", "Attendance locking is outside your assigned legal entity");
}
export async function lockableEntities(access: Access) {
  const grant = resolvedGrant(access, "attendance:lock");
  if (grant.scope === "none") return [];
  return tenantPrisma.legalEntity.findMany({ where: grant.scope === "all" ? {} : { id: { in: [...grant.entityIds] } },
    select: { id: true, name: true }, orderBy: { name: "asc" } });
}

async function checklist(tx: TenantTransactionClient, legalEntityId: string, start: string, end: string) {
  const [employees, days, regularizations, leaves, flagged, jobs, tenant] = await Promise.all([
    tx.employee.findMany({ where: { joinedAt: { lt: new Date(date(end).getTime() + 86400000) } }, select: { id: true, joinedAt: true, name: true, code: true } }),
    tx.attendanceDay.findMany({ where: { date: { gte: date(start), lte: date(end) } },
      select: { id: true, employeeId: true, date: true, status: true, leaveFraction: true, isCorrected: true, computedAt: true, inputsHash: true } }),
    tx.attendanceRegularization.findMany({ where: { date: { gte: date(start), lte: date(end) }, status: { in: ["pending", "sent_back"] } },
      select: { id: true, employeeId: true, date: true } }),
    tx.leaveRequest.findMany({ where: { status: "pending", fromDate: { lte: date(end) }, toDate: { gte: date(start) } },
      select: { id: true, employeeId: true, fromDate: true, toDate: true } }),
    tx.punchLog.findMany({ where: { punchedAt: { gte: date(start), lt: new Date(date(end).getTime() + 2 * 86400000) },
      reviewFlags: { hasSome: ["out_of_fence", "location_unavailable", "location_imprecise", "offline_sync", "clock_drift", "auto_clock_out"] } },
      select: { id: true, employeeId: true, punchedAt: true, clientMeta: true, reviews: { select: { id: true }, take: 1 } } }),
    tx.job.findMany({ where: { type: "attendance.process", status: { in: ["queued", "running", "failed"] } }, select: { payload: true } }),
    tx.tenant.findUnique({ where: { id: id() }, select: { timezone: true } }),
  ]);
  const byEmployee = new Map(employees.map((employee) => [employee.id, employee]));
  const processed = new Map(days.map((day) => [`${day.employeeId}:${day.date.toISOString().slice(0, 10)}`, day]));
  const scopeFor = await historicalScopeResolver(tx);
  const scopeAt = async (employeeId: string, onDate: string) => {
    const scope = scopeFor(employeeId, onDate);
    if (!scope) throw new AppError(404, "NOT_FOUND", "Employee not found");
    return scope;
  };
  const items: { type: string; employeeId: string; employee: string; date: string; owner: string; recordId: string | null }[] = [];
  const add = (type: string, employeeId: string, onDate: string, owner: string, recordId: string | null) => {
    const employee = byEmployee.get(employeeId);
    items.push({ type, employeeId, employee: employee ? `${employee.name} (${employee.code})` : employeeId, date: onDate, owner, recordId });
  };
  for (const employee of employees) for (let value = date(start).getTime(); value <= date(end).getTime(); value += 86400000) {
    const day = new Date(value).toISOString().slice(0, 10);
    if (day < employee.joinedAt.toISOString().slice(0, 10)) continue;
    const placement = await scopeAt(employee.id, day);
    if (placement.entityId !== legalEntityId || placement.status === "exited") continue;
    const row = processed.get(`${employee.id}:${day}`);
    if (!row?.computedAt || !row.inputsHash) add("unprocessed", employee.id, day, "HR processing", row?.id ?? null);
    if (row?.isCorrected) add("pinned", employee.id, day, "HR", row.id);
    if (row?.status === "absent" && row.leaveFraction === 0) add("absence_without_leave", employee.id, day, placement.managerId ? "Employee and manager" : "HR", row.id);
  }
  for (const row of regularizations) {
    const onDate = row.date.toISOString().slice(0, 10);
    if ((await scopeAt(row.employeeId, onDate)).entityId === legalEntityId) add("pending_regularization", row.employeeId, onDate, "Reporting manager", row.id);
  }
  for (const row of leaves) {
    const from = Math.max(row.fromDate.getTime(), date(start).getTime());
    const to = Math.min(row.toDate.getTime(), date(end).getTime());
    for (let value = from; value <= to; value += 86400000) {
      const onDate = new Date(value).toISOString().slice(0, 10);
      if ((await scopeAt(row.employeeId, onDate)).entityId === legalEntityId) {
        add("pending_leave", row.employeeId, onDate, "Reporting manager", row.id);
        break;
      }
    }
  }
  for (const punch of flagged) {
    if (!punch.employeeId || punch.reviews.length) continue;
    const onDate = await attendanceDateForPunch(punch.employeeId, punch.punchedAt, tenant?.timezone ?? "UTC", tx, punch.clientMeta);
    if (onDate < start || onDate > end) continue;
    if ((await scopeAt(punch.employeeId, onDate)).entityId === legalEntityId) add("unreviewed_punch", punch.employeeId, onDate, "Manager or HR", punch.id);
  }
  let outstandingRecomputation = false;
  for (const job of jobs) {
    const payload = job.payload as { from?: string; to?: string; employeeIds?: string[] };
    if ((payload.from && payload.from > end) || (payload.to && payload.to < start)) continue;
    if (!payload.employeeIds) { outstandingRecomputation = true; break; }
    for (const employeeId of payload.employeeIds) {
      if (!byEmployee.has(employeeId)) continue;
      const onDate = payload.from && payload.from > start ? payload.from : start;
      if ((await scopeAt(employeeId, onDate)).entityId === legalEntityId) { outstandingRecomputation = true; break; }
    }
    if (outstandingRecomputation) break;
  }
  return { unprocessed: items.filter((item) => item.type === "unprocessed").length,
    pendingRegularizations: items.filter((item) => item.type === "pending_regularization").length,
    pendingLeave: items.filter((item) => item.type === "pending_leave").length,
    unreviewedPunches: items.filter((item) => item.type === "unreviewed_punch").length,
    absences: items.filter((item) => item.type === "absence_without_leave").length,
    pinned: items.filter((item) => item.type === "pinned").length, outstandingRecomputation,
    leaveIntegration: "pending records shown; operational leave workflow awaits Spec 60" as const, items };
}

export async function attendanceLockChecklist(access: Access, legalEntityId: string, onDate: string) {
  assertEntityLockScope(access, legalEntityId);
  const entity = await tenantPrisma.legalEntity.findUnique({ where: { id: legalEntityId }, select: { id: true, name: true } });
  if (!entity) throw notFound();
  const period = await attendancePeriodFor(onDate, legalEntityId);
  const counts = await tenantTransaction((tx) => checklist(tx, legalEntityId, period.start, period.end));
  const active = await tenantPrisma.periodLock.findFirst({ where: { legalEntityId, kind: "attendance", periodStart: date(period.start), periodEnd: date(period.end), reopenedAt: null } });
  const history = await tenantPrisma.periodLock.findMany({ where: { legalEntityId, kind: "attendance", periodStart: date(period.start), periodEnd: date(period.end) },
    orderBy: { lockedAt: "desc" }, select: { id: true, lockedAt: true, lockedBy: true, reopenedAt: true, reopenReason: true } });
  return { entity, period, counts, activeLockId: active?.id ?? null, history };
}

export async function lockAttendancePeriod(access: Access, actorUserId: string, input: z.infer<typeof lockRequestSchema>) {
  assertEntityLockScope(access, input.legalEntityId);
  return tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${input.legalEntityId} AND "tenantId" = ${id()} FOR UPDATE`;
    const entity = await tx.legalEntity.findUnique({ where: { id: input.legalEntityId } });
    if (!entity) throw notFound();
    const period = await attendancePeriodFor(input.onDate, input.legalEntityId, tx);
    const existing = await tx.periodLock.findFirst({ where: { kind: "attendance", legalEntityId: input.legalEntityId,
      periodStart: date(period.start), periodEnd: date(period.end), reopenedAt: null } });
    if (existing) throw new AppError(409, "CONFLICT", "This attendance period is already locked");
    const counts = await checklist(tx, input.legalEntityId, period.start, period.end);
    if (counts.unprocessed || counts.outstandingRecomputation) throw new AppError(409, "CONFLICT", `${counts.unprocessed} employee-days still need processing, or a recomputation job is outstanding`);
    if (counts.unreviewedPunches && !input.acknowledgeUnreviewed) throw new AppError(409, "CONFLICT", "Acknowledge unresolved punch reviews");
    if (counts.pendingRegularizations && !input.acknowledgePendingRequests) throw new AppError(409, "CONFLICT", "Acknowledge pending regularization requests");
    if (counts.pendingLeave && !input.acknowledgePendingLeave) throw new AppError(409, "CONFLICT", "Acknowledge pending leave requests");
    if (counts.absences && !input.acknowledgeAbsences) throw new AppError(409, "CONFLICT", "Acknowledge unexplained absences");
    if (counts.pinned && !input.acknowledgePinned) throw new AppError(409, "CONFLICT", "Acknowledge HR-corrected days");
    const lock = await tx.periodLock.create({ data: { id: randomUUID(), tenantId: id(), legalEntityId: input.legalEntityId,
      kind: "attendance", periodStart: date(period.start), periodEnd: date(period.end), lockedBy: actorUserId } });
    const finalized = await tx.attendanceDay.findMany({ where: { date: { gte: date(period.start), lte: date(period.end) }, computedAt: { not: null } },
      select: { id: true, employeeId: true, date: true, status: true, firstInAt: true, lastOutAt: true, netMinutes: true,
        flags: true, policyVersionId: true, shiftVersionId: true,
        payableFraction: true, lopFraction: true, inputsHash: true } });
    const scopeFor = await historicalScopeResolver(tx);
    const baseline = [];
    for (const day of finalized) {
      if (scopeFor(day.employeeId, day.date.toISOString().slice(0, 10))?.entityId !== input.legalEntityId) continue;
      baseline.push({ id: randomUUID(), tenantId: id(), periodLockId: lock.id, attendanceDayId: day.id,
        employeeId: day.employeeId, date: day.date, status: day.status, firstInAt: day.firstInAt, lastOutAt: day.lastOutAt,
        netMinutes: day.netMinutes, flags: day.flags, policyVersionId: day.policyVersionId, shiftVersionId: day.shiftVersionId,
        payableFraction: day.payableFraction, lopFraction: day.lopFraction, inputsHash: day.inputsHash });
    }
    for (let index = 0; index < baseline.length; index += BASELINE_CHUNK) {
      await tx.attendanceLockDay.createMany({ data: baseline.slice(index, index + BASELINE_CHUNK) });
    }
    await writeAudit(tx, { tenantId: id(), actorUserId, action: "attendance.period.lock", recordType: "PeriodLock", recordId: lock.id,
      reason: input.reason, diff: { period: { from: null, to: `${period.start} to ${period.end}` }, finalizedDays: { from: null, to: baseline.length } } });
    return { id: lock.id, period, counts, finalizedDays: baseline.length };
  }, LOCK_TRANSACTION);
}

export async function reopenAttendancePeriod(access: Access, actorUserId: string, lockId: string, reason: string) {
  if (!reason.trim()) throw new AppError(400, "VALIDATION_ERROR", "Enter a reopen reason");
  return tenantTransaction(async (tx) => {
    const lock = await tx.periodLock.findUnique({ where: { id: lockId } });
    if (!lock || !lock.legalEntityId || lock.kind !== "attendance") throw notFound();
    assertEntityLockScope(access, lock.legalEntityId);
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${lock.legalEntityId} AND "tenantId" = ${id()} FOR UPDATE`;
    const current = await tx.periodLock.findUniqueOrThrow({ where: { id: lockId } });
    if (current.reopenedAt) throw new AppError(409, "CONFLICT", "This period was already reopened");
    const adjustments = await tx.postLockAdjustment.updateMany({ where: { periodLockId: lockId, status: "queued" }, data: { status: "voided_on_reopen" } });
    const changed = await tx.periodLock.update({ where: { id: lockId }, data: { reopenedAt: new Date(), reopenReason: reason.trim() } });
    await writeAudit(tx, { tenantId: id(), actorUserId, action: "attendance.period.reopen", recordType: "PeriodLock", recordId: lockId,
      reason, diff: { reopenedAt: { from: null, to: changed.reopenedAt?.toISOString() ?? null }, voidedAdjustments: { from: 0, to: adjustments.count } } });
    return { id: lockId, reopened: true, voidedAdjustments: adjustments.count };
  });
}

export async function overrideLockedDay(access: Access, actorUserId: string, dayId: string, input: z.infer<typeof overrideSchema>) {
  return tenantTransaction(async (tx) => {
    const day = await tx.attendanceDay.findUnique({ where: { id: dayId } });
    if (!day || !await canReachHistoricalAttendance(access, "attendance:lock", day.employeeId, day.date.toISOString().slice(0, 10), tx)) throw new AppError(404, "NOT_FOUND", "Attendance day not found");
    await assertMayChangeEmployeeAccount(tx, { tenantId: id(), actorUserId }, day.employeeId, "override attendance for");
    const placement = await policyScopeFor(day.employeeId, day.date.toISOString().slice(0, 10), tx);
    assertEntityLockScope(access, placement.entityId);
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${placement.entityId} AND "tenantId" = ${id()} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${day.employeeId} AND "tenantId" = ${id()} FOR UPDATE`;
    const current = await tx.attendanceDay.findUniqueOrThrow({ where: { id: dayId } });
    const lock = await tx.periodLock.findFirst({ where: { kind: "attendance", reopenedAt: null,
      OR: [{ legalEntityId: placement.entityId }, { legalEntityId: null }],
      periodStart: { lte: day.date }, periodEnd: { gte: day.date } } });
    if (!lock) throw new AppError(409, "CONFLICT", "This day is not in a locked attendance period");
    const baseline = await tx.attendanceLockDay.findFirst({ where: { periodLockId: lock.id, attendanceDayId: dayId } });
    if (!baseline) throw new AppError(409, "CONFLICT", "This day has no frozen attendance baseline in the lock");
    const schedule = await scheduleFor(day.employeeId, day.date.toISOString().slice(0, 10), tx);
    const localInstant = (value: string) => zonedInstant(value.slice(0, 10), value.slice(11), schedule.zone);
    const firstInAt = input.firstInLocal !== undefined ? input.firstInLocal ? localInstant(input.firstInLocal) : null :
      input.firstInAt === undefined ? current.firstInAt : input.firstInAt ? new Date(input.firstInAt) : null;
    const lastOutAt = input.lastOutLocal !== undefined ? input.lastOutLocal ? localInstant(input.lastOutLocal) : null :
      input.lastOutAt === undefined ? current.lastOutAt : input.lastOutAt ? new Date(input.lastOutAt) : null;
    if (firstInAt && lastOutAt && firstInAt >= lastOutAt) throw new AppError(400, "VALIDATION_ERROR", "Clock out must follow clock in");
    if (current.payableFraction === input.payableFraction && current.status === input.status &&
      current.firstInAt?.getTime() === firstInAt?.getTime() && current.lastOutAt?.getTime() === lastOutAt?.getTime())
      throw new AppError(409, "CONFLICT", "The requested override makes no change");
    const workedMinutes = firstInAt && lastOutAt ? Math.floor((lastOutAt.getTime() - firstInAt.getTime()) / 60000) : current.workedMinutes;
    const netMinutes = workedMinutes === null ? null : Math.max(0, workedMinutes - (schedule.breakPaid ? 0 : current.breakMinutes ?? 0));
    const revised = await tx.attendanceDay.update({ where: { id: dayId }, data: { status: input.status, firstInAt, lastOutAt,
      workedMinutes, netMinutes,
      payableFraction: input.payableFraction, lopFraction: 1 - input.payableFraction, isCorrected: true,
      correctedByUserId: actorUserId, correctedAt: new Date(), correctionReason: input.reason,
      flags: [...new Set([...current.flags, "hr_corrected"])], explanation: { primary: "Locked attendance overridden by HR.", detail: [input.reason] } } });
    await tx.attendanceDayRevision.create({ data: { id: randomUUID(), tenantId: id(), dayId, reason: "override", actorUserId,
      before: { status: current.status, payableFraction: current.payableFraction, lopFraction: current.lopFraction,
        firstInAt: current.firstInAt?.toISOString(), lastOutAt: current.lastOutAt?.toISOString() },
      after: { status: input.status, payableFraction: input.payableFraction, lopFraction: 1 - input.payableFraction,
        firstInAt: firstInAt?.toISOString(), lastOutAt: lastOutAt?.toISOString() } } });
    await resolveAttendanceErrors(tx, dayId, actorUserId, input.reason);
    const adjustment = await tx.postLockAdjustment.upsert({ where: { tenantId_periodLockId_attendanceDayId: {
      tenantId: id(), periodLockId: lock.id, attendanceDayId: dayId } },
      create: { id: randomUUID(), tenantId: id(), periodLockId: lock.id, attendanceDayId: dayId,
        beforePayableFraction: baseline.payableFraction, afterPayableFraction: input.payableFraction,
        beforeLopFraction: baseline.lopFraction, afterLopFraction: 1 - input.payableFraction,
        beforeStatus: baseline.status, afterStatus: input.status, payableDelta: input.payableFraction - baseline.payableFraction,
        lopDelta: (1 - input.payableFraction) - baseline.lopFraction, reason: input.reason, createdBy: actorUserId },
      update: { afterPayableFraction: input.payableFraction, afterLopFraction: 1 - input.payableFraction,
        afterStatus: input.status, payableDelta: input.payableFraction - baseline.payableFraction,
        lopDelta: (1 - input.payableFraction) - baseline.lopFraction, reason: input.reason, createdBy: actorUserId } });
    await writeAudit(tx, { tenantId: id(), actorUserId, action: "attendance.period.override", recordType: "AttendanceDay", recordId: dayId,
      reason: input.reason, diff: { status: { from: current.status, to: revised.status }, payableFraction: { from: current.payableFraction, to: input.payableFraction },
        adjustmentId: { from: null, to: adjustment.id } } });
    return { dayId, adjustmentId: adjustment.id };
  });
}
