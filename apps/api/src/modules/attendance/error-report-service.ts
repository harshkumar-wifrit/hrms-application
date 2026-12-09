import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Access } from "../../lib/access/rbac.js";
import { writeAudit } from "../../lib/audit.js";
import { dateOfIso } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";

const tenantId = () => getTenantContext()?.tenantId ?? "";
export const attendanceErrorSchema = z.strictObject({ dayId: z.string().min(1), reason: z.string().trim().min(1).max(2000) });

export async function reportAttendanceError(access: Access, actorUserId: string, input: z.infer<typeof attendanceErrorSchema>) {
  if (!access.employeeId) throw new AppError(403, "FORBIDDEN", "An employee account is required");
  return tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "tenantId" = ${tenantId()} AND "id" = ${access.employeeId} FOR UPDATE`;
    const day = await tx.attendanceDay.findUnique({ where: { id: input.dayId }, select: { id: true, employeeId: true, date: true } });
    if (!day || day.employeeId !== access.employeeId) throw new AppError(404, "NOT_FOUND", "Attendance day not found");
    const existing = await tx.attendanceErrorReport.findFirst({ where: { employeeId: access.employeeId, attendanceDayId: day.id, status: "open" } });
    if (existing) throw new AppError(409, "CONFLICT", "An error report for this day is already open");
    const row = await tx.attendanceErrorReport.create({ data: { id: randomUUID(), tenantId: tenantId(), employeeId: access.employeeId,
      attendanceDayId: day.id, reason: input.reason } });
    await writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.error.report", recordType: "AttendanceErrorReport",
      recordId: row.id, reason: input.reason, diff: { status: { from: null, to: "open" } } });
    return { id: row.id, status: row.status, date: day.date.toISOString().slice(0, 10) };
  });
}

export async function myAttendanceErrors(employeeId: string, from: string, to: string) {
  const days = await tenantPrisma.attendanceDay.findMany({ where: { employeeId, date: { gte: dateOfIso(from), lte: dateOfIso(to) } }, select: { id: true, date: true } });
  const byId = new Map(days.map((day) => [day.id, day.date.toISOString().slice(0, 10)]));
  const reports = await tenantPrisma.attendanceErrorReport.findMany({ where: { employeeId, attendanceDayId: { in: [...byId.keys()] } }, orderBy: { createdAt: "desc" } });
  return { items: reports.map((report) => ({ id: report.id, date: byId.get(report.attendanceDayId), status: report.status,
    reason: report.reason, resolutionReason: report.resolutionReason })) };
}

export async function resolveAttendanceErrors(tx: TenantTransactionClient, dayId: string, actorUserId: string, reason: string) {
  const open = await tx.attendanceErrorReport.findMany({ where: { attendanceDayId: dayId, status: "open" }, select: { id: true } });
  for (const report of open) {
    await tx.attendanceErrorReport.update({ where: { id: report.id }, data: { status: "resolved", resolvedAt: new Date(),
      resolvedByUserId: actorUserId, resolutionReason: reason } });
    await writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.error.resolve", recordType: "AttendanceErrorReport",
      recordId: report.id, reason, diff: { status: { from: "open", to: "resolved" } } });
  }
}
