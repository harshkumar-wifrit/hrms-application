// Employment history and reporting lines (spec 35, EMP-002, EMP-007; PRD §6.5, §7 rule 3, §11).
//
// A change to an employee's job is an EVENT with an effective date — never an edit of the columns. One transaction
// writes the event, the primary reporting lines it implies, the projection on `Employee` (when the date has come) and
// the audit row. An event dated after today waits for the daily `employment.apply-due-events` job, which applies it on
// its date. Events are never edited or deleted (the database refuses it); a correction is a new event with a reason.
import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";
import { clearProbationOnConfirmation } from "../onboarding/probation.js";
import {
  EMPLOYMENT_EVENT_LABELS,
  EmployeeStatus,
  JOB_FIELDS,
  OrgUnitStatus,
  type DottedLineEndInput,
  type DottedLineInput,
  type EmployeeListItem,
  type EmployeeListQuery,
  type EmployeeListResponse,
  type EmploymentEventInput,
  type EmploymentEventItem,
  type EmploymentEventResponse,
  type EmploymentHistoryResponse,
  type MovedFromLockedPeriod,
  type ReportingLineItem,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { rerouteApprovalsForExit } from "../../lib/approvals/engine.js";
import { writeAudit, SYSTEM_ACTOR, type AuditDiff } from "../../lib/audit.js";
import { addDaysToIso, dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import type { Access } from "../../lib/access/rbac.js";
import { assertNotOwnRecord, canReachEmployee, coversPlacement, resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { findLockContaining, type LockedPeriod } from "../../lib/policy/period-lock.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { describeChanges, loadActorNames, loadNameLookup, parseDiff } from "./employee-audit.js";
import { EMPLOYEE_INCLUDE, isSerializationFailure, toItem } from "./employee-service.js";
import { loadTimeline, loadTimelines, refreshProjection, syncPrimaryLines, tenantToday } from "./employment-history-store.js";
import { PROJECTION_SELECT, projectionOf } from "./employment-join.js";
import { projectionAsOf, type EventChanges, type Projection } from "./employment-timeline.js";
import { lockOrgUnit } from "./org-structure-service.js";
import { revalidatePicksAfterEmploymentChange } from "../holidays/optional-picks.js";

export type HistoryContext = { tenantId: string; actorUserId: string; access: Access };

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Employee not found");
const fieldError = (field: string, message: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

const formatDay = (isoDate: string): string =>
  dateOfIso(isoDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const describeLock = (lock: LockedPeriod): string =>
  `the ${lock.kind} period ${formatDay(lock.periodStart)} – ${formatDay(lock.periodEnd)}`;

// The database's own refusals, as the driver adapter surfaces them (a known request error or a bare driver error).
const dbMessage = (err: unknown): string => {
  if (!(err instanceof Error)) return "";
  const cause = err.cause as { message?: unknown; originalMessage?: unknown } | null | undefined;
  return [err.message, cause?.message, cause?.originalMessage].filter((part) => typeof part === "string").join(" ");
};
const isReportingLoop = (err: unknown): boolean => /ReportingLine_no_loop/.test(dbMessage(err));
const isLineOverlap = (err: unknown): boolean => {
  const cause = err instanceof Error ? (err.cause as { originalCode?: unknown } | null | undefined) : null;
  return cause?.originalCode === "23P01" || /ReportingLine_(primary|dotted)_no_overlap/.test(dbMessage(err));
};

/** Another employee's id outside the caller's write scope is a 404, like another tenant's. */
const writableIds = (access: Access): Promise<string[] | null> => resolveVisibleEmployeeIds(access, "employee:write");

/**
 * Serialises event writes per employee: the second waits for the first to commit, then sees its event. NO KEY UPDATE,
 * not UPDATE: a reporting line naming this employee as the manager takes FOR KEY SHARE on the row (its foreign key),
 * and FOR UPDATE would make that wait — with the loop trigger's tenant lock held, two racing manager changes
 * (A → B and B → A) would deadlock instead of one being refused.
 */
const lockEmployee = async (tx: TenantTransactionClient, employeeId: string): Promise<boolean> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} FOR NO KEY UPDATE`;
  return rows.length > 0;
};

/**
 * What else changes, in the same transaction, once an employee's projection does. An exit that takes effect moves the
 * approvals pending on them to their own manager, else HR (spec 37; PRD §6.2 exceptions).
 */
const afterProjection = async (tx: TenantTransactionClient, tenantId: string, employeeId: string, changes: EventChanges, actorUserId: string) => {
  if (changes.status?.to === EmployeeStatus.Exited) await rerouteApprovalsForExit(tx, { tenantId, employeeId, actorUserId });
};

// ─── Recording an event ─────────────────────────────────────────────────────────────────────────

/**
 * The first open day on or after `date` for these entities: a date inside a locked period moves to the day after it
 * ends, as often as it takes (periods can follow one another).
 */
const firstOpenDay = async (
  tx: TenantTransactionClient,
  tenantId: string,
  entityIds: readonly string[],
  date: string,
): Promise<{ date: string; lock: LockedPeriod | null }> => {
  const first = await findLockContaining(tenantId, entityIds, date, tx);
  let lock = first;
  let day = date;
  for (let hop = 0; lock && hop < 120; hop += 1) {
    day = addDaysToIso(lock.periodEnd, 1);
    lock = await findLockContaining(tenantId, entityIds, day, tx);
  }
  return { date: day, lock: first };
};

/** The changes the input asks for, against what is in force on the date — a "change" to the current value is dropped. */
const proposedChanges = (input: EmploymentEventInput, before: Projection, date: string): EventChanges => {
  const changes: EventChanges = {};
  for (const field of JOB_FIELDS) {
    const to = input.changes[field];
    if (to !== undefined && to !== before[field]) changes[field] = { from: before[field], to };
  }

  if (input.type === "exit") {
    if (before.status === EmployeeStatus.Exited) throw fieldError("type", `This employee has already left by ${formatDay(date)}.`);
    changes.status = { from: before.status, to: EmployeeStatus.Exited };
  }
  if (input.type === "rejoin") {
    if (before.status === EmployeeStatus.Active) throw fieldError("type", `This employee is still active on ${formatDay(date)}.`);
    changes.status = { from: before.status, to: EmployeeStatus.Active };
  }

  const changesAJobField = JOB_FIELDS.some((field) => changes[field]);
  const needsJobField = !["confirmation", "exit", "rejoin"].includes(input.type);
  if (needsJobField && !changesAJobField) {
    const field = JOB_FIELDS.find((name) => input.changes[name] !== undefined) ?? "type";
    throw fieldError(field, `Nothing changes — that is already in force on ${formatDay(date)}.`);
  }
  return changes;
};

/** Ids in the changes come from the client: confirm they are this tenant's (the scoped client turns another's into null). */
const assertReferences = async (
  tx: TenantTransactionClient,
  tenantId: string,
  employeeId: string,
  changes: EventChanges,
  next: Projection,
): Promise<void> => {
  const departmentId = changes.departmentId?.to;
  if (departmentId && !(await tx.department.findUnique({ where: { id: departmentId }, select: { id: true } }))) {
    throw fieldError("departmentId", "Select a department from the list");
  }
  const designationId = changes.designationId?.to;
  if (designationId && !(await tx.designation.findUnique({ where: { id: designationId }, select: { id: true } }))) {
    throw fieldError("designationId", "Select a designation from the list");
  }

  // Newly assigned units must be active; FOR SHARE makes a concurrent deactivation of the same unit wait (lockOrgUnit).
  if (changes.legalEntityId) {
    const status = await lockOrgUnit(tx, "LegalEntity", next.legalEntityId, tenantId, "SHARE");
    if (status === null) throw fieldError("legalEntityId", "Select a legal entity from the list");
    if (status !== OrgUnitStatus.Active) throw fieldError("legalEntityId", "That legal entity is inactive");
  }
  if (next.branchId && (changes.branchId || changes.legalEntityId)) {
    const branch = await tx.branch.findUnique({ where: { id: next.branchId }, select: { legalEntityId: true } });
    if (!branch) throw fieldError("branchId", "Select a branch from the list");
    if (branch.legalEntityId !== next.legalEntityId) {
      throw fieldError("branchId", changes.branchId ? "That branch belongs to a different legal entity" : "Choose a branch in the new legal entity, or none");
    }
    if (changes.branchId) {
      const status = await lockOrgUnit(tx, "Branch", next.branchId, tenantId, "SHARE");
      if (status !== OrgUnitStatus.Active) throw fieldError("branchId", "That branch is inactive");
    }
  }

  const managerId = changes.managerId?.to;
  if (managerId) {
    if (managerId === employeeId) throw fieldError("managerId", "An employee can't be their own manager");
    const manager = await tx.employee.findUnique({ where: { id: managerId }, select: { status: true } });
    if (!manager) throw fieldError("managerId", "Select a reporting manager from the list");
    if (manager.status !== EmployeeStatus.Active) throw fieldError("managerId", "That person has left; choose an active manager");
  }
};

const eventAuditDiff = (
  type: EmploymentEventInput["type"],
  effectiveDate: string,
  changes: EventChanges,
  movedFrom: MovedFromLockedPeriod | null,
): AuditDiff => ({
  eventType: { from: null, to: type },
  effectiveDate: { from: null, to: effectiveDate },
  ...(changes as AuditDiff),
  ...(movedFrom
    ? {
        requestedDate: { from: null, to: movedFrom.requestedDate },
        lockedPeriod: {
          from: null,
          to: `${movedFrom.lockedPeriod.kind} ${movedFrom.lockedPeriod.periodStart} – ${movedFrom.lockedPeriod.periodEnd}`,
        },
      }
    : {}),
});

/**
 * Records a change to an employee's job (`employee:write`). A date up to today applies at once; a later one waits for
 * the daily job. A date inside a locked attendance or payroll period is refused naming the period, unless HR chose to
 * apply it from the first open day (PRD §6.5) — then the event takes that date and the audit row keeps the one asked for.
 */
export const recordEmploymentEvent = async (
  employeeId: string,
  input: EmploymentEventInput,
  ctx: HistoryContext,
): Promise<EmploymentEventResponse> => {
  assertNotOwnRecord(ctx.access, employeeId);
  const writable = await writableIds(ctx.access);
  let recorded: { id: string; movedFrom: MovedFromLockedPeriod | null };
  try {
    recorded = await tenantTransaction((tx) => recordEmploymentEventInTransaction(tx, employeeId, input, ctx, writable));
  } catch (err) {
    if (isReportingLoop(err)) {
      throw fieldError("managerId", "That would create a reporting loop — this person already reports to this employee, directly or indirectly, on some of those dates");
    }
    if (isLineOverlap(err) || isSerializationFailure(err)) {
      throw new AppError(409, "CONFLICT", "The reporting lines were changed at the same time by someone else. Try again.");
    }
    throw err;
  }
  const row = await tenantPrisma.employmentEvent.findUnique({ where: { id: recorded.id } });
  if (!row) throw new Error("A recorded employment event could not be read back.");
  const [item] = await describeEvents([row]);
  return { item: item!, movedFrom: recorded.movedFrom };
};

/** Records an event inside a caller-owned transaction, for atomic employee/history imports. */
export const recordEmploymentEventInTransaction = async (
  tx: TenantTransactionClient,
  employeeId: string,
  input: EmploymentEventInput,
  ctx: HistoryContext,
  writable: string[] | null,
): Promise<{ id: string; movedFrom: MovedFromLockedPeriod | null }> => {
  // The shared chokepoint for every job change, including the bulk history import: the own-record rule applies here too.
  assertNotOwnRecord(ctx.access, employeeId);
  if (writable && !writable.includes(employeeId)) throw notFound();
  if (!(await lockEmployee(tx, employeeId))) throw notFound();
  // PLT-004: a protected administrator's job, reporting line and status change only with authority over them.
  await assertMayChangeEmployeeAccount(tx, ctx, employeeId);
  const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { ...PROJECTION_SELECT, joinedAt: true } });
  if (!employee) throw notFound();
  const record = projectionOf(employee);
  const joinedAt = isoDateOf(employee.joinedAt);
  if (input.effectiveDate < joinedAt) throw fieldError("effectiveDate", `A change cannot take effect before the employee joined (${formatDay(joinedAt)}).`);

  const events = await loadTimeline(tx, employeeId);
  const today = await tenantToday(tx, ctx.tenantId);
  const entityAtRequest = projectionAsOf(events, input.effectiveDate, record).legalEntityId;
  const entities = [entityAtRequest, ...(input.changes.legalEntityId ? [input.changes.legalEntityId] : [])];
  const open = await firstOpenDay(tx, ctx.tenantId, entities, input.effectiveDate);
  if (open.lock && !input.applyFromNextOpenPeriod) {
    throw new AppError(
      409,
      "CONFLICT",
      `${formatDay(input.effectiveDate)} falls in ${describeLock(open.lock)}, which is locked. Choose a later date, or apply the change from the next open period.`,
      "effectiveDate",
      { lockedPeriod: open.lock, nextOpenDate: open.date },
    );
  }
  const effectiveDate = open.date;
  const movedFrom: MovedFromLockedPeriod | null = open.lock
    ? { requestedDate: input.effectiveDate, lockedPeriod: { kind: open.lock.kind, periodStart: open.lock.periodStart, periodEnd: open.lock.periodEnd } }
    : null;
  const before = projectionAsOf(events, effectiveDate, record);
  const changes = proposedChanges(input, before, effectiveDate);
  const next: Projection = { ...before };
  for (const [field, change] of Object.entries(changes)) (next as Record<string, string | null>)[field] = change.to;
  if (!coversPlacement(ctx.access, "employee:write", { id: employeeId, ...next }, writable ?? [])) {
    throw new AppError(403, "FORBIDDEN", "That placement is outside the part of the company you manage");
  }
  await assertReferences(tx, ctx.tenantId, employeeId, changes, next);

  const applies = effectiveDate <= today;
  const created = await tx.employmentEvent.create({
    data: {
      tenantId: ctx.tenantId,
      employeeId,
      type: input.type,
      effectiveDate: dateOfIso(effectiveDate),
      changes: changes as Prisma.InputJsonValue,
      reason: input.reason,
      createdBy: ctx.actorUserId,
      appliedAt: applies ? new Date() : null,
    },
  });
  if (changes.managerId) {
    await syncPrimaryLines(tx, ctx.tenantId, employeeId, [...events, { id: created.id, type: created.type, effectiveDate, createdAt: created.createdAt, changes }]);
  }
  if (applies) {
    const applied = await refreshProjection(tx, employeeId, today);
    await afterProjection(tx, ctx.tenantId, employeeId, applied, ctx.actorUserId);
    // Spec 46: a confirmation that has taken effect ends probation.
    if (input.type === "confirmation") await clearProbationOnConfirmation(tx, { tenantId: ctx.tenantId, employeeId, actorUserId: ctx.actorUserId });
  }
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.actorUserId,
    action: "employee.event",
    recordType: "Employee",
    recordId: employeeId,
    diff: eventAuditDiff(input.type, effectiveDate, changes, movedFrom),
    reason: input.reason,
  });
  // Spec 48: a change of branch, entity, department, designation or status can make the employee's future
  // optional-holiday picks invalid (another calendar, no longer eligible, no longer employed); they are revoked here, in
  // this transaction, with the reason. Consumed picks are never touched.
  if (changes.branchId || changes.legalEntityId || changes.departmentId || changes.designationId || changes.status) {
    await revalidatePicksAfterEmploymentChange(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId }, employeeId);
  }
  return { id: created.id, movedFrom };
};

// ─── Applying future-dated events on their date (the daily job) ─────────────────────────────────

/**
 * Applies every event whose date has come and that is not applied yet, in the current tenant's context: per employee,
 * one transaction marks the events applied, rewrites the projection and writes one audit row. Idempotent — the
 * employee row is locked and the events re-read under the lock, so a second run (or a concurrent one) finds nothing
 * left to do. Returns how many events it applied. `now` decides which day it is on the tenant's clock.
 */
export const applyDueEvents = async (now: Date = new Date()): Promise<number> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("applyDueEvents runs inside a tenant context (the job runner sets it)");

  const today = await tenantToday(tenantPrisma, tenantId, now);
  const due = await tenantPrisma.employmentEvent.findMany({
    where: { appliedAt: null, effectiveDate: { lte: dateOfIso(today) } },
    select: { employeeId: true },
    distinct: ["employeeId"],
  });

  let applied = 0;
  for (const { employeeId } of due) {
    applied += await tenantTransaction(async (tx) => {
      if (!(await lockEmployee(tx, employeeId))) return 0;
      const events = await tx.employmentEvent.findMany({
        where: { employeeId, appliedAt: null, effectiveDate: { lte: dateOfIso(today) } },
        select: { id: true, type: true },
        orderBy: [{ effectiveDate: "asc" }, { createdAt: "asc" }],
      });
      if (events.length === 0) return 0;

      await tx.employmentEvent.updateMany({ where: { id: { in: events.map((event) => event.id) } }, data: { appliedAt: now } });
      const changes = await refreshProjection(tx, employeeId, today);
      await afterProjection(tx, tenantId, employeeId, changes, SYSTEM_ACTOR);
      if (events.some((event) => event.type === "confirmation")) {
        await clearProbationOnConfirmation(tx, { tenantId, employeeId, actorUserId: SYSTEM_ACTOR });
      }
      await writeAudit(tx, {
        tenantId,
        actorUserId: SYSTEM_ACTOR,
        action: "employee.event_applied",
        recordType: "Employee",
        recordId: employeeId,
        diff: {
          events: { from: null, to: events.map((event) => EMPLOYMENT_EVENT_LABELS[event.type]).join(", ") },
          ...(changes as AuditDiff),
        },
      });
      return events.length;
    });
  }
  return applied;
};

// ─── Dotted lines ───────────────────────────────────────────────────────────────────────────────

const toLineItem = (row: Prisma.ReportingLineGetPayload<{ include: { manager: { select: { id: true; name: true } } } }>): ReportingLineItem => ({
  id: row.id,
  kind: row.kind,
  manager: row.manager,
  effectiveFrom: isoDateOf(row.effectiveFrom),
  effectiveTo: row.effectiveTo ? isoDateOf(row.effectiveTo) : null,
});

/**
 * Adds a dotted-line manager (EMP-007). Dotted lines are for display and feedback: they grant the manager no access to
 * the employee's data (decisions-made.md, Spec 35). The same dotted line twice at once is refused by the database.
 */
export const addDottedLine = async (employeeId: string, input: DottedLineInput, ctx: HistoryContext): Promise<ReportingLineItem> => {
  assertNotOwnRecord(ctx.access, employeeId);
  const writable = await writableIds(ctx.access);
  try {
    return await tenantTransaction(async (tx) => {
      if (writable && !writable.includes(employeeId)) throw notFound();
      const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { joinedAt: true } });
      if (!employee) throw notFound();
      await assertMayChangeEmployeeAccount(tx, ctx, employeeId);
      if (input.effectiveFrom < isoDateOf(employee.joinedAt)) {
        throw fieldError("effectiveFrom", `A dotted line cannot start before the employee joined (${formatDay(isoDateOf(employee.joinedAt))}).`);
      }
      if (input.managerEmployeeId === employeeId) throw fieldError("managerEmployeeId", "An employee can't be their own manager");
      const manager = await tx.employee.findUnique({ where: { id: input.managerEmployeeId }, select: { status: true } });
      if (!manager) throw fieldError("managerEmployeeId", "Select a manager from the list");
      if (manager.status !== EmployeeStatus.Active) throw fieldError("managerEmployeeId", "That person has left; choose an active manager");

      const line = await tx.reportingLine.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId,
          managerEmployeeId: input.managerEmployeeId,
          kind: "dotted",
          effectiveFrom: dateOfIso(input.effectiveFrom),
        },
        include: { manager: { select: { id: true, name: true } } },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "employee.dotted_line_add",
        recordType: "Employee",
        recordId: employeeId,
        diff: { dottedManagerId: { from: null, to: input.managerEmployeeId }, effectiveDate: { from: null, to: input.effectiveFrom } },
        reason: input.reason,
      });
      return toLineItem(line);
    });
  } catch (err) {
    if (isLineOverlap(err)) throw fieldError("managerEmployeeId", "This person is already a dotted-line manager on some of those dates");
    throw err;
  }
};

/** Ends a dotted line on `effectiveTo` (inclusive). A line can be ended earlier than planned, never extended. */
export const endDottedLine = async (
  employeeId: string,
  lineId: string,
  input: DottedLineEndInput,
  ctx: HistoryContext,
): Promise<ReportingLineItem> => {
  assertNotOwnRecord(ctx.access, employeeId);
  const writable = await writableIds(ctx.access);
  return tenantTransaction(async (tx) => {
    if (writable && !writable.includes(employeeId)) throw notFound();
    await assertMayChangeEmployeeAccount(tx, ctx, employeeId);
    const line = await tx.reportingLine.findUnique({ where: { id: lineId } });
    // Another employee's line, a primary line or another tenant's id: all the same 404.
    if (!line || line.employeeId !== employeeId || line.kind !== "dotted") {
      throw new AppError(404, "NOT_FOUND", "Dotted line not found");
    }
    const from = isoDateOf(line.effectiveFrom);
    const currentTo = line.effectiveTo ? isoDateOf(line.effectiveTo) : null;
    if (input.effectiveTo < from) throw fieldError("effectiveTo", `The line started on ${formatDay(from)}; it cannot end before that.`);
    if (currentTo !== null && input.effectiveTo >= currentTo) {
      throw fieldError("effectiveTo", `This line already ends on ${formatDay(currentTo)}.`);
    }

    const updated = await tx.reportingLine.update({
      where: { id: lineId },
      data: { effectiveTo: dateOfIso(input.effectiveTo) },
      include: { manager: { select: { id: true, name: true } } },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee.dotted_line_end",
      recordType: "Employee",
      recordId: employeeId,
      diff: { dottedManagerId: { from: null, to: line.managerEmployeeId }, effectiveTo: { from: currentTo, to: input.effectiveTo } },
      reason: input.reason,
    });
    return toLineItem(updated);
  });
};

// ─── Reading ────────────────────────────────────────────────────────────────────────────────────

type EventRow = Prisma.EmploymentEventGetPayload<object>;

const describeEvents = async (rows: readonly EventRow[]): Promise<EmploymentEventItem[]> => {
  const diffs = rows.map((row) => parseDiff(row.changes));
  const [names, actors] = await Promise.all([loadNameLookup(diffs), loadActorNames(rows.map((row) => row.createdBy))]);
  return rows.map((row, index) => ({
    id: row.id,
    type: row.type,
    effectiveDate: isoDateOf(row.effectiveDate),
    changes: describeChanges(diffs[index]!, names),
    reason: row.reason,
    recordedBy: actors.get(row.createdBy) ?? "Unknown user",
    recordedAt: row.createdAt.toISOString(),
    applied: row.appliedAt !== null,
  }));
};

/** 404 — not 403 — for an employee outside the caller's reach. `employee:read` at `self` opens the caller's own history. */
const assertVisible = async (access: Access, employeeId: string): Promise<void> => {
  const visible = await resolveVisibleEmployeeIds(access, "employee:read", { includeSelf: true });
  if (visible && !visible.includes(employeeId)) throw notFound();
  const exists = await tenantPrisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } });
  if (!exists) throw notFound();
};

/** The History timeline: every event newest first, and the dotted lines, current and past. */
export const getEmploymentHistory = async (employeeId: string, access: Access): Promise<EmploymentHistoryResponse> => {
  await assertVisible(access, employeeId);
  const [events, dotted, seesReasons] = await Promise.all([
    tenantPrisma.employmentEvent.findMany({
      where: { employeeId },
      orderBy: [{ effectiveDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    }),
    tenantPrisma.reportingLine.findMany({
      where: { employeeId, kind: "dotted" },
      include: { manager: { select: { id: true, name: true } } },
      orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
    }),
    // A reason is HR's note: only someone who may record a change for this employee reads it (decisions-made, Spec 35
    // #13). Everyone else — the employee on their own record, their managers — sees what changed and when, not why.
    canReachEmployee(tenantPrisma, access, "employee:write", employeeId),
  ]);
  const items = await describeEvents(events);
  return { events: seesReasons ? items : items.map((item) => ({ ...item, reason: null })), dottedLines: dotted.map(toLineItem) };
};

/** One employee as they stood on `date`: department, designation, manager, entity, branch and status in force then. */
export const employeeAsOf = async (employeeId: string, date: string, access: Access): Promise<EmployeeListItem> => {
  await assertVisible(access, employeeId);
  const [item] = await projectAsOf([employeeId], date);
  if (!item) throw notFound();
  return item;
};

/** The records of `ids` as of `date`, with every reference resolved to a name. Employees who had not joined yet are left out. */
const projectAsOf = async (ids: readonly string[], date: string): Promise<EmployeeListItem[]> => {
  const [rows, timelines] = await Promise.all([
    tenantPrisma.employee.findMany({ where: { id: { in: [...ids] }, joinedAt: { lte: dateOfIso(date) } }, include: EMPLOYEE_INCLUDE }),
    loadTimelines(ids),
  ]);
  const projected = rows.map((row) => ({ row, asOf: projectionAsOf(timelines.get(row.id) ?? [], date, projectionOf(row)) }));

  const idsOf = (field: "departmentId" | "designationId" | "legalEntityId" | "branchId" | "managerId"): string[] => [
    ...new Set(projected.map(({ asOf }) => asOf[field]).filter((id): id is string => id !== null)),
  ];
  const named = { select: { id: true, name: true } } as const;
  const [departments, designations, entities, branches, managers] = await Promise.all([
    tenantPrisma.department.findMany({ where: { id: { in: idsOf("departmentId") } }, ...named }),
    tenantPrisma.designation.findMany({ where: { id: { in: idsOf("designationId") } }, ...named }),
    tenantPrisma.legalEntity.findMany({ where: { id: { in: idsOf("legalEntityId") } }, ...named }),
    tenantPrisma.branch.findMany({ where: { id: { in: idsOf("branchId") } }, ...named }),
    tenantPrisma.employee.findMany({ where: { id: { in: idsOf("managerId") } }, ...named }),
  ]);
  const ref = (rows: { id: string; name: string }[]) => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    return (id: string | null) => (id ? (byId.get(id) ?? null) : null);
  };
  const department = ref(departments);
  const designation = ref(designations);
  const entity = ref(entities);
  const branch = ref(branches);
  const manager = ref(managers);

  return projected.map(({ row, asOf }) => ({
    ...toItem(row),
    status: asOf.status,
    department: department(asOf.departmentId),
    designation: designation(asOf.designationId),
    legalEntity: entity(asOf.legalEntityId) ?? row.legalEntity,
    branch: branch(asOf.branchId),
    manager: manager(asOf.managerId),
  }));
};

const compareText = (a: string | null | undefined, b: string | null | undefined): number =>
  (a ?? "").localeCompare(b ?? "", undefined, { sensitivity: "base" });

const SORTERS: Record<EmployeeListQuery["sort"], (a: EmployeeListItem, b: EmployeeListItem) => number> = {
  code: (a, b) => compareText(a.code, b.code),
  name: (a, b) => compareText(a.name, b.name),
  joinedAt: (a, b) => a.joinedAt.localeCompare(b.joinedAt),
  status: (a, b) => a.status.localeCompare(b.status),
  department: (a, b) => compareText(a.department?.name, b.department?.name),
  designation: (a, b) => compareText(a.designation?.name, b.designation?.name),
  manager: (a, b) => compareText(a.manager?.name, b.manager?.name),
};

/**
 * The directory as it stood on `date` (read-only): who had joined by then, placed and filtered by what was in force
 * that day. Who the caller may see is today's scope — access is decided now, not as it was. The filters and sort run
 * in memory over the visible employees, because the values come from each one's history rather than a column.
 */
export const listEmployeesAsOf = async (query: EmployeeListQuery, date: string, visibleIds: string[] | null): Promise<EmployeeListResponse> => {
  const term = query.q.toLowerCase();
  const candidates = await tenantPrisma.employee.findMany({
    where: {
      ...(visibleIds ? { id: { in: visibleIds } } : {}),
      joinedAt: { lte: dateOfIso(date) },
    },
    select: { id: true },
  });
  const items = (await projectAsOf(candidates.map((row) => row.id), date)).filter(
    (item) =>
      (query.status === "all" || item.status === query.status) &&
      (!query.departmentId || item.department?.id === query.departmentId) &&
      (!query.designationId || item.designation?.id === query.designationId) &&
      (!query.legalEntityId || item.legalEntity.id === query.legalEntityId) &&
      (!query.branchId || item.branch?.id === query.branchId) &&
      (!term || [item.name, item.code, item.email ?? ""].some((text) => text.toLowerCase().includes(term))),
  );

  const direction = query.dir === "desc" ? -1 : 1;
  items.sort((a, b) => direction * SORTERS[query.sort](a, b) || a.id.localeCompare(b.id));
  const start = (query.page - 1) * query.pageSize;
  return { items: items.slice(start, start + query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize };
};
