// Default shifts (spec 49 §10, `shift:manage`): the company's shift, and a branch's own shift, effective from a date. They
// apply to employees with no assignment and no one-day change. A new default closes the one before it the day before, so a
// past day keeps the default that applied to it. One default per scope on any day (a database exclusion constraint).
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { addIsoDays } from "./zoned-time.js";
import { OPEN_END, assertNotLocked, isExclusionViolation, isoOf, tenantToday, type ShiftContext } from "./common.js";
import { publishRosterChanged } from "./roster-events.js";

export type DefaultItem = {
  id: string;
  /** null = the company default. */
  branchId: string | null;
  branchName: string | null;
  shiftId: string;
  shiftCode: string;
  shiftName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** True for the default in force today (per scope). */
  current: boolean;
};

export const defaultSetBody = z.object({
  /** Omit or null for the company default. */
  branchId: z.string().trim().min(1).nullable().optional(),
  shiftId: z.string().trim().min(1, "Choose a shift"),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date"),
});

export const listDefaults = async (ctx: ShiftContext): Promise<DefaultItem[]> => {
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const rows = await tenantPrisma.shiftDefault.findMany({
    orderBy: [{ effectiveFrom: "desc" }],
    include: { shift: { select: { code: true, name: true } }, branch: { select: { name: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    branchId: row.branchId,
    branchName: row.branch?.name ?? null,
    shiftId: row.shiftId,
    shiftCode: row.shift.code,
    shiftName: row.shift.name,
    effectiveFrom: isoOf(row.effectiveFrom) ?? "",
    effectiveTo: isoOf(row.effectiveTo),
    current: row.effectiveFrom <= new Date(`${today}T00:00:00.000Z`) && (row.effectiveTo === null || row.effectiveTo >= new Date(`${today}T00:00:00.000Z`)),
  }));
};

/** Sets the default for a scope from a date. Refused when the shift is inactive, has no version on that date, or a later default exists. */
export const setDefault = async (ctx: ShiftContext, body: unknown): Promise<DefaultItem[]> => {
  const parsed = defaultSetBody.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the default and try again", field);
  }
  const input = parsed.data;
  const scope = input.branchId ?? null;

  await tenantTransaction(async (tx) => {
    const shift = await tx.shift.findUnique({ where: { id: input.shiftId }, select: { id: true, code: true, status: true, kind: true } });
    if (!shift) throw new AppError(404, "NOT_FOUND", "Shift not found", "shiftId");
    if (shift.status !== "active") throw new AppError(409, "CONFLICT", `Shift ${shift.code} is inactive. Choose an active shift.`, "shiftId");
    if (scope) {
      const branch = await tx.branch.findUnique({ where: { id: scope }, select: { id: true } });
      if (!branch) throw new AppError(404, "NOT_FOUND", "Branch not found", "branchId");
    }

    const versionOnDay = await tx.shiftVersion.findFirst({
      where: { shiftId: shift.id, effectiveFrom: { lte: new Date(`${input.effectiveFrom}T00:00:00.000Z`) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${input.effectiveFrom}T00:00:00.000Z`) } }] },
      select: { id: true },
    });
    if (!versionOnDay) {
      throw new AppError(409, "CONFLICT", `Shift ${shift.code} has no version in force on ${input.effectiveFrom}. Publish one from that date first.`, "effectiveFrom");
    }

    const from = new Date(`${input.effectiveFrom}T00:00:00.000Z`);
    const later = await tx.shiftDefault.findFirst({
      where: { branchId: scope, OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }] },
      orderBy: { effectiveFrom: "desc" },
    });
    if (later && later.effectiveFrom >= from) {
      throw new AppError(409, "CONFLICT", `A default already starts on ${isoOf(later.effectiveFrom)}. Choose a later date.`, "effectiveFrom");
    }
    if (later && later.effectiveTo && later.effectiveTo >= from) {
      throw new AppError(409, "CONFLICT", `The previous default runs until ${isoOf(later.effectiveTo)}. Choose a later date.`, "effectiveFrom");
    }

    const entities = scope
      ? (await tx.branch.findUnique({ where: { id: scope }, select: { legalEntityId: true } }))?.legalEntityId
      : null;
    await assertNotLocked(tx, ctx.tenantId, entities ? [entities] : null, input.effectiveFrom, OPEN_END, "A default shift change", "effectiveFrom");

    const open = await tx.shiftDefault.findFirst({ where: { branchId: scope, effectiveTo: null } });
    try {
      if (open) {
        await tx.shiftDefault.update({ where: { id: open.id }, data: { effectiveTo: new Date(`${addIsoDays(input.effectiveFrom, -1)}T00:00:00.000Z`) } });
      }
      const created = await tx.shiftDefault.create({
        data: { tenantId: ctx.tenantId, branchId: scope, shiftId: shift.id, effectiveFrom: from, effectiveTo: null, createdBy: ctx.actorUserId },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "shift.default.set",
        recordType: "ShiftDefault",
        recordId: created.id,
        diff: {
          scope: { from: null, to: scope ?? "company" },
          shift: { from: open ? open.shiftId : null, to: shift.code },
          effectiveFrom: { from: null, to: input.effectiveFrom },
          // The default this one closed, so removing a scheduled change can reopen exactly that one.
          closedDefault: { from: null, to: open?.id ?? null },
        },
      });
    } catch (err) {
      if (isExclusionViolation(err)) throw new AppError(409, "CONFLICT", "The default for this scope overlaps another default. Refresh and try again.", "effectiveFrom");
      throw err;
    }

    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "default_changed",
      from: input.effectiveFrom,
      to: null,
      today: await tenantToday(tx, ctx.tenantId),
      branchIds: scope ? [scope] : null,
    });
  });
  return listDefaults(ctx);
};

// ─── Correct, remove and history (spec 49 follow-up) ──────────────────────────────────────────────
//
// A default is only ever ended or, before it starts, corrected or cancelled — never rewritten after it has applied. The
// database guard (migration 20261208100002) is one day looser than the three-day margin here, which covers timezones.

/** A default starting more than two days after today: nothing has applied yet, so it may be corrected or cancelled. */
const notYetStarted = (effectiveFrom: string, today: string): boolean => effectiveFrom > addIsoDays(today, 2);

const dayStart = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

export const defaultCorrectBody = z.object({
  shiftId: z.string().trim().min(1, "Choose a shift"),
});

export const defaultRemoveBody = z.object({
  /** The day the default stops applying. Today or later: past days keep the default that applied to them. */
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date"),
});

const parseOrThrow = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
  throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the default and try again", field);
};

const loadDefault = async (tx: Pick<TenantTransactionClient, "shiftDefault">, id: string) => {
  const row = await tx.shiftDefault.findUnique({
    where: { id },
    select: { id: true, branchId: true, shiftId: true, effectiveFrom: true, effectiveTo: true, shift: { select: { code: true } } },
  });
  if (!row) throw new AppError(404, "NOT_FOUND", "Default not found");
  return row;
};

const scopeEntities = async (tx: Pick<TenantTransactionClient, "branch">, branchId: string | null): Promise<string[] | null> =>
  branchId ? [(await tx.branch.findUnique({ where: { id: branchId }, select: { legalEntityId: true } }))?.legalEntityId ?? ""].filter(Boolean) : null;

/** The shift must be active and have a version in force on the date (the same rule as setting a default). */
const assertShiftUsable = async (tx: Pick<TenantTransactionClient, "shift" | "shiftVersion">, shiftId: string, on: string): Promise<{ id: string; code: string }> => {
  const shift = await tx.shift.findUnique({ where: { id: shiftId }, select: { id: true, code: true, status: true } });
  if (!shift) throw new AppError(404, "NOT_FOUND", "Shift not found", "shiftId");
  if (shift.status !== "active") throw new AppError(409, "CONFLICT", `Shift ${shift.code} is inactive. Choose an active shift.`, "shiftId");
  const version = await tx.shiftVersion.findFirst({
    where: { shiftId: shift.id, effectiveFrom: { lte: dayStart(on) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dayStart(on) } }] },
    select: { id: true },
  });
  if (!version) throw new AppError(409, "CONFLICT", `Shift ${shift.code} has no version in force on ${on}. Publish one from that date first.`, "effectiveFrom");
  return shift;
};

/**
 * Corrects a default that has not started yet: only its shift changes, the dates stay. Audited `shift.default.corrected`.
 * A default already in force is history; to change what applies from a date, set a new default from that date.
 */
export const correctDefault = async (ctx: ShiftContext, id: string, body: unknown): Promise<DefaultItem[]> => {
  const input = parseOrThrow(defaultCorrectBody, body);
  await tenantTransaction(async (tx) => {
    const today = await tenantToday(tx, ctx.tenantId);
    const row = await loadDefault(tx, id);
    const start = isoOf(row.effectiveFrom) ?? "";
    if (row.effectiveTo) throw new AppError(409, "CONFLICT", "This default has already ended, so it cannot be corrected.");
    if (!notYetStarted(start, today)) {
      throw new AppError(409, "CONFLICT", `This default starts on ${start}, which is too close to change. Set a new default from a later date instead.`);
    }
    if (input.shiftId === row.shiftId) throw new AppError(409, "CONFLICT", "The default already uses that shift.", "shiftId");
    const shift = await assertShiftUsable(tx, input.shiftId, start);
    await assertNotLocked(tx, ctx.tenantId, await scopeEntities(tx, row.branchId), start, OPEN_END, "A default shift change", "shiftId");
    await tx.shiftDefault.update({ where: { id }, data: { shiftId: shift.id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "shift.default.corrected",
      recordType: "ShiftDefault",
      recordId: id,
      diff: {
        scope: { from: row.branchId ?? "company", to: row.branchId ?? "company" },
        shift: { from: row.shift.code, to: shift.code },
        effectiveFrom: { from: start, to: start },
      },
    });
    await publishRosterChanged(tx, ctx.tenantId, { changeType: "default_changed", from: start, to: null, today, branchIds: row.branchId ? [row.branchId] : null });
  });
  return listDefaults(ctx);
};

/**
 * Removes a default from a date (`effectiveFrom`, today or later):
 *  - in force on that date → it ends the day before; people fall back to the branch default, else the company default, else
 *    "no schedule" (never a hardcoded shift). Audited `shift.default.removed`.
 *  - a scheduled default that has not started (and is more than two days away) → the scheduled change is cancelled and the
 *    default it closed is reopened. Audited `shift.default.cancelled`.
 * Only the latest default in a scope can be removed, so no gap is ever created in the middle of a history.
 */
export const removeDefault = async (ctx: ShiftContext, id: string, body: unknown): Promise<DefaultItem[]> => {
  const input = parseOrThrow(defaultRemoveBody, body);
  await tenantTransaction(async (tx) => {
    const today = await tenantToday(tx, ctx.tenantId);
    const row = await loadDefault(tx, id);
    const start = isoOf(row.effectiveFrom) ?? "";
    if (row.effectiveTo) throw new AppError(409, "CONFLICT", "This default has already ended.");
    if (input.effectiveFrom < today) throw new AppError(409, "CONFLICT", "Choose today or a later date. Past days keep the default that applied to them.", "effectiveFrom");
    const later = await tx.shiftDefault.findFirst({ where: { branchId: row.branchId, effectiveFrom: { gt: row.effectiveFrom } }, select: { id: true } });
    if (later) throw new AppError(409, "CONFLICT", "A later default is scheduled for this scope. Remove that one first.", "effectiveFrom");
    await assertNotLocked(tx, ctx.tenantId, await scopeEntities(tx, row.branchId), input.effectiveFrom, OPEN_END, "Removing a default shift", "effectiveFrom");
    const scope = { from: row.branchId ?? "company", to: row.branchId ?? "company" };

    if (start < input.effectiveFrom) {
      const endsOn = addIsoDays(input.effectiveFrom, -1);
      await tx.shiftDefault.update({ where: { id }, data: { effectiveTo: dayStart(endsOn) } });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "shift.default.removed",
        recordType: "ShiftDefault",
        recordId: id,
        diff: { scope, shift: { from: row.shift.code, to: null }, effectiveTo: { from: null, to: endsOn } },
      });
    } else if (start === input.effectiveFrom && notYetStarted(start, today)) {
      // Cancel the scheduled change. Reopen the default it closed, but only when this one closed it (recorded when it was set).
      const setAudit = await tx.auditLog.findFirst({
        where: { recordType: "ShiftDefault", recordId: id, action: "shift.default.set" },
        orderBy: { createdAt: "desc" },
        select: { diff: true },
      });
      const closedDefault = (setAudit?.diff as Record<string, { to?: unknown }> | null)?.closedDefault?.to;
      const closedId = typeof closedDefault === "string" ? closedDefault : null;
      await tx.shiftDefault.delete({ where: { id } });
      if (closedId) {
        const previous = await tx.shiftDefault.findUnique({ where: { id: closedId }, select: { id: true, effectiveTo: true } });
        if (previous?.effectiveTo) await tx.shiftDefault.update({ where: { id: closedId }, data: { effectiveTo: null } });
      }
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "shift.default.cancelled",
        recordType: "ShiftDefault",
        recordId: id,
        diff: { scope, shift: { from: row.shift.code, to: null }, effectiveFrom: { from: start, to: null }, reopened: { from: null, to: closedId } },
      });
    } else if (start > input.effectiveFrom) {
      throw new AppError(409, "CONFLICT", `This default starts on ${start}. To cancel it, remove it from ${start}.`, "effectiveFrom");
    } else {
      throw new AppError(409, "CONFLICT", `This default started on ${start} and is too close to remove. Remove it from a later date instead.`, "effectiveFrom");
    }
    await publishRosterChanged(tx, ctx.tenantId, { changeType: "default_changed", from: input.effectiveFrom, to: null, today, branchIds: row.branchId ? [row.branchId] : null });
  });
  return listDefaults(ctx);
};

export type DefaultHistoryItem = { id: string; action: string; at: string; actorUserId: string; recordId: string; diff: Record<string, unknown> | null };

/** Every change made to default shifts, newest first (the audit rows for `ShiftDefault`). */
export const defaultHistory = async (ctx: ShiftContext): Promise<DefaultHistoryItem[]> => {
  const rows = await tenantPrisma.auditLog.findMany({
    where: { tenantId: ctx.tenantId, recordType: "ShiftDefault", action: { startsWith: "shift.default." } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, action: true, createdAt: true, actorUserId: true, recordId: true, diff: true },
  });
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    at: row.createdAt.toISOString(),
    actorUserId: row.actorUserId,
    recordId: row.recordId,
    diff: (row.diff as Record<string, unknown> | null) ?? null,
  }));
};
