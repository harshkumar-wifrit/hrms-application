import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Access } from "../../lib/access/rbac.js";
import { can, resolvedGrant } from "../../lib/access/rbac.js";
import { assertNotOwnRecord } from "../../lib/access/scope.js";
import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";
import { writeAudit } from "../../lib/audit.js";
import { dateOfIso, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { enqueue } from "../../jobs/enqueue.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { assertAttendanceOpen } from "./process-days.js";
import { ATTENDANCE_PROCESS_JOB } from "./processing-job.js";
import { scheduleFor } from "../shifts/schedule-loader.js";
import { zonedInstant } from "../shifts/zoned-time.js";
import { canReachHistoricalAttendance, historicalScopeResolver } from "./historical-access.js";
import { resolveAttendanceErrors } from "./error-report-service.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { belongsToDay, windowForDay } from "./attendance-window.js";

const tenantId = () => getTenantContext()?.tenantId ?? "";
export const attendanceRangeSchema = z.object({ from: z.iso.date(), to: z.iso.date(), employeeId: z.string().optional(),
  legalEntityId: z.string().optional(), branchId: z.string().optional(), departmentId: z.string().optional(),
  status: z.enum(["present", "late", "half_day", "absent", "missing_punch", "on_leave", "holiday", "weekly_off", "corrected"]).optional(), flag: z.string().optional(), page: z.coerce.number().int().min(1).default(1) });
export const correctionSchema = z.strictObject({ status: z.enum(["present", "late", "half_day", "absent", "missing_punch", "on_leave", "holiday", "weekly_off", "corrected"]),
  firstInAt: z.iso.datetime({ offset: true }).nullable().optional(), lastOutAt: z.iso.datetime({ offset: true }).nullable().optional(),
  firstInLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  lastOutLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  reason: z.string().trim().min(1).max(2000) });

export async function listAttendance(access: Access, input: z.infer<typeof attendanceRangeSchema>, selfOnly = false) {
  if (input.from > input.to || Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`) > 92 * 86400000) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid range of at most 93 days");
  const ids = selfOnly ? [access.employeeId].filter((value): value is string => Boolean(value)) : null;
  if (input.employeeId && ids && !ids.includes(input.employeeId)) throw new AppError(404, "NOT_FOUND", "Employee not found");
  const where = { date: { gte: dateOfIso(input.from), lte: dateOfIso(input.to) },
    ...(ids || input.employeeId ? { employeeId: input.employeeId ? input.employeeId : { in: ids ?? [] } } : {}),
    ...(input.status ? { status: input.status } : {}), ...(input.flag ? { flags: { has: input.flag } } : {}) };
  // Placement filters are evaluated as of each attendance day. Filtering by Employee's current branch/entity
  // would silently omit transferred employees' historical records. Apply authorization before this projection.
  const rows = await tenantPrisma.attendanceDay.findMany({ where, orderBy: [{ date: "desc" }, { employeeId: "asc" }],
    include: { employee: { select: { id: true, name: true, code: true } } } });
  const scopeFor = await historicalScopeResolver();
  const placed = await Promise.all(rows.map(async (row) => {
    const onDate = row.date.toISOString().slice(0, 10);
    const scope = scopeFor(row.employeeId, onDate);
    // `selfOnly` already limits the rows to the caller's own employee: their own history needs no `attendance:read` scope.
    if (!scope || (!selfOnly && !await canReachHistoricalAttendance(access, "attendance:read", row.employeeId, onDate, tenantPrisma, scopeFor))) return null;
    if (input.legalEntityId && scope.entityId !== input.legalEntityId) return null;
    if (input.branchId && scope.branchId !== input.branchId) return null;
    if (input.departmentId && scope.departmentId !== input.departmentId) return null;
    return { row, scope };
  }));
  const matching = placed.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const pageRows = matching.slice((input.page - 1) * 100, input.page * 100);
  const [entities, branches, departments] = await Promise.all([
    tenantPrisma.legalEntity.findMany({ where: { id: { in: [...new Set(pageRows.map((entry) => entry.scope?.entityId).filter((value): value is string => Boolean(value)))] } }, select: { id: true, name: true } }),
    tenantPrisma.branch.findMany({ where: { id: { in: [...new Set(pageRows.map((entry) => entry.scope?.branchId).filter((value): value is string => Boolean(value)))] } }, select: { id: true, name: true } }),
    tenantPrisma.department.findMany({ where: { id: { in: [...new Set(pageRows.map((entry) => entry.scope?.departmentId).filter((value): value is string => Boolean(value)))] } }, select: { id: true, name: true } }),
  ]);
  const entityNames = new Map(entities.map((entry) => [entry.id, entry.name]));
  const branchNames = new Map(branches.map((entry) => [entry.id, entry.name]));
  const departmentNames = new Map(departments.map((entry) => [entry.id, entry.name]));
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId() }, select: { timezone: true } });
  return { total: matching.length, page: input.page, timezone: tenant?.timezone ?? "UTC", summary: { employeeDays: matching.length,
    present: matching.filter((entry) => entry.row.status === "present").length,
    late: matching.filter((entry) => entry.row.status === "late").length,
    missingPunch: matching.filter((entry) => entry.row.status === "missing_punch").length,
    absent: matching.filter((entry) => entry.row.status === "absent").length },
    items: pageRows.map(({ row, scope }) => ({ id: row.id, employeeId: row.employeeId, employeeName: row.employee.name,
    employeeCode: row.employee.code, department: scope?.departmentId ? departmentNames.get(scope.departmentId) ?? null : null,
    branch: scope?.branchId ? branchNames.get(scope.branchId) ?? null : null,
    legalEntity: scope?.entityId ? entityNames.get(scope.entityId) ?? null : null, date: row.date.toISOString().slice(0, 10), status: row.status,
    firstInAt: row.firstInAt?.toISOString() ?? null, lastOutAt: row.lastOutAt?.toISOString() ?? null,
    netMinutes: row.netMinutes, breakMinutes: row.breakMinutes, lateMinutes: row.lateMinutes, earlyExitMinutes: row.earlyExitMinutes,
    flags: row.flags, leaveFraction: row.leaveFraction, payableFraction: row.payableFraction, lopFraction: row.lopFraction,
    explanation: row.explanation, corrected: row.isCorrected, correctionReason: row.correctionReason,
    policyVersionId: row.policyVersionId, shiftVersionId: row.shiftVersionId })) };
}

/**
 * What the employee's own calendar needs to label a date that has no processed day: today in the company's time zone (shown
 * as provisional, from the live view), later dates (upcoming) and dates before joining. Never a stored attendance value.
 */
export async function selfCalendarContext(employeeId: string) {
  const [tenant, employee] = await Promise.all([
    tenantPrisma.tenant.findUnique({ where: { id: tenantId() }, select: { timezone: true } }),
    tenantPrisma.employee.findUnique({ where: { id: employeeId }, select: { joinedAt: true } }),
  ]);
  const timezone = tenant?.timezone ?? "UTC";
  return { today: todayInTimeZone(timezone), timezone, joinedOn: employee ? employee.joinedAt.toISOString().slice(0, 10) : null };
}

/** Employee choices per response: a bounded page, never the directory. The server caps `limit` at the maximum. */
export const EMPLOYEE_CHOICE_DEFAULT_LIMIT = 50;
export const EMPLOYEE_CHOICE_MAX_LIMIT = 100;

/** Query for both filter-option routes: the date range plus an optional bounded employee search. */
export const employeeChoiceQuerySchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(EMPLOYEE_CHOICE_MAX_LIMIT).optional(),
  employeeId: z.string().min(1).max(64).optional(),
});

export type EmployeeChoiceSearch = { q: string; limit: number; employeeId?: string };

export const choiceSearchOf = (query: z.infer<typeof employeeChoiceQuerySchema>): EmployeeChoiceSearch => ({
  q: query.q ?? "",
  limit: query.limit ?? EMPLOYEE_CHOICE_DEFAULT_LIMIT,
  employeeId: query.employeeId,
});

export async function attendanceFilterOptions(access: Access, from: string, to: string, permission: "attendance:read" | "attendance:approve" = "attendance:read",
  search: EmployeeChoiceSearch = { q: "", limit: EMPLOYEE_CHOICE_DEFAULT_LIMIT }) {
  if (from > to || dateOfIso(to).getTime() - dateOfIso(from).getTime() > 92 * 86400000)
    throw new AppError(400, "VALIDATION_ERROR", "Choose at most 93 days");
  // Choices come from master data (every employee placed as of `to`), not only from days already processed: a company whose
  // attendance has not been processed yet still gets its organization in the filters. Reach is checked per placement date.
  const [candidateDays, masterEmployees, scopeFor] = await Promise.all([
    tenantPrisma.attendanceDay.findMany({ where: { date: { gte: dateOfIso(from), lte: dateOfIso(to) } }, select: { employeeId: true, date: true } }),
    tenantPrisma.employee.findMany({ select: { id: true } }),
    historicalScopeResolver(),
  ]);
  const candidates = [...candidateDays.map((day) => ({ employeeId: day.employeeId, onDate: day.date.toISOString().slice(0, 10) })),
    ...masterEmployees.map((employee) => ({ employeeId: employee.id, onDate: to }))];
  const visible = new Set<string>();
  const grant = resolvedGrant(access, permission);
  const entityIds = new Set<string>(grant.entityIds), branchIds = new Set<string>(grant.branchIds), departmentIds = new Set<string>(grant.departmentIds);
  for (const { employeeId, onDate } of candidates) {
    if (!await canReachHistoricalAttendance(access, permission, employeeId, onDate, tenantPrisma, scopeFor)) continue;
    visible.add(employeeId);
    const scope = scopeFor(employeeId, onDate);
    if (scope) { entityIds.add(scope.entityId); if (scope.branchId) branchIds.add(scope.branchId);
      if (scope.departmentId) departmentIds.add(scope.departmentId); }
  }
  // Employee choices: only the reach-checked set above, filtered by the search in the database and bounded by `limit`
  // (one extra row tells the caller whether more matches exist). `employeeId` keeps a chosen employee visible on reload.
  const term = search.q.trim();
  const clauses = [
    ...(term ? [{ name: { contains: term, mode: "insensitive" as const } }, { code: { contains: term, mode: "insensitive" as const } }] : []),
    ...(search.employeeId ? [{ id: search.employeeId }] : []),
  ];
  const limit = Math.min(Math.max(search.limit, 1), EMPLOYEE_CHOICE_MAX_LIMIT);
  // Company-wide readers choose from the whole active organization.
  const everyUnit = grant.scope === "all";
  const [matched, legalEntities, branches, departments] = await Promise.all([
    tenantPrisma.employee.findMany({ where: { id: { in: [...visible] }, ...(clauses.length ? { OR: clauses } : {}) },
      select: { id: true, name: true, code: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: limit + 1 }),
    tenantPrisma.legalEntity.findMany({ where: everyUnit ? { status: "active" } : { id: { in: [...entityIds] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.branch.findMany({ where: everyUnit ? { status: "active" } : { id: { in: [...branchIds] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.department.findMany({ where: everyUnit ? {} : { id: { in: [...departmentIds] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return { employees: matched.slice(0, limit), employeesTruncated: matched.length > limit, legalEntities, branches, departments };
}

/** Administrative payroll view: return only days covered by an active finalized period. */
export async function listLockedAttendance(input: z.infer<typeof attendanceRangeSchema>) {
  if (input.from > input.to || Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`) > 92 * 86400000) throw new AppError(400, "VALIDATION_ERROR", "Choose at most 93 days");
  const locks = await tenantPrisma.periodLock.findMany({ where: { kind: "attendance", reopenedAt: null,
    periodStart: { lte: dateOfIso(input.to) }, periodEnd: { gte: dateOfIso(input.from) } }, select: { id: true, legalEntityId: true, periodStart: true, periodEnd: true } });
  if (!locks.length) return { items: [], total: 0, page: input.page };
  const where = { periodLockId: { in: locks.map((lock) => lock.id) }, date: { gte: dateOfIso(input.from), lte: dateOfIso(input.to) },
    ...(input.employeeId ? { employeeId: input.employeeId } : {}), ...(input.status ? { status: input.status } : {}),
    ...(input.flag ? { flags: { has: input.flag } } : {}) };
  const [total, rows] = await Promise.all([
    tenantPrisma.attendanceLockDay.count({ where }),
    tenantPrisma.attendanceLockDay.findMany({ where, orderBy: [{ date: "desc" }, { employeeId: "asc" }],
      skip: (input.page - 1) * 100, take: 100 }),
  ]);
  const employees = await tenantPrisma.employee.findMany({ where: { id: { in: rows.map((row) => row.employeeId) } }, select: { id: true, name: true, code: true } });
  const names = new Map(employees.map((employee) => [employee.id, employee]));
  return { total, page: input.page, items: rows.map((row) => ({
    id: row.attendanceDayId, lockId: row.periodLockId, employeeId: row.employeeId,
    employeeName: names.get(row.employeeId)?.name ?? "Employee", employeeCode: names.get(row.employeeId)?.code ?? "",
    date: row.date.toISOString().slice(0, 10), status: row.status, netMinutes: row.netMinutes, flags: row.flags,
    payableFraction: row.payableFraction, lopFraction: row.lopFraction,
    policyVersionId: row.policyVersionId, shiftVersionId: row.shiftVersionId, baseline: true,
  })) };
}

export async function listLockedAdjustments(input: z.infer<typeof attendanceRangeSchema>) {
  if (input.from > input.to || Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`) > 92 * 86400000)
    throw new AppError(400, "VALIDATION_ERROR", "Choose at most 93 days");
  const locks = await tenantPrisma.periodLock.findMany({ where: { kind: "attendance", reopenedAt: null }, select: { id: true } });
  const baselines = await tenantPrisma.attendanceLockDay.findMany({ where: { periodLockId: { in: locks.map((lock) => lock.id) },
    date: { gte: dateOfIso(input.from), lte: dateOfIso(input.to) }, ...(input.employeeId ? { employeeId: input.employeeId } : {}) },
    select: { periodLockId: true, attendanceDayId: true, employeeId: true, date: true } });
  const adjustments = await tenantPrisma.postLockAdjustment.findMany({ where: { attendanceDayId: { in: baselines.map((row) => row.attendanceDayId) },
    periodLockId: { in: locks.map((lock) => lock.id) }, status: "queued" }, orderBy: { createdAt: "desc" } });
  const baselineByKey = new Map(baselines.map((row) => [`${row.periodLockId}:${row.attendanceDayId}`, row]));
  const items = adjustments.filter((row) => baselineByKey.has(`${row.periodLockId}:${row.attendanceDayId}`)).map((row) => {
    const baseline = baselineByKey.get(`${row.periodLockId}:${row.attendanceDayId}`)!;
    return { id: row.id, periodLockId: row.periodLockId, employeeId: baseline.employeeId,
      date: baseline.date.toISOString().slice(0, 10), status: row.status, sourceType: row.sourceType, sourceId: row.sourceId,
      beforeStatus: row.beforeStatus, afterStatus: row.afterStatus, beforePayableFraction: row.beforePayableFraction,
      afterPayableFraction: row.afterPayableFraction, payableDelta: row.payableDelta, lopDelta: row.lopDelta,
      reason: row.reason, createdAt: row.createdAt.toISOString() };
  });
  return { total: items.length, page: input.page, items: items.slice((input.page - 1) * 100, input.page * 100) };
}

export async function attendanceDetail(access: Access, dayId: string) {
  const day = await tenantPrisma.attendanceDay.findUnique({ where: { id: dayId } });
  // One's own day is self-service (the route also admits `attendance:check-in`); anyone else's needs `attendance:read` reach.
  if (!day || (day.employeeId !== access.employeeId && !await canReachHistoricalAttendance(access, "attendance:read", day.employeeId, day.date.toISOString().slice(0, 10))))
    throw new AppError(404, "NOT_FOUND", "Attendance day not found");
  const schedule = await scheduleFor(day.employeeId, day.date.toISOString().slice(0, 10));
  const placement = await policyScopeFor(day.employeeId, day.date.toISOString().slice(0, 10));
  const activeLock = await tenantPrisma.periodLock.findFirst({ where: { kind: "attendance", reopenedAt: null,
    OR: [{ legalEntityId: placement.entityId }, { legalEntityId: null }],
    periodStart: { lte: day.date }, periodEnd: { gte: day.date } }, select: { id: true } });
  // The punches of this workday as the processing attributed them: the workday each punch recorded, else the day's window.
  const date = day.date.toISOString().slice(0, 10);
  let rules: Awaited<ReturnType<typeof attendanceRulesFor>>["config"] | null = null;
  try { rules = (await attendanceRulesFor(day.employeeId, date)).config; } catch (error) { if (!(error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED")) throw error; }
  const { window } = windowForDay(schedule, rules);
  const punches = (await tenantPrisma.punchLog.findMany({ where: { employeeId: day.employeeId, punchedAt: { gte: new Date(day.date.getTime() - 2 * 86400000), lt: new Date(day.date.getTime() + 3 * 86400000) } },
    orderBy: { punchedAt: "asc" }, include: { location: true, reviews: { orderBy: { reviewedAt: "desc" } } } })).filter((row) => belongsToDay(row, window));
  const maySeeLocation = access.employeeId === day.employeeId || (!access.owner && can(access, "attendance:read-location") !== "none" &&
    await canReachHistoricalAttendance(access, "attendance:read-location", day.employeeId, day.date.toISOString().slice(0, 10)));
  return { dayId: day.id, zone: schedule.zone, locked: Boolean(activeLock), punches: punches.map((row) => ({ id: row.id, at: row.punchedAt.toISOString(), direction: row.direction,
    source: row.source, flags: row.reviewFlags, distanceBand: row.distanceBand, reviewed: row.reviews.length > 0,
    // A system clock-out: the deadline it closed the session at, and when the closure actually ran. Not working time.
    ...(row.source === "system" ? { automatic: true, closure: { scheduledAt: row.punchedAt.toISOString(), executedAt: row.receivedAt.toISOString() } } : {}),
    ...(maySeeLocation && row.location ? { location: { latitude: row.location.latitude, longitude: row.location.longitude,
      accuracyMeters: row.location.accuracyMeters } } : {}) })) };
}

export async function correctAttendance(access: Access, actorUserId: string, dayId: string, input: z.infer<typeof correctionSchema>) {
  return tenantTransaction(async (tx) => {
    let day = await tx.attendanceDay.findUnique({ where: { id: dayId } });
    if (!day || !await canReachHistoricalAttendance(access, "attendance:correct", day.employeeId, day.date.toISOString().slice(0, 10), tx)) throw new AppError(404, "NOT_FOUND", "Attendance day not found");
    assertNotOwnRecord(access, day.employeeId);
    await assertMayChangeEmployeeAccount(tx, { tenantId: tenantId(), actorUserId }, day.employeeId, "correct attendance for");
    const date = day.date.toISOString().slice(0, 10);
    const scope = await policyScopeFor(day.employeeId, date, tx);
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${scope.entityId} AND "tenantId" = ${tenantId()} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${day.employeeId} AND "tenantId" = ${tenantId()} FOR UPDATE`;
    // Re-read under the employee lock: a concurrent correction or unpin may have changed the day since the first read.
    day = await tx.attendanceDay.findUniqueOrThrow({ where: { id: dayId } });
    await assertAttendanceOpen(tx, scope.entityId, date);
    const schedule = await scheduleFor(day.employeeId, date, tx);
    const localInstant = (value: string) => zonedInstant(value.slice(0, 10), value.slice(11), schedule.zone);
    const firstInAt = input.firstInLocal !== undefined ? input.firstInLocal ? localInstant(input.firstInLocal) : null :
      input.firstInAt === undefined ? day.firstInAt : input.firstInAt ? new Date(input.firstInAt) : null;
    const lastOutAt = input.lastOutLocal !== undefined ? input.lastOutLocal ? localInstant(input.lastOutLocal) : null :
      input.lastOutAt === undefined ? day.lastOutAt : input.lastOutAt ? new Date(input.lastOutAt) : null;
    if (firstInAt && lastOutAt && firstInAt > lastOutAt) throw new AppError(400, "VALIDATION_ERROR", "Clock out must follow clock in");
    const workedMinutes = firstInAt && lastOutAt ? Math.max(0, Math.floor((lastOutAt.getTime() - firstInAt.getTime()) / 60000)) : day.workedMinutes ?? 0;
    const netMinutes = Math.max(0, workedMinutes - (schedule.breakPaid ? 0 : day.breakMinutes ?? 0));
    const payableFraction = ["present", "late", "holiday", "weekly_off", "on_leave", "corrected"].includes(input.status) ? 1 : input.status === "half_day" ? 0.5 : 0;
    const changed = await tx.attendanceDay.update({ where: { id: dayId }, data: {
      status: input.status, firstInAt, lastOutAt, workedMinutes, netMinutes, payableFraction, lopFraction: 1 - payableFraction,
      isCorrected: true, correctedByUserId: actorUserId, correctedAt: new Date(), correctionReason: input.reason,
      flags: [...new Set([...day.flags, "hr_corrected"])], explanation: { primary: "Attendance corrected by HR.", detail: [input.reason] },
    } });
    await tx.attendanceDayRevision.create({ data: { id: randomUUID(), tenantId: tenantId(), dayId, reason: "correction", actorUserId,
      before: { status: day.status, payableFraction: day.payableFraction, netMinutes: day.netMinutes },
      after: { status: changed.status, payableFraction, netMinutes, reason: input.reason } } });
    await resolveAttendanceErrors(tx, dayId, actorUserId, input.reason);
    await writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.correct", recordType: "AttendanceDay", recordId: dayId,
      reason: input.reason, diff: { status: { from: day.status, to: changed.status }, payableFraction: { from: day.payableFraction, to: payableFraction } } });
    return { id: dayId, corrected: true };
  });
}

export async function unpinAttendance(access: Access, actorUserId: string, dayId: string, reason: string) {
  if (!reason.trim()) throw new AppError(400, "VALIDATION_ERROR", "Enter a reason");
  return tenantTransaction(async (tx) => {
    let day = await tx.attendanceDay.findUnique({ where: { id: dayId } });
    if (!day || !await canReachHistoricalAttendance(access, "attendance:correct", day.employeeId, day.date.toISOString().slice(0, 10), tx)) throw new AppError(404, "NOT_FOUND", "Attendance day not found");
    assertNotOwnRecord(access, day.employeeId);
    await assertMayChangeEmployeeAccount(tx, { tenantId: tenantId(), actorUserId }, day.employeeId, "unpin attendance for");
    const date = day.date.toISOString().slice(0, 10);
    const scope = await policyScopeFor(day.employeeId, date, tx);
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${scope.entityId} AND "tenantId" = ${tenantId()} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${day.employeeId} AND "tenantId" = ${tenantId()} FOR UPDATE`;
    // Re-read under the employee lock, so two concurrent unpins cannot both pass the pinned check.
    day = await tx.attendanceDay.findUniqueOrThrow({ where: { id: dayId } });
    await assertAttendanceOpen(tx, scope.entityId, date);
    if (!day.isCorrected) throw new AppError(409, "CONFLICT", "This day is not pinned");
    await tx.attendanceDay.update({ where: { id: dayId }, data: { isCorrected: false, correctedByUserId: null, correctedAt: null,
      correctionReason: null, inputsHash: null } });
    await tx.attendanceDayRevision.create({ data: { id: randomUUID(), tenantId: tenantId(), dayId, reason: "unpin", actorUserId,
      before: { pinned: true, status: day.status }, after: { pinned: false } } });
    await writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.unpin", recordType: "AttendanceDay", recordId: dayId,
      reason, diff: { isCorrected: { from: true, to: false } } });
    await enqueue(tx, { tenantId: tenantId(), type: ATTENDANCE_PROCESS_JOB,
      payload: { from: date, to: date, employeeIds: [day.employeeId], actorUserId }, idempotencyKey: `attendance-unpin:${dayId}:${Date.now()}` });
    return { id: dayId, pinned: false };
  });
}
