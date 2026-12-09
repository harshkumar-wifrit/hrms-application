// Employee shift assignments (spec 49 §9, `roster:assign`): one employee, one shift OR one published rotation, from a date
// (optionally to a date). The plan in assignment-plan.ts decides what happens to the employee's existing assignments; this
// file applies it in one transaction, checks scope and locked periods, and writes the audit row and the `roster.changed` hook.
// Ended and cancelled assignments are kept: nothing is silently overwritten.
import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { planAssignment, type AssignmentPlan, type ExistingAssignment } from "./assignment-plan.js";
import { OPEN_END, assertNotLocked, entitiesForEmployeeRange, isExclusionViolation, isoOf, tenantToday, type ShiftContext } from "./common.js";
import { publishRosterChanged } from "./roster-events.js";
import { addIsoDays } from "./zoned-time.js";

export type TxClient = TenantTransactionClient;

export type AssignmentView = {
  id: string;
  shift: { id: string; code: string; name: string } | null;
  rotation: { id: string; name: string } | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  reason: string | null;
  batchId: string | null;
  createdBy: string;
  createdAt: string;
  /** Can still be cancelled: it has not started yet. */
  cancellable: boolean;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const createBody = z
  .object({
    employeeId: z.string().trim().min(1, "Choose an employee"),
    shiftId: z.string().trim().min(1).nullable().optional(),
    rotationPatternId: z.string().trim().min(1).nullable().optional(),
    effectiveFrom: z.string().regex(DAY, "Enter a valid start date"),
    effectiveTo: z.string().regex(DAY, "Enter a valid end date").nullable().optional(),
    reason: z.string().trim().max(300, "Keep the reason under 300 characters").optional(),
  })
  .superRefine((value, ctx) => {
    const shift = Boolean(value.shiftId);
    const pattern = Boolean(value.rotationPatternId);
    if (shift === pattern) {
      ctx.addIssue({ code: "custom", path: ["shiftId"], message: "Choose one shift or one rotation" });
    }
    if (value.effectiveTo && value.effectiveTo < value.effectiveFrom) {
      ctx.addIssue({ code: "custom", path: ["effectiveTo"], message: "The end date cannot be before the start date" });
    }
  });

export const endBody = z.object({
  /** The last day of the assignment. Ends it; the day after is free. */
  endDate: z.string().regex(DAY, "Enter a valid date"),
  reason: z.string().trim().max(300).optional(),
});

const notFoundEmployee = (): AppError => new AppError(404, "NOT_FOUND", "Employee not found", "employeeId");
const notFoundAssignment = (): AppError => new AppError(404, "NOT_FOUND", "Assignment not found");

export const assertCanAssign = async (tx: TxClient, ctx: ShiftContext, employeeId: string): Promise<void> => {
  const reachable = await canReachEmployee(tx, ctx.access, "roster:assign", employeeId);
  if (!reachable) throw notFoundEmployee();
  // PLT-004: `roster:assign` reaches everyone in scope, but a protected administrator's schedule is theirs to change only
  // with authority over them (`roster:assign` alone is not enough).
  await assertMayChangeEmployeeAccount(tx, ctx, employeeId, "change the roster of");
};

/** Checks the target: an active shift with a version in force on the start date, or a published rotation. */
export const assertTarget = async (
  tx: Pick<TxClient, "shift" | "shiftVersion" | "rotationPattern">,
  target: { shiftId: string | null; rotationPatternId: string | null },
  from: string,
): Promise<{ label: string }> => {
  if (target.shiftId) {
    const shift = await tx.shift.findUnique({ where: { id: target.shiftId }, select: { code: true, name: true, status: true } });
    if (!shift) throw new AppError(404, "NOT_FOUND", "Shift not found", "shiftId");
    if (shift.status !== "active") throw new AppError(409, "CONFLICT", `Shift ${shift.code} is inactive. Choose an active shift.`, "shiftId");
    const day = new Date(`${from}T00:00:00.000Z`);
    const version = await tx.shiftVersion.findFirst({
      where: { shiftId: target.shiftId, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
      select: { id: true },
    });
    if (!version) throw new AppError(409, "CONFLICT", `${shift.code} has no version in force on ${from}. Publish one from that date first.`, "effectiveFrom");
    return { label: `${shift.code} · ${shift.name}` };
  }
  if (target.rotationPatternId) {
    const pattern = await tx.rotationPattern.findUnique({ where: { id: target.rotationPatternId }, select: { name: true, status: true } });
    if (!pattern) throw new AppError(404, "NOT_FOUND", "Rotation pattern not found", "rotationPatternId");
    if (pattern.status !== "published") throw new AppError(409, "CONFLICT", `Rotation ${pattern.name} is still a draft. Publish it first.`, "rotationPatternId");
    return { label: `Rotation · ${pattern.name}` };
  }
  throw new AppError(400, "VALIDATION_ERROR", "Choose one shift or one rotation", "shiftId");
};

/** The employee's assignments as the plan reads them. */
export const existingFor = async (tx: Pick<TxClient, "shiftAssignment">, employeeId: string): Promise<ExistingAssignment[]> => {
  const rows = await tx.shiftAssignment.findMany({ where: { employeeId }, orderBy: { effectiveFrom: "asc" } });
  return rows.map((row) => ({
    id: row.id,
    shiftId: row.shiftId,
    rotationPatternId: row.rotationPatternId,
    effectiveFrom: isoOf(row.effectiveFrom) ?? "",
    effectiveTo: isoOf(row.effectiveTo),
  }));
};

export type PlannedAssignment = {
  employeeId: string;
  legalEntityId: string;
  branchId: string | null;
  shiftId: string | null;
  rotationPatternId: string | null;
  from: string;
  to: string | null;
  reason: string | null;
  batchId: string | null;
};

/**
 * Applies one planned assignment inside the caller's transaction: closes what the plan closes, creates the new row, writes
 * the audit row and publishes `roster.changed` when it touches a past day. The caller has already checked scope and target.
 */
export const applyPlannedAssignment = async (
  tx: TxClient,
  ctx: ShiftContext,
  planned: PlannedAssignment,
  plan: AssignmentPlan,
  { audit = true, publish = true }: { audit?: boolean; publish?: boolean } = {},
): Promise<string> => {
  for (const close of plan.closes) {
    await tx.shiftAssignment.update({ where: { id: close.id }, data: { effectiveTo: new Date(`${close.effectiveTo}T00:00:00.000Z`) } });
  }
  let created;
  try {
    created = await tx.shiftAssignment.create({
      data: {
        tenantId: ctx.tenantId,
        employeeId: planned.employeeId,
        shiftId: planned.shiftId,
        rotationPatternId: planned.rotationPatternId,
        effectiveFrom: new Date(`${planned.from}T00:00:00.000Z`),
        effectiveTo: planned.to ? new Date(`${planned.to}T00:00:00.000Z`) : null,
        reason: planned.reason,
        batchId: planned.batchId,
        createdBy: ctx.actorUserId,
      },
    });
  } catch (err) {
    if (isExclusionViolation(err)) {
      throw new AppError(409, "CONFLICT", "This employee's shift dates overlap another assignment. Refresh and try again.", "effectiveFrom");
    }
    throw err;
  }
  if (audit) {
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.assignment.created",
      recordType: "ShiftAssignment",
      recordId: created.id,
      reason: planned.reason ?? undefined,
      diff: {
        employeeId: { from: null, to: planned.employeeId },
        shiftId: { from: null, to: planned.shiftId },
        rotationPatternId: { from: null, to: planned.rotationPatternId },
        effectiveFrom: { from: null, to: planned.from },
        effectiveTo: { from: null, to: planned.to },
        ...(plan.closes.length > 0 ? { closedAssignments: { from: null, to: plan.closes.map((close) => `${close.id} ends ${close.effectiveTo}`).join("; ") } } : {}),
      },
    });
  }
  if (publish) {
    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "assignment_changed",
      from: planned.from,
      to: planned.to,
      today: await tenantToday(tx, ctx.tenantId),
      employeeIds: [planned.employeeId],
      branchIds: planned.branchId ? [planned.branchId] : null,
    });
  }
  return created.id;
};

const toView = (row: {
  id: string;
  shift: { id: string; code: string; name: string } | null;
  rotationPattern: { id: string; name: string } | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  reason: string | null;
  batchId: string | null;
  createdBy: string;
  createdAt: Date;
}, today: string): AssignmentView => ({
  id: row.id,
  shift: row.shift,
  rotation: row.rotationPattern,
  effectiveFrom: isoOf(row.effectiveFrom) ?? "",
  effectiveTo: isoOf(row.effectiveTo),
  reason: row.reason,
  batchId: row.batchId,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  cancellable: (isoOf(row.effectiveFrom) ?? "") > today,
});

/** An employee's assignment history, newest first. The caller has already checked the employee is in scope. */
export const listAssignments = async (ctx: ShiftContext, employeeId: string): Promise<AssignmentView[]> => {
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const rows = await tenantPrisma.shiftAssignment.findMany({
    where: { employeeId },
    orderBy: { effectiveFrom: "desc" },
    include: { shift: { select: { id: true, code: true, name: true } }, rotationPattern: { select: { id: true, name: true } } },
  });
  return rows.map((row) => toView(row, today));
};

/** Assigns one employee a shift or a rotation from a date. Refused on overlap, a locked period, or an out-of-scope employee. */
export const createAssignment = async (ctx: ShiftContext, body: unknown): Promise<AssignmentView[]> => {
  const parsed = createBody.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the assignment and try again", field);
  }
  const input = parsed.data;
  await tenantTransaction(async (tx) => {
    await assertCanAssign(tx, ctx, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, legalEntityId: true, branchId: true, status: true } });
    if (!employee) throw notFoundEmployee();
    if (employee.status === "exited") throw new AppError(409, "CONFLICT", "An exited employee cannot be assigned a shift", "employeeId");

    const target = await assertTarget(tx, { shiftId: input.shiftId ?? null, rotationPatternId: input.rotationPatternId ?? null }, input.effectiveFrom);
    const plan = planAssignment(await existingFor(tx, input.employeeId), input.effectiveFrom, input.effectiveTo ?? null);
    if (!plan.ok) {
      throw new AppError(409, "CONFLICT", plan.conflicts.map((conflict) => conflict.reason).join(" "), "effectiveFrom", { conflicts: plan.conflicts });
    }
    await assertNotLocked(tx, ctx.tenantId, await entitiesForEmployeeRange(tx, employee.id, input.effectiveFrom, input.effectiveTo ?? OPEN_END), input.effectiveFrom, input.effectiveTo ?? OPEN_END, `Assigning ${target.label}`, "effectiveFrom");

    await applyPlannedAssignment(
      tx,
      ctx,
      {
        employeeId: employee.id,
        legalEntityId: employee.legalEntityId,
        branchId: employee.branchId,
        shiftId: input.shiftId ?? null,
        rotationPatternId: input.rotationPatternId ?? null,
        from: input.effectiveFrom,
        to: input.effectiveTo ?? null,
        reason: input.reason ?? null,
        batchId: null,
      },
      plan,
    );
  });
  return listAssignments(ctx, input.employeeId);
};

/** Ends an open assignment on a date: the period up to that day is kept as it was. */
export const endAssignment = async (ctx: ShiftContext, id: string, body: unknown): Promise<AssignmentView[]> => {
  const parsed = endBody.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the end date", "endDate");
  }
  const employeeId = await tenantTransaction(async (tx) => {
    const row = await tx.shiftAssignment.findUnique({
      where: { id },
      include: { employee: { select: { id: true, legalEntityId: true, branchId: true } } },
    });
    if (!row) throw notFoundAssignment();
    await assertCanAssign(tx, ctx, row.employeeId);
    if (row.effectiveTo) throw new AppError(409, "CONFLICT", `This assignment already ends on ${isoOf(row.effectiveTo)}`, "endDate");
    const start = isoOf(row.effectiveFrom) ?? "";
    if (parsed.data.endDate < start) {
      throw new AppError(409, "CONFLICT", `End it on or after its start date (${start}), or cancel it instead.`, "endDate");
    }
    const newEnd = parsed.data.endDate;
    const nextDay = addIsoDays(newEnd, 1);
    await assertNotLocked(tx, ctx.tenantId, await entitiesForEmployeeRange(tx, row.employeeId, nextDay, OPEN_END), nextDay, OPEN_END, "Ending a shift assignment", "endDate");
    await tx.shiftAssignment.update({ where: { id }, data: { effectiveTo: new Date(`${newEnd}T00:00:00.000Z`) } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.assignment.ended",
      recordType: "ShiftAssignment",
      recordId: id,
      reason: parsed.data.reason,
      diff: { effectiveTo: { from: null, to: newEnd } },
    });
    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "assignment_changed",
      from: nextDay,
      to: null,
      today: await tenantToday(tx, ctx.tenantId),
      employeeIds: [row.employeeId],
      branchIds: row.employee.branchId ? [row.employee.branchId] : null,
    });
    return row.employeeId;
  });
  return listAssignments(ctx, employeeId);
};

/** Cancels an assignment that has not started yet. One that has started is ended, never deleted. */
export const cancelAssignment = async (ctx: ShiftContext, id: string): Promise<AssignmentView[]> => {
  const employeeId = await tenantTransaction(async (tx) => {
    const row = await tx.shiftAssignment.findUnique({
      where: { id },
      include: { employee: { select: { id: true, legalEntityId: true, branchId: true } } },
    });
    if (!row) throw notFoundAssignment();
    await assertCanAssign(tx, ctx, row.employeeId);
    const today = await tenantToday(tx, ctx.tenantId);
    const start = isoOf(row.effectiveFrom) ?? "";
    if (start <= today) {
      throw new AppError(409, "CONFLICT", "This assignment has started. End it instead of cancelling it.", "id");
    }
    await assertNotLocked(tx, ctx.tenantId, await entitiesForEmployeeRange(tx, row.employeeId, start, OPEN_END), start, OPEN_END, "Cancelling a shift assignment");
    await tx.shiftAssignment.delete({ where: { id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.assignment.cancelled",
      recordType: "ShiftAssignment",
      recordId: id,
      diff: {
        effectiveFrom: { from: start, to: null },
        shiftId: { from: row.shiftId, to: null },
        rotationPatternId: { from: row.rotationPatternId, to: null },
      },
    });
    return row.employeeId;
  });
  return listAssignments(ctx, employeeId);
};

