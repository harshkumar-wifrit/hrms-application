// Rotation patterns (spec 49 §5, `shift:manage`): an ordered cycle of shift or off steps from an anchor date. A pattern is
// edited while it is a draft and published once; a published pattern is immutable (a database trigger), so the schedules it
// already produced never change. Assignments may only use a published pattern.
import { rotationIssues, rotationPatternSchema, rotationCycleDays, type RotationStatus } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { isUniqueViolation, isoOf, type ShiftContext } from "./common.js";

export type RotationStep = { position: number; shiftId: string | null; shiftCode: string | null; shiftName: string | null; days: number };

export type RotationItem = {
  id: string;
  name: string;
  anchorDate: string;
  status: RotationStatus;
  cycleDays: number;
  steps: RotationStep[];
  assignments: number;
  publishedAt: string | null;
  createdBy: string;
};

type Tx = Pick<TenantTransactionClient, "rotationPattern" | "rotationPatternStep" | "shift" | "shiftAssignment" | "$executeRaw">;

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Rotation pattern not found");

const parseBody = (body: unknown) => {
  const parsed = rotationPatternSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the rotation and try again", field);
  }
  const issue = rotationIssues(parsed.data.steps)[0];
  if (issue) throw new AppError(400, "VALIDATION_ERROR", issue.message, issue.field.startsWith("steps") ? "steps" : undefined);
  return parsed.data;
};

const toItem = (row: {
  id: string;
  name: string;
  anchorDate: Date;
  status: RotationStatus;
  publishedAt: Date | null;
  createdBy: string;
  steps: { position: number; shiftId: string | null; days: number; shift: { code: string; name: string } | null }[];
  _count: { assignments: number };
}): RotationItem => {
  const steps = [...row.steps]
    .sort((a, b) => a.position - b.position)
    .map((step) => ({ position: step.position, shiftId: step.shiftId, shiftCode: step.shift?.code ?? null, shiftName: step.shift?.name ?? null, days: step.days }));
  return {
    id: row.id,
    name: row.name,
    anchorDate: isoOf(row.anchorDate) ?? "",
    status: row.status,
    cycleDays: rotationCycleDays(steps),
    steps,
    assignments: row._count.assignments,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdBy: row.createdBy,
  };
};

const include = {
  steps: { include: { shift: { select: { code: true, name: true } } } },
  _count: { select: { assignments: true } },
} as const;

export const listRotations = async (): Promise<RotationItem[]> => {
  const rows = await tenantPrisma.rotationPattern.findMany({ orderBy: { name: "asc" }, include });
  return rows.map(toItem);
};

export const getRotation = async (id: string): Promise<RotationItem> => {
  const row = await tenantPrisma.rotationPattern.findUnique({ where: { id }, include });
  if (!row) throw notFound();
  return toItem(row);
};

/** Step rows for a draft: the shifts named must exist in this tenant; an inactive one is refused at publish, not here. */
const writeSteps = async (tx: Tx, patternId: string, tenantId: string, steps: { shiftId: string | null; days: number }[]): Promise<void> => {
  await tx.rotationPatternStep.deleteMany({ where: { patternId } });
  for (const [index, step] of steps.entries()) {
    if (step.shiftId) {
      const shift = await tx.shift.findUnique({ where: { id: step.shiftId }, select: { id: true } });
      // 404, like any shift this company cannot see (another company's shift is indistinguishable from a missing one).
      if (!shift) throw new AppError(404, "NOT_FOUND", `Step ${index + 1} uses a shift that is not found in this company`, "steps");
    }
    await tx.rotationPatternStep.create({
      data: { tenantId, patternId, position: index + 1, shiftId: step.shiftId, days: step.days },
    });
  }
};

export const createRotation = async (ctx: ShiftContext, body: unknown): Promise<RotationItem> => {
  const input = parseBody(body);
  const id = await tenantTransaction(async (tx) => {
    try {
      const pattern = await tx.rotationPattern.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          anchorDate: new Date(`${input.anchorDate}T00:00:00.000Z`),
          status: "draft",
          createdBy: ctx.actorUserId,
        },
      });
      await writeSteps(tx, pattern.id, ctx.tenantId, input.steps);
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "rotation.created",
        recordType: "RotationPattern",
        recordId: pattern.id,
        diff: { name: { from: null, to: input.name }, anchorDate: { from: null, to: input.anchorDate }, steps: { from: null, to: input.steps.length } },
      });
      return pattern.id;
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "Another rotation pattern already has this name", "name");
      throw err;
    }
  });
  return getRotation(id);
};

/** Edits a draft: its name, anchor and steps (replaced in order). A published pattern is refused. */
export const updateRotation = async (ctx: ShiftContext, id: string, body: unknown): Promise<RotationItem> => {
  const input = parseBody(body);
  await tenantTransaction(async (tx) => {
    const pattern = await tx.rotationPattern.findUnique({ where: { id }, select: { id: true, status: true, name: true, anchorDate: true } });
    if (!pattern) throw notFound();
    if (pattern.status !== "draft") {
      throw new AppError(409, "CONFLICT", "A published rotation cannot be changed. Create a new rotation pattern instead.", "status");
    }
    await tx.rotationPattern.update({
      where: { id },
      data: { name: input.name, anchorDate: new Date(`${input.anchorDate}T00:00:00.000Z`) },
    });
    await writeSteps(tx, id, ctx.tenantId, input.steps);
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "rotation.updated",
      recordType: "RotationPattern",
      recordId: id,
      diff: {
        name: { from: pattern.name, to: input.name },
        anchorDate: { from: isoOf(pattern.anchorDate), to: input.anchorDate },
        steps: { from: null, to: input.steps.length },
      },
    });
  }).catch((err: unknown) => {
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "Another rotation pattern already has this name", "name");
    throw err;
  });
  return getRotation(id);
};

/** Publishes a draft: every step's shift must exist and be active, and there must be at least one step. Immutable after. */
export const publishRotation = async (ctx: ShiftContext, id: string): Promise<RotationItem> => {
  await tenantTransaction(async (tx) => {
    const pattern = await tx.rotationPattern.findUnique({
      where: { id },
      select: { id: true, status: true, steps: { select: { shiftId: true, position: true } } },
    });
    if (!pattern) throw notFound();
    if (pattern.status !== "draft") throw new AppError(409, "CONFLICT", "This rotation is already published");
    if (pattern.steps.length === 0) throw new AppError(400, "VALIDATION_ERROR", "Add at least one step before publishing", "steps");
    const shiftIds = [...new Set(pattern.steps.map((step) => step.shiftId).filter((shiftId): shiftId is string => shiftId !== null))];
    if (shiftIds.length > 0) {
      const inactive = await tx.shift.findMany({ where: { id: { in: shiftIds }, status: "inactive" }, select: { code: true } });
      if (inactive.length > 0) {
        throw new AppError(409, "CONFLICT", `Step uses an inactive shift (${inactive.map((shift) => shift.code).join(", ")}). Reactivate it or change the step.`, "steps");
      }
    }
    await tx.rotationPattern.update({ where: { id }, data: { status: "published", publishedBy: ctx.actorUserId, publishedAt: new Date() } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "rotation.published",
      recordType: "RotationPattern",
      recordId: id,
      diff: { status: { from: "draft", to: "published" } },
    });
  });
  return getRotation(id);
};

/** Deletes a draft that no one has been assigned. A published pattern is never deleted. */
export const deleteRotationDraft = async (ctx: ShiftContext, id: string): Promise<void> => {
  await tenantTransaction(async (tx) => {
    const pattern = await tx.rotationPattern.findUnique({ where: { id }, select: { id: true, status: true, name: true } });
    if (!pattern) throw notFound();
    if (pattern.status !== "draft") throw new AppError(409, "CONFLICT", "A published rotation is kept for the history of the people on it");
    await tx.rotationPatternStep.deleteMany({ where: { patternId: id } });
    await tx.rotationPattern.delete({ where: { id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "rotation.deleted",
      recordType: "RotationPattern",
      recordId: id,
      diff: { name: { from: pattern.name, to: null } },
    });
  });
};
