// The shift master (spec 49 §3–§7, `shift:manage`): shifts, their effective-dated versions, and activation. A published version
// is never edited: a change is a new version from a date, and the version before it is closed. A shift is deactivated, never
// deleted, and cannot be deactivated while anything still uses it from today onward.
import { shiftCreateSchema, shiftHours, shiftVersionIssues, shiftVersionSchema, type ShiftKind, type ShiftStatus } from "@hrms/shared";
import type { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { addIsoDays } from "./zoned-time.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { EARLIEST_DATE, OPEN_END, assertNotLocked, createdDiff, diffFields, isUniqueViolation, isoOf, tenantToday, type ShiftContext } from "./common.js";
import { publishRosterChanged } from "./roster-events.js";

type VersionRecord = Prisma.ShiftVersionModel;

export type ShiftVersionView = {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  scheduledBreakMinutes: number;
  breakPaid: boolean;
  breakStart: string | null;
  breakEnd: string | null;
  requiredMinutes: number | null;
  coreStart: string | null;
  coreEnd: string | null;
  graceInMinutes: number | null;
  graceOutMinutes: number | null;
  halfDayMinutes: number | null;
  fullDayMinutes: number | null;
  earlyClockInMinutes: number | null;
  autoClockOutMinutes: number | null;
  changeReason: string | null;
  createdBy: string;
  createdAt: string;
  hours: ReturnType<typeof shiftHours>;
};

export type ShiftItem = {
  id: string;
  code: string;
  name: string;
  kind: ShiftKind;
  status: ShiftStatus;
  /** The version in force today, or null when no version covers today (not configured yet, or ended). */
  current: ShiftVersionView | null;
  /** The next version that starts after today, if one is already published. */
  upcoming: ShiftVersionView | null;
  versionCount: number;
  usage: { assignments: number; defaults: number; rosterOverrides: number };
};

export type ShiftDetail = { shift: ShiftItem; versions: ShiftVersionView[] };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A version as the screens show it. `kind` decides the hours: a flexible shift works its required hours, not the window. */
const toView = (row: VersionRecord, kind: ShiftKind): ShiftVersionView => {
  const view = {
    id: row.id,
    effectiveFrom: isoOf(row.effectiveFrom) ?? "",
    effectiveTo: isoOf(row.effectiveTo),
    startTime: row.startTime,
    endTime: row.endTime,
    crossesMidnight: row.crossesMidnight,
    scheduledBreakMinutes: row.scheduledBreakMinutes,
    breakPaid: row.breakPaid,
    breakStart: row.breakStart,
    breakEnd: row.breakEnd,
    requiredMinutes: row.requiredMinutes,
    coreStart: row.coreStart,
    coreEnd: row.coreEnd,
    graceInMinutes: row.graceInMinutes,
    graceOutMinutes: row.graceOutMinutes,
    halfDayMinutes: row.halfDayMinutes,
    fullDayMinutes: row.fullDayMinutes,
    earlyClockInMinutes: row.earlyClockInMinutes,
    autoClockOutMinutes: row.autoClockOutMinutes,
    changeReason: row.changeReason,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
  return { ...view, hours: shiftHours(view, kind) };
};

/** The timing fields a version is judged on, for the audit diff and the duplicate check. */
const timingOf = (row: Pick<ShiftVersionView, "startTime" | "endTime" | "scheduledBreakMinutes" | "breakPaid" | "breakStart" | "breakEnd" | "requiredMinutes" | "coreStart" | "coreEnd" | "graceInMinutes" | "graceOutMinutes" | "halfDayMinutes" | "fullDayMinutes" | "earlyClockInMinutes" | "autoClockOutMinutes">) => ({
  startTime: row.startTime,
  endTime: row.endTime,
  scheduledBreakMinutes: row.scheduledBreakMinutes,
  breakPaid: row.breakPaid,
  breakStart: row.breakStart,
  breakEnd: row.breakEnd,
  requiredMinutes: row.requiredMinutes,
  coreStart: row.coreStart,
  coreEnd: row.coreEnd,
  graceInMinutes: row.graceInMinutes,
  graceOutMinutes: row.graceOutMinutes,
  halfDayMinutes: row.halfDayMinutes,
  fullDayMinutes: row.fullDayMinutes,
  earlyClockInMinutes: row.earlyClockInMinutes,
  autoClockOutMinutes: row.autoClockOutMinutes,
});

const versionFields = (input: z.infer<typeof shiftVersionSchema>) => ({
  startTime: input.startTime,
  endTime: input.endTime,
  crossesMidnight: input.endTime < input.startTime,
  scheduledBreakMinutes: input.scheduledBreakMinutes,
  breakPaid: input.breakPaid,
  breakStart: input.breakStart ?? null,
  breakEnd: input.breakEnd ?? null,
  requiredMinutes: input.requiredMinutes ?? null,
  coreStart: input.coreStart ?? null,
  coreEnd: input.coreEnd ?? null,
  graceInMinutes: input.graceInMinutes ?? null,
  graceOutMinutes: input.graceOutMinutes ?? null,
  halfDayMinutes: input.halfDayMinutes ?? null,
  fullDayMinutes: input.fullDayMinutes ?? null,
  earlyClockInMinutes: input.earlyClockInMinutes ?? null,
  autoClockOutMinutes: input.autoClockOutMinutes ?? null,
});

const assertDay = (value: string, field: string): void => {
  if (!DAY_RE.test(value) || value < EARLIEST_DATE) throw new AppError(400, "VALIDATION_ERROR", "Enter a valid date", field);
};

const shiftNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Shift not found");

const enforceRules = (fields: Parameters<typeof shiftVersionIssues>[0], kind: ShiftKind): void => {
  const first = shiftVersionIssues(fields, kind)[0];
  if (first) throw new AppError(400, "VALIDATION_ERROR", first.message, first.field);
};

/** Shifts with their version in force today, upcoming version, and what still uses them. */
const loadItems = async (where: { id?: string; kind?: ShiftKind; status?: ShiftStatus; q?: string }, tenantId: string): Promise<ShiftItem[]> => {
  const today = await tenantToday(tenantPrisma, tenantId);
  const rows = await tenantPrisma.shift.findMany({
    where: {
      ...(where.id ? { id: where.id } : {}),
      ...(where.kind ? { kind: where.kind } : {}),
      ...(where.status ? { status: where.status } : {}),
      ...(where.q ? { OR: [{ code: { contains: where.q, mode: "insensitive" } }, { name: { contains: where.q, mode: "insensitive" } }] } : {}),
    },
    orderBy: { code: "asc" },
    include: {
      versions: { orderBy: { effectiveFrom: "desc" } },
      _count: { select: { assignments: true, defaults: true, rosterOverrides: true } },
    },
  });
  return rows.map((row) => {
    const views = row.versions.map((version) => toView(version, row.kind));
    const current = views.find((view) => view.effectiveFrom <= today && (view.effectiveTo === null || view.effectiveTo >= today)) ?? null;
    const upcoming = [...views].reverse().find((view) => view.effectiveFrom > today) ?? null;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      kind: row.kind,
      status: row.status,
      current,
      upcoming,
      versionCount: views.length,
      usage: { assignments: row._count.assignments, defaults: row._count.defaults, rosterOverrides: row._count.rosterOverrides },
    };
  });
};

export const listShifts = async (
  ctx: ShiftContext,
  filters: { q?: string; kind?: ShiftKind; status?: ShiftStatus } = {},
): Promise<ShiftItem[]> => loadItems(filters, ctx.tenantId);

export const getShift = async (ctx: ShiftContext, id: string): Promise<ShiftDetail> => {
  const [item] = await loadItems({ id }, ctx.tenantId);
  if (!item) throw shiftNotFound();
  const versions = await tenantPrisma.shiftVersion.findMany({ where: { shiftId: id }, orderBy: { effectiveFrom: "desc" } });
  return { shift: item, versions: versions.map((version) => toView(version, item.kind)) };
};

export const createShift = async (ctx: ShiftContext, body: unknown): Promise<ShiftDetail> => {
  const parsed = shiftCreateSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the shift and try again", field);
  }
  const input = parsed.data;
  enforceRules(input, input.kind);
  assertDay(input.effectiveFrom, "effectiveFrom");

  const id = await tenantTransaction(async (tx) => {
    const clash = await tx.shift.findFirst({ where: { OR: [{ code: input.code }, { name: input.name }] }, select: { code: true, name: true } });
    if (clash) {
      const field = clash.code === input.code ? "code" : "name";
      throw new AppError(409, "CONFLICT", field === "code" ? "Another shift already uses this code" : "Another shift already has this name", field);
    }
    try {
      const shift = await tx.shift.create({
        data: { tenantId: ctx.tenantId, code: input.code, name: input.name, kind: input.kind, status: "active", createdBy: ctx.actorUserId },
      });
      const version = versionFields(input);
      await tx.shiftVersion.create({
        data: {
          tenantId: ctx.tenantId,
          shiftId: shift.id,
          effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`),
          effectiveTo: null,
          ...version,
          changeReason: input.changeReason ?? null,
          createdBy: ctx.actorUserId,
        },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "shift.created",
        recordType: "Shift",
        recordId: shift.id,
        diff: createdDiff({ code: input.code, name: input.name, kind: input.kind, effectiveFrom: input.effectiveFrom, ...version }),
      });
      return shift.id;
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "Another shift already uses this code or name");
      throw err;
    }
  });
  return getShift(ctx, id);
};

/**
 * Publishes a new version of a shift from a date (spec 49 §7). The version in force before it is closed the day before;
 * nothing else changes. A version may not start on or before the current one's start. A change that would reach a locked
 * attendance period is refused, naming it. Past-date effects are published as `roster.changed`.
 */
export const publishShiftVersion = async (ctx: ShiftContext, shiftId: string, body: unknown): Promise<ShiftDetail> => {
  const parsed = shiftVersionSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the shift version and try again", field);
  }
  const input = parsed.data;
  assertDay(input.effectiveFrom, "effectiveFrom");

  await tenantTransaction(async (tx) => {
    const shift = await tx.shift.findUnique({ where: { id: shiftId }, select: { id: true, kind: true } });
    if (!shift) throw shiftNotFound();
    enforceRules(input, shift.kind);

    const open = await tx.shiftVersion.findFirst({ where: { shiftId, effectiveTo: null }, orderBy: { effectiveFrom: "desc" } });
    if (open && input.effectiveFrom <= (isoOf(open.effectiveFrom) ?? "")) {
      throw new AppError(
        409,
        "CONFLICT",
        `The current version starts on ${isoOf(open.effectiveFrom)}. A new version must start after it.`,
        "effectiveFrom",
      );
    }
    await assertNotLocked(tx, ctx.tenantId, null, input.effectiveFrom, OPEN_END, "A shift change", "effectiveFrom");

    const version = versionFields(input);
    if (open) {
      await tx.shiftVersion.update({ where: { id: open.id }, data: { effectiveTo: new Date(`${addIsoDays(input.effectiveFrom, -1)}T00:00:00.000Z`) } });
    }
    const created = await tx.shiftVersion.create({
      data: {
        tenantId: ctx.tenantId,
        shiftId,
        effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`),
        effectiveTo: null,
        ...version,
        changeReason: input.changeReason ?? null,
        createdBy: ctx.actorUserId,
      },
    });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "shift.version.published",
      recordType: "ShiftVersion",
      recordId: created.id,
      reason: input.changeReason,
      diff: {
        effectiveFrom: { from: null, to: input.effectiveFrom },
        ...(open ? { closedVersion: { from: null, to: open.id } } : {}),
        ...diffFields(open ? timingOf(toView(open, shift.kind)) : {}, timingOf(toView(created, shift.kind))),
      },
    });

    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "shift_version_published",
      from: input.effectiveFrom,
      to: null,
      today: await tenantToday(tx, ctx.tenantId),
      branchIds: null,
    });
  });
  return getShift(ctx, shiftId);
};

/** The shift's versions, newest first: the history the screens show. */
export const shiftHistory = async (ctx: ShiftContext, shiftId: string): Promise<ShiftVersionView[]> => {
  const exists = await tenantPrisma.shift.findUnique({ where: { id: shiftId }, select: { id: true, kind: true } });
  if (!exists) throw shiftNotFound();
  const versions = await tenantPrisma.shiftVersion.findMany({ where: { shiftId }, orderBy: { effectiveFrom: "desc" } });
  return versions.map((version) => toView(version, exists.kind));
};

/**
 * Activates or deactivates a shift. Deactivating is refused while anything still uses the shift from today onward (an
 * assignment, a default, a rotation step under a live assignment, a roster override): HR moves them first. Nothing is deleted.
 */
export const setShiftStatus = async (ctx: ShiftContext, shiftId: string, status: ShiftStatus): Promise<ShiftDetail> => {
  await tenantTransaction(async (tx) => {
    const shift = await tx.shift.findUnique({ where: { id: shiftId }, select: { id: true, status: true } });
    if (!shift) throw shiftNotFound();
    if (shift.status === status) return;

    if (status === "inactive") {
      const today = await tenantToday(tx, ctx.tenantId);
      const [assignments, defaults, overrides, liveSteps] = await Promise.all([
        tx.shiftAssignment.count({ where: { shiftId, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${today}T00:00:00.000Z`) } }] } }),
        tx.shiftDefault.count({ where: { shiftId, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${today}T00:00:00.000Z`) } }] } }),
        tx.rosterOverride.count({ where: { shiftId, date: { gte: new Date(`${today}T00:00:00.000Z`) } } }),
        tx.rotationPatternStep.count({
          where: {
            shiftId,
            pattern: { assignments: { some: { OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date(`${today}T00:00:00.000Z`) } }] } } },
          },
        }),
      ]);
      const parts = [
        assignments > 0 ? `${assignments} assignment${assignments === 1 ? "" : "s"}` : null,
        liveSteps > 0 ? `${liveSteps} rotation step${liveSteps === 1 ? "" : "s"}` : null,
        defaults > 0 ? `${defaults} default${defaults === 1 ? "" : "s"}` : null,
        overrides > 0 ? `${overrides} roster change${overrides === 1 ? "" : "s"}` : null,
      ].filter((part): part is string => part !== null);
      if (parts.length > 0) {
        throw new AppError(409, "CONFLICT", `This shift is still in use from today: ${parts.join(", ")}. Move them to another shift before deactivating it.`, "status");
      }
    }

    await tx.shift.update({ where: { id: shiftId }, data: { status } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: status === "inactive" ? "shift.deactivated" : "shift.activated",
      recordType: "Shift",
      recordId: shiftId,
      diff: { status: { from: shift.status, to: status } },
    });
  });
  return getShift(ctx, shiftId);
};

