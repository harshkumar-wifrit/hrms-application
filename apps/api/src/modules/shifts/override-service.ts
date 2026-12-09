// One-day roster changes (spec 49 §11, `roster:assign`): another shift for one day, or a day off. A roster change wins over the
// employee's assignment. One per employee and day; a second one is refused (edit the existing one). A day inside a locked
// attendance period is refused, naming the period. Every change is audited with the reason; a past or today change is published
// as `roster.changed`.
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { assertCanAssign, assertTarget } from "./assignment-service.js";
import { assertNotLocked, entitiesForEmployeeRange, isoOf, tenantToday, type ShiftContext } from "./common.js";
import { publishRosterChanged } from "./roster-events.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const overrideCreateBody = z
  .object({
    employeeId: z.string().trim().min(1, "Choose an employee"),
    date: z.string().regex(DAY, "Enter a valid date"),
    /** The shift that day. Leave it out (and set `off`) for a day off. */
    shiftId: z.string().trim().min(1).nullable().optional(),
    off: z.boolean().optional(),
    reason: z.string().trim().min(1, "Give a reason for the change").max(300, "Keep the reason under 300 characters"),
  })
  .superRefine((value, ctx) => {
    const shift = Boolean(value.shiftId);
    const off = value.off === true;
    if (shift === off) ctx.addIssue({ code: "custom", path: ["shiftId"], message: "Choose a shift for that day, or mark it as a day off" });
  });

export const overrideUpdateBody = z
  .object({
    shiftId: z.string().trim().min(1).nullable().optional(),
    off: z.boolean().optional(),
    reason: z.string().trim().min(1, "Give a reason for the change").max(300, "Keep the reason under 300 characters"),
  })
  .superRefine((value, ctx) => {
    const shift = Boolean(value.shiftId);
    const off = value.off === true;
    if (shift === off) ctx.addIssue({ code: "custom", path: ["shiftId"], message: "Choose a shift for that day, or mark it as a day off" });
  });

export type OverrideView = { id: string; employeeId: string; date: string; shift: { id: string; code: string; name: string } | null; off: boolean; reason: string; createdBy: string; createdAt: string; updatedBy: string | null; updatedAt: string };

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Roster change not found");

const view = (row: {
  id: string;
  employeeId: string;
  date: Date;
  isOff: boolean;
  reason: string;
  createdBy: string;
  createdAt: Date;
  updatedBy: string | null;
  updatedAt: Date;
  shift: { id: string; code: string; name: string } | null;
}): OverrideView => ({
  id: row.id,
  employeeId: row.employeeId,
  date: isoOf(row.date) ?? "",
  shift: row.shift,
  off: row.isOff,
  reason: row.reason,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  updatedBy: row.updatedBy,
  updatedAt: row.updatedAt.toISOString(),
});

/** The roster changes of one employee within a range, for the employee's detail on the roster screen. */
export const listOverrides = async (employeeId: string, from: string, to: string): Promise<OverrideView[]> => {
  const rows = await tenantPrisma.rosterOverride.findMany({
    where: { employeeId, date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
    include: { shift: { select: { id: true, code: true, name: true } } },
    orderBy: { date: "asc" },
  });
  return rows.map(view);
};

const badBody = (parsed: { error: { issues: { message: string; path: PropertyKey[] }[] } }): AppError => {
  const issue = parsed.error.issues[0];
  const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
  return new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the change and try again", field);
};

export const createOverride = async (ctx: ShiftContext, body: unknown): Promise<OverrideView> => {
  const parsed = overrideCreateBody.safeParse(body);
  if (!parsed.success) throw badBody(parsed);
  const input = parsed.data;
  const id = await tenantTransaction(async (tx) => {
    await assertCanAssign(tx, ctx, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, legalEntityId: true, branchId: true, status: true } });
    if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found", "employeeId");
    if (employee.status === "exited") throw new AppError(409, "CONFLICT", "An exited employee has no roster", "employeeId");

    const existing = await tx.rosterOverride.findUnique({ where: { tenantId_employeeId_date: { tenantId: ctx.tenantId, employeeId: input.employeeId, date: new Date(`${input.date}T00:00:00.000Z`) } }, select: { id: true } });
    if (existing) throw new AppError(409, "CONFLICT", "This day already has a roster change. Edit that one instead.", "date", { overrideId: existing.id });

    if (input.shiftId) await assertTarget(tx, { shiftId: input.shiftId, rotationPatternId: null }, input.date);
    await assertNotLocked(tx, ctx.tenantId, await entitiesForEmployeeRange(tx, employee.id, input.date, input.date), input.date, input.date, "A one-day roster change", "date");

    const created = await tx.rosterOverride.create({
      data: {
        tenantId: ctx.tenantId,
        employeeId: input.employeeId,
        date: new Date(`${input.date}T00:00:00.000Z`),
        shiftId: input.off ? null : (input.shiftId ?? null),
        isOff: input.off === true,
        reason: input.reason,
        createdBy: ctx.actorUserId,
      },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.override.created",
      recordType: "RosterOverride",
      recordId: created.id,
      reason: input.reason,
      diff: {
        employeeId: { from: null, to: input.employeeId },
        date: { from: null, to: input.date },
        shiftId: { from: null, to: input.off ? null : (input.shiftId ?? null) },
        off: { from: null, to: input.off === true },
      },
    });
    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "override_changed",
      from: input.date,
      to: input.date,
      today: await tenantToday(tx, ctx.tenantId),
      employeeIds: [input.employeeId],
      branchIds: employee.branchId ? [employee.branchId] : null,
    });
    return created.id;
  });
  const row = await tenantPrisma.rosterOverride.findUniqueOrThrow({ where: { id }, include: { shift: { select: { id: true, code: true, name: true } } } });
  return view(row);
};

export const updateOverride = async (ctx: ShiftContext, id: string, body: unknown): Promise<OverrideView> => {
  const parsed = overrideUpdateBody.safeParse(body);
  if (!parsed.success) throw badBody(parsed);
  const input = parsed.data;
  await tenantTransaction(async (tx) => {
    const current = await tx.rosterOverride.findUnique({
      where: { id },
      include: { employee: { select: { id: true, legalEntityId: true, branchId: true } } },
    });
    if (!current) throw notFound();
    await assertCanAssign(tx, ctx, current.employeeId);
    const date = isoOf(current.date) ?? "";
    if (input.shiftId) await assertTarget(tx, { shiftId: input.shiftId, rotationPatternId: null }, date);
    await assertNotLocked(tx, ctx.tenantId, await entitiesForEmployeeRange(tx, current.employeeId, date, date), date, date, "Changing a one-day roster change", "date");

    const nextShift = input.off ? null : (input.shiftId ?? null);
    await tx.rosterOverride.update({
      where: { id },
      data: { shiftId: nextShift, isOff: input.off === true, reason: input.reason, updatedBy: ctx.actorUserId },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.override.updated",
      recordType: "RosterOverride",
      recordId: id,
      reason: input.reason,
      diff: {
        shiftId: { from: current.shiftId, to: nextShift },
        off: { from: current.isOff, to: input.off === true },
        reason: { from: current.reason, to: input.reason },
      },
    });
    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "override_changed",
      from: date,
      to: date,
      today: await tenantToday(tx, ctx.tenantId),
      employeeIds: [current.employeeId],
      branchIds: current.employee.branchId ? [current.employee.branchId] : null,
    });
  });
  const row = await tenantPrisma.rosterOverride.findUniqueOrThrow({ where: { id }, include: { shift: { select: { id: true, code: true, name: true } } } });
  return view(row);
};

export const deleteOverride = async (ctx: ShiftContext, id: string): Promise<void> => {
  await tenantTransaction(async (tx) => {
    const current = await tx.rosterOverride.findUnique({
      where: { id },
      include: { employee: { select: { id: true, legalEntityId: true, branchId: true } }, shift: { select: { code: true } } },
    });
    if (!current) throw notFound();
    await assertCanAssign(tx, ctx, current.employeeId);
    const date = isoOf(current.date) ?? "";
    await assertNotLocked(tx, ctx.tenantId, await entitiesForEmployeeRange(tx, current.employeeId, date, date), date, date, "Removing a one-day roster change", "date");
    await tx.rosterOverride.delete({ where: { id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.override.deleted",
      recordType: "RosterOverride",
      recordId: id,
      diff: {
        date: { from: date, to: null },
        shiftId: { from: current.shiftId, to: null },
        off: { from: current.isOff, to: null },
        reason: { from: current.reason, to: null },
      },
    });
    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "override_changed",
      from: date,
      to: date,
      today: await tenantToday(tx, ctx.tenantId),
      employeeIds: [current.employeeId],
      branchIds: current.employee.branchId ? [current.employee.branchId] : null,
    });
  });
};
