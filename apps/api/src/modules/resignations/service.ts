import { Prisma } from "../../generated/prisma/client.js";
import type { Access } from "../../lib/access/rbac.js";
import { can } from "../../lib/access/rbac.js";
import { assertNotOwnRecord, canReachEmployee } from "../../lib/access/scope.js";
import { loadAccess } from "../../lib/access/access.js";
import { writeAudit } from "../../lib/audit.js";
import { chainInForce, publishApprovalChain } from "../../lib/approvals/chains.js";
import { canSeeRequest, delegateFor, submitApproval, withdrawApproval, resubmitApproval } from "../../lib/approvals/engine.js";
import { isApprovalSourceRegistered, registerApprovalOutcome, type ApprovalOutcomeContext } from "../../lib/approvals/registry.js";
import { assertResignationChain } from "../../lib/approvals/resignation-chain.js";
import { dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { calculateNotice } from "../../lib/notice-calculation.js";
import { notify, resolveUsersWithPermission } from "../../lib/notify/notify.js";
import { resolvePolicy } from "../../lib/policy/resolve.js";
import { noticeDurationSchema, type NoticeDuration, type NoticePeriod } from "../../lib/policy/types/notice-period.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { recordEmploymentEventInTransaction } from "../core-hr/employment-history-service.js";
import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";

export type ResignationContext = { tenantId: string; userId: string; access: Access };
export type SubmitInput = { category: string; reason: string; preferredLastWorkingDay?: string | null; requestedDecision?: "none" | "waiver" | "buyout" };
export type AcceptanceInput = { agreedLastWorkingDay: string; adjustmentReason?: string | null; finalDecision: "none" | "waiver" | "buyout" | "declined" };

const missing = () => new AppError(404, "NOT_FOUND", "Resignation not found");
const conflict = (message: string) => new AppError(409, "CONFLICT", message);
const employeeIdOf = (ctx: ResignationContext): string => {
  if (!ctx.access.employeeId || can(ctx.access, "resignation:submit") === "none") throw new AppError(403, "FORBIDDEN", "Only an employee may submit their own resignation");
  return ctx.access.employeeId;
};
const rowView = (row: Prisma.ResignationGetPayload<{ include: { employee: { include: { manager: true } } } }>) => ({
  id: row.id, employee: { id: row.employee.id, name: row.employee.name, code: row.employee.code,
    legalEntityId: row.employee.legalEntityId, branchId: row.employee.branchId, departmentId: row.employee.departmentId },
  manager: row.employee.manager ? { id: row.employee.manager.id, name: row.employee.manager.name } : null,
  category: row.category, reason: row.reason, submittedOn: isoDateOf(row.submittedOn),
  preferredLastWorkingDay: row.preferredLastWorkingDay ? isoDateOf(row.preferredLastWorkingDay) : null,
  proposedLastWorkingDay: isoDateOf(row.proposedLastWorkingDay),
  agreedLastWorkingDay: row.agreedLastWorkingDay ? isoDateOf(row.agreedLastWorkingDay) : null,
  notice: { length: row.noticeLength, unit: row.noticeUnit, source: row.noticeSource,
    policyVersionId: row.policyVersionId, policyVersion: row.policyVersion, shortfallDays: row.shortfallDays },
  requestedDecision: row.requestedDecision, finalDecision: row.finalDecision,
  adjustmentReason: row.adjustmentReason, status: row.status, approvalRequestId: row.approvalRequestId,
  exitEmploymentEventId: row.exitEmploymentEventId,
  createdAt: row.createdAt.toISOString(), decidedAt: row.decidedAt?.toISOString() ?? null,
});
const include = { employee: { include: { manager: true } } } as const;

const tenantDay = async (tx: TenantTransactionClient, tenantId: string) => {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  return todayInTimeZone(tenant.timezone);
};

const noticeFor = async (tx: TenantTransactionClient, employeeId: string, tenantId: string) => {
  const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: {
    id: true, status: true, legalEntityId: true, branchId: true, managerId: true,
    probationEndDate: true, noticePeriodOverride: true, user: { select: { id: true } },
  } });
  if (!employee || employee.status !== "active") throw missing();
  const day = await tenantDay(tx, tenantId);
  const policy = await resolvePolicy(tenantId, "notice_period", { entityId: employee.legalEntityId, branchId: employee.branchId }, day, tx);
  const parsedOverride = employee.noticePeriodOverride === null ? null : noticeDurationSchema.parse(employee.noticePeriodOverride);
  return { employee, day, policy: policy as typeof policy & { config: NoticePeriod },
    probation: !!employee.probationEndDate && isoDateOf(employee.probationEndDate) >= day, override: parsedOverride };
};

export const previewMyNotice = (ctx: ResignationContext, preferredLastWorkingDay?: string | null) =>
  tenantTransaction(async (tx) => {
    const { day, policy, probation, override } = await noticeFor(tx, employeeIdOf(ctx), ctx.tenantId);
    if (preferredLastWorkingDay && preferredLastWorkingDay <= day) {
      throw new AppError(400, "VALIDATION_ERROR", "Preferred last working day must be after submission", "preferredLastWorkingDay");
    }
    const calculation = calculateNotice({ submittedOn: day, policy, probation, contractOverride: override, preferredLastWorkingDay });
    if (!calculation) throw conflict("No notice period is configured for this employee. Ask HR to publish a notice policy or set a contract override.");
    return calculation;
  });

export const listMine = async (ctx: ResignationContext) => {
  const employeeId = employeeIdOf(ctx);
  const rows = await tenantPrisma.resignation.findMany({ where: { employeeId }, include, orderBy: { createdAt: "desc" } });
  return { items: rows.map(rowView) };
};

const ensureDefaultChain = async (tx: TenantTransactionClient, ctx: ResignationContext, day: string) => {
  const chain = await chainInForce(tx, "resignation", day);
  if (chain) { assertResignationChain(chain.steps); return; }
  // The company default only (feature 47): a department override never stands in for a missing company default.
  const any = await tx.approvalChain.findFirst({ where: { requestType: "resignation", departmentId: null }, select: { id: true } });
  if (any) throw conflict("No resignation approval chain is in force today. Ask HR to publish one.");
  await publishApprovalChain(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId }, {
    requestType: "resignation", steps: [{ kind: "reporting_manager", level: 1 }, { kind: "role", roleCode: "hr_admin" }],
    effectiveFrom: day, changeReason: "Initial Spec 47 manager and HR chain",
  });
};

export const submit = async (input: SubmitInput, ctx: ResignationContext) => {
  const employeeId = employeeIdOf(ctx);
  let id: string;
  try {
    id = await tenantTransaction(async (tx) => {
      const { employee, day, policy, probation, override } = await noticeFor(tx, employeeId, ctx.tenantId);
      const calculation = calculateNotice({ submittedOn: day, policy, probation, contractOverride: override,
        preferredLastWorkingDay: input.preferredLastWorkingDay });
      if (!calculation) throw conflict("No notice period is configured for this employee. Ask HR to configure it.");
      if (input.preferredLastWorkingDay && input.preferredLastWorkingDay <= day) {
        throw new AppError(400, "VALIDATION_ERROR", "Preferred last working day must be after submission", "preferredLastWorkingDay");
      }
      if (input.requestedDecision && input.requestedDecision !== "none" && calculation.shortfallDays === 0) {
        throw new AppError(400, "VALIDATION_ERROR", "Waiver or buyout requires a notice shortfall", "requestedDecision");
      }
      // An accepted resignation stays in force until its exit applies; a second one could never be accepted.
      if (await tx.employmentEvent.findFirst({ where: { employeeId, type: "exit", appliedAt: null }, select: { id: true } })) {
        throw conflict("An exit is already scheduled for you, so a new resignation cannot be submitted");
      }
      await ensureDefaultChain(tx, ctx, day);
      const row = await tx.resignation.create({ data: {
        tenantId: ctx.tenantId, employeeId, requesterUserId: ctx.userId, submittedOn: dateOfIso(day),
        category: input.category, reason: input.reason,
        preferredLastWorkingDay: input.preferredLastWorkingDay ? dateOfIso(input.preferredLastWorkingDay) : null,
        proposedLastWorkingDay: dateOfIso(calculation.proposedLastWorkingDay),
        noticeLength: calculation.duration.length, noticeUnit: calculation.duration.unit,
        noticeSource: calculation.source.kind, policyVersionId: calculation.source.policyVersionId,
        policyVersion: calculation.source.policyVersion, shortfallDays: calculation.shortfallDays,
        requestedDecision: input.requestedDecision ?? "none",
      } });
      const approval = await submitApproval(tx, { requestType: "resignation", sourceType: "resignation", sourceId: row.id,
        requester: { userId: ctx.userId, employeeId }, payload: { category: row.category, shortfallDays: row.shortfallDays } });
      await tx.resignation.update({ where: { id: row.id }, data: { approvalRequestId: approval.requestId } });
      const manager = employee.managerId
        ? await tx.employee.findUnique({ where: { id: employee.managerId }, select: { user: { select: { id: true } } } }) : null;
      const hrUsers = await resolveUsersWithPermission(tx, "resignation:manage");
      const visibleHr: string[] = [];
      for (const userId of hrUsers) {
        const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
        if (user && await canReachEmployee(tx, await loadAccess(tx, user), "resignation:manage", employeeId)) visibleHr.push(userId);
      }
      const recipients = [...new Set([manager?.user?.id, ...visibleHr].filter((id): id is string => !!id && id !== approval.pendingApproverUserId && id !== ctx.userId))];
      if (recipients.length) await notify(tx, { tenantId: ctx.tenantId, type: "NT-21", recipients,
        data: { employeeName: (await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { name: true } })).name },
        link: `/requests/${approval.requestId}` });
      await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "resignation.submit",
        recordType: "Resignation", recordId: row.id, diff: { status: { from: null, to: "pending" },
          proposedLastWorkingDay: { from: null, to: calculation.proposedLastWorkingDay }, noticeSource: { from: null, to: calculation.source.kind } } });
      return row.id;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw conflict("This employee already has an open resignation");
    throw err;
  }
  return getMine(id, ctx);
};

export const getMine = async (id: string, ctx: ResignationContext) => {
  const row = await tenantPrisma.resignation.findFirst({ where: { id, employeeId: employeeIdOf(ctx) }, include });
  if (!row) throw missing();
  return rowView(row);
};

export const withdraw = async (id: string, ctx: ResignationContext) => {
  await tenantTransaction(async (tx) => {
    const row = await tx.resignation.findFirst({ where: { id, employeeId: employeeIdOf(ctx) } });
    if (!row) throw missing();
    if (row.status !== "pending" && row.status !== "sent_back") throw conflict("An accepted or closed resignation cannot be withdrawn");
    if (!row.approvalRequestId) throw new Error("Resignation has no approval request");
    // NT-21-WITHDRAWN is sent by the onWithdrawn handler, so a withdrawal from the Requests screen tells them too.
    await withdrawApproval(tx, row.approvalRequestId, { userId: ctx.userId, access: ctx.access }, null);
  });
  return getMine(id, ctx);
};

const notifyWithdrawn = async (tx: TenantTransactionClient, tenantId: string, actorUserId: string,
  row: { employeeId: string; approvalRequestId: string | null }) => {
  const employee = await tx.employee.findUniqueOrThrow({ where: { id: row.employeeId }, select: {
    name: true, manager: { select: { user: { select: { id: true } } } },
  } });
  const hrUsers = await resolveUsersWithPermission(tx, "resignation:manage");
  const recipients: string[] = [];
  for (const userId of [employee.manager?.user?.id, ...hrUsers]) {
    if (!userId || userId === actorUserId || recipients.includes(userId)) continue;
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
    if (user && (userId === employee.manager?.user?.id || await canReachEmployee(tx, await loadAccess(tx, user), "resignation:manage", row.employeeId))) recipients.push(userId);
  }
  if (recipients.length) await notify(tx, { tenantId, type: "NT-21-WITHDRAWN", recipients,
    data: { employeeName: employee.name }, link: `/requests/${row.approvalRequestId}` });
};

export const resubmit = async (id: string, ctx: ResignationContext) => {
  await tenantTransaction(async (tx) => {
    const row = await tx.resignation.findFirst({ where: { id, employeeId: employeeIdOf(ctx) } });
    if (!row) throw missing();
    if (row.status !== "sent_back" || !row.approvalRequestId) throw conflict("Only a returned resignation can be resubmitted");
    await resubmitApproval(tx, row.approvalRequestId, { userId: ctx.userId, employeeId: row.employeeId },
      { category: row.category, shortfallDays: row.shortfallDays });
    await tx.resignation.update({ where: { id }, data: { status: "pending" } });
    await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "resignation.resubmit",
      recordType: "Resignation", recordId: id, diff: { status: { from: "sent_back", to: "pending" } } });
  });
  return getMine(id, ctx);
};

export const listManaged = async (ctx: ResignationContext, filters: {
  legalEntityId?: string; branchId?: string; departmentId?: string; month?: string; status?: "open" | "accepted";
}) => {
  if (can(ctx.access, "resignation:manage") === "none") throw new AppError(403, "FORBIDDEN", "Resignation management permission required");
  const rows = await tenantPrisma.resignation.findMany({ where: {
    employee: { legalEntityId: filters.legalEntityId, branchId: filters.branchId, departmentId: filters.departmentId },
    status: filters.status === "accepted" ? "accepted" : filters.status === "open" ? { in: ["pending", "sent_back"] } : undefined,
    submittedOn: filters.month ? { gte: dateOfIso(`${filters.month}-01`), lt: new Date(Date.UTC(Number(filters.month.slice(0, 4)), Number(filters.month.slice(5, 7)), 1)) } : undefined,
  }, include, orderBy: { createdAt: "desc" } });
  const visible = [];
  for (const row of rows) if (await canReachEmployee(tenantPrisma, ctx.access, "resignation:manage", row.employeeId)) visible.push(rowView(row));
  const tenant = await tenantPrisma.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { timezone: true } });
  return { items: visible, today: todayInTimeZone(tenant.timezone) };
};

export const getManaged = async (id: string, ctx: ResignationContext) => {
  const row = await tenantPrisma.resignation.findUnique({ where: { id }, include });
  if (!row || !(await canReachEmployee(tenantPrisma, ctx.access, "resignation:manage", row.employeeId))) throw missing();
  return rowView(row);
};

export const getForApproval = async (approvalRequestId: string, ctx: ResignationContext) => {
  const request = await tenantPrisma.approvalRequest.findUnique({ where: { id: approvalRequestId }, include: { steps: true } });
  if (!request || request.requestType !== "resignation" || !(await canSeeRequest(tenantPrisma, ctx.access, request, request.steps))) throw missing();
  const row = await tenantPrisma.resignation.findUnique({ where: { id: request.sourceId }, include });
  if (!row || row.approvalRequestId !== request.id) throw missing();
  return rowView(row);
};

export const prepareAcceptance = async (id: string, input: AcceptanceInput, ctx: ResignationContext) => {
  await tenantTransaction(async (tx) => {
    const row = await tx.resignation.findUnique({ where: { id } });
    if (!row || !(await canReachEmployee(tx, ctx.access, "resignation:manage", row.employeeId))) throw missing();
    // PLT-004: the agreed exit terms of a protected administrator are set only by someone with authority over them —
    // the same rule the final acceptance applies when it records the exit.
    await assertMayChangeEmployeeAccount(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId }, row.employeeId, "set the exit terms of");
    if (row.status !== "pending" || !row.approvalRequestId) throw conflict("This resignation is not awaiting acceptance");
    const request = await tx.approvalRequest.findUnique({ where: { id: row.approvalRequestId }, include: { steps: true } });
    const active = request?.steps.find((step) => step.round === request.round && step.status === "pending");
    if (!request || request.status !== "pending" || !active || active.index !== (request.chainSnapshot as unknown[]).length - 1) {
      throw conflict("The final HR approval step has not been reached");
    }
    if (active.resolvedApproverUserId !== ctx.userId && !(await delegateFor(tx, request.id, ctx.userId))) {
      throw new AppError(403, "FORBIDDEN", "Only the current HR approver or their delegate may prepare acceptance");
    }
    const proposed = isoDateOf(row.proposedLastWorkingDay);
    if (input.agreedLastWorkingDay < await tenantDay(tx, ctx.tenantId)) {
      throw new AppError(400, "VALIDATION_ERROR", "The agreed last working day cannot be in the past", "agreedLastWorkingDay");
    }
    if (input.agreedLastWorkingDay !== proposed && !input.adjustmentReason?.trim()) {
      throw new AppError(400, "VALIDATION_ERROR", "Explain the change to the proposed last working day", "adjustmentReason");
    }
    if (row.requestedDecision === "none" && input.finalDecision !== "none") {
      throw new AppError(400, "VALIDATION_ERROR", "No waiver or buyout was requested", "finalDecision");
    }
    if (row.requestedDecision !== "none" && input.finalDecision !== row.requestedDecision && input.finalDecision !== "declined") {
      throw new AppError(400, "VALIDATION_ERROR", "Decide the requested waiver or buyout, or decline it", "finalDecision");
    }
    // The shortfall the settlement sees is the notice not served: proposed day minus the day HR agrees.
    const shortfallDays = Math.max(0, Math.round((dateOfIso(proposed).getTime() - dateOfIso(input.agreedLastWorkingDay).getTime()) / 86_400_000));
    await tx.resignation.update({ where: { id }, data: { agreedLastWorkingDay: dateOfIso(input.agreedLastWorkingDay),
      adjustmentReason: input.adjustmentReason?.trim() || null, finalDecision: input.finalDecision, shortfallDays } });
    await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "resignation.prepare_acceptance",
      recordType: "Resignation", recordId: id,
      diff: { agreedLastWorkingDay: { from: row.agreedLastWorkingDay ? isoDateOf(row.agreedLastWorkingDay) : null, to: input.agreedLastWorkingDay },
        finalDecision: { from: row.finalDecision, to: input.finalDecision },
        ...(row.shortfallDays !== shortfallDays ? { shortfallDays: { from: row.shortfallDays, to: shortfallDays } } : {}) },
      reason: input.adjustmentReason ?? undefined });
  });
  return getManaged(id, ctx);
};

const outcomeStatus = async (outcome: ApprovalOutcomeContext, status: "rejected" | "sent_back" | "withdrawn") => {
  const row = await outcome.tx.resignation.findUniqueOrThrow({ where: { id: outcome.request.sourceId } });
  await outcome.tx.resignation.update({ where: { id: row.id }, data: { status, decidedAt: status === "sent_back" ? null : new Date() } });
  await writeAudit(outcome.tx, { tenantId: outcome.tenantId, actorUserId: outcome.actorUserId,
    action: { rejected: "resignation.rejected", sent_back: "resignation.sent_back", withdrawn: "resignation.withdrawn" }[status], recordType: "Resignation", recordId: row.id,
    diff: { status: { from: row.status, to: status } }, reason: outcome.comment ?? undefined });
  if (status === "withdrawn") await notifyWithdrawn(outcome.tx, outcome.tenantId, outcome.actorUserId, row);
};

const accept = async (outcome: ApprovalOutcomeContext) => {
  const { tx, request, tenantId, actorUserId } = outcome;
  const row = await tx.resignation.findUniqueOrThrow({ where: { id: request.sourceId } });
  if (!row.agreedLastWorkingDay || !row.finalDecision) throw conflict("HR must set the agreed day and waiver decision before acceptance");
  const user = await tx.user.findUniqueOrThrow({ where: { id: actorUserId }, select: { id: true, employeeId: true } });
  const access = await loadAccess(tx, user);
  if (!(await canReachEmployee(tx, access, "resignation:manage", row.employeeId))) throw new AppError(403, "FORBIDDEN", "Final acceptance requires HR resignation management permission");
  const existingExit = await tx.employmentEvent.findFirst({ where: { employeeId: row.employeeId, type: "exit", appliedAt: null }, select: { id: true } });
  if (existingExit) throw conflict("An exit is already scheduled for this employee");
  const event = await recordEmploymentEventInTransaction(tx, row.employeeId, {
    type: "exit", effectiveDate: isoDateOf(row.agreedLastWorkingDay), reason: `Accepted resignation ${row.id}`,
    changes: {}, applyFromNextOpenPeriod: false,
  }, { tenantId, actorUserId, access }, null);
  await tx.resignation.update({ where: { id: row.id }, data: { status: "accepted", exitEmploymentEventId: event.id, decidedAt: new Date() } });
  await writeAudit(tx, { tenantId, actorUserId, action: "resignation.accept", recordType: "Resignation", recordId: row.id,
    diff: { status: { from: row.status, to: "accepted" }, exitEmploymentEventId: { from: null, to: event.id } } });
};

export const registerResignationSource = () => {
  if (isApprovalSourceRegistered("resignation")) return;
  registerApprovalOutcome("resignation", { onApproved: accept,
    onRejected: (outcome) => outcomeStatus(outcome, "rejected"),
    onSentBack: (outcome) => outcomeStatus(outcome, "sent_back"),
    onWithdrawn: (outcome) => outcomeStatus(outcome, "withdrawn") });
};

/**
 * The caller's own applicable contract notice, read-only: the company default for their stage, any employee-specific
 * override, and which of the two applies. Read from the same rules as a resignation, so the two never disagree.
 */
export const getMyNoticeTerm = (ctx: ResignationContext) =>
  tenantTransaction(async (tx) => {
    const { policy, probation, override } = await noticeFor(tx, employeeIdOf(ctx), ctx.tenantId);
    const companyDefault = policy.config[probation ? "probation" : "confirmed"] ?? null;
    const duration = override ?? companyDefault;
    const source = override ? "contract" : companyDefault && policy.versionId ? "policy" : null;
    return { duration, source, policyVersion: source === "policy" ? policy.version : null, companyDefault, override };
  });

export const updateOverride = async (employeeId: string, duration: NoticeDuration | null, ctx: ResignationContext) => {
  // An employee never changes their own contract term, whatever their grant reaches (HR included).
  assertNotOwnRecord(ctx.access, employeeId);
  await tenantTransaction(async (tx) => {
    if (!(await canReachEmployee(tx, ctx.access, "resignation:manage", employeeId))) throw missing();
    // PLT-004: a protected administrator's contract notice term is changed only by someone with authority over them.
    await assertMayChangeEmployeeAccount(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId }, employeeId, "change the notice period of");
    const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { noticePeriodOverride: true } });
    if (!employee) throw missing();
    const previous = employee.noticePeriodOverride;
    await tx.employee.update({ where: { id: employeeId }, data: { noticePeriodOverride: duration === null ? Prisma.JsonNull : duration as Prisma.InputJsonValue } });
    await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "employee.notice_override_update",
      recordType: "Employee", recordId: employeeId, diff: { noticePeriodOverride: { from: previous, to: duration } } });
  });
  return { duration };
};

export const getEmployeeOverride = async (employeeId: string, ctx: ResignationContext) => {
  if (!(await canReachEmployee(tenantPrisma, ctx.access, "resignation:manage", employeeId))) throw missing();
  const employee = await tenantPrisma.employee.findUnique({ where: { id: employeeId }, select: { noticePeriodOverride: true } });
  if (!employee) throw missing();
  return { duration: employee.noticePeriodOverride === null ? null : noticeDurationSchema.parse(employee.noticePeriodOverride) };
};
