// The approvals API behind /api/approvals (spec 37): the inbox, "my requests", one request's detail and history, and
// the four actions. The rules live in the engine (lib/approvals/engine.ts); this file reads, shapes and wraps each
// action in its own transaction. A request the caller may not see — another tenant's included — is a 404.
import {
  APPROVAL_PAGE_SIZE,
  type ApprovalInboxItem,
  type ApprovalInboxQuery,
  type ApprovalInboxResponse,
  type ApprovalPayloadValue,
  type ApprovalPersonRef,
  type ApprovalRequestDetail,
  type ApprovalRequestStatus,
  type ApprovalStepItem,
  type ApprovalStepRowKind,
  type ApprovalStepStatus,
  type MyApprovalItem,
  type MyApprovalsQuery,
  type MyApprovalsResponse,
} from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { canSeeRequest, decideApproval, delegateFor, reassignApproval, withdrawApproval, type ApprovalDecision } from "../../lib/approvals/engine.js";
import { delegatorsOf, isDelegateOn } from "../../lib/approvals/delegation.js";
import { superiorsOf, tenantDay } from "../../lib/approvals/routing.js";
import { AppError } from "../../lib/errors.js";
import type { Access } from "../../lib/access/rbac.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { isLowRiskApprovalType } from "../../lib/approvals/registry.js";

export type ApprovalContext = { tenantId: string; userId: string; access: Access };

const HOUR_MS = 60 * 60 * 1000;

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Request not found");

const hoursBetween = (from: Date, to: Date): number => Math.max(0, Math.floor((to.getTime() - from.getTime()) / HOUR_MS));

const payloadOf = (value: Prisma.JsonValue): Record<string, ApprovalPayloadValue> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, ApprovalPayloadValue>) : {};

/** Display names for users, through the tenant client: the linked employee's name wins. */
const peopleById = async (userIds: Iterable<string | null>): Promise<Map<string, ApprovalPersonRef>> => {
  const ids = [...new Set([...userIds].filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const users = await tenantPrisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, employee: { select: { id: true, name: true } } },
  });
  return new Map(users.map((user) => [user.id, { userId: user.id, employeeId: user.employee?.id ?? null, name: user.employee?.name ?? user.name ?? user.email }]));
};

/** Cursor paging by id over a stable order: the cursor row must be one the same query returns. */
const page = <T extends { id: string }>(rows: T[]): { items: T[]; nextCursor: string | null } => {
  const items = rows.slice(0, APPROVAL_PAGE_SIZE);
  return { items, nextCursor: rows.length > APPROVAL_PAGE_SIZE ? items[items.length - 1]!.id : null };
};

// ─── Inbox ──────────────────────────────────────────────────────────────────────────────────────

const INBOX_INCLUDE = {
  request: {
    select: {
      id: true,
      requestType: true,
      submittedAt: true,
      payload: true,
      requesterEmployeeId: true,
      requesterUserId: true,
      requester: { select: { name: true, code: true } },
    },
  },
} as const satisfies Prisma.ApprovalStepInclude;

/**
 * `pending`: the steps waiting on the caller — and, on the days a delegation covers, on the people who delegated to
 * them (spec 38), marked `onBehalfOf` — oldest first: the PRD §11 inbox query, served by the
 * `(tenantId, resolvedApproverUserId, status, createdAt)` index. `decided`: what they approved, rejected or sent back,
 * newest first (a decision made as a delegate says for whom).
 *
 * A delegated step is left out when the caller could not decide it: it is their own request, or the requester is
 * someone they report to. (The rest of a delegate's eligibility is judged when they act.)
 */
export const listInbox = async (query: ApprovalInboxQuery, ctx: ApprovalContext): Promise<ApprovalInboxResponse> => {
  const typeFilter = query.type ? { request: { requestType: query.type } } : {};
  const cursor = query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {};

  let delegators: string[] = [];
  let superiors = new Set<string>();
  if (query.status === "pending") {
    const { day } = await tenantDay(tenantPrisma, ctx.tenantId);
    delegators = await delegatorsOf(tenantPrisma, ctx.userId, day);
    if (delegators.length > 0 && ctx.access.employeeId) superiors = await superiorsOf(tenantPrisma, ctx.access.employeeId, day);
  }

  const rows =
    query.status === "pending"
      ? await tenantPrisma.approvalStep.findMany({
          where: { resolvedApproverUserId: { in: [ctx.userId, ...delegators] }, status: "pending", ...typeFilter },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: INBOX_INCLUDE,
          take: APPROVAL_PAGE_SIZE + 1,
          ...cursor,
        })
      : await tenantPrisma.approvalStep.findMany({
          where: { actedByUserId: ctx.userId, status: { in: ["approved", "rejected", "sent_back"] }, ...typeFilter },
          orderBy: [{ actedAt: "desc" }, { id: "desc" }],
          include: INBOX_INCLUDE,
          take: APPROVAL_PAGE_SIZE + 1,
          ...cursor,
        });

  const now = new Date();
  // The page is cut before the filter, so a hidden row never makes the next page skip one.
  const raw = rows.slice(0, APPROVAL_PAGE_SIZE);
  const nextCursor = rows.length > APPROVAL_PAGE_SIZE ? raw[raw.length - 1]!.id : null;
  const visible = raw.filter((step) => {
    if (step.resolvedApproverUserId === ctx.userId || step.status !== "pending") return true;
    return step.request.requesterUserId !== ctx.userId && !superiors.has(step.request.requesterEmployeeId);
  });
  const people = await peopleById(visible.map((step) => step.delegatedFromUserId ?? (step.resolvedApproverUserId !== ctx.userId ? step.resolvedApproverUserId : null)));
  return {
    items: visible.map(
      (step): ApprovalInboxItem => {
        const behalfOf = step.status === "pending" ? (step.resolvedApproverUserId !== ctx.userId ? step.resolvedApproverUserId : null) : step.delegatedFromUserId;
        return {
          stepId: step.id,
          requestId: step.request.id,
          requestType: step.request.requestType,
          requester: { employeeId: step.request.requesterEmployeeId, name: step.request.requester.name, code: step.request.requester.code },
          stepIndex: step.index,
          stepStatus: step.status as ApprovalStepStatus,
          submittedAt: step.request.submittedAt.toISOString(),
          waitingSince: step.activatedAt?.toISOString() ?? null,
          ageHours: hoursBetween(step.activatedAt ?? step.createdAt, step.actedAt ?? now),
          dueAt: step.dueAt?.toISOString() ?? null,
          actedAt: step.actedAt?.toISOString() ?? null,
          onBehalfOf: behalfOf ? (people.get(behalfOf) ?? null) : null,
          payload: payloadOf(step.request.payload),
        };
      },
    ),
    nextCursor,
  };
};

// ─── My requests ────────────────────────────────────────────────────────────────────────────────

/** The caller's own requests, newest first, each with who holds it now and for how long (SSP-002). */
export const listMine = async (query: MyApprovalsQuery, ctx: ApprovalContext): Promise<MyApprovalsResponse> => {
  const statusFilter: Prisma.ApprovalRequestWhereInput =
    query.status === "open" ? { closedAt: null } : query.status === "closed" ? { closedAt: { not: null } } : {};
  const rows = await tenantPrisma.approvalRequest.findMany({
    where: { requesterUserId: ctx.userId, ...statusFilter },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    include: { steps: { where: { status: "pending" }, select: { resolvedApproverUserId: true, activatedAt: true, dueAt: true, round: true } } },
    take: APPROVAL_PAGE_SIZE + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });

  const { items, nextCursor } = page(rows);
  const holders = items.map((row) => row.steps.find((step) => step.round === row.round) ?? null);
  const people = await peopleById(holders.map((step) => step?.resolvedApproverUserId ?? null));
  const now = new Date();
  return {
    items: items.map((row, i): MyApprovalItem => {
      const holder = holders[i];
      return {
        id: row.id,
        requestType: row.requestType,
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        status: row.status as ApprovalRequestStatus,
        submittedAt: row.submittedAt.toISOString(),
        closedAt: row.closedAt?.toISOString() ?? null,
        currentApprover: holder?.resolvedApproverUserId ? (people.get(holder.resolvedApproverUserId) ?? null) : null,
        waitingSince: holder?.activatedAt?.toISOString() ?? null,
        ageHours: holder?.activatedAt ? hoursBetween(holder.activatedAt, now) : null,
        dueAt: holder?.dueAt?.toISOString() ?? null,
      };
    }),
    nextCursor,
  };
};

// ─── One request ────────────────────────────────────────────────────────────────────────────────

export const getRequest = async (id: string, ctx: ApprovalContext): Promise<ApprovalRequestDetail> => {
  const row = await tenantPrisma.approvalRequest.findUnique({
    where: { id },
    include: { steps: true, requester: { select: { name: true, code: true } } },
  });
  if (!row || !(await canSeeRequest(tenantPrisma, ctx.access, row, row.steps))) throw notFound();

  const steps = [...row.steps].sort((a, b) => a.round - b.round || a.index - b.index || a.createdAt.getTime() - b.createdAt.getTime());
  const pending = steps.find((step) => step.round === row.round && step.status === "pending");
  const isOpen = row.closedAt === null;

  // The caller may decide the pending step as the approver it is resolved to, or — on the days a delegation covers —
  // for that approver ("acting for", spec 38). The cheap date check comes first; the full eligibility only if it passes.
  const approverId = pending?.resolvedApproverUserId ?? null;
  let actingForUserId: string | null = null;
  if (isOpen && row.status === "pending" && approverId && approverId !== ctx.userId) {
    const { day } = await tenantDay(tenantPrisma, ctx.tenantId);
    if (await isDelegateOn(tenantPrisma, approverId, ctx.userId, day)) {
      actingForUserId = await tenantTransaction((tx) => delegateFor(tx, row.id, ctx.userId));
    }
  }
  const people = await peopleById([...steps.flatMap((step) => [step.resolvedApproverUserId, step.actedByUserId, step.delegatedFromUserId]), actingForUserId]);
  const mine =
    isOpen &&
    row.status === "pending" &&
    (actingForUserId !== null ||
      (approverId === ctx.userId && (await canReachEmployee(tenantPrisma, ctx.access, "approval:act", row.requesterEmployeeId))));
  const canReassign =
    isOpen &&
    row.status === "pending" &&
    pending !== undefined &&
    (await canReachEmployee(tenantPrisma, ctx.access, "approval:configure", row.requesterEmployeeId));

  return {
    id: row.id,
    requestType: row.requestType,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    status: row.status as ApprovalRequestStatus,
    requester: { employeeId: row.requesterEmployeeId, userId: row.requesterUserId, name: row.requester.name, code: row.requester.code },
    round: row.round,
    currentStep: row.currentStep,
    chainVersion: row.chainVersion,
    submittedAt: row.submittedAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    payload: payloadOf(row.payload),
    steps: steps.map(
      (step): ApprovalStepItem => ({
        id: step.id,
        round: step.round,
        index: step.index,
        kind: step.kind as ApprovalStepRowKind,
        status: step.status as ApprovalStepStatus,
        approver: step.resolvedApproverUserId ? (people.get(step.resolvedApproverUserId) ?? null) : null,
        actedBy: step.actedByUserId ? (people.get(step.actedByUserId) ?? null) : null,
        actedAt: step.actedAt?.toISOString() ?? null,
        comment: step.comment,
        note: step.note,
        activatedAt: step.activatedAt?.toISOString() ?? null,
        dueAt: step.dueAt?.toISOString() ?? null,
        escalatedFromStepId: step.escalatedFromStepId,
        delegatedFromUserId: step.delegatedFromUserId,
        delegatedFrom: step.delegatedFromUserId ? (people.get(step.delegatedFromUserId) ?? null) : null,
      }),
    ),
    can: { approve: mine, reject: mine, sendBack: mine, withdraw: isOpen && row.requesterUserId === ctx.userId, reassign: canReassign },
    actingFor: actingForUserId ? (people.get(actingForUserId) ?? null) : null,
  };
};

// ─── Actions ────────────────────────────────────────────────────────────────────────────────────

export const decide = async (id: string, decision: ApprovalDecision, comment: string | null, ctx: ApprovalContext): Promise<ApprovalRequestDetail> => {
  await tenantTransaction((tx) => decideApproval(tx, id, { userId: ctx.userId, access: ctx.access }, decision, comment));
  return getRequest(id, ctx);
};

/** APR-007 mechanism. Every selected request is validated and decided in one transaction, so a failed item rolls back the batch. */
export const bulkApprove = async (requestIds: string[], comment: string | null, ctx: ApprovalContext) =>
  tenantTransaction(async (tx) => {
    const requests = await tx.approvalRequest.findMany({ where: { id: { in: requestIds } }, select: { id: true, requestType: true } });
    if (requests.length !== requestIds.length) throw notFound();
    const unsafe = requests.find((request) => !isLowRiskApprovalType(request.requestType));
    if (unsafe) throw new AppError(400, "VALIDATION_ERROR", `Bulk approval is unavailable for ${unsafe.requestType} requests`);
    const results = [];
    for (const requestId of requestIds) {
      results.push(await decideApproval(tx, requestId, { userId: ctx.userId, access: ctx.access }, "approve", comment));
    }
    return { items: results };
  });

export const withdraw = async (id: string, comment: string | null, ctx: ApprovalContext): Promise<ApprovalRequestDetail> => {
  await tenantTransaction((tx) => withdrawApproval(tx, id, { userId: ctx.userId, access: ctx.access }, comment));
  return getRequest(id, ctx);
};

export const reassign = async (id: string, toUserId: string, reason: string, ctx: ApprovalContext): Promise<ApprovalRequestDetail> => {
  await tenantTransaction((tx) => reassignApproval(tx, id, { userId: ctx.userId, access: ctx.access }, toUserId, reason));
  return getRequest(id, ctx);
};
