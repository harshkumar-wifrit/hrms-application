import { z } from "zod";
import type { Access } from "../../lib/access/rbac.js";
import { dateOfIso } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { canReachHistoricalAttendance, historicalScopeResolver } from "./historical-access.js";
import { attendanceDateForPunch } from "./punch-date.js";
import { isShortHoursDay } from "./short-hours.js";

export const exceptionFilterSchema = z.object({ from: z.iso.date(), to: z.iso.date(), legalEntityId: z.string().optional(),
  branchId: z.string().optional(), departmentId: z.string().optional(), employeeId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1) });
type Filter = z.infer<typeof exceptionFilterSchema>;
const punchFlags = ["out_of_fence", "location_unavailable", "location_imprecise", "offline_sync", "clock_drift", "auto_clock_out"];

export async function listAttendanceExceptions(access: Access, filter: Filter) {
  if (filter.from > filter.to || dateOfIso(filter.to).getTime() - dateOfIso(filter.from).getTime() > 92 * 86400000)
    throw new AppError(400, "VALIDATION_ERROR", "Choose at most 93 days");
  const employeeWhere = filter.employeeId ? { employeeId: filter.employeeId } : {};
  const [days, punches, reports, tenant] = await Promise.all([
    tenantPrisma.attendanceDay.findMany({ where: { ...employeeWhere, date: { gte: dateOfIso(filter.from), lte: dateOfIso(filter.to) },
      OR: [{ status: { in: ["missing_punch", "late", "absent", "half_day"] } }, { flags: { has: "early_exit" } }] },
      include: { employee: { select: { name: true, code: true } } }, orderBy: [{ date: "desc" }, { employeeId: "asc" }] }),
    tenantPrisma.punchLog.findMany({ where: { ...employeeWhere,
      punchedAt: { gte: new Date(dateOfIso(filter.from).getTime() - 86400000), lt: new Date(dateOfIso(filter.to).getTime() + 2 * 86400000) },
      reviewFlags: { hasSome: punchFlags } }, include: { employee: { select: { name: true, code: true } },
      reviews: { select: { id: true }, take: 1 } }, orderBy: { punchedAt: "desc" } }),
    tenantPrisma.attendanceErrorReport.findMany({ where: { ...employeeWhere, status: "open" },
      select: { id: true, employeeId: true, attendanceDayId: true } }),
    tenantPrisma.tenant.findFirst({ select: { timezone: true } }),
  ]);
  // A regularization is part of the exception's state, never a reason to hide it: the day leaves this list only when it is
  // recomputed (or corrected) and the condition is gone.
  const regularizations = await tenantPrisma.attendanceRegularization.findMany({ where: { employeeId: { in: [...new Set(days.map((day) => day.employeeId))] },
    date: { gte: dateOfIso(filter.from), lte: dateOfIso(filter.to) }, status: { in: ["pending", "sent_back", "approved", "rejected"] } },
    select: { employeeId: true, date: true, status: true, approvalRequestId: true }, orderBy: { createdAt: "asc" } });
  const regularizationFor = new Map(regularizations.map((row) => [`${row.employeeId}:${row.date.toISOString().slice(0, 10)}`, row]));
  const reportDays = await tenantPrisma.attendanceDay.findMany({ where: { id: { in: reports.map((report) => report.attendanceDayId) },
    date: { gte: dateOfIso(filter.from), lte: dateOfIso(filter.to) } }, include: { employee: { select: { name: true, code: true } } } });
  const reportDayById = new Map(reportDays.map((day) => [day.id, day]));
  const scopeFor = await historicalScopeResolver();
  const scopeMatches = (scope: NonNullable<ReturnType<typeof scopeFor>>) =>
    (!filter.legalEntityId || scope.entityId === filter.legalEntityId) && (!filter.branchId || scope.branchId === filter.branchId) &&
    (!filter.departmentId || scope.departmentId === filter.departmentId);
  const items: { id: string; employeeId: string; employeeName: string; employeeCode: string; date: string;
    type: string; owner: string; state: string; nextAction: string; href: string }[] = [];
  for (const day of days) {
    if (day.isCorrected) continue;
    const onDate = day.date.toISOString().slice(0, 10);
    const scope = scopeFor(day.employeeId, onDate);
    if (!scope || !scopeMatches(scope) || !await canReachHistoricalAttendance(access, "attendance:read", day.employeeId, onDate, tenantPrisma, scopeFor)) continue;
    // A policy-assigned half day is named for its reason, not for short hours (see short-hours.ts).
    const halfDayReason = day.status === "half_day" && day.leaveFraction === 0
      ? [day.flags.includes("late_cutoff") ? "late_arrival" : null, day.flags.includes("incomplete_compensation_action") ? "incomplete_compensation" : null,
        isShortHoursDay(day) ? "short_hours" : null]
      : [];
    const kinds = [day.status === "missing_punch" ? "missing_punch" : null, day.status === "late" ? "late_arrival" : null,
      day.status === "absent" && day.leaveFraction === 0 ? "absence_without_leave" : null,
      day.flags.includes("early_exit") ? "early_exit" : null, ...halfDayReason].filter((value): value is string => Boolean(value));
    const dayHref = `/attendance?view=daily&employeeId=${encodeURIComponent(day.employeeId)}&from=${onDate}&to=${onDate}`;
    // Owner and next action follow spec 55: the employee regularizes; an open request waits on its approver; an approved one
    // waits for recalculation; a rejected one (or an employee with no reporting manager) is HR's to correct.
    const request = regularizationFor.get(`${day.employeeId}:${onDate}`);
    const next = request?.status === "pending" || request?.status === "sent_back"
      ? { owner: request.status === "pending" ? "Approver" : "Employee", state: request.status === "pending" ? "regularization pending" : "sent back to employee",
        nextAction: request.status === "pending" ? "Decide the regularization" : "Resubmit the regularization",
        href: request.approvalRequestId ? `/requests?requestId=${encodeURIComponent(request.approvalRequestId)}` : dayHref }
      : request?.status === "approved"
        ? { owner: "HR", state: "approved, awaiting recalculation", nextAction: "Process attendance", href: dayHref }
        : request?.status === "rejected" || !scope.managerId
          ? { owner: "HR", state: request?.status === "rejected" ? "regularization rejected" : "open", nextAction: "Correct attendance", href: dayHref }
          : { owner: "Employee", state: "open", nextAction: "Regularize", href: dayHref };
    for (const type of kinds) items.push({ id: `${day.id}:${type}`, employeeId: day.employeeId, employeeName: day.employee.name,
      employeeCode: day.employee.code, date: onDate, type, ...next });
  }
  for (const punch of punches) {
    if (!punch.employeeId || !punch.employee || punch.reviews.length) continue;
    const onDate = await attendanceDateForPunch(punch.employeeId, punch.punchedAt, tenant?.timezone ?? "UTC", undefined, punch.clientMeta);
    if (onDate < filter.from || onDate > filter.to) continue;
    const scope = scopeFor(punch.employeeId, onDate);
    if (!scope || !scopeMatches(scope) || !await canReachHistoricalAttendance(access, "attendance:read", punch.employeeId, onDate, tenantPrisma, scopeFor)) continue;
    items.push({ id: `punch:${punch.id}`, employeeId: punch.employeeId, employeeName: punch.employee.name,
      employeeCode: punch.employee.code, date: onDate, type: punch.reviewFlags.filter((flag) => punchFlags.includes(flag)).join(", "),
      owner: "Manager or HR reviewer", state: "unreviewed", nextAction: "Review punch", href: `/attendance/review?punchId=${punch.id}` });
  }
  for (const report of reports) {
    const day = reportDayById.get(report.attendanceDayId);
    if (!day) continue;
    const onDate = day.date.toISOString().slice(0, 10);
    const scope = scopeFor(report.employeeId, onDate);
    if (!scope || !scopeMatches(scope) || !await canReachHistoricalAttendance(access, "attendance:read", report.employeeId, onDate, tenantPrisma, scopeFor)) continue;
    items.push({ id: `error:${report.id}`, employeeId: report.employeeId, employeeName: day.employee.name,
      employeeCode: day.employee.code, date: onDate, type: "employee_reported_error", owner: "HR",
      state: "open", nextAction: "Correct attendance",
      href: `/attendance?view=daily&employeeId=${encodeURIComponent(report.employeeId)}&from=${onDate}&to=${onDate}` });
  }
  items.sort((a, b) => b.date.localeCompare(a.date) || a.employeeName.localeCompare(b.employeeName));
  return { total: items.length, page: filter.page, items: items.slice((filter.page - 1) * 100, filter.page * 100) };
}
