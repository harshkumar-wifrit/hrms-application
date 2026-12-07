import type { Prisma } from "../generated/prisma/client.js";
import { protectedFieldNames } from "./field-protection/field-protection-registry.js";
import { platformPrisma } from "./prisma.js";
import { getRequestContext, type AuditSourceValue } from "./request-context.js";
import { tenantPrisma } from "./tenant-scope.js";
import { notifyOwnerOfActivity } from "./notify/owner-activity.js";

// Never call writeAudit outside a transaction — a separate call could commit the mutation and lose
// the audit row (or vice versa) if either half fails. `Prisma.TransactionClient` documents this;
// this list of "starter" methods only a top-level client carries is the runtime backstop for it.
// `$transaction` itself is NOT in this list: Prisma 7's interactive transaction client (the `tx`
// handed to a `$transaction(async (tx) => ...)` callback) also exposes a `$transaction` method,
// so checking for it produces a false positive against a real tx — confirmed against the actual
// Prisma 7.10.0 client, which is why only `$connect`/`$disconnect` are checked.
const CLIENT_ONLY_METHODS = ["$connect", "$disconnect"] as const;

// Structural on purpose: the `tx` from `tenantTransaction()` is an extended client whose
// `auditLog.create` signature is not assignable to the plain `Prisma.TransactionClient`'s, even though
// both accept the same `{ data }` call. Typing only the call writeAudit makes accepts either.
export type AuditTransactionClient = {
  auditLog: { create: (args: { data: Prisma.AuditLogUncheckedCreateInput }) => PromiseLike<unknown> };
};

export type AuditDiffValue = string | number | boolean | null | Record<string, unknown> | unknown[];
export type AuditDiff = Record<string, { from: AuditDiffValue; to: AuditDiffValue; changed?: boolean }>;

const PROTECTED_PLACEHOLDER = "[protected]" as const;

/** The `actorUserId` of a row no person caused — a background job’s own record. The audit views show it as "System". */
export const SYSTEM_ACTOR = "system";

export type WriteAuditParams = {
  tenantId: string | null;
  actorUserId: string;
  action: string;
  recordType: string;
  recordId: string;
  diff?: AuditDiff;
  /** Why the change was made. Required by the callers that must record one (role administration). */
  reason?: string;
  /** Only `sensitive.read` rows carry one — see `recordSensitiveRead`. */
  throttleKey?: string;
  /** Only for a caller that must recognise its own row afterwards (the audit export leaves its own row out of its file). */
  id?: string;
};

const assertIsTransactionClient = (tx: AuditTransactionClient): void => {
  const hasClientOnlyMethod = CLIENT_ONLY_METHODS.some((method) => method in tx);
  if (hasClientOnlyMethod) {
    throw new Error(
      "writeAudit() must be called with the transaction client, not the global Prisma client — " +
        "wrap the mutation in platformPrisma.$transaction(...) or tenantTransaction(...) and pass its tx in.",
    );
  }
};

/**
 * Replaces any protected field's `from`/`to` with "[protected]" (spec 27) before a diff is written — the
 * field names come from `field-protection.ts`'s registry, never a list kept here, so a shape registered
 * anywhere is redacted everywhere. `changed` is still true/false, the one thing worth keeping: a role
 * administration audit row can say "salary changed" without ever saying to what.
 */
export const redactProtectedFields = (diff: AuditDiff): AuditDiff => {
  const protected_ = protectedFieldNames();
  if (protected_.size === 0) return diff;

  const redacted: AuditDiff = {};
  for (const [field, change] of Object.entries(diff)) {
    redacted[field] = protected_.has(field)
      ? { from: PROTECTED_PLACEHOLDER, to: PROTECTED_PLACEHOLDER, changed: change.from !== change.to }
      : change;
  }
  return redacted;
};

/**
 * Writes one AuditLog row. Must run inside the same transaction as the change it records — pass the
 * `tx` from `platformPrisma.$transaction()` (platform actions) or `tenantTransaction()` (tenant
 * actions), never the global `platformPrisma`/`tenantPrisma` client. See coding-standards.md § Audit logging.
 *
 * The caller's IP, user agent, correlation id and source (spec 28) come from the request context, never from
 * the arguments — a caller can neither forget them nor forge them. Outside any request (the seed, a script)
 * the row is `source: "system"` with no IP.
 */
export const writeAudit = async (tx: AuditTransactionClient, params: WriteAuditParams): Promise<void> => {
  assertIsTransactionClient(tx);

  const context = getRequestContext();

  await tx.auditLog.create({
    data: {
      ...(params.id ? { id: params.id } : {}),
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: params.action,
      recordType: params.recordType,
      recordId: params.recordId,
      diff: (params.diff ? redactProtectedFields(params.diff) : undefined) as Prisma.InputJsonValue | undefined,
      reason: params.reason,
      throttleKey: params.throttleKey,
      ip: context?.ip ?? null,
      userAgent: context?.userAgent ?? null,
      source: context?.source ?? "system",
      correlationId: context?.correlationId ?? null,
    },
  });

  // Decision OWN-1: the organization owner hears about meaningful changes made by others, from this row and in this
  // same transaction (so a rolled-back change tells nobody). Returns at once for anything it does not cover.
  await notifyOwnerOfActivity(tx, params);
};

export type AuditLogFilters = {
  from?: Date;
  to?: Date;
  actorUserId?: string;
  action?: string;
  recordType?: string;
  recordId?: string;
  source?: AuditSourceValue;
  /** Exact match on the recorded client address. */
  ip?: string;
  page?: number;
  pageSize?: number;
};

export type AuditLogListResult = {
  items: Prisma.AuditLogModel[];
  total: number;
  page: number;
  pageSize: number;
};

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

const paginate = ({ page, pageSize }: Pick<AuditLogFilters, "page" | "pageSize">) => {
  const safePage = page && page > 0 ? Math.floor(page) : 1;
  const safePageSize = pageSize && pageSize > 0 ? Math.min(Math.floor(pageSize), MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
  return { page: safePage, pageSize: safePageSize, skip: (safePage - 1) * safePageSize, take: safePageSize };
};

export const buildAuditLogWhere = (filters: AuditLogFilters): Prisma.AuditLogWhereInput => {
  const where: Prisma.AuditLogWhereInput = {};

  if (filters.from || filters.to) {
    where.createdAt = {
      ...(filters.from ? { gte: filters.from } : {}),
      ...(filters.to ? { lte: filters.to } : {}),
    };
  }
  if (filters.actorUserId) where.actorUserId = filters.actorUserId;
  if (filters.action) where.action = filters.action;
  if (filters.recordType) where.recordType = filters.recordType;
  if (filters.recordId) where.recordId = filters.recordId;
  if (filters.source) where.source = filters.source;
  if (filters.ip) where.ip = filters.ip;

  return where;
};

/**
 * Paginated reader for platform-scope audit rows (`tenantId: null`) — the platform console. Never
 * returns a tenant's rows: `tenantId: null` is hardcoded into the filter, not accepted as a param.
 */
export const listPlatformAuditLogs = async (filters: AuditLogFilters = {}): Promise<AuditLogListResult> => {
  const { page, pageSize, skip, take } = paginate(filters);
  const where: Prisma.AuditLogWhereInput = { ...buildAuditLogWhere(filters), tenantId: null };

  const [items, total] = await Promise.all([
    platformPrisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
    platformPrisma.auditLog.count({ where }),
  ]);

  return { items, total, page, pageSize };
};

/**
 * Paginated reader for tenant-scope audit rows — the tenant-side audit view. Must run inside
 * `runWithTenantContext` (i.e. behind `withTenant()`); `tenantPrisma` auto-injects the current
 * tenantId into the query and throws if that context is missing, so it can never see another
 * tenant's rows or platform rows.
 */
export const listTenantAuditLogs = async (filters: AuditLogFilters = {}): Promise<AuditLogListResult> => {
  const { page, pageSize, skip, take } = paginate(filters);
  const where = buildAuditLogWhere(filters);

  const [items, total] = await Promise.all([
    tenantPrisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
    tenantPrisma.auditLog.count({ where }),
  ]);

  return { items, total, page, pageSize };
};
