// The approval engine (spec 37; PRD §6.2): submit a request, route it step by step, record each decision, and hand the
// final outcome to the module that owns the record. Every function takes the CALLER'S transaction, like `writeAudit`,
// `enqueue` and `notify`: a request, its steps, its notices, its audit rows and the downstream change commit together
// or not at all.
//
// The life of a request:
//   submit   → the chain in force today is copied onto the request; every step is resolved NOW from the live hierarchy
//              (a step whose condition does not match is `skipped`; one nobody can take is `escalated` to HR, with an
//              alert); the first open step becomes `pending` and its approver is told (NT-01).
//   approve  → the next `waiting` step becomes `pending` (its approver re-checked first: someone who left since is
//              replaced by their own manager, else HR); after the last one the request is `approved` and the source
//              module's `onApproved` runs in the same transaction.
//   reject / send back → a comment is required; the remaining steps are cancelled; the requester is told (NT-04).
//              Sent back is still open: the requester edits and resubmits the same request (a new round of steps).
//   withdraw → the requester only; every open step is cancelled.
// Each action locks the request row first, so two decisions on one step never both win: the second sees the step
// already decided and gets a 409.
import type { ApprovalChainStep } from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { SYSTEM_ACTOR, writeAudit, type AuditDiff } from "../audit.js";
import { AppError } from "../errors.js";
import { can, resolvedGrant, type Access } from "../access/rbac.js";
import { canReachEmployee } from "../access/scope.js";
import { loadAccess } from "../access/access.js";
import { notify } from "../notify/notify.js";
import { getTenantContext, type TenantTransactionClient } from "../tenant-scope.js";
import { applicableChain, DEPARTMENT_SCOPED_TYPES, noChainError, parseChainSteps } from "./chains.js";
import { resignationChainProblem } from "./resignation-chain.js";
import { cleanPayload, conditionMatches, describeCondition, isApprovalTypeName, requestTypeLabel, type ApprovalPayload } from "./conditions.js";
import { delegatesOf, isDelegateOn } from "./delegation.js";
import { reminderMarks, slaAction, type SlaReminderPercent } from "./sla-rules.js";
import { getApprovalOutcome, isApprovalSourceRegistered, type ApprovalOutcomeHandlers } from "./registry.js";
import {
  buildRoutingContext,
  delegateIneligibility,
  hrCandidateUserIds,
  ineligibility,
  loadPerson,
  resolveHrApprover,
  resolveReplacementAbove,
  resolveStepApprover,
  stillEligible,
  tenantDay,
  type Approver,
  type Requester,
  type RoutingContext,
} from "./routing.js";

type Db = TenantTransactionClient;

export type ApprovalActor = { userId: string; access: Access };

const HOUR_MS = 60 * 60 * 1000;

const requestNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Request not found");

const currentTenantId = (): string => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("The approval engine runs inside a tenant context");
  return tenantId;
};

type RequestRow = Prisma.ApprovalRequestGetPayload<{ include: { steps: true } }>;
type StepRow = RequestRow["steps"][number];

const payloadOf = (row: Pick<RequestRow, "payload">): ApprovalPayload => (row.payload ?? {}) as ApprovalPayload;

/** The step definitions a request was submitted with — never the chain as it is now. */
const snapshotOf = (row: Pick<RequestRow, "chainSnapshot">): ApprovalChainStep[] => parseChainSteps(row.chainSnapshot);

const slaOf = (snapshot: readonly ApprovalChainStep[], index: number): number | undefined => snapshot[index]?.slaHours;

const dueFrom = (now: Date, slaHours: number | undefined): Date | null => (slaHours ? new Date(now.getTime() + slaHours * HOUR_MS) : null);

const orderSteps = (steps: readonly StepRow[]): StepRow[] =>
  [...steps].sort((a, b) => a.round - b.round || a.index - b.index || a.createdAt.getTime() - b.createdAt.getTime());

/** Users who already hold (or decided) another step of the round — nobody approves two steps (APR-002). */
const takenInRound = (steps: readonly StepRow[], round: number, except?: string): Set<string> => {
  const taken = new Set<string>();
  for (const step of steps) {
    if (step.round !== round || step.id === except) continue;
    if (step.status === "approved" && step.actedByUserId) taken.add(step.actedByUserId);
    // Whoever a delegate covered for has, in effect, approved that step too.
    if (step.status === "approved" && step.delegatedFromUserId) taken.add(step.delegatedFromUserId);
    if ((step.status === "waiting" || step.status === "pending") && step.resolvedApproverUserId) taken.add(step.resolvedApproverUserId);
  }
  return taken;
};

const displayName = async (tx: Db, userId: string): Promise<string> => {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true, email: true, employee: { select: { name: true } } } });
  return user?.employee?.name ?? user?.name ?? user?.email ?? "Someone";
};

const requesterName = async (tx: Db, employeeId: string): Promise<string> =>
  (await tx.employee.findUnique({ where: { id: employeeId }, select: { name: true } }))?.name ?? "An employee";

const linkTo = (requestId: string): string => `/requests/${requestId}`;

// ─── Notices ────────────────────────────────────────────────────────────────────────────────────

/**
 * The delegates who may decide for `approverUserId` today and are eligible for this request (spec 38): told alongside
 * the approver. The notice carries only the requester's name and the type — what the delegator could see — and a link;
 * the delegate's own access need not reach the requester, so it is not checked against their own scope.
 */
const eligibleDelegates = async (rc: RoutingContext, approverUserId: string): Promise<string[]> => {
  const eligible: string[] = [];
  for (const delegateUserId of await delegatesOf(rc.tx, approverUserId, rc.day)) {
    if (!(await delegateIneligibility(rc, delegateUserId, approverUserId, new Set()))) eligible.push(delegateUserId);
  }
  return eligible;
};

/**
 * NT-01 to the approver now holding the request, and to anyone covering for them: a link, the requester's name and the
 * type — nothing else.
 */
const tellApprover = async (tx: Db, rc: RoutingContext, request: Pick<RequestRow, "id" | "requestType" | "requesterEmployeeId" | "tenantId">, approverUserId: string) => {
  const data = { requesterName: await requesterName(tx, request.requesterEmployeeId), requestType: requestTypeLabel(request.requestType) };
  await notify(tx, {
    tenantId: request.tenantId,
    type: "NT-01",
    recipients: [approverUserId],
    data,
    link: linkTo(request.id),
    visibility: { permission: "approval:act", employeeId: request.requesterEmployeeId },
  });
  const delegates = await eligibleDelegates(rc, approverUserId);
  if (delegates.length > 0) {
    await notify(tx, { tenantId: request.tenantId, type: "NT-01", recipients: delegates, data, link: linkTo(request.id) });
  }
};

/** NT-04 to the requester, with the reason on a rejection or a send-back. */
const tellRequester = async (
  tx: Db,
  tenantId: string,
  request: Pick<RequestRow, "id" | "requestType" | "requesterUserId">,
  decision: "approved" | "rejected" | "sent back",
  decidedByUserId: string,
  reason: string | null,
  decidedByLabel: string | null = null,
) => {
  await notify(tx, {
    tenantId,
    type: "NT-04",
    recipients: [request.requesterUserId],
    data: { requestType: requestTypeLabel(request.requestType), decision, decidedBy: decidedByLabel ?? (await displayName(tx, decidedByUserId)), reason },
    link: linkTo(request.id),
  });
};

/**
 * The alert a step with no eligible approver raises (PRD §6.2: "the request escalates to HR and an alert is raised"),
 * to everyone who could be HR for it. NT-24 is the catalogue's alert for "something the system does for your company
 * failed"; it names no person, only the step and the type.
 */
const raiseNoApproverAlert = async (tx: Db, tenantId: string, request: Pick<RequestRow, "id" | "requestType">, stepNumber: number) => {
  await notify(tx, {
    tenantId,
    type: "NT-24",
    recipients: await hrCandidateUserIds(tx),
    data: {
      source: "Approval routing",
      errorSummary: `Nobody in the approval chain could take step ${stepNumber} of a ${requestTypeLabel(request.requestType)} request, so it was sent to HR. Check the chain's approvers.`,
    },
    link: linkTo(request.id),
  });
};

// ─── Planning a round ───────────────────────────────────────────────────────────────────────────

type PlannedStep = Prisma.ApprovalStepUncheckedCreateInput;

/**
 * Writes one round of steps for a request from its snapshot, resolving every approver as of today, and activates the
 * first. Throws a 409 when even HR has nobody who may take a step: the request is then never created.
 */
const planRound = async (tx: Db, rc: RoutingContext, request: Pick<RequestRow, "id" | "tenantId" | "requestType" | "requesterEmployeeId">, snapshot: readonly ApprovalChainStep[], round: number, payload: ApprovalPayload) => {
  const taken = new Set<string>();
  const alerts: number[] = [];
  let anyApplies = false;

  const create = (data: Omit<PlannedStep, "tenantId" | "requestId" | "round">) =>
    tx.approvalStep.create({ data: { ...data, tenantId: request.tenantId, requestId: request.id, round } });

  const escalateToHr = async (index: number, kind: string, why: string) => {
    const escalated = await create({ index, kind, status: "escalated", note: why });
    const hr = await resolveHrApprover(rc, taken);
    if (!hr.approver) {
      throw new AppError(
        409,
        "CONFLICT",
        `Nobody can approve step ${index + 1} of this request, and there is no HR administrator who may take it. Ask your administrator to check the approval chain.`,
      );
    }
    taken.add(hr.approver.userId);
    alerts.push(index + 1);
    await create({
      index,
      kind: "hr_escalation",
      status: "waiting",
      resolvedApproverUserId: hr.approver.userId,
      resolvedApproverEmployeeId: hr.approver.employeeId,
      escalatedFromStepId: escalated.id,
      note: passedOverNote(hr.passedOver),
    });
  };

  for (const [index, step] of snapshot.entries()) {
    if (!conditionMatches(step.condition, payload)) {
      await create({ index, kind: step.kind, status: "skipped", note: `Not needed: the condition ${describeCondition(step.condition!)} does not match.` });
      continue;
    }
    anyApplies = true;
    const resolution = await resolveStepApprover(rc, step, taken);
    if (resolution.approver) {
      taken.add(resolution.approver.userId);
      await create({
        index,
        kind: step.kind,
        status: "waiting",
        resolvedApproverUserId: resolution.approver.userId,
        resolvedApproverEmployeeId: resolution.approver.employeeId,
        note: passedOverNote(resolution.passedOver),
      });
    } else {
      await escalateToHr(index, step.kind, noApproverNote(step, resolution.passedOver));
    }
  }

  // A chain whose every step was conditional and none matched still needs a decision: it goes to HR, never auto-approves.
  if (!anyApplies) await escalateToHr(snapshot.length, "hr_escalation", "No step of the chain applies to this request.");

  for (const stepNumber of alerts) await raiseNoApproverAlert(tx, request.tenantId, request, stepNumber);
};

const passedOverNote = (passedOver: readonly string[]): string | null =>
  passedOver.length === 0 ? null : `Passed over: ${passedOver.join("; ")}.`;

const noApproverNote = (step: ApprovalChainStep, passedOver: readonly string[]): string => {
  const who =
    step.kind === "role" ? `the role ${step.roleCode}` : step.kind === "department_head" ? "the department head" : step.kind === "user" ? "the named approver" : "the reporting manager";
  const why = passedOver.length > 0 ? ` (${passedOver.join("; ")})` : step.kind === "department_head" ? " (the department has no head)" : step.kind === "role" ? " (nobody holds it)" : "";
  return `No eligible approver for ${who}${why}. Sent to HR.`;
};

// ─── Moving a request on ────────────────────────────────────────────────────────────────────────

/**
 * Replaces a step whose approver can no longer take it: the step becomes `escalated` and a new one goes to the
 * approver's own manager as of today, else HR (PRD §6.2 exceptions). Returns the new step, or null if even HR has
 * nobody — the old step is then left as it is and HR is alerted.
 */
const replaceStep = async (
  tx: Db,
  rc: RoutingContext,
  request: RequestRow,
  step: StepRow,
  why: string,
  activate: { now: Date; slaHours: number | undefined },
): Promise<StepRow | null> => {
  const taken = takenInRound(request.steps, step.round, step.id);
  let replacement = await resolveReplacementAbove(rc, step.resolvedApproverEmployeeId, taken);
  let kind = step.kind;
  if (!replacement.approver) {
    replacement = await resolveHrApprover(rc, taken);
    kind = "hr_escalation";
  }
  if (!replacement.approver) {
    await raiseNoApproverAlert(tx, request.tenantId, request, step.index + 1);
    return null;
  }

  await tx.approvalStep.update({ where: { id: step.id }, data: { status: "escalated", note: `${why} Moved to ${replacement.approver.name}.` } });
  const created = await tx.approvalStep.create({
    data: {
      tenantId: request.tenantId,
      requestId: request.id,
      round: step.round,
      index: step.index,
      kind,
      status: "pending",
      resolvedApproverUserId: replacement.approver.userId,
      resolvedApproverEmployeeId: replacement.approver.employeeId,
      escalatedFromStepId: step.id,
      note: passedOverNote(replacement.passedOver),
      activatedAt: activate.now,
      dueAt: dueFrom(activate.now, activate.slaHours),
    },
  });
  if (kind === "hr_escalation") await raiseNoApproverAlert(tx, request.tenantId, request, step.index + 1);
  return created;
};

/**
 * Makes the next `waiting` step of the round `pending` and tells its approver. Its approver is checked again first —
 * they were resolved at submission and may have left, lost their role, or come to report to the requester since.
 * Returns the step now pending, or null when the round has no step left (the request is decided).
 */
const activateNext = async (tx: Db, rc: RoutingContext, request: RequestRow, now: Date): Promise<StepRow | null> => {
  const snapshot = snapshotOf(request);
  const next = orderSteps(request.steps).find((step) => step.round === request.round && step.status === "waiting");
  if (!next) return null;

  const why = await stillEligible(rc, next.resolvedApproverUserId!, takenInRound(request.steps, request.round, next.id));
  let pending: StepRow | null;
  if (why) {
    pending = await replaceStep(tx, rc, request, next, `${why}.`, { now, slaHours: slaOf(snapshot, next.index) });
    if (!pending) {
      throw new AppError(409, "CONFLICT", "Nobody can take the next step of this request. HR has been alerted; try again once the approval chain is fixed.");
    }
  } else {
    pending = await tx.approvalStep.update({
      where: { id: next.id },
      data: { status: "pending", activatedAt: now, dueAt: dueFrom(now, slaOf(snapshot, next.index)) },
    });
  }
  await tx.approvalRequest.update({ where: { id: request.id }, data: { currentStep: pending.index } });
  await tellApprover(tx, rc, request, pending.resolvedApproverUserId!);
  return pending;
};

const loadRequest = async (tx: Db, requestId: string): Promise<RequestRow | null> =>
  tx.approvalRequest.findUnique({ where: { id: requestId }, include: { steps: true } });

/** Locks the request row for the rest of the transaction (another tenant's id finds nothing: row-level security). */
const lockRequest = async (tx: Db, requestId: string): Promise<RequestRow> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "ApprovalRequest" WHERE "id" = ${requestId} FOR UPDATE`;
  const request = rows.length > 0 ? await loadRequest(tx, requestId) : null;
  if (!request) throw requestNotFound();
  return request;
};

const routingFor = (tx: Db, request: RequestRow): Promise<RoutingContext> =>
  buildRoutingContext(tx, request.tenantId, { userId: request.requesterUserId, employeeId: request.requesterEmployeeId });

const handlersFor = (sourceType: string): ApprovalOutcomeHandlers => {
  const handlers = getApprovalOutcome(sourceType);
  if (!handlers) throw new Error(`No outcome handlers are registered for approval source type "${sourceType}"`);
  return handlers;
};

const runOutcome = async (
  tx: Db,
  request: RequestRow,
  outcome: keyof ApprovalOutcomeHandlers,
  actorUserId: string,
  comment: string | null,
): Promise<void> => {
  await handlersFor(request.sourceType)[outcome]({
    tx,
    tenantId: request.tenantId,
    request: {
      id: request.id,
      requestType: request.requestType,
      sourceType: request.sourceType,
      sourceId: request.sourceId,
      requesterEmployeeId: request.requesterEmployeeId,
      requesterUserId: request.requesterUserId,
      payload: payloadOf(request),
    },
    actorUserId,
    comment,
  });
};

const audit = (tx: Db, request: Pick<RequestRow, "id" | "tenantId">, actorUserId: string, action: string, diff: AuditDiff, reason?: string | null) =>
  writeAudit(tx, { tenantId: request.tenantId, actorUserId, action, recordType: "ApprovalRequest", recordId: request.id, diff, ...(reason ? { reason } : {}) });

// ─── Who may see a request ──────────────────────────────────────────────────────────────────────

/**
 * `approval:act` reduced to its line-management reach — the reporting chain (`team`) and assigned entity / branch /
 * department targets — without an org-wide `all`. Built from the resolved grant's parts, so a user holding both a
 * team-scoped role and an `all` one keeps exactly the team part.
 */
const lineApprovalReach = (access: Access): Access => {
  const grant = resolvedGrant(access, "approval:act");
  if (grant.scope !== "all") return access;
  const hasLineReach = grant.team || grant.entityIds.length > 0 || grant.branchIds.length > 0 || grant.departmentIds.length > 0;
  const grants = new Map(access.grants);
  grants.set("approval:act", { ...grant, scope: hasLineReach ? "team" : "none" });
  return { ...access, grants };
};

/**
 * The requester, anyone a step of it was ever routed to or acted by, a delegate of the approver it is waiting on (on the
 * days the delegation covers), anyone whose `approval:configure` reaches the requester (HR/admin oversight — the same
 * grant that may reassign it), anyone whose line-management `approval:act` reaches the requester (a manager above them,
 * a department head for their department), and an auditor (`audit:read` at `all`). Everyone else — another tenant's user
 * included — gets a 404.
 *
 * An org-wide `approval:act` (`all`) is NOT a read grant on its own (spec 42, FIN-2): it is the authority to decide a
 * step routed to you, so a Finance Executive does not read requests that were never assigned to them.
 */
export const canSeeRequest = async (
  tx: Pick<Db, "employee" | "reportingLine" | "tenant" | "delegation">,
  access: Access,
  request: Pick<RequestRow, "requesterUserId" | "requesterEmployeeId">,
  steps: readonly Pick<StepRow, "resolvedApproverUserId" | "actedByUserId" | "status">[],
): Promise<boolean> => {
  if (request.requesterUserId === access.userId) return true;
  if (steps.some((step) => step.resolvedApproverUserId === access.userId || step.actedByUserId === access.userId)) return true;
  if (can(access, "audit:read") === "all") return true;
  // A delegate sees what is waiting on the person they cover for, on the days the delegation runs (spec 38).
  const waitingOn = [...new Set(steps.filter((step) => step.status === "pending" && step.resolvedApproverUserId).map((step) => step.resolvedApproverUserId!))];
  if (waitingOn.length > 0) {
    const { day } = await tenantDay(tx, currentTenantId());
    for (const approverUserId of waitingOn) if (await isDelegateOn(tx, approverUserId, access.userId, day)) return true;
  }
  if (await canReachEmployee(tx, access, "approval:configure", request.requesterEmployeeId)) return true;
  return canReachEmployee(tx, lineApprovalReach(access), "approval:act", request.requesterEmployeeId);
};

// ─── Submitting ─────────────────────────────────────────────────────────────────────────────────

export type SubmitApprovalInput = {
  /** Picks the chain. */
  requestType: string;
  /** Picks the outcome handlers; with `sourceId`, the record the request is about. */
  sourceType: string;
  sourceId: string;
  requester: Requester;
  /** The facts conditions and the inbox need. Never a protected field. */
  payload: Readonly<Record<string, unknown>>;
};

export type SubmittedApproval = { requestId: string; status: "pending"; pendingApproverUserId: string };

const isOpenRequestClash = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

export const submitApproval = async (tx: Db, input: SubmitApprovalInput): Promise<SubmittedApproval> => {
  const tenantId = currentTenantId();
  if (!isApprovalTypeName(input.requestType)) throw new Error(`"${input.requestType}" is not a valid request type`);
  if (!isApprovalSourceRegistered(input.sourceType)) {
    throw new Error(`Approval source type "${input.sourceType}" is not registered — call registerApprovalOutcome() at load`);
  }
  const payload = cleanPayload(input.payload);

  const requesterUser = await tx.user.findUnique({ where: { id: input.requester.userId }, select: { employeeId: true, status: true } });
  if (!requesterUser || requesterUser.employeeId !== input.requester.employeeId) {
    throw new Error("The requester must be a user of this tenant together with their own employee record");
  }

  const open = await tx.approvalRequest.findFirst({ where: { sourceType: input.sourceType, sourceId: input.sourceId, closedAt: null }, select: { id: true } });
  if (open) throw new AppError(409, "CONFLICT", "This already has a request waiting for approval");

  const today = await tenantDay(tx, tenantId);
  // Feature 47: a resignation follows the requester's department override when one is in force (their department at
  // submission time); every other request type reads the company default exactly as before.
  const departmentId = DEPARTMENT_SCOPED_TYPES.has(input.requestType)
    ? ((await tx.employee.findUnique({ where: { id: input.requester.employeeId }, select: { departmentId: true } }))?.departmentId ?? null)
    : null;
  const chain = await applicableChain(tx, input.requestType, today.iso, departmentId);
  if (!chain) throw noChainError(input.requestType);
  // Read-time check (decision 47-3): a resignation never routes on a chain without the final HR Admin decision.
  const rule = input.requestType === "resignation" ? resignationChainProblem(chain.steps) : null;
  if (rule) throw new AppError(409, "CONFLICT", `The resignation approval workflow in force is not valid (${rule}). Ask your HR administrator to fix it.`);

  let request: RequestRow;
  try {
    const created = await tx.approvalRequest.create({
      data: {
        tenantId,
        requestType: input.requestType,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        requesterEmployeeId: input.requester.employeeId,
        requesterUserId: input.requester.userId,
        chainId: chain.id,
        chainVersion: chain.version,
        chainSnapshot: chain.steps as Prisma.InputJsonValue,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    request = { ...created, steps: [] };
  } catch (err) {
    if (isOpenRequestClash(err)) throw new AppError(409, "CONFLICT", "This already has a request waiting for approval");
    throw err;
  }

  const rc = await buildRoutingContext(tx, tenantId, input.requester);
  await planRound(tx, rc, request, chain.steps, 1, payload);
  const planned = (await loadRequest(tx, request.id))!;
  const pending = await activateNext(tx, rc, planned, new Date());
  if (!pending) throw new Error("A planned round always has a step to activate");

  await audit(tx, request, input.requester.userId, "approval.submit", {
    requestType: { from: null, to: input.requestType },
    source: { from: null, to: `${input.sourceType}:${input.sourceId}` },
    chainVersion: { from: null, to: chain.version },
    status: { from: null, to: "pending" },
  });
  return { requestId: request.id, status: "pending", pendingApproverUserId: pending.resolvedApproverUserId! };
};

// ─── Deciding ───────────────────────────────────────────────────────────────────────────────────

type DelegateCheck = { kind: "not_delegate" } | { kind: "refused"; why: string } | { kind: "ok"; approverUserId: string };

/** Whether `callerUserId` may decide `step` as a delegate of the approver it was resolved to (spec 38). */
const checkDelegate = async (tx: Db, request: RequestRow, step: StepRow, callerUserId: string): Promise<DelegateCheck> => {
  const approverUserId = step.resolvedApproverUserId;
  if (!approverUserId) return { kind: "not_delegate" };
  const rc = await routingFor(tx, request);
  if (!(await isDelegateOn(tx, approverUserId, callerUserId, rc.day))) return { kind: "not_delegate" };
  const why = await delegateIneligibility(rc, callerUserId, approverUserId, takenInRound(request.steps, request.round, step.id));
  return why ? { kind: "refused", why } : { kind: "ok", approverUserId };
};

/**
 * For a step resolved to someone else: that approver's user id when the caller holds a delegation from them today and
 * may decide this request for them, else a refusal. 409 when the step is not the caller's to touch at all (the same
 * answer as for any step waiting on another person); 403 when they do hold a delegation but this request is one a
 * delegate may not decide — it is their own, in their reporting line, or conflicts with their duties.
 */
const delegatedApprover = async (tx: Db, request: RequestRow, step: StepRow, callerUserId: string): Promise<string> => {
  const check = await checkDelegate(tx, request, step, callerUserId);
  if (check.kind === "ok") return check.approverUserId;
  if (check.kind === "refused") throw new AppError(403, "FORBIDDEN", `You cannot decide this request as a delegate: ${check.why}`);
  throw new AppError(409, "CONFLICT", "This request is not waiting on you — it may already have been decided");
};

/** The approver the caller would decide the request's pending step for, as a delegate — or null (not a delegate, or not allowed). */
export const delegateFor = async (tx: Db, requestId: string, callerUserId: string): Promise<string | null> => {
  const request = await loadRequest(tx, requestId);
  const step = request?.steps.find((candidate) => candidate.round === request.round && candidate.status === "pending");
  if (!request || !step || request.closedAt || request.status !== "pending" || step.resolvedApproverUserId === callerUserId) return null;
  const check = await checkDelegate(tx, request, step, callerUserId);
  return check.kind === "ok" ? check.approverUserId : null;
};

export type ApprovalDecision = "approve" | "reject" | "send_back";

export type DecisionResult = { requestId: string; status: RequestRow["status"]; nextApproverUserId: string | null };

/**
 * Records one approver's decision on the step waiting on them. 404 when the caller cannot see the request; 409 when it
 * is closed, sent back, or waiting on someone else (a step that is not current, or one already decided — the losing
 * side of two simultaneous approvals lands here); 403 when it is theirs but the requester has moved outside their
 * approval scope.
 */
export const decideApproval = async (
  tx: Db,
  requestId: string,
  actor: ApprovalActor,
  decision: ApprovalDecision,
  comment: string | null,
): Promise<DecisionResult> => {
  const request = await lockRequest(tx, requestId);
  if (!(await canSeeRequest(tx, actor.access, request, request.steps))) throw requestNotFound();

  if (request.closedAt) throw new AppError(409, "CONFLICT", `This request is already ${request.status.replace("_", " ")}`);
  if (request.status === "sent_back") throw new AppError(409, "CONFLICT", "This request was sent back to the requester and is waiting for their changes");

  const current = request.steps.find((step) => step.round === request.round && step.status === "pending");
  if (!current) throw new AppError(409, "CONFLICT", "This request is not waiting on you — it may already have been decided");

  // The step is the caller's own, or — only on the days a delegation covers — one they decide for the approver it was
  // resolved to ("on behalf of", spec 38). A delegate borrows that approver's reach, not their own.
  const onBehalfOf = current.resolvedApproverUserId !== actor.userId ? await delegatedApprover(tx, request, current, actor.userId) : null;
  if (!onBehalfOf && !(await canReachEmployee(tx, actor.access, "approval:act", request.requesterEmployeeId))) {
    throw new AppError(403, "FORBIDDEN", "This request is outside the people you can approve for");
  }
  if (request.sourceType === "regularization") {
    const permissionAccess = onBehalfOf
      ? await (async () => { const user = await tx.user.findUnique({ where: { id: onBehalfOf }, select: { id: true, employeeId: true } }); return user ? loadAccess(tx, user) : null; })()
      : actor.access;
    if (!permissionAccess || !await canReachEmployee(tx, permissionAccess, "attendance:approve", request.requesterEmployeeId)) {
      throw new AppError(403, "FORBIDDEN", "Attendance approval permission is required for this request");
    }
  }
  if (decision !== "approve" && !comment?.trim()) {
    throw new AppError(400, "VALIDATION_ERROR", decision === "reject" ? "Say why you are rejecting this request" : "Say what needs to change", "comment");
  }

  const now = new Date();
  const stepStatus = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "sent_back";
  await tx.approvalStep.update({
    where: { id: current.id },
    data: { status: stepStatus, actedByUserId: actor.userId, actedAt: now, comment: comment?.trim() || null, delegatedFromUserId: onBehalfOf },
  });
  const decided: RequestRow = {
    ...request,
    steps: request.steps.map((step) =>
      step.id === current.id ? { ...step, status: stepStatus, actedByUserId: actor.userId, actedAt: now, delegatedFromUserId: onBehalfOf } : step,
    ),
  };
  // Audit rows say who a delegate acted for; the requester is told who decided, and for whom.
  const behalf: AuditDiff = onBehalfOf ? { onBehalfOf: { from: null, to: onBehalfOf } } : {};
  const decidedBy = onBehalfOf ? `${await displayName(tx, actor.userId)} (on behalf of ${await displayName(tx, onBehalfOf)})` : null;

  if (decision === "approve") {
    const rc = await routingFor(tx, decided);
    const next = await activateNext(tx, rc, decided, now);
    if (next) {
      await audit(tx, request, actor.userId, "approval.approve", {
        step: { from: null, to: current.index + 1 },
        status: { from: "pending", to: "pending" },
        nextStep: { from: null, to: next.index + 1 },
        ...behalf,
      }, comment);
      return { requestId, status: "pending", nextApproverUserId: next.resolvedApproverUserId };
    }
    await tx.approvalRequest.update({ where: { id: requestId }, data: { status: "approved", closedAt: now } });
    await runOutcome(tx, decided, "onApproved", actor.userId, comment);
    await tellRequester(tx, request.tenantId, request, "approved", actor.userId, null, decidedBy);
    await audit(tx, request, actor.userId, "approval.approve", {
      step: { from: null, to: current.index + 1 },
      status: { from: "pending", to: "approved" },
      ...behalf,
    }, comment);
    return { requestId, status: "approved", nextApproverUserId: null };
  }

  // Reject or send back: nothing after this step is reached in this round.
  await tx.approvalStep.updateMany({ where: { requestId, round: request.round, status: "waiting" }, data: { status: "cancelled" } });
  if (decision === "reject") {
    await tx.approvalRequest.update({ where: { id: requestId }, data: { status: "rejected", closedAt: now } });
    await runOutcome(tx, decided, "onRejected", actor.userId, comment);
    await tellRequester(tx, request.tenantId, request, "rejected", actor.userId, comment, decidedBy);
    await audit(tx, request, actor.userId, "approval.reject", { step: { from: null, to: current.index + 1 }, status: { from: "pending", to: "rejected" }, ...behalf }, comment);
    return { requestId, status: "rejected", nextApproverUserId: null };
  }

  await tx.approvalRequest.update({ where: { id: requestId }, data: { status: "sent_back" } });
  await runOutcome(tx, decided, "onSentBack", actor.userId, comment);
  await tellRequester(tx, request.tenantId, request, "sent back", actor.userId, comment, decidedBy);
  await audit(tx, request, actor.userId, "approval.send_back", { step: { from: null, to: current.index + 1 }, status: { from: "pending", to: "sent_back" }, ...behalf }, comment);
  return { requestId, status: "sent_back", nextApproverUserId: null };
};

/** The requester takes their request back: every open step is cancelled and the request is closed. */
export const withdrawApproval = async (tx: Db, requestId: string, actor: ApprovalActor, comment: string | null): Promise<DecisionResult> => {
  const request = await lockRequest(tx, requestId);
  if (!(await canSeeRequest(tx, actor.access, request, request.steps))) throw requestNotFound();
  if (request.requesterUserId !== actor.userId) throw new AppError(403, "FORBIDDEN", "Only the person who submitted a request can withdraw it");
  if (request.closedAt) throw new AppError(409, "CONFLICT", `This request is already ${request.status.replace("_", " ")}`);

  const now = new Date();
  const cancelled = await tx.approvalStep.updateMany({ where: { requestId, status: { in: ["waiting", "pending"] } }, data: { status: "cancelled" } });
  await tx.approvalRequest.update({ where: { id: requestId }, data: { status: "withdrawn", closedAt: now } });
  await runOutcome(tx, request, "onWithdrawn", actor.userId, comment);
  await audit(tx, request, actor.userId, "approval.withdraw", {
    status: { from: request.status, to: "withdrawn" },
    cancelledSteps: { from: null, to: cancelled.count },
  }, comment);
  return { requestId, status: "withdrawn", nextApproverUserId: null };
};

/**
 * After a send-back, the requester's module calls this once they have made their changes: the same request starts a
 * new round of steps from the chain it was submitted with (not the chain in force now), resolved against today's
 * hierarchy. `payload` replaces the old facts when the change altered them.
 */
export const resubmitApproval = async (
  tx: Db,
  requestId: string,
  requester: Requester,
  payload?: Readonly<Record<string, unknown>>,
): Promise<SubmittedApproval> => {
  const request = await lockRequest(tx, requestId);
  if (request.requesterUserId !== requester.userId) throw requestNotFound();
  if (request.status !== "sent_back") throw new AppError(409, "CONFLICT", "Only a request that was sent back can be resubmitted");

  const nextPayload = payload ? cleanPayload(payload) : payloadOf(request);
  const round = request.round + 1;
  await tx.approvalRequest.update({
    where: { id: requestId },
    data: { status: "pending", round, currentStep: 0, payload: nextPayload as Prisma.InputJsonValue },
  });

  const rc = await routingFor(tx, request);
  await planRound(tx, rc, request, snapshotOf(request), round, nextPayload);
  const planned = (await loadRequest(tx, requestId))!;
  const pending = await activateNext(tx, rc, planned, new Date());
  if (!pending) throw new Error("A planned round always has a step to activate");

  await audit(tx, request, requester.userId, "approval.resubmit", { status: { from: "sent_back", to: "pending" }, round: { from: request.round, to: round } });
  return { requestId, status: "pending", pendingApproverUserId: pending.resolvedApproverUserId! };
};

// ─── When an approver leaves ────────────────────────────────────────────────────────────────────

/**
 * Called in the same transaction that records an employee's exit (spec 35's projection refresh): every step pending
 * on them moves to their own manager as of today, else HR (PRD §6.2: "pending items reroute to the manager's
 * manager"). Steps still `waiting` on them are re-checked when they are reached. Returns how many were moved.
 */
export const rerouteApprovalsForExit = async (tx: Db, params: { tenantId: string; employeeId: string; actorUserId: string }): Promise<number> => {
  const steps = await tx.approvalStep.findMany({
    where: { resolvedApproverEmployeeId: params.employeeId, status: "pending", request: { closedAt: null } },
    select: { requestId: true },
  });
  let moved = 0;
  for (const { requestId } of steps) {
    const request = await lockRequest(tx, requestId);
    const step = request.steps.find((candidate) => candidate.status === "pending" && candidate.resolvedApproverEmployeeId === params.employeeId);
    if (!step) continue;
    const name = await requesterName(tx, params.employeeId);
    const rc = await routingFor(tx, request);
    const now = new Date();
    const replacement = await replaceStep(tx, rc, request, step, `${name} has left.`, { now, slaHours: slaOf(snapshotOf(request), step.index) });
    if (!replacement) continue;
    await tellApprover(tx, rc, request, replacement.resolvedApproverUserId!);
    await audit(tx, request, params.actorUserId, "approval.reroute", {
      step: { from: null, to: step.index + 1 },
      approver: { from: step.resolvedApproverUserId, to: replacement.resolvedApproverUserId },
      reason: { from: null, to: "approver_exited" },
    });
    moved += 1;
  }
  return moved;
};

// ─── Time limits (spec 38) ──────────────────────────────────────────────────────────────────────

export type SlaOutcome =
  /** Nothing to do (already acted on, closed, not due yet, or already reminded). */
  | { kind: "none" }
  | { kind: "reminded"; percent: SlaReminderPercent }
  | { kind: "escalated"; toUserId: string }
  /** The limit ran out and not even HR could take the step: it stays, HR is alerted, the limit is extended once. */
  | { kind: "stuck" };

/** NT-02 to the approver holding the step and to anyone covering for them. */
const remindApprover = async (tx: Db, rc: RoutingContext, request: RequestRow, approverUserId: string, percent: SlaReminderPercent) => {
  const data = { requesterName: await requesterName(tx, request.requesterEmployeeId), requestType: requestTypeLabel(request.requestType), thresholdPercent: percent };
  await notify(tx, {
    tenantId: request.tenantId,
    type: "NT-02",
    recipients: [approverUserId],
    data,
    link: linkTo(request.id),
    visibility: { permission: "approval:act", employeeId: request.requesterEmployeeId },
  });
  const delegates = await eligibleDelegates(rc, approverUserId);
  if (delegates.length > 0) await notify(tx, { tenantId: request.tenantId, type: "NT-02", recipients: delegates, data, link: linkTo(request.id) });
};

/**
 * NT-03 once per escalation: to the approver the step moved to (and whoever covers for them) and to HR. The text names
 * the approver who did not decide in time; nothing else about the request.
 */
const tellEscalation = async (tx: Db, rc: RoutingContext, request: RequestRow, toUserId: string, fromName: string) => {
  const data = { requesterName: await requesterName(tx, request.requesterEmployeeId), requestType: requestTypeLabel(request.requestType), approverName: fromName };
  const hr = (await hrCandidateUserIds(tx)).filter((userId) => userId !== toUserId);
  await notify(tx, {
    tenantId: request.tenantId,
    type: "NT-03",
    recipients: [toUserId, ...hr],
    data,
    link: linkTo(request.id),
    visibility: { permission: "approval:act", employeeId: request.requesterEmployeeId },
  });
  const delegates = (await eligibleDelegates(rc, toUserId)).filter((userId) => !hr.includes(userId));
  if (delegates.length > 0) await notify(tx, { tenantId: request.tenantId, type: "NT-03", recipients: delegates, data, link: linkTo(request.id) });
};

/**
 * One scan of one pending step (the SLA job, APR-004): sends its due reminder, or — when the time limit has run out —
 * escalates it. Locks the request first, so it never races an approver deciding the same step: whichever comes second
 * sees the step already decided and does nothing. Safe to run any number of times: a reminder is recorded on the step
 * in the same transaction as the notice, and an escalated step is no longer pending.
 *
 * Escalation never approves anything. The step becomes `escalated` and a new one goes to the approver's own manager as
 * of today, else HR (the same rule as when an approver leaves); a step HR already holds is left with HR.
 */
export const processSlaStep = async (tx: Db, requestId: string, stepId: string, now: Date): Promise<SlaOutcome> => {
  const request = await lockRequest(tx, requestId);
  const step = request.steps.find((candidate) => candidate.id === stepId);
  if (request.closedAt || request.status !== "pending" || !step || step.status !== "pending" || step.round !== request.round) return { kind: "none" };

  const action = slaAction(step, now);
  if (action.kind === "none") return { kind: "none" };
  const rc = await routingFor(tx, request);

  if (action.kind === "remind") {
    await tx.approvalStep.update({ where: { id: step.id }, data: reminderMarks(action.percent, now) });
    await remindApprover(tx, rc, request, step.resolvedApproverUserId!, action.percent);
    return { kind: "reminded", percent: action.percent };
  }

  const fromName = step.resolvedApproverUserId ? await displayName(tx, step.resolvedApproverUserId) : "The approver";
  const slaHours = slaOf(snapshotOf(request), step.index);
  const replacement = await replaceStep(tx, rc, request, step, "Not decided in time.", { now, slaHours });
  if (!replacement) {
    // Nobody at all could take it (replaceStep already alerted HR). Without a marker the next scan would alert again,
    // five minutes on, for ever: give the step one more period instead, and say so in its note.
    const period = step.dueAt!.getTime() - step.activatedAt!.getTime();
    await tx.approvalStep.update({
      where: { id: step.id },
      data: { dueAt: new Date(now.getTime() + period), note: [step.note, "Overdue, and nobody could take it. HR was alerted."].filter(Boolean).join(" ") },
    });
    return { kind: "stuck" };
  }

  await tellEscalation(tx, rc, request, replacement.resolvedApproverUserId!, fromName);
  await audit(tx, request, SYSTEM_ACTOR, "approval.escalate", {
    step: { from: null, to: step.index + 1 },
    approver: { from: step.resolvedApproverUserId, to: replacement.resolvedApproverUserId },
    reason: { from: null, to: "sla_breach" },
  });
  return { kind: "escalated", toUserId: replacement.resolvedApproverUserId! };
};

// ─── HR reassignment (spec 38) ──────────────────────────────────────────────────────────────────

/**
 * HR moves the step a request is waiting on to another approver, with a required reason. The old step is kept (it
 * becomes `escalated`, its note carrying who moved it and why) and a new pending step goes to the chosen person, who is
 * held to every rule an approver is: not the requester or in their reporting line, not on an earlier step, `approval:act`
 * reaching the requester, no conflicting duties. The time limit starts again on the new step. 404 when the caller cannot
 * see the request; 403 when it is outside what their `approval:configure` reaches; 409 when nothing is waiting on an approver.
 */
export const reassignApproval = async (tx: Db, requestId: string, actor: ApprovalActor, toUserId: string, reason: string): Promise<DecisionResult> => {
  const request = await lockRequest(tx, requestId);
  if (!(await canSeeRequest(tx, actor.access, request, request.steps))) throw requestNotFound();
  if (!(await canReachEmployee(tx, actor.access, "approval:configure", request.requesterEmployeeId))) {
    throw new AppError(403, "FORBIDDEN", "This request is outside the people you can reassign approvals for");
  }
  if (request.closedAt) throw new AppError(409, "CONFLICT", `This request is already ${request.status.replace("_", " ")}`);
  if (request.status === "sent_back") throw new AppError(409, "CONFLICT", "This request was sent back to the requester; no approver is holding it");

  const current = request.steps.find((step) => step.round === request.round && step.status === "pending");
  if (!current) throw new AppError(409, "CONFLICT", "This request has no step waiting on an approver");
  if (current.resolvedApproverUserId === toUserId) throw new AppError(400, "VALIDATION_ERROR", "It is already waiting on that person", "toUserId");

  const rc = await routingFor(tx, request);
  const person = await loadPerson(tx, { userId: toUserId });
  if (typeof person === "string") throw new AppError(400, "VALIDATION_ERROR", `Choose someone from your company (${person})`, "toUserId");
  const why = await ineligibility(rc, person, takenInRound(request.steps, request.round, current.id));
  if (why) throw new AppError(400, "VALIDATION_ERROR", `${why}, so they cannot take this step`, "toUserId");

  const now = new Date();
  const actorName = await displayName(tx, actor.userId);
  const fromName = current.resolvedApproverUserId ? await displayName(tx, current.resolvedApproverUserId) : "the approver";
  await tx.approvalStep.update({ where: { id: current.id }, data: { status: "escalated", note: `Reassigned to ${person.name} by ${actorName}: ${reason}` } });
  const created = await tx.approvalStep.create({
    data: {
      tenantId: request.tenantId,
      requestId: request.id,
      round: current.round,
      index: current.index,
      kind: current.kind,
      status: "pending",
      resolvedApproverUserId: person.userId,
      resolvedApproverEmployeeId: person.employeeId,
      escalatedFromStepId: current.id,
      note: `Reassigned from ${fromName} by ${actorName}.`,
      activatedAt: now,
      dueAt: dueFrom(now, slaOf(snapshotOf(request), current.index)),
    },
  });
  await tellApprover(tx, rc, request, person.userId);
  await audit(tx, request, actor.userId, "approval.reassign", {
    step: { from: null, to: current.index + 1 },
    approver: { from: current.resolvedApproverUserId, to: person.userId },
  }, reason);
  return { requestId, status: "pending", nextApproverUserId: created.resolvedApproverUserId };
};

export type { Approver };
