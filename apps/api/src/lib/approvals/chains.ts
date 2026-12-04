// Approval chains (spec 37, APR-001), versioned the spec-33 way: publishing is a new version, never an edit. The chain
// in force on a day is the active version with the latest `effectiveFrom` on or before it. Spec 39 builds the
// configuration screen (drafts, preview, rollback) on top of `publishApprovalChain`.
//
// Feature 47: a resignation chain has scopes — the company default (`departmentId` null) and, optionally, one override
// per department, each with its own versions and draft. Every other request type has only the company default.
import { approvalChainStepsSchema, type ApprovalChainStep } from "@hrms/shared";
import { writeAudit, type AuditDiff } from "../audit.js";
import { dateOfIso, isoDateOf } from "../dates.js";
import { AppError } from "../errors.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { TenantTransactionClient } from "../tenant-scope.js";
import { isApprovalTypeName, requestTypeLabel } from "./conditions.js";
import { assertResignationChain } from "./resignation-chain.js";

export type ChainInForce = {
  id: string;
  requestType: string;
  /** Null for the company default; a department id for a resignation override (feature 47). */
  departmentId: string | null;
  version: number;
  effectiveFrom: string;
  /** Empty only for a department version that returns the department to the company default. */
  steps: ApprovalChainStep[];
};

/** Stored steps, read back. A stored chain that no longer parses is a bug, not a user error. */
export const parseChainSteps = (raw: Prisma.JsonValue): ApprovalChainStep[] => {
  const parsed = approvalChainStepsSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`A stored approval chain does not match the step schema: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
};

/** Like `parseChainSteps`, but a department version may be empty: "use the company default from this date". */
export const parseScopedSteps = (raw: Prisma.JsonValue, departmentId: string | null): ApprovalChainStep[] =>
  departmentId !== null && Array.isArray(raw) && raw.length === 0 ? [] : parseChainSteps(raw);

/** Only resignation chains may be scoped to a department (feature 47; a database CHECK says the same). */
export const DEPARTMENT_SCOPED_TYPES: ReadonlySet<string> = new Set(["resignation"]);

/**
 * The version of ONE scope in force on `onDay`: the company default when `departmentId` is null (the only scope any
 * request type other than resignation has), else that department's own version — which may be an empty "use the
 * company default" version. A submission uses `applicableChain`.
 */
export const chainInForce = async (
  tx: Pick<TenantTransactionClient, "approvalChain">,
  requestType: string,
  onDay: string,
  departmentId: string | null = null,
): Promise<ChainInForce | null> => {
  const row = await tx.approvalChain.findFirst({
    where: { requestType, departmentId, status: "active", effectiveFrom: { lte: dateOfIso(onDay) } },
    orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
  });
  if (!row) return null;
  return {
    id: row.id,
    requestType: row.requestType,
    departmentId: row.departmentId,
    version: row.version,
    effectiveFrom: isoDateOf(row.effectiveFrom),
    steps: parseScopedSteps(row.steps, row.departmentId),
  };
};

/**
 * The chain a request submitted on `onDay` follows. Resignation only: the requester's department override in force,
 * unless there is none or it says "use the company default" — then the company default. Every other request type
 * reads the company default exactly as before. Never another tenant's chain: the scoped client and RLS see to that,
 * and the department is matched by id, never by name (a rename changes nothing).
 */
export const applicableChain = async (
  tx: Pick<TenantTransactionClient, "approvalChain">,
  requestType: string,
  onDay: string,
  departmentId: string | null,
): Promise<ChainInForce | null> => {
  if (departmentId && DEPARTMENT_SCOPED_TYPES.has(requestType)) {
    const own = await chainInForce(tx, requestType, onDay, departmentId);
    if (own && own.steps.length > 0) return own;
  }
  return chainInForce(tx, requestType, onDay);
};

/** A request type with no chain in force is a configuration error with a clear message — never an auto-approval. */
export const noChainError = (requestType: string): AppError =>
  new AppError(
    409,
    "CONFLICT",
    `No approval chain is set up for ${requestTypeLabel(requestType)} requests yet, so this can't be submitted. Ask your HR administrator to set one up.`,
  );

export type PublishChainInput = {
  requestType: string;
  /** Null or absent: the company default. A department id: that department's resignation override. */
  departmentId?: string | null;
  /** For a department scope, an empty array publishes "use the company default from this date". */
  steps: unknown;
  /** YYYY-MM-DD. */
  effectiveFrom: string;
  changeReason: string;
};

/** The advisory-lock key of one scope. The company default keeps the key it always had. */
export const chainLockKey = (tenantId: string, requestType: string, departmentId: string | null): string =>
  departmentId ? `approval-chain:${tenantId}:${requestType}:${departmentId}` : `approval-chain:${tenantId}:${requestType}`;

/**
 * Publishes the next version of one scope's chain. Versions of that scope effective on or after the new one's date are
 * retired (they would never apply); earlier ones stay active and keep answering for the days before it. Other scopes
 * are untouched, and so are requests already in flight — they carry their own copy of the chain.
 */
export const publishApprovalChain = async (
  tx: TenantTransactionClient,
  ctx: { tenantId: string; actorUserId: string },
  input: PublishChainInput,
): Promise<ChainInForce> => {
  if (!isApprovalTypeName(input.requestType)) throw new AppError(400, "VALIDATION_ERROR", "Unknown request type", "requestType");
  const departmentId = input.departmentId ?? null;
  if (departmentId && !DEPARTMENT_SCOPED_TYPES.has(input.requestType)) {
    throw new AppError(400, "VALIDATION_ERROR", "Only resignation approval can be set per department", "departmentId");
  }
  const inherit = departmentId !== null && Array.isArray(input.steps) && input.steps.length === 0;
  let steps: ApprovalChainStep[] = [];
  if (!inherit) {
    const parsed = approvalChainStepsSchema.safeParse(input.steps);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the steps", issue ? ["steps", ...issue.path].join(".") : "steps");
    }
    steps = parsed.data;
    // Every resignation chain — the company default and every department override — ends with HR Admin (decision 47-3).
    if (input.requestType === "resignation") assertResignationChain(steps);
  }

  // Serialise publishes of one scope: the version number is read then written.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chainLockKey(ctx.tenantId, input.requestType, departmentId)}))`;
  const latest = await tx.approvalChain.findFirst({
    where: { requestType: input.requestType, departmentId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const version = (latest?.version ?? 0) + 1;
  const effectiveFrom = dateOfIso(input.effectiveFrom);

  const retired = await tx.approvalChain.updateMany({
    where: { requestType: input.requestType, departmentId, status: "active", effectiveFrom: { gte: effectiveFrom } },
    data: { status: "retired" },
  });
  const row = await tx.approvalChain.create({
    data: {
      tenantId: ctx.tenantId,
      requestType: input.requestType,
      departmentId,
      version,
      steps: steps as Prisma.InputJsonValue,
      status: "active",
      effectiveFrom,
      changeReason: input.changeReason,
      createdBy: ctx.actorUserId,
    },
  });

  // The company default's diff is unchanged; a department scope adds which department and whether it inherits.
  const diff: AuditDiff = {
    requestType: { from: null, to: input.requestType },
    version: { from: latest?.version ?? null, to: version },
    effectiveFrom: { from: null, to: input.effectiveFrom },
    steps: { from: null, to: steps.length },
    retiredVersions: { from: null, to: retired.count },
  };
  if (departmentId) {
    diff.departmentId = { from: null, to: departmentId };
    diff.useCompanyDefault = { from: null, to: inherit };
  }
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.actorUserId,
    action: "approval_chain.publish",
    recordType: "ApprovalChain",
    recordId: row.id,
    diff,
    reason: input.changeReason,
  });

  return { id: row.id, requestType: row.requestType, departmentId, version, effectiveFrom: input.effectiveFrom, steps };
};
