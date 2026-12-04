// Spec 39 — approval chain configuration (HRO-003 basic, APR-001 [Config], UF-H safeguards). The HR admin's workflow:
//   save a draft (writes; audited) → preview a sample request (reads only) → publish (writes; a new immutable version,
//   refused while the preview has a blocking problem) → roll back by publishing an older version as a new one.
// Requests already in flight keep their own snapshot (engine, spec 37); a published version is never edited.
//
// Feature 47: every action takes an optional department scope, resignation only. No scope is the company default, as
// before. A department scope has its own draft and versions; until it publishes one, the department follows the company
// default (inheritance happens at lookup, no row is copied). "Use company default" is a department draft with no steps:
// published, it returns the department to the company default from its effective date, and stays in the history.
import type {
  ApprovalChainStep,
  ApprovalChainPreviewResponse,
  ApprovalChainDraftInput,
  ApprovalChainListQuery,
  ApprovalChainPreviewInput,
  ApprovalChainPublishInput,
  ApprovalChainRollbackInput,
  ApprovalChainScopeQuery,
} from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { cleanPayload, ApprovalPayloadError, isApprovalTypeName, requestTypeLabel } from "../../lib/approvals/conditions.js";
import {
  applicableChain,
  chainInForce,
  chainLockKey,
  DEPARTMENT_SCOPED_TYPES,
  parseScopedSteps,
  publishApprovalChain,
} from "../../lib/approvals/chains.js";
import { previewChain, loadPreviewRequester, staticProblems, type PreviewRequester, type PreviewSource } from "../../lib/approvals/chain-preview.js";
import { isApprovalSourceRegistered, registeredApprovalSources } from "../../lib/approvals/registry.js";
import { tenantDay } from "../../lib/approvals/routing.js";
import { tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { assertResignationChain, resignationChainProblem } from "../../lib/approvals/resignation-chain.js";

export type ChainContext = { tenantId: string; actorUserId: string };

/** The scope an action is about: the company default (`departmentId` null) or one department of this tenant. */
type Scope = { departmentId: string | null; departmentName: string | null };

/** Only request types with a registered source can be configured; anything else is not a configurable type. */
const configurable = (requestType: string): void => {
  if (!isApprovalTypeName(requestType) || !isApprovalSourceRegistered(requestType)) {
    throw new AppError(404, "NOT_FOUND", "That request type has no approval chain to configure");
  }
};

/**
 * No department: the company default. A department: only for resignation (400 otherwise, so Profile Change and every
 * other type stay tenant-wide), and only one of this tenant's — the scoped client adds the tenant, so another tenant's
 * department id is simply not found (404, never 403).
 */
const resolveScope = async (tx: TenantTransactionClient, requestType: string, departmentId: string | undefined): Promise<Scope> => {
  if (!departmentId) return { departmentId: null, departmentName: null };
  if (!DEPARTMENT_SCOPED_TYPES.has(requestType)) {
    throw new AppError(400, "VALIDATION_ERROR", "Only resignation approval can be set per department", "departmentId");
  }
  const department = await tx.department.findUnique({ where: { id: departmentId }, select: { id: true, name: true } });
  if (!department) throw new AppError(404, "NOT_FOUND", "Department not found");
  return { departmentId: department.id, departmentName: department.name };
};

const lockScope = (tx: TenantTransactionClient, tenantId: string, requestType: string, departmentId: string | null) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chainLockKey(tenantId, requestType, departmentId)}))`;

const sample = (payload: Record<string, unknown> | undefined) => {
  try {
    return cleanPayload(payload ?? {});
  } catch (err) {
    if (err instanceof ApprovalPayloadError) throw new AppError(400, "VALIDATION_ERROR", err.message, "payload");
    throw err;
  }
};

const blockingMessage = (problems: ApprovalChainPreviewResponse["problems"]): string =>
  problems
    .filter((entry) => entry.severity === "blocking")
    .map((entry) => entry.message)
    .join(" ");

/** The company default in force today, for a department that inherits it. Inheriting nothing is a configuration error. */
const companyDefaultSteps = async (tx: TenantTransactionClient, requestType: string, iso: string): Promise<ApprovalChainStep[]> => {
  const inForce = await chainInForce(tx, requestType, iso);
  if (!inForce) throw new AppError(409, "CONFLICT", "There is no company default workflow in force to follow. Publish the company default first.");
  return inForce.steps;
};

type PreviewTarget = { source: PreviewSource; steps: ApprovalChainStep[]; usesCompanyDefault: boolean };

/**
 * The steps a preview runs on: the scope's unpublished draft when one exists, else what the scope follows today, else
 * nothing. A department that inherits (no override, or a "use company default" draft or version) previews the company
 * default's steps — exactly what a real submission from that department would follow.
 */
const chainForPreview = async (tx: TenantTransactionClient, tenantId: string, requestType: string, scope: Scope): Promise<PreviewTarget> => {
  const { iso } = await tenantDay(tx, tenantId);
  const draft = await tx.approvalChain.findFirst({ where: { requestType, departmentId: scope.departmentId, status: "draft" } });
  if (draft) {
    const steps = parseScopedSteps(draft.steps, draft.departmentId);
    if (steps.length > 0) return { source: "draft", steps, usesCompanyDefault: false };
    return { source: "draft", steps: await companyDefaultSteps(tx, requestType, iso), usesCompanyDefault: true };
  }
  const inForce = await applicableChain(tx, requestType, iso, scope.departmentId);
  if (inForce) return { source: "active", steps: inForce.steps, usesCompanyDefault: scope.departmentId !== null && inForce.departmentId === null };
  return { source: "none", steps: [], usesCompanyDefault: false };
};

/**
 * Resignation only: says which scope was previewed, and warns when the sample employee's own resignation would follow a
 * different scope (another department's override, or the company default). Other request types are returned as they are.
 */
const withScope = async (
  tx: TenantTransactionClient,
  tenantId: string,
  requestType: string,
  scope: Scope,
  usesCompanyDefault: boolean,
  requester: PreviewRequester,
  result: ApprovalChainPreviewResponse,
): Promise<ApprovalChainPreviewResponse> => {
  if (!DEPARTMENT_SCOPED_TYPES.has(requestType)) return result;
  const problems = [...result.problems];
  const employee = await tx.employee.findUnique({
    where: { id: requester.employeeId },
    select: { departmentId: true, department: { select: { name: true } } },
  });
  const theirDepartment = employee?.departmentId ?? null;
  const { iso } = await tenantDay(tx, tenantId);
  if (scope.departmentId !== null && theirDepartment !== scope.departmentId) {
    problems.push({
      code: "SCOPE_MISMATCH",
      severity: "warning",
      stepIndex: null,
      message: `${requester.name} is not in ${scope.departmentName}, so their own resignation would not follow this department's workflow. Pick someone from ${scope.departmentName} to see a real route.`,
    });
  } else if (scope.departmentId === null && theirDepartment) {
    const own = await chainInForce(tx, requestType, iso, theirDepartment);
    if (own && own.steps.length > 0) {
      problems.push({
        code: "SCOPE_MISMATCH",
        severity: "warning",
        stepIndex: null,
        message: `${requester.name}'s department (${employee?.department?.name ?? "their department"}) has its own resignation workflow, so their real request would follow that one, not the company default.`,
      });
    }
  }
  return {
    ...result,
    scope: { departmentId: scope.departmentId, departmentName: scope.departmentName, usesCompanyDefault },
    problems,
    canPublish: !problems.some((entry) => entry.severity === "blocking"),
  };
};

type ChainRow = {
  id: string;
  departmentId: string | null;
  version: number;
  effectiveFrom: Date;
  steps: Prisma.JsonValue;
  changeReason: string;
  createdBy: string;
  createdAt: Date;
  status: string;
};

const summaryOf = (row: ChainRow) => {
  const steps = parseScopedSteps(row.steps, row.departmentId);
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    effectiveFrom: isoDateOf(row.effectiveFrom),
    steps,
    /** A department version with no steps: from its date the department follows the company default. */
    useCompanyDefault: steps.length === 0,
    changeReason: row.changeReason,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
};

/**
 * For a department-scopable type: every department of this tenant and what its resignations follow today — its own
 * override (`custom`) or the company default. One query per table, not one per department.
 */
const departmentStatuses = async (tx: TenantTransactionClient, requestType: string, iso: string) => {
  const departments = await tx.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
  const active = await tx.approvalChain.findMany({
    where: { requestType, departmentId: { not: null }, status: "active", effectiveFrom: { lte: dateOfIso(iso) } },
    orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
    select: { departmentId: true, version: true, steps: true },
  });
  const drafts = await tx.approvalChain.findMany({ where: { requestType, departmentId: { not: null }, status: "draft" }, select: { departmentId: true } });
  const inForce = new Map<string, { version: number; custom: boolean }>();
  for (const row of active) {
    if (row.departmentId && !inForce.has(row.departmentId)) {
      inForce.set(row.departmentId, { version: row.version, custom: Array.isArray(row.steps) && row.steps.length > 0 });
    }
  }
  const withDraft = new Set(drafts.map((row) => row.departmentId));
  return departments.map((department) => {
    const own = inForce.get(department.id);
    return {
      id: department.id,
      name: department.name,
      usesCompanyDefault: !own?.custom,
      version: own?.custom ? own.version : null,
      hasDraft: withDraft.has(department.id),
    };
  });
};

/** One line per configurable request type: the company default in force today, and whether its draft is waiting. */
export const listChainTypes = (ctx: ChainContext, query: ApprovalChainListQuery) =>
  tenantTransaction(async (tx) => {
    const { iso } = await tenantDay(tx, ctx.tenantId);
    const items = [];
    for (const requestType of registeredApprovalSources()) {
      if (query.requestType && query.requestType !== requestType) continue;
      const inForce = await chainInForce(tx, requestType, iso);
      const draft = await tx.approvalChain.findFirst({ where: { requestType, departmentId: null, status: "draft" }, select: { createdAt: true } });
      const retired = await tx.approvalChain.count({ where: { requestType, departmentId: null, status: "retired" } });
      const item = {
        requestType,
        label: requestTypeLabel(requestType),
        inForce: inForce ? { version: inForce.version, effectiveFrom: inForce.effectiveFrom, stepCount: inForce.steps.length } : null,
        hasDraft: draft !== null,
        draftCreatedAt: draft ? draft.createdAt.toISOString() : null,
        retiredVersions: retired,
      };
      if (query.status === "draft" && !item.hasDraft) continue;
      if (query.status === "active" && !item.inForce) continue;
      if (query.status === "retired" && item.retiredVersions === 0) continue;
      items.push(item);
    }
    return { items };
  });

/**
 * Everything the screen needs for one scope of one type: in force, the draft, every published version, and standing
 * warnings. A resignation response also lists the tenant's departments and what each follows, and — for a department
 * scope — the company default it inherits from.
 */
export const getChainType = (ctx: ChainContext, requestType: string, query: ApprovalChainScopeQuery = {}) => {
  configurable(requestType);
  return tenantTransaction(async (tx) => {
    const scope = await resolveScope(tx, requestType, query.departmentId);
    const { iso } = await tenantDay(tx, ctx.tenantId);
    const rows = await tx.approvalChain.findMany({ where: { requestType, departmentId: scope.departmentId }, orderBy: { version: "desc" } });
    const draftRow = rows.find((row) => row.status === "draft") ?? null;
    const own = await chainInForce(tx, requestType, iso, scope.departmentId);
    const custom = own && own.steps.length > 0 ? own : null;
    const companyDefault = scope.departmentId ? await chainInForce(tx, requestType, iso) : null;
    // Warnings about the chain this scope follows, not about a requester: a role that has emptied, a person who has
    // gone. The screen shows them as a banner; the engine raises the HR alert separately when a real step is stuck.
    const warnings = await staticProblems(tx, (custom ?? companyDefault)?.steps ?? []);
    const draftSteps = draftRow ? parseScopedSteps(draftRow.steps, draftRow.departmentId) : [];
    const base = {
      requestType,
      label: requestTypeLabel(requestType),
      inForce: custom ? { id: custom.id, version: custom.version, effectiveFrom: custom.effectiveFrom, steps: custom.steps } : null,
      draft: draftRow
        ? {
            id: draftRow.id,
            version: draftRow.version,
            steps: draftSteps,
            useCompanyDefault: draftSteps.length === 0,
            changeReason: draftRow.changeReason,
            createdAt: draftRow.createdAt.toISOString(),
          }
        : null,
      versions: rows.filter((row) => row.status !== "draft").map(summaryOf),
      warnings,
    };
    if (!DEPARTMENT_SCOPED_TYPES.has(requestType)) return base;
    return {
      ...base,
      scope: { departmentId: scope.departmentId, departmentName: scope.departmentName, usesCompanyDefault: scope.departmentId !== null && !custom },
      companyDefault: companyDefault
        ? { id: companyDefault.id, version: companyDefault.version, effectiveFrom: companyDefault.effectiveFrom, steps: companyDefault.steps }
        : null,
      departments: await departmentStatuses(tx, requestType, iso),
    };
  });
};

/**
 * Saves the one draft of a scope. Editing a draft changes nothing in force; the draft is audited but not published.
 * A request type's own rules (a resignation chain ends with HR Admin, decision 47-3) are not checked here: an incomplete
 * draft may be kept, and the preview reports the rule as blocking while publish refuses it.
 */
export const saveChainDraft = (ctx: ChainContext, requestType: string, input: ApprovalChainDraftInput) => {
  configurable(requestType);
  return tenantTransaction(async (tx) => {
    const scope = await resolveScope(tx, requestType, input.departmentId);
    await lockScope(tx, ctx.tenantId, requestType, scope.departmentId);
    if (input.useCompanyDefault) {
      const everCustomised = await tx.approvalChain.findFirst({
        where: { requestType, departmentId: scope.departmentId, status: { in: ["active", "retired"] } },
        select: { id: true },
      });
      if (!everCustomised) throw new AppError(409, "CONFLICT", `${scope.departmentName} already follows the company default.`);
    }
    const nextSteps: ApprovalChainStep[] = input.useCompanyDefault ? [] : input.steps!;
    const existing = await tx.approvalChain.findFirst({ where: { requestType, departmentId: scope.departmentId, status: "draft" } });
    const latest = await tx.approvalChain.findFirst({
      where: { requestType, departmentId: scope.departmentId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const { iso } = await tenantDay(tx, ctx.tenantId);
    const steps = nextSteps as Prisma.InputJsonValue;
    const row = existing
      ? await tx.approvalChain.update({
          where: { id: existing.id },
          data: { steps, changeReason: input.changeReason, createdBy: ctx.actorUserId },
        })
      : await tx.approvalChain.create({
          data: {
            tenantId: ctx.tenantId,
            requestType,
            departmentId: scope.departmentId,
            // A draft reserves the scope's next version number; publishing it keeps the same number.
            version: (latest?.version ?? 0) + 1,
            steps,
            status: "draft",
            effectiveFrom: dateOfIso(iso),
            changeReason: input.changeReason,
            createdBy: ctx.actorUserId,
          },
        });
    const diff: AuditDiff = {
      requestType: { from: null, to: requestType },
      version: { from: null, to: row.version },
      steps: { from: existing ? parseScopedSteps(existing.steps, existing.departmentId).length : null, to: nextSteps.length },
    };
    if (scope.departmentId) {
      diff.departmentId = { from: null, to: scope.departmentId };
      diff.useCompanyDefault = { from: null, to: nextSteps.length === 0 };
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "approval_chain.draft_save",
      recordType: "ApprovalChain",
      recordId: row.id,
      diff,
      reason: input.changeReason,
    });
    return {
      draft: {
        id: row.id,
        version: row.version,
        steps: nextSteps,
        ...(scope.departmentId ? { useCompanyDefault: nextSteps.length === 0 } : {}),
        changeReason: input.changeReason,
        createdAt: row.createdAt.toISOString(),
      },
    };
  });
};

/**
 * Previews the scope's draft (or what the scope follows today) for one sample request. Reads only: no request, step,
 * notice, audit row or draft change. Safe to call as often as the HR admin likes.
 */
export const previewChainType = (ctx: ChainContext, requestType: string, input: ApprovalChainPreviewInput): Promise<ApprovalChainPreviewResponse> => {
  configurable(requestType);
  const payload = sample(input.payload);
  return tenantTransaction(async (tx) => {
    const scope = await resolveScope(tx, requestType, input.departmentId);
    const { source, steps, usesCompanyDefault } = await chainForPreview(tx, ctx.tenantId, requestType, scope);
    if (source === "none") throw new AppError(409, "CONFLICT", "There is nothing to preview yet. Save a draft first.");
    const requester = await loadPreviewRequester(tx, input.requesterEmployeeId);
    const previewed = await previewChain(tx, { tenantId: ctx.tenantId, requestType, source, steps, requester, payload });
    const result = await withScope(tx, ctx.tenantId, requestType, scope, usesCompanyDefault, requester, previewed);
    const rule = requestType === "resignation" ? resignationChainProblem(steps) : null;
    if (!rule) return result;
    // Publish refuses this chain (assertResignationChain), so the preview says so instead of showing "can publish".
    return {
      ...result,
      problems: [...result.problems, { code: "REQUEST_TYPE_RULE", severity: "blocking", stepIndex: null, message: `${rule}. Add HR Admin as the last step, with no condition.` }],
      canPublish: false,
    };
  });
};

/**
 * Publishes the scope's draft as its next version. Refused (409) while the preview of the draft, for the given sample
 * request, has a blocking problem. The draft row is removed and its steps become the published version, so there is
 * never a draft and a published copy of the same configuration at once. A "use company default" draft is checked
 * against the company default it would return the department to.
 */
export const publishChainType = (ctx: ChainContext, requestType: string, input: ApprovalChainPublishInput) => {
  configurable(requestType);
  const payload = sample(input.payload);
  return tenantTransaction(async (tx) => {
    const scope = await resolveScope(tx, requestType, input.departmentId);
    await lockScope(tx, ctx.tenantId, requestType, scope.departmentId);
    const draft = await tx.approvalChain.findFirst({ where: { requestType, departmentId: scope.departmentId, status: "draft" } });
    if (!draft) throw new AppError(409, "CONFLICT", "There is no draft to publish. Save a draft first.");
    const steps = parseScopedSteps(draft.steps, draft.departmentId);
    const { iso } = await tenantDay(tx, ctx.tenantId);
    const followed = steps.length > 0 ? steps : await companyDefaultSteps(tx, requestType, iso);
    if (requestType === "resignation") assertResignationChain(followed);
    const requester = await loadPreviewRequester(tx, input.requesterEmployeeId);
    const preview = await previewChain(tx, { tenantId: ctx.tenantId, requestType, source: "draft", steps: followed, requester, payload });
    if (!preview.canPublish) throw new AppError(409, "CONFLICT", `This chain can't be published yet. ${blockingMessage(preview.problems)}`);

    await tx.approvalChain.delete({ where: { id: draft.id } });
    const published = await publishApprovalChain(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId }, {
      requestType,
      departmentId: scope.departmentId,
      steps,
      effectiveFrom: input.effectiveFrom,
      changeReason: draft.changeReason,
    });
    return { chain: published, warnings: preview.problems.filter((entry) => entry.severity === "warning") };
  });
};

/**
 * Rollback: publishes an older version of the same scope as a NEW version, effective on the given date. Nothing is
 * edited in place; the older version stays exactly as it was. The same preview gate as publishing applies, and a
 * resignation version is re-checked for the final HR Admin step (in `publishApprovalChain`), so no rollback bypasses it.
 */
export const rollbackChainType = (ctx: ChainContext, requestType: string, input: ApprovalChainRollbackInput) => {
  configurable(requestType);
  const payload = sample(input.payload);
  return tenantTransaction(async (tx) => {
    const scope = await resolveScope(tx, requestType, input.departmentId);
    await lockScope(tx, ctx.tenantId, requestType, scope.departmentId);
    const target = await tx.approvalChain.findFirst({
      where: { requestType, departmentId: scope.departmentId, version: input.version, status: { in: ["active", "retired"] } },
    });
    if (!target) throw new AppError(404, "NOT_FOUND", `Version ${input.version} of this chain does not exist`, "version");
    const steps = parseScopedSteps(target.steps, target.departmentId);
    const { iso } = await tenantDay(tx, ctx.tenantId);
    const followed = steps.length > 0 ? steps : await companyDefaultSteps(tx, requestType, iso);
    const requester = await loadPreviewRequester(tx, input.requesterEmployeeId);
    const preview = await previewChain(tx, { tenantId: ctx.tenantId, requestType, source: "active", steps: followed, requester, payload });
    if (!preview.canPublish) throw new AppError(409, "CONFLICT", `Version ${input.version} can't be restored yet. ${blockingMessage(preview.problems)}`);

    const published = await publishApprovalChain(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId }, {
      requestType,
      departmentId: scope.departmentId,
      steps,
      effectiveFrom: input.effectiveFrom,
      changeReason: input.changeReason,
    });
    const diff: AuditDiff = {
      requestType: { from: null, to: requestType },
      restoredVersion: { from: null, to: input.version },
      version: { from: null, to: published.version },
    };
    if (scope.departmentId) diff.departmentId = { from: null, to: scope.departmentId };
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "approval_chain.rollback",
      recordType: "ApprovalChain",
      recordId: published.id,
      diff,
      reason: input.changeReason,
    });
    return { chain: published, warnings: preview.problems.filter((entry) => entry.severity === "warning") };
  });
};
