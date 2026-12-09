import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Access } from "../../lib/access/rbac.js";
import { writeAudit } from "../../lib/audit.js";
import { submitApproval, withdrawApproval } from "../../lib/approvals/engine.js";
import { isApprovalSourceRegistered, registerApprovalOutcome, type ApprovalOutcomeContext } from "../../lib/approvals/registry.js";
import { dateOfIso, todayInTimeZone } from "../../lib/dates.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { AppError } from "../../lib/errors.js";
import { notify } from "../../lib/notify/notify.js";
import { getStorageProvider } from "../../lib/storage/storage-provider.js";
import { resolvePolicy } from "../../lib/policy/resolve.js";
import { REGULARIZATION_POLICY, regularizationKinds, type RegularizationPolicy } from "../../lib/policy/types/regularization.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { enqueue } from "../../jobs/enqueue.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { attendancePeriodFor, } from "./attendance-policy.js";
import { assertAttendanceOpen } from "./process-days.js";
import { ATTENDANCE_PROCESS_JOB } from "./processing-job.js";
import { scheduleFor } from "../shifts/schedule-loader.js";
import { zonedInstant } from "../shifts/zoned-time.js";
import { canReachHistoricalAttendance } from "./historical-access.js";

export const regularizationRequestSchema = z.strictObject({ date: z.iso.date(), kind: z.enum(regularizationKinds),
  reason: z.string().trim().min(1).max(2000), requestedInAt: z.iso.datetime({ offset: true }).optional(),
  requestedOutAt: z.iso.datetime({ offset: true }).optional(),
  requestedInLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).optional(),
  requestedOutLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).optional(),
  evidenceDocumentId: z.string().optional() }).superRefine((value, ctx) => {
    if (value.kind === "missing_in" && !value.requestedInAt && !value.requestedInLocal) ctx.addIssue({ code: "custom", path: ["requestedInLocal"], message: "Enter the missing clock-in time" });
    if (value.kind === "missing_out" && !value.requestedOutAt && !value.requestedOutLocal) ctx.addIssue({ code: "custom", path: ["requestedOutLocal"], message: "Enter the missing clock-out time" });
    if (value.kind === "wrong_time" && !value.requestedInAt && !value.requestedOutAt && !value.requestedInLocal && !value.requestedOutLocal) ctx.addIssue({ code: "custom", path: ["requestedInLocal"], message: "Enter at least one corrected time" });
    if (value.requestedInAt && value.requestedOutAt && Date.parse(value.requestedInAt) >= Date.parse(value.requestedOutAt)) ctx.addIssue({ code: "custom", path: ["requestedOutAt"], message: "Clock out must follow clock in" });
  });
const tenantId = () => getTenantContext()?.tenantId ?? "";
const conflict = (message: string) => new AppError(409, "CONFLICT", message);

export async function regularizationPolicyFor(employeeId: string, date: string,
  db: Parameters<typeof policyScopeFor>[2] & Pick<TenantTransactionClient, "policyVersion"> = tenantPrisma) {
  const scope = await policyScopeFor(employeeId, date, db);
  const policy = await resolvePolicy(tenantId(), REGULARIZATION_POLICY, scope, date, db);
  return { config: policy.config as RegularizationPolicy, versionId: policy.versionId, scope };
}

export async function submitRegularization(input: z.infer<typeof regularizationRequestSchema>, userId: string, access: Access) {
  const employeeId = access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "An employee account is required");
  return tenantTransaction(async (tx) => {
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId() }, select: { timezone: true } });
    const today = todayInTimeZone(tenant.timezone);
    const policy = await regularizationPolicyFor(employeeId, input.date, tx);
    const schedule = await scheduleFor(employeeId, input.date, tx);
    const requestedInAt = input.requestedInLocal ? zonedInstant(input.requestedInLocal.slice(0, 10), input.requestedInLocal.slice(11), schedule.zone) : input.requestedInAt ? new Date(input.requestedInAt) : null;
    const requestedOutAt = input.requestedOutLocal ? zonedInstant(input.requestedOutLocal.slice(0, 10), input.requestedOutLocal.slice(11), schedule.zone) : input.requestedOutAt ? new Date(input.requestedOutAt) : null;
    if (requestedInAt && requestedOutAt && requestedInAt >= requestedOutAt) throw new AppError(400, "VALIDATION_ERROR", "Clock out must follow clock in");
    const earliest = schedule.startAt ? Date.parse(schedule.startAt) - 4 * 3600000 : dateOfIso(input.date).getTime() - 12 * 3600000;
    const latest = schedule.endAt ? Date.parse(schedule.endAt) + 6 * 3600000 : dateOfIso(input.date).getTime() + 36 * 3600000;
    if ([requestedInAt, requestedOutAt].some((value) => value && (value.getTime() < earliest || value.getTime() > latest)))
      throw new AppError(400, "VALIDATION_ERROR", `Requested times must belong to the ${input.date} attendance window in ${schedule.zone}`);
    await tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${policy.scope.entityId} AND "tenantId" = ${tenantId()} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} AND "tenantId" = ${tenantId()} FOR UPDATE`;
    if (!policy.config.allowedKinds.includes(input.kind) || policy.config.monthlyCap === 0) throw conflict("This type of attendance request is not enabled in your policy");
    const age = Math.floor((dateOfIso(today).getTime() - dateOfIso(input.date).getTime()) / 86400000);
    if (age < 0 || age > policy.config.maxDaysBack) throw conflict(`Requests are allowed for the last ${policy.config.maxDaysBack} days`);
    await assertAttendanceOpen(tx, policy.scope.entityId, input.date);
    const period = await attendancePeriodFor(input.date, policy.scope.entityId, tx);
    const count = await tx.attendanceRegularization.count({ where: { employeeId, date: { gte: dateOfIso(period.start), lte: dateOfIso(period.end) },
      status: { in: ["pending", "sent_back", "approved"] } } });
    if (count >= policy.config.monthlyCap) throw conflict(`Your attendance period allows ${policy.config.monthlyCap} regularization requests`);
    const existing = await tx.attendanceRegularization.findFirst({ where: { employeeId, date: dateOfIso(input.date), status: { in: ["pending", "sent_back"] } } });
    if (existing) throw conflict("A request for this date is already open");
    if (policy.config.evidenceRequiredFor.includes(input.kind) && !input.evidenceDocumentId) throw new AppError(400, "VALIDATION_ERROR", "Attach evidence for this request type");
    if (input.evidenceDocumentId) {
      const evidence = await tx.document.findUnique({ where: { id: input.evidenceDocumentId }, select: { employeeId: true, status: true, type: { select: { code: true } } } });
      if (!evidence || evidence.employeeId !== employeeId || evidence.type.code !== "regularization_evidence") throw new AppError(404, "NOT_FOUND", "Evidence document not found");
      if (evidence.status !== "clean") throw conflict("The evidence document must finish scanning before submission");
    }
    // The chain is company configuration (system defaults, spec 54): a missing one is refused by the engine with a clear
    // message, never published here on the employee's behalf.
    const row = await tx.attendanceRegularization.create({ data: { tenantId: tenantId(), employeeId, date: dateOfIso(input.date), kind: input.kind,
      reason: input.reason, requestedInAt,
      requestedOutAt, policyVersionId: policy.versionId,
      evidenceDocumentId: input.evidenceDocumentId ?? null } });
    const approval = await submitApproval(tx, { requestType: "regularization", sourceType: "regularization", sourceId: row.id,
      requester: { userId, employeeId }, payload: { date: input.date, kind: input.kind } });
    await tx.attendanceRegularization.update({ where: { id: row.id }, data: { approvalRequestId: approval.requestId } });
    if (policy.config.monthlyCap > 1 && count + 1 === policy.config.monthlyCap - 1) {
      const claim = await tx.attendanceNoticeClaim.createMany({ data: [{ id: randomUUID(), tenantId: tenantId(), employeeId,
        date: dateOfIso(period.end), type: "NT-08" }], skipDuplicates: true });
      if (claim.count) await notify(tx, { tenantId: tenantId(), type: "NT-08", recipients: [userId], data: { remaining: 1 },
        link: "/ess/attendance" });
    }
    await writeAudit(tx, { tenantId: tenantId(), actorUserId: userId, action: "attendance.regularization.submit", recordType: "AttendanceRegularization", recordId: row.id,
      reason: input.reason, diff: { status: { from: null, to: "pending" } } });
    return { id: row.id, approvalRequestId: approval.requestId, status: "pending" };
  });
}

async function decided(outcome: ApprovalOutcomeContext, status: "approved" | "rejected" | "sent_back" | "withdrawn") {
  const row = await outcome.tx.attendanceRegularization.findUniqueOrThrow({ where: { id: outcome.request.sourceId } });
  if (status === "approved") {
    const scope = await policyScopeFor(row.employeeId, row.date.toISOString().slice(0, 10), outcome.tx);
    await outcome.tx.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "id" = ${scope.entityId} AND "tenantId" = ${outcome.tenantId} FOR SHARE`;
    await assertAttendanceOpen(outcome.tx, scope.entityId, row.date.toISOString().slice(0, 10));
  }
  await outcome.tx.attendanceRegularization.update({ where: { id: row.id }, data: { status } });
  if (status === "approved") await enqueue(outcome.tx, { tenantId: outcome.tenantId, type: ATTENDANCE_PROCESS_JOB,
    payload: { from: row.date.toISOString().slice(0, 10), to: row.date.toISOString().slice(0, 10), employeeIds: [row.employeeId], reason: "regularization" },
    idempotencyKey: `regularization:${row.id}` });
  await writeAudit(outcome.tx, { tenantId: outcome.tenantId, actorUserId: outcome.actorUserId, action: `attendance.regularization.${status}`,
    recordType: "AttendanceRegularization", recordId: row.id, reason: outcome.comment ?? undefined,
    diff: { status: { from: row.status, to: status } } });
}
export function registerRegularizationSource() {
  if (isApprovalSourceRegistered("regularization")) return;
  registerApprovalOutcome("regularization", {
    onApproved: (context) => decided(context, "approved"), onRejected: (context) => decided(context, "rejected"),
    onSentBack: (context) => decided(context, "sent_back"), onWithdrawn: (context) => decided(context, "withdrawn"),
  });
}
export async function myRegularizations(employeeId: string, from: string, to: string) {
  const rows = await tenantPrisma.attendanceRegularization.findMany({ where: { employeeId, date: { gte: dateOfIso(from), lte: dateOfIso(to) } }, orderBy: { createdAt: "desc" } });
  return rows.map((row) => ({ id: row.id, date: row.date.toISOString().slice(0, 10), kind: row.kind, reason: row.reason,
    status: row.status, requestedInAt: row.requestedInAt?.toISOString() ?? null, requestedOutAt: row.requestedOutAt?.toISOString() ?? null,
    approvalRequestId: row.approvalRequestId, evidenceDocumentId: row.evidenceDocumentId }));
}

export async function regularizationDetail(id: string, access: Access) {
  const row = await tenantPrisma.attendanceRegularization.findUnique({ where: { id }, include: { evidenceDocument: { select: { id: true, filename: true, status: true } } } });
  if (!row || (access.employeeId !== row.employeeId && !await canReachHistoricalAttendance(access, "attendance:approve", row.employeeId, row.date.toISOString().slice(0, 10)))) {
    throw new AppError(404, "NOT_FOUND", "Request not found");
  }
  const [day, punches, period, policy] = await Promise.all([
    tenantPrisma.attendanceDay.findUnique({ where: { tenantId_employeeId_date: { tenantId: tenantId(), employeeId: row.employeeId, date: row.date } } }),
    tenantPrisma.punchLog.findMany({ where: { employeeId: row.employeeId, punchedAt: { gte: new Date(row.date.getTime() - 12 * 3600000), lt: new Date(row.date.getTime() + 48 * 3600000) } },
      select: { id: true, direction: true, punchedAt: true, reviewFlags: true, distanceBand: true } }),
    regularizationPolicyFor(row.employeeId, row.date.toISOString().slice(0, 10)).then((value) => attendancePeriodFor(row.date.toISOString().slice(0, 10), value.scope.entityId)),
    regularizationPolicyFor(row.employeeId, row.date.toISOString().slice(0, 10)),
  ]);
  const count = await tenantPrisma.attendanceRegularization.count({ where: { employeeId: row.employeeId, date: { gte: dateOfIso(period.start), lte: dateOfIso(period.end) },
    status: { in: ["pending", "sent_back", "approved"] } } });
  return { id: row.id, employeeId: row.employeeId, date: row.date.toISOString().slice(0, 10), kind: row.kind, reason: row.reason,
    requestedInAt: row.requestedInAt?.toISOString() ?? null, requestedOutAt: row.requestedOutAt?.toISOString() ?? null, status: row.status,
    evidence: row.evidenceDocument, currentDay: day ? { status: day.status, explanation: day.explanation, netMinutes: day.netMinutes } : null,
    punches: punches.map((punch) => ({ id: punch.id, direction: punch.direction, at: punch.punchedAt.toISOString(), flags: punch.reviewFlags,
      distanceBand: punch.distanceBand })), period: { start: period.start, end: period.end, count, cap: policy.config.monthlyCap } };
}

export async function regularizationEvidence(id: string, access: Access, actorUserId: string) {
  const row = await tenantPrisma.attendanceRegularization.findUnique({ where: { id }, include: { evidenceDocument: true } });
  if (!row?.evidenceDocument || (access.employeeId !== row.employeeId && !await canReachHistoricalAttendance(access, "attendance:approve", row.employeeId, row.date.toISOString().slice(0, 10)))) {
    throw new AppError(404, "NOT_FOUND", "Evidence not found");
  }
  const document = row.evidenceDocument;
  if (document.status !== "clean") throw new AppError(409, "CONFLICT", "Evidence is not available until scanning finishes");
  await tenantTransaction((tx) => writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.regularization.evidence.view",
    recordType: "Document", recordId: document.id, diff: { regularizationId: { from: null, to: id } } }));
  return getStorageProvider().presignDownload({ key: document.storageKey, filename: document.filename, contentType: document.contentType, expiresInSeconds: 60 });
}
export async function withdrawRegularization(id: string, userId: string, access: Access) {
  return tenantTransaction(async (tx) => {
    const row = await tx.attendanceRegularization.findUnique({ where: { id } });
    if (!row || row.employeeId !== access.employeeId || !row.approvalRequestId) throw new AppError(404, "NOT_FOUND", "Request not found");
    return withdrawApproval(tx, row.approvalRequestId, { userId, access }, null);
  });
}

/** Neutral context for the future dashboard. It never feeds attendance evaluation or eligibility. */
export async function regularizationAdvisoryFor(access: Access, onDate: string) {
  const visible = await resolveVisibleEmployeeIds(access, "attendance:approve");
  const employees = await tenantPrisma.employee.findMany({ where: visible ? { id: { in: visible } } : {}, select: { id: true, name: true, legalEntityId: true } });
  const items: { employeeId: string; employeeName: string; requests: number; workingDays: number; percent: number }[] = [];
  for (const employee of employees) {
    const [period, policy] = await Promise.all([attendancePeriodFor(onDate, employee.legalEntityId), regularizationPolicyFor(employee.id, onDate)]);
    const [requests, workingDays] = await Promise.all([
      tenantPrisma.attendanceRegularization.count({ where: { employeeId: employee.id, date: { gte: dateOfIso(period.start), lte: dateOfIso(period.end) }, status: { not: "withdrawn" } } }),
      tenantPrisma.attendanceDay.count({ where: { employeeId: employee.id, date: { gte: dateOfIso(period.start), lte: dateOfIso(period.end) }, status: { notIn: ["holiday", "weekly_off"] } } }),
    ]);
    const percent = workingDays ? Math.round(requests * 100 / workingDays) : 0;
    if (workingDays && percent >= policy.config.advisoryThresholdPercent) items.push({ employeeId: employee.id, employeeName: employee.name, requests, workingDays, percent });
  }
  return { periodDate: onDate, items, note: "For manager context only; this does not affect pay, attendance or approval." };
}
