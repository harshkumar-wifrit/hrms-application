import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { can } from "../../lib/access/rbac.js";
import { canReachHistoricalAttendance, historicalScopeResolver } from "./historical-access.js";
import { attendanceDateForPunch } from "./punch-date.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import type { Access } from "../../lib/access/rbac.js";

const FLAGS = ["out_of_fence", "location_unavailable", "location_imprecise", "offline_sync", "clock_drift", "auto_clock_out"] as const;
export const reviewFilterSchema = z.object({
  from: z.iso.date().optional(), to: z.iso.date().optional(), employeeId: z.string().optional(),
  branchId: z.string().optional(), departmentId: z.string().optional(), legalEntityId: z.string().optional(),
  flag: z.enum(FLAGS).optional(), status: z.enum(["reviewed", "unreviewed"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
const tenantId = () => getTenantContext()?.tenantId ?? "";

export async function listPunchReviews(access: Access, input: z.infer<typeof reviewFilterSchema>, punchId?: string) {
  if (input.from && input.to && input.from > input.to) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid date range");
  const where = {
    ...(punchId ? { id: punchId } : {}),
    ...(input.employeeId ? { employeeId: input.employeeId } : {}),
    reviewFlags: { hasSome: [...FLAGS] },
    ...(input.flag ? { reviewFlags: { has: input.flag } } : {}),
    ...(input.from || input.to ? { punchedAt: { ...(input.from ? { gte: new Date(Date.parse(`${input.from}T00:00:00Z`) - 86400000) } : {}),
      ...(input.to ? { lt: new Date(Date.parse(`${input.to}T00:00:00Z`) + 2 * 86400000) } : {}) } } : {}),
    ...(input.status ? { reviews: input.status === "reviewed" ? { some: {} } : { none: {} } } : {}),
  };
  const [rows, tenant] = await Promise.all([tenantPrisma.punchLog.findMany({ where, orderBy: { punchedAt: "desc" },
    include: { employee: { select: { id: true, name: true, department: { select: { name: true } }, branch: { select: { name: true } }, legalEntity: { select: { name: true } } } },
      location: { select: { latitude: true, longitude: true, accuracyMeters: true, distanceBand: true } },
      reviews: { orderBy: { reviewedAt: "desc" }, select: { id: true, reviewerUserId: true, note: true, reviewedAt: true } },
    } }), tenantPrisma.tenant.findUnique({ where: { id: tenantId() }, select: { timezone: true } })]);
  const scopeFor = await historicalScopeResolver();
  const placed = await Promise.all(rows.map(async (row) => {
    if (!row.employeeId) return null;
    const date = await attendanceDateForPunch(row.employeeId, row.punchedAt, tenant?.timezone ?? "UTC", undefined, row.clientMeta);
    if ((input.from && date < input.from) || (input.to && date > input.to)) return null;
    const scope = scopeFor(row.employeeId, date);
    if (!scope || !await canReachHistoricalAttendance(access, "attendance:approve", row.employeeId, date, tenantPrisma, scopeFor)) return null;
    if (input.legalEntityId && input.legalEntityId !== scope.entityId) return null;
    if (input.branchId && input.branchId !== scope.branchId) return null;
    if (input.departmentId && input.departmentId !== scope.departmentId) return null;
    return { row, scope };
  }));
  const filtered = placed.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const pageRows = filtered.slice((input.page - 1) * 50, input.page * 50);
  const [entities, branches, departments] = await Promise.all([
    tenantPrisma.legalEntity.findMany({ where: { id: { in: pageRows.map((entry) => entry.scope.entityId) } }, select: { id: true, name: true } }),
    tenantPrisma.branch.findMany({ where: { id: { in: pageRows.map((entry) => entry.scope.branchId).filter((value): value is string => Boolean(value)) } }, select: { id: true, name: true } }),
    tenantPrisma.department.findMany({ where: { id: { in: pageRows.map((entry) => entry.scope.departmentId).filter((value): value is string => Boolean(value)) } }, select: { id: true, name: true } }),
  ]);
  const entityNames = new Map(entities.map((entry) => [entry.id, entry.name]));
  const branchNames = new Map(branches.map((entry) => [entry.id, entry.name]));
  const departmentNames = new Map(departments.map((entry) => [entry.id, entry.name]));
  const canSeeLocation = !access.owner && can(access, "attendance:read-location") !== "none";
  const items = await Promise.all(pageRows.map(async ({ row, scope }) => {
    const onDate = await attendanceDateForPunch(row.employeeId!, row.punchedAt, tenant?.timezone ?? "UTC", undefined, row.clientMeta);
    const locationAllowed = canSeeLocation && row.employeeId && await canReachHistoricalAttendance(access, "attendance:read-location", row.employeeId, onDate, tenantPrisma, scopeFor);
    return {
      id: row.id, employeeId: row.employeeId, employeeName: row.employee?.name ?? "Unmapped punch",
      department: scope.departmentId ? departmentNames.get(scope.departmentId) ?? null : null,
      branch: scope.branchId ? branchNames.get(scope.branchId) ?? null : null,
      legalEntity: entityNames.get(scope.entityId) ?? null,
      punchedAt: row.punchedAt.toISOString(), direction: row.direction, flags: row.reviewFlags.filter((flag) => FLAGS.includes(flag as typeof FLAGS[number])),
      distanceBand: row.distanceBand, reviewed: row.reviews.length > 0, history: row.reviews.map((review) => ({
        ...review, reviewedAt: review.reviewedAt.toISOString(),
      })),
      ...(locationAllowed && row.location ? { location: { latitude: row.location.latitude, longitude: row.location.longitude, accuracyMeters: row.location.accuracyMeters } } : {}),
    };
  }));
  return { items, total: filtered.length, unreviewed: filtered.filter(({ row }) => row.reviews.length === 0).length, page: input.page };
}

export async function punchReviewDetail(access: Access, punchId: string) {
  const result = await listPunchReviews(access, { page: 1 }, punchId);
  if (!result.items[0]) throw new AppError(404, "NOT_FOUND", "Punch not found");
  return result.items[0];
}

export async function markPunchReviewed(access: Access, punchId: string, note: string, reviewerUserId: string) {
  if (!note.trim()) throw new AppError(400, "VALIDATION_ERROR", "Enter a review note");
  return tenantTransaction(async (tx) => {
    const punch = await tx.punchLog.findUnique({ where: { id: punchId }, select: { id: true, employeeId: true, punchedAt: true, reviewFlags: true, clientMeta: true } });
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId() }, select: { timezone: true } });
    if (!punch?.employeeId || !await canReachHistoricalAttendance(access, "attendance:approve", punch.employeeId,
      await attendanceDateForPunch(punch.employeeId, punch.punchedAt, tenant.timezone, tx, punch.clientMeta), tx)) throw new AppError(404, "NOT_FOUND", "Punch not found");
    if (!punch.reviewFlags.some((flag) => FLAGS.includes(flag as typeof FLAGS[number]))) throw new AppError(409, "CONFLICT", "This punch has no review flag");
    // PunchLog is append-only (no UPDATE privilege, so no row lock on it): serialize reviews on the punch's employee instead,
    // the same lock the other attendance writers take, so two concurrent reviews cannot both create a PunchReview.
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${punch.employeeId} AND "tenantId" = ${tenantId()} FOR UPDATE`;
    const previous = await tx.punchReview.findFirst({ where: { punchId }, orderBy: { reviewedAt: "desc" } });
    if (previous) return { reviewed: true, reviewId: previous.id };
    const review = await tx.punchReview.create({ data: { id: randomUUID(), tenantId: tenantId(), punchId, reviewerUserId, note: note.trim() } });
    await writeAudit(tx, { tenantId: tenantId(), actorUserId: reviewerUserId, action: "attendance.punch.review", recordType: "PunchReview", recordId: review.id,
      reason: note.trim(), diff: { punchId: { from: null, to: punchId } } });
    return { reviewed: true, reviewId: review.id };
  });
}
