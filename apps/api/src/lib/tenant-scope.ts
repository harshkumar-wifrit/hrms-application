import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma } from "../generated/prisma/client.js";
import { appPrisma } from "./prisma.js";

// The models grouped under "TENANT SCOPE" in schema.prisma. Platform-scoped models that also carry
// a tenantId (TenantModule, Device, Invoice) are deliberately excluded from the *query rewriting* below
// — their writes belong to withPlatformAdmin, and a tenant only ever reads its own rows. Row-level
// security (spec 23) still covers them: the database filters them by `app.tenant_id` whatever this set says.
export const TENANT_SCOPED_MODELS = new Set([
  "User",
  "Employee",
  "EmployeeGroup",
  "EmployeeGroupMembership",
  "Department",
  "Designation",
  "LegalEntity",
  "Branch",
  "CostCentre",
  "RoleDefinition",
  "RoleGrant",
  "UserRole",
  // Spec 78: individual Allow/Deny overrides on top of a user's roles.
  "UserPermissionOverride",
  "FieldGrant",
  "Notification",
  "NotificationPreference",
  "NotificationDelivery",
  "NotificationTemplateOverride",
  "NotificationUserSetting",
  "NotificationDigest",
  "PolicyVersion",
  "PeriodLock",
  "EmployeeEducation",
  "BankAccount",
  "StatutoryIdentifier",
  "DependentContact",
  "EmployeeCodeCounter",
  "EmploymentEvent",
  "ReportingLine",
  "DocumentType",
  "Document",
  "DocumentReminder",
  "ApprovalChain",
  "ApprovalRequest",
  "ApprovalStep",
  "Delegation",
  "ProfileChange",
  "Resignation",
  // Spec 46: onboarding templates, joinings, joining-form items and module tasks.
  "OnboardingTemplate",
  "OnboardingTemplateVersion",
  "EmployeeJoining",
  "JoiningFormItem",
  "TaskBundle",
  "Task",
  // Spec 48: holiday calendars, their holidays and assignments, and employees' optional-holiday picks.
  "HolidayCalendar",
  "Holiday",
  "HolidayCalendarAssignment",
  "EmployeeOptionalHoliday",
  "DeviceUserMap",
  "PunchLog",
  "PunchLocation",
  "PunchReview",
  "LocationAcknowledgement",
  "AttendanceDay",
  "AttendanceDayRevision",
  "AttendanceRegularization",
  "PostLockAdjustment",
  "AttendanceLockDay",
  "AttendanceErrorReport",
  "AttendanceNoticeClaim",
  "Shift",
  // Spec 49: shift versions, rotation patterns and their steps, assignments, branch/company defaults, roster overrides.
  "ShiftVersion",
  "RotationPattern",
  "RotationPatternStep",
  "ShiftAssignment",
  "ShiftDefault",
  "RosterOverride",
  "LeaveRequest",
  "LeaveType",
  "LeaveLedgerEntry",
  "AuditLog",
  // Nullable tenantId: a platform job (null) never matches a tenant's filter, so tenant code cannot see it.
  "Job",
  "JobSchedule",
  "ImportBatch",
  "ImportRow",
]);

type TenantContext = { tenantId: string };

const tenantContextStorage = new AsyncLocalStorage<TenantContext>();

export const runWithTenantContext = <T>(tenantId: string, fn: () => T): T =>
  tenantContextStorage.run({ tenantId }, fn);

export const getTenantContext = (): TenantContext | undefined => tenantContextStorage.getStore();

const requireTenantId = (): string => {
  const ctx = tenantContextStorage.getStore();
  if (!ctx) {
    throw new Error(
      "Tenant-scoped query ran without tenant context — call this from inside runWithTenantContext (withTenant sets this up per-request)",
    );
  }
  return ctx.tenantId;
};

export type QueryArgs = Record<string, unknown>;

// Every operation whose args carry a top-level `where` to merge tenantId into — bulk reads/writes
// and single-record ones alike get the exact same treatment below.
const WHERE_SCOPED_OPERATIONS = new Set([
  "findMany",
  "count",
  "aggregate",
  "groupBy",
  "updateMany",
  "deleteMany",
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "update",
  "delete",
]);

/**
 * Pure transform, unit-testable without a real Prisma client: given an operation name and its args,
 * returns args with tenantId woven in — into `where` for reads/updates/deletes, into `data` for
 * creates. `findUnique`/`update`/`delete` rely on Prisma's extended-where-unique support (stable
 * since Prisma 4.16), so a `where` that already targets an id can still carry an extra tenantId
 * filter: a cross-tenant id then resolves to "not found" instead of leaking the row.
 */
export const applyTenantScope = (operation: string, args: QueryArgs, tenantId: string): QueryArgs => {
  const next = { ...args };

  if (operation === "create") {
    next.data = { ...(next.data as QueryArgs | undefined), tenantId };
    return next;
  }

  if (operation === "createMany") {
    const data = next.data;
    next.data = Array.isArray(data) ? data.map((row) => ({ ...(row as QueryArgs), tenantId })) : data;
    return next;
  }

  if (operation === "upsert") {
    next.where = { ...(next.where as QueryArgs | undefined), tenantId };
    next.create = { ...(next.create as QueryArgs | undefined), tenantId };
    return next;
  }

  if (WHERE_SCOPED_OPERATIONS.has(operation)) {
    next.where = { ...(next.where as QueryArgs | undefined), tenantId };
    return next;
  }

  return next;
};

export type TenantScopeMiddlewareParams = {
  model?: string;
  operation: string;
  args: QueryArgs;
  query: (args: QueryArgs) => Promise<unknown>;
};

export const tenantScopeMiddleware = async ({
  model,
  operation,
  args,
  query,
}: TenantScopeMiddlewareParams): Promise<unknown> => {
  if (!model || !TENANT_SCOPED_MODELS.has(model)) {
    return query(args);
  }

  const tenantId = requireTenantId();
  return query(applyTenantScope(operation, args, tenantId));
};

/**
 * The tenant client — two walls, both enforced centrally (guardrail #2, spec 23):
 *
 *  1. The extension rewrites every query on a tenant-scoped model to carry the request's tenantId
 *     (and throws if there is no tenant context), so a cross-tenant id resolves to "not found".
 *  2. Each operation runs as `$transaction([set_config('app.tenant_id', …, true), query])`, so Postgres
 *     itself applies the row-level-security policies as `hrms_app`: a statement that slips past (1) —
 *     a forgotten filter, a raw query — still sees only this tenant's rows. `set_config(…, true)` is
 *     transaction-local, so it never outlives the batch on Neon's pooled connection.
 *
 * Each query pays a BEGIN/COMMIT round trip as a result. Anything that must be atomic uses
 * `tenantTransaction()` below instead; calling `tenantPrisma.$transaction()` directly is banned by lint.
 * Platform code (login, /admin/*, /iclock/*, workers, seed) uses `platformPrisma` from ./prisma.js.
 */
export const tenantPrisma = appPrisma.$extends({
  name: "tenant-rls",
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const tenantId = requireTenantId();
        const scopedArgs =
          model && TENANT_SCOPED_MODELS.has(model)
            ? applyTenantScope(operation, args as unknown as QueryArgs, tenantId)
            : (args as unknown);
        // `query` has to stay a lazy PrismaPromise to be batched, so the scoping above is plain
        // synchronous code here rather than a second (async) extension.
        const [, result] = await appPrisma.$transaction([
          appPrisma.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`,
          (query as unknown as (args: unknown) => Prisma.PrismaPromise<unknown>)(scopedArgs),
        ]);
        return result;
      },
    },
  },
});

// Base of the interactive-transaction client: the same query rewriting, without the per-statement batch
// (the transaction sets the tenant once, up front).
const scopedPrisma = appPrisma.$extends({
  name: "tenant-scoping",
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        return tenantScopeMiddleware({
          model,
          operation,
          args: args as unknown as QueryArgs,
          query: query as unknown as (args: QueryArgs) => Promise<unknown>,
        });
      },
    },
  },
});

/** The transaction client handed to a `tenantTransaction()` callback. */
export type TenantTransactionClient = Omit<typeof scopedPrisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

export type TenantTransactionOptions = {
  maxWait?: number;
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
};

/**
 * Interactive transaction for tenant writes (and `writeAudit`): sets `app.tenant_id` once at the start,
 * so every statement on `tx` runs under row-level security for that tenant, with the same query
 * rewriting as `tenantPrisma`. Use `tx` for everything inside — a query on the outer client opens its
 * own connection and transaction.
 */
export const tenantTransaction = async <R>(
  fn: (tx: TenantTransactionClient) => Promise<R>,
  options?: TenantTransactionOptions,
): Promise<R> => {
  const tenantId = requireTenantId();
  return scopedPrisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  }, options);
};
