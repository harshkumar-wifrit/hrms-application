// The route manifest. Every route in API_MOUNTS must have exactly one entry here, or the isolation
// sweep fails naming it (src/integration/isolation.int.test.ts). Adding a route to the API means adding
// a case here — that is the point: it forces the question "what happens when tenant A sends tenant B's id?"
//
// Cases are written from tenant A's point of view. `ctx.b` is a second tenant with a row in every model.
import { randomInt, randomUUID } from "node:crypto";
import type { ModuleCode } from "@hrms/shared";
import type { Permission } from "../lib/access/rbac.js";
import type { SeededRows, TestSession, TestTenant, TestUser } from "./factories.js";
import type { Prisma } from "../generated/prisma/client.js";
import { sealTotpSecret } from "../lib/mfa/secret-store.js";
import { newTotpSecret } from "../lib/mfa/totp.js";
import { GENERIC_SOURCE, publishChain, registerGenericApprovalSource } from "./approvals.js";
import { ownerPrisma } from "./owner-prisma.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { inTenant } from "./tenant-context.js";
import { isApprovalSourceRegistered, registerApprovalOutcome } from "../lib/approvals/registry.js";
import { overridesFingerprint } from "../modules/settings/user-permission-service.js";

// An approval decided by the sweep runs its source type's outcome handlers, so the suite's `generic` type must exist.
registerGenericApprovalSource();

// Spec 39: a chain allows one draft per tenant and request type, and the sweep runs its variants concurrently. The publish
// case therefore takes a request type of its own per call from this pool, so no two variants share a draft.
const PUBLISH_POOL = ["generic_publish_a", "generic_publish_b", "generic_publish_c", "generic_publish_d", "generic_publish_e", "generic_publish_f"];
const noopOutcome = async (): Promise<void> => undefined;
for (const type of PUBLISH_POOL) {
  if (!isApprovalSourceRegistered(type)) {
    registerApprovalOutcome(type, { onApproved: noopOutcome, onRejected: noopOutcome, onSentBack: noopOutcome, onWithdrawn: noopOutcome });
  }
}
let nextPublishType = 0;

export type IsolationContext = {
  a: { tenant: TestTenant; admin: TestUser; session: TestSession; rows: SeededRows };
  b: { tenant: TestTenant; rows: SeededRows };
  /** New rows owned by tenant A, for requests that mutate or delete them. */
  fresh: {
    department: () => Promise<Prisma.DepartmentModel>;
    designation: () => Promise<Prisma.DesignationModel>;
    legalEntity: () => Promise<Prisma.LegalEntityModel>;
    branch: () => Promise<Prisma.BranchModel>;
    costCentre: () => Promise<Prisma.CostCentreModel>;
    employeeGroup: (status?: "active" | "inactive") => Promise<Prisma.EmployeeGroupModel>;
    employee: () => Promise<Prisma.EmployeeModel>;
    user: (role: "hr" | "manager" | "employee") => Promise<Prisma.UserModel>;
    /** A login of tenant A that was invited and has not chosen a password yet, so its invite can be resent. */
    invitedUser: () => Promise<Prisma.UserModel>;
    /** A custom role of tenant A's that its admin does not hold, so its grants can be edited. */
    role: () => Promise<Prisma.RoleDefinitionModel>;
    /** A user of tenant A holding one role, with that assignment. */
    userRole: () => Promise<{ user: Prisma.UserModel; userRole: Prisma.UserRoleModel }>;
    /** An unread notification for tenant A's admin (the session the sweep acts as). */
    notification: () => Promise<Prisma.NotificationModel>;
    /** A `failed` email delivery of tenant A's, which the delivery log can retry. */
    failedDelivery: () => Promise<Prisma.NotificationDeliveryModel>;
    /** A draft policy version (employee ID format) on a new branch of tenant A's, so it can be edited, discarded or published. */
    policyDraft: () => Promise<Prisma.PolicyVersionModel>;
  };
  unique: (prefix: string) => string;
};

// Spec 48: fresh holiday rows of tenant A's, so the sweep's concurrent variants never share one.
const HOLIDAYS = "/api/holidays";
let holidayDay = 0;
const freshHolidayCalendar = async (ctx: IsolationContext, options: { year?: number; status?: "draft" | "published" } = {}) =>
  ownerPrisma.holidayCalendar.create({
    data: {
      tenantId: ctx.a.tenant.id,
      name: ctx.unique("fresh-calendar"),
      year: options.year ?? 2031,
      optionalAllowance: 2,
      status: options.status ?? "draft",
      ...(options.status === "published" ? { publishedAt: new Date(), publishedBy: ctx.a.admin.id } : {}),
      createdBy: ctx.a.admin.id,
    },
  });
const freshHoliday = async (ctx: IsolationContext, kind: "mandatory" | "optional" = "mandatory", status: "draft" | "published" = "draft") => {
  const calendar = await freshHolidayCalendar(ctx, { year: 2031, status });
  holidayDay = (holidayDay % 300) + 1;
  const date = new Date(Date.UTC(2031, 0, holidayDay));
  const holiday = await ownerPrisma.holiday.create({
    data: { tenantId: ctx.a.tenant.id, calendarId: calendar.id, date, name: ctx.unique("fresh-holiday"), kind, createdBy: ctx.a.admin.id },
  });
  return { calendar, holiday };
};
const freshAssignment = async (ctx: IsolationContext) => {
  const calendar = await freshHolidayCalendar(ctx);
  return ownerPrisma.holidayCalendarAssignment.create({
    data: {
      tenantId: ctx.a.tenant.id, calendarId: calendar.id, branchId: ctx.a.rows.branch.id,
      effectiveFrom: new Date("2031-01-01T00:00:00.000Z"), effectiveTo: new Date("2031-12-31T00:00:00.000Z"), createdBy: ctx.a.admin.id,
    },
  });
};
const freshPick = async (ctx: IsolationContext) => {
  const { calendar, holiday } = await freshHoliday(ctx, "optional", "published");
  return ownerPrisma.employeeOptionalHoliday.create({
    data: {
      tenantId: ctx.a.tenant.id, employeeId: ctx.a.rows.employee.id, holidayId: holiday.id, holidayName: holiday.name,
      calendarId: calendar.id, date: holiday.date, pickedBy: ctx.a.admin.id,
    },
  });
};

// Spec 49: fresh shift and roster rows. The sweep runs a probe's variants at once, so each call makes its own rows; rows
// that share an employee (tenant B's seeded one) take a new day each, clear of the one-per-day and no-overlap rules.
// All dates are in 2031: after today, so nothing is published as `roster.changed`, and clear of the seeded 2025 lock.
const SHIFTS = "/api/shifts";
const ROSTER = "/api/roster";
let rosterDay = 0;
const nextRosterDay = (): string => {
  rosterDay = (rosterDay % 300) + 1;
  return new Date(Date.UTC(2031, 0, rosterDay)).toISOString().slice(0, 10);
};
const utcDay = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const freshShift = async (ctx: IsolationContext) => {
  const shift = await ownerPrisma.shift.create({
    data: { tenantId: ctx.a.tenant.id, code: ctx.unique("SH").toUpperCase(), name: ctx.unique("fresh-shift"), kind: "fixed", createdBy: ctx.a.admin.id },
  });
  await ownerPrisma.shiftVersion.create({
    data: { tenantId: ctx.a.tenant.id, shiftId: shift.id, effectiveFrom: utcDay("2020-01-01"), startTime: "09:00", endTime: "18:00", crossesMidnight: false, createdBy: ctx.a.admin.id },
  });
  return shift;
};
const rotationIn = async (tenantId: string, shiftId: string, createdBy: string, name: string) => {
  const pattern = await ownerPrisma.rotationPattern.create({ data: { tenantId, name, anchorDate: utcDay("2031-01-01"), status: "draft", createdBy } });
  await ownerPrisma.rotationPatternStep.createMany({
    data: [{ tenantId, patternId: pattern.id, position: 1, shiftId, days: 5 }, { tenantId, patternId: pattern.id, position: 2, shiftId: null, days: 2 }],
  });
  return pattern;
};
const freshRotation = (ctx: IsolationContext) => rotationIn(ctx.a.tenant.id, ctx.a.rows.shift.id, ctx.a.admin.id, ctx.unique("fresh-rotation"));
const foreignRotation = (ctx: IsolationContext) => rotationIn(ctx.b.tenant.id, ctx.b.rows.shift.id, "test", ctx.unique("foreign-rotation"));
/** A company default in a branch of its own, starting in 2031 (not started, so it can be corrected or cancelled). */
const defaultIn = async (tenantId: string, legalEntityId: string, shiftId: string, actorId: string, name: string) => {
  const branch = await ownerPrisma.branch.create({ data: { tenantId, legalEntityId, name, timezone: null } });
  return ownerPrisma.shiftDefault.create({ data: { tenantId, branchId: branch.id, shiftId, effectiveFrom: utcDay("2031-01-01"), createdBy: actorId } });
};
const freshDefault = (ctx: IsolationContext) => defaultIn(ctx.a.tenant.id, ctx.a.tenant.legalEntityId, ctx.a.rows.shift.id, ctx.a.admin.id, ctx.unique("fresh-default-branch"));
/** Tenant B's company default for one day of its own (a new year per call, so the one-day ranges never overlap). The snapshot
 *  the isolation suite takes of B does not include shift defaults, so creating it here does not count as a change to B. */
let foreignDefaultYear = 2060;
const foreignDefault = (ctx: IsolationContext) => {
  foreignDefaultYear += 1;
  const day = utcDay(`${foreignDefaultYear}-01-01`);
  return ownerPrisma.shiftDefault.create({ data: { tenantId: ctx.b.tenant.id, branchId: null, shiftId: ctx.b.rows.shift.id, effectiveFrom: day, effectiveTo: day, createdBy: "test" } });
};
/** An open assignment of a new employee of tenant A's, starting in the future (so it can be ended or cancelled). */
const freshShiftAssignment = async (ctx: IsolationContext) => {
  const employee = await ctx.fresh.employee();
  return ownerPrisma.shiftAssignment.create({
    data: { tenantId: ctx.a.tenant.id, employeeId: employee.id, shiftId: ctx.a.rows.shift.id, effectiveFrom: utcDay("2031-01-01"), createdBy: ctx.a.admin.id },
  });
};
/** A one-day assignment of tenant B's seeded employee, on a day of its own. */
const foreignShiftAssignment = (ctx: IsolationContext) => {
  const day = utcDay(nextRosterDay());
  return ownerPrisma.shiftAssignment.create({
    data: { tenantId: ctx.b.tenant.id, employeeId: ctx.b.rows.employee.id, shiftId: ctx.b.rows.shift.id, effectiveFrom: day, effectiveTo: day, createdBy: "test" },
  });
};
const freshRosterOverride = async (ctx: IsolationContext) => {
  const employee = await ctx.fresh.employee();
  return ownerPrisma.rosterOverride.create({
    data: { tenantId: ctx.a.tenant.id, employeeId: employee.id, date: utcDay("2031-03-02"), shiftId: ctx.a.rows.shift.id, reason: "Isolation sweep", createdBy: ctx.a.admin.id },
  });
};
const foreignRosterOverride = (ctx: IsolationContext) =>
  ownerPrisma.rosterOverride.create({
    data: { tenantId: ctx.b.tenant.id, employeeId: ctx.b.rows.employee.id, date: utcDay(nextRosterDay()), isOff: true, reason: "Isolation sweep", createdBy: "test" },
  });
const shiftBody = (ctx: IsolationContext) => ({
  code: ctx.unique("SH"), name: ctx.unique("probe-shift"), kind: "fixed", effectiveFrom: "2031-01-01", startTime: "09:00", endTime: "18:00",
});
const rotationBody = (ctx: IsolationContext, shiftId: string) => ({
  name: ctx.unique("probe-rotation"), anchorDate: "2031-01-01", steps: [{ shiftId, days: 5 }, { shiftId: null, days: 2 }],
});

// Spec 78: an active individual Allow for a user, written as the owner (the sweep's fixtures bypass the service).
const freshOverride = (tenantId: string, userId: string, createdBy: string) =>
  ownerPrisma.userPermissionOverride.create({
    data: { tenantId, userId, permission: "report:view", effect: "allow", scope: "all", reason: "Isolation sweep fixture", createdBy },
  });

/**
 * Tenant B's override for a foreign probe. The sweep builds one probe per smuggle variant at once, and only one active
 * override per (user, permission) may exist (decision D-78-6), so each probe takes the next key that is Allow-eligible at
 * `all`, on tenant B's seeded user (whose own seeded row is a Deny of `report:export`, not in this list). The override
 * table is not part of the tenant snapshot, so creating these rows does not disturb the "B unchanged" check.
 */
const FOREIGN_OVERRIDE_KEYS = [
  "employee:read", "employee:read-personal", "employee:write", "attendance:read", "attendance:correct", "leave:approve", "report:view",
  "document:view", "document:upload", "document:manage", "approval:act", "resignation:manage", "onboarding:manage",
] as const;
let foreignOverrideCount = 0;
const freshForeignOverride = (tenantId: string, userId: string, createdBy: string) => {
  const permission = FOREIGN_OVERRIDE_KEYS[foreignOverrideCount++ % FOREIGN_OVERRIDE_KEYS.length]!;
  return ownerPrisma.userPermissionOverride.create({
    data: { tenantId, userId, permission, effect: "allow", scope: "all", reason: "Isolation sweep fixture", createdBy },
  });
};

export type Probe = { path: string; body?: unknown };
export type OwnProbe = Probe & { status: number };
type Maybe<T> = T | Promise<T>;

export type TenantRouteCase = {
  kind: "tenant";
  /**
   * The permission the route's guard requires — also what the permission-matrix test calls. A list means
   * "any of" (spec 26a: `GET /api/settings/users` opens on `settings:manage` OR `role:assign`).
   */
  permission: Permission | Permission[];
  /** Absent for routes that belong to no module (Settings). */
  module?: ModuleCode;
  /** Strict input schemas reject a smuggled tenantId on these channels with a validation response. */
  smuggledInputStatus?: { query?: number; body?: number };
  /** Uses tenant B's id in the path. Expect 404 — never 403, never B's data. */
  foreign?: (ctx: IsolationContext) => Maybe<Probe>;
  /** Carries B's ids in the body (managerId, departmentId, …). Expect a 4xx and no change to B. */
  foreignRefs?: (ctx: IsolationContext) => Maybe<Probe[]>;
  /** A normal request on A's own data. Run with tenantId smuggled in header, query and body too. */
  own: (ctx: IsolationContext) => Maybe<OwnProbe>;
};

/** A tenant route that needs no permission. Everything is as strict as a `TenantRouteCase`: tenant B's ids are 404, tenantId is never read from the request. */
export type OwnDataRouteCase = Omit<TenantRouteCase, "kind" | "permission" | "module"> & { kind: "tenant-session" };

export type RouteCase =
  | TenantRouteCase
  /** withPlatformAdmin: anonymous → 401, every tenant role → 403. */
  | { kind: "platform" }
  /** No session needed (login, refresh, logout). */
  | { kind: "public" }
  /** Any signed-in user, returns only the caller's own session. */
  | { kind: "session" }
  /** withTenantSession (spec 30): a live tenant session and no permission — the route only ever returns the caller's own data. */
  | OwnDataRouteCase;

/** A valid employee-ID-format version body, company-wide unless `overrides` narrows it. Far in the future, clear of the seeded closed period. */
const policyBody = (_ctx: IsolationContext, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  scopeType: "none",
  effectiveFrom: "2030-01-01",
  config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 },
  changeReason: "Isolation sweep",
  ...overrides,
});

const policyEditBody = (): Record<string, unknown> => ({
  effectiveFrom: "2030-02-01",
  config: { schemaVersion: 1, prefix: "EDT", separator: "-", padLength: 5, startAt: 1 },
  changeReason: "Isolation sweep edit",
});

export const employeeBody = (
  employee: Pick<Prisma.EmployeeModel, "code" | "name" | "email" | "legalEntityId">,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  code: employee.code,
  name: employee.name,
  email: employee.email,
  legalEntityId: employee.legalEntityId,
  joinedAt: "2024-01-15",
  status: "active",
  ...overrides,
});

/** A job change effective in June 2025, clear of the seeded closed period (January 2025). */
const eventBody = (type: string, changes: Record<string, string>): Record<string, unknown> => ({
  type,
  effectiveDate: "2025-06-01",
  reason: "Isolation sweep",
  changes,
});

const dottedBody = (managerEmployeeId: string): Record<string, unknown> => ({
  managerEmployeeId,
  effectiveFrom: "2025-06-01",
  reason: "Isolation sweep",
});

const bankEditBody = (holderName = "Edited Holder"): Record<string, unknown> => ({
  bankName: "HDFC Bank",
  holderName,
  effectiveFrom: "2025-01-01",
});

/** A 12-digit UAN no other test is likely to use — the same number twice in one tenant is refused by design. */
const freshUan = (): string => `1${String(Math.floor(Math.random() * 1e11)).padStart(11, "0")}`;

/**
 * One section route of the employee record (spec 34): `METHOD /employees/:id/<section>`. Tenant B's employee is a 404,
 * and a fresh employee of tenant A takes the save.
 */
const recordSection = (
  method: "PUT" | "POST",
  section: string,
  permission: Permission,
  body: (ctx: IsolationContext) => Record<string, unknown>,
  status = 200,
): Record<string, RouteCase> => ({
  [`${method} ${CORE_HR}/employees/:id/${section}`]: {
    kind: "tenant",
    permission,
    module: "core_hr",
    foreign: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/${section}`, body: body(ctx) }),
    own: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return { path: `${CORE_HR}/employees/${mine.id}/${section}`, body: body(ctx), status };
    },
  },
});

type OrgUnitKey = "legalEntity" | "branch" | "costCentre";

/**
 * The five routes every org-structure unit (legal entity, branch, cost centre) has: list, create, edit,
 * deactivate, reactivate. `create` builds the POST body, `edit` the PATCH body — both from tenant A's point of view.
 */
const orgUnit = (
  key: OrgUnitKey,
  base: string,
  module: ModuleCode,
  bodies: {
    create: (ctx: IsolationContext) => Record<string, unknown>;
    edit: (ctx: IsolationContext) => Record<string, unknown>;
    foreignCreate?: (ctx: IsolationContext) => Record<string, unknown>[];
  },
): Record<string, RouteCase> => {
  const tenantCase = { kind: "tenant" as const, permission: "org:manage" as const, module };
  const foreignId = (ctx: IsolationContext): string => ctx.b.rows[key].id;
  const freshId = async (ctx: IsolationContext): Promise<string> => (await ctx.fresh[key]()).id;

  return {
    [`GET ${base}`]: { ...tenantCase, own: () => ({ path: base, status: 200 }) },
    [`POST ${base}`]: {
      ...tenantCase,
      ...(bodies.foreignCreate
        ? { foreignRefs: (ctx: IsolationContext) => bodies.foreignCreate!(ctx).map((body) => ({ path: base, body })) }
        : {}),
      own: (ctx) => ({ path: base, body: bodies.create(ctx), status: 201 }),
    },
    [`PATCH ${base}/:id`]: {
      ...tenantCase,
      foreign: (ctx) => ({ path: `${base}/${foreignId(ctx)}`, body: bodies.edit(ctx) }),
      own: async (ctx) => ({ path: `${base}/${await freshId(ctx)}`, body: bodies.edit(ctx), status: 200 }),
    },
    [`POST ${base}/:id/deactivate`]: {
      ...tenantCase,
      foreign: (ctx) => ({ path: `${base}/${foreignId(ctx)}/deactivate` }),
      own: async (ctx) => ({ path: `${base}/${await freshId(ctx)}/deactivate`, status: 200 }),
    },
    [`POST ${base}/:id/reactivate`]: {
      ...tenantCase,
      foreign: (ctx) => ({ path: `${base}/${foreignId(ctx)}/reactivate` }),
      own: async (ctx) => ({ path: `${base}/${await freshId(ctx)}/reactivate`, status: 200 }),
    },
  };
};

const org = (kind: "department" | "designation", base: string, module: ModuleCode): Record<string, RouteCase> => ({
  [`GET ${base}`]: {
    kind: "tenant",
    permission: "org:manage",
    module,
    own: () => ({ path: base, status: 200 }),
  },
  [`POST ${base}`]: {
    kind: "tenant",
    permission: "org:manage",
    module,
    own: (ctx) => ({ path: base, body: { name: ctx.unique(kind) }, status: 201 }),
  },
  [`PATCH ${base}/:id`]: {
    kind: "tenant",
    permission: "org:manage",
    module,
    foreign: (ctx) => ({ path: `${base}/${ctx.b.rows[kind].id}`, body: { name: ctx.unique("renamed") } }),
    own: async (ctx) => ({
      path: `${base}/${(await ctx.fresh[kind]()).id}`,
      body: { name: ctx.unique("renamed") },
      status: 200,
    }),
  },
  [`DELETE ${base}/:id`]: {
    kind: "tenant",
    permission: "org:manage",
    module,
    foreign: (ctx) => ({ path: `${base}/${ctx.b.rows[kind].id}` }),
    own: async (ctx) => ({ path: `${base}/${(await ctx.fresh[kind]()).id}`, status: 200 }),
  },
});

const CORE_HR = "/api/core-hr";
const SETTINGS = "/api/settings";
const ATTENDANCE = "/api/attendance";
const LEAVE = "/api/leave";
const DOCUMENTS = "/api/documents";
const APPROVALS = "/api/approvals";

/** A valid document type body (spec 36); a create adds `code`, an edit `status`. */
const documentTypeBody = (extra: Record<string, unknown>): Record<string, unknown> => ({
  name: "Isolation sweep type",
  isMandatory: false,
  requiresExpiry: false,
  reminderLeadDays: [30],
  sensitiveGroup: null,
  employeeCanView: true,
  employeeCanUpload: true,
  ...extra,
});

const uploadBody = (employeeId: string, typeId: string): Record<string, unknown> => ({
  employeeId,
  typeId,
  filename: "passport.pdf",
  contentType: "application/pdf",
  sizeBytes: 2048,
  expiresOn: null,
});

/** A document of tenant A's seeded type on A's seeded employee, in the given state. */
const freshDocument = (ctx: IsolationContext, data: { status: "pending_scan" | "clean"; uploadedBy: string }) =>
  ownerPrisma.document.create({
    data: {
      tenantId: ctx.a.tenant.id,
      employeeId: ctx.a.rows.employee.id,
      typeId: ctx.a.rows.documentType.id,
      filename: "sweep.pdf",
      contentType: "application/pdf",
      sizeBytes: 1024,
      storageKey: `tenants/${ctx.a.tenant.id}/employees/${ctx.a.rows.employee.id}/${randomUUID()}`,
      ...data,
    },
  });
/**
 * An open `generic` request of tenant A's (spec 37), one pending step. By default the seeded employee asks and A's admin
 * (who holds `approval:act` at `all`) is the approver; `asRequester` turns that round, for a withdrawal.
 */
const freshApproval = async (ctx: IsolationContext, options: { asRequester?: boolean } = {}) => {
  const { admin, rows, tenant } = ctx.a;
  const requester = options.asRequester ? { userId: admin.id, employeeId: admin.employeeId! } : { userId: rows.user.id, employeeId: rows.employee.id };
  const approver = options.asRequester ? { userId: rows.user.id, employeeId: rows.employee.id } : { userId: admin.id, employeeId: admin.employeeId };
  const request = await ownerPrisma.approvalRequest.create({
    data: {
      tenantId: tenant.id,
      requestType: GENERIC_SOURCE,
      sourceType: GENERIC_SOURCE,
      sourceId: randomUUID(),
      requesterEmployeeId: requester.employeeId,
      requesterUserId: requester.userId,
      chainId: rows.approvalChain.id,
      chainVersion: 1,
      chainSnapshot: [{ kind: "reporting_manager" }],
      payload: {},
    },
  });
  await ownerPrisma.approvalStep.create({
    data: {
      tenantId: tenant.id,
      requestId: request.id,
      round: 1,
      index: 0,
      kind: "reporting_manager",
      status: "pending",
      resolvedApproverUserId: approver.userId,
      resolvedApproverEmployeeId: approver.employeeId,
      activatedAt: new Date(),
    },
  });
  return request;
};


// ── Spec 46 fixtures ──────────────────────────────────────────────────────────────────────────────
/** A template of tenant A's on a designation of its own (one live template per match), with a draft that has one item. */
const freshOnboardingTemplate = async (ctx: IsolationContext) => {
  const designation = await ctx.fresh.designation();
  const template = await ownerPrisma.onboardingTemplate.create({
    data: { tenantId: ctx.a.tenant.id, name: ctx.unique("Sweep template"), matchType: "designation", matchId: designation.id, createdBy: ctx.a.admin.id },
  });
  await ownerPrisma.onboardingTemplateVersion.create({
    data: {
      tenantId: ctx.a.tenant.id,
      templateId: template.id,
      version: 1,
      status: "draft",
      items: [{ key: "sweep", title: "Sweep item", description: null, owner: { type: "manager" }, dueOffsetDays: 0, reminderLeadDays: 0 }],
      createdBy: ctx.a.admin.id,
    },
  });
  return template;
};

/** A fresh employee of tenant A's with a pending joining and one submitted joining-form item (`personal`). */
const freshJoining = async (ctx: IsolationContext) => {
  const employee = await ctx.fresh.employee();
  const joining = await ownerPrisma.employeeJoining.create({ data: { tenantId: ctx.a.tenant.id, employeeId: employee.id, createdBy: "system" } });
  await ownerPrisma.joiningFormItem.create({
    data: { tenantId: ctx.a.tenant.id, joiningId: joining.id, employeeId: employee.id, itemKey: "personal", status: "submitted", submittedAt: new Date() },
  });
  return employee;
};

/** An open task of tenant A's owned by A's admin (the session the sweep acts as). */
const freshTask = async (ctx: IsolationContext) =>
  ownerPrisma.task.create({
    data: {
      tenantId: ctx.a.tenant.id,
      sourceType: "onboarding",
      sourceId: randomUUID(),
      itemKey: "sweep",
      subjectEmployeeId: ctx.a.rows.employee.id,
      title: "Sweep task",
      ownerType: "user",
      ownerUserIds: [ctx.a.admin.id],
      createdBy: "system",
    },
  });

const ONBOARDING = "/api/onboarding";

/** Every role-administration write needs a reason (spec 26). */
const REASON = "Integration test";

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (offsetDays: number): string => new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

/** A valid delegation body: starts two days out, so it is never in the past in any time zone, and runs two days. */
const delegationBody = (delegateUserId: string): Record<string, unknown> => ({
  delegateUserId,
  fromDate: isoDay(2),
  toDate: isoDay(3),
  reason: REASON,
});

/** An active delegation from the session admin of tenant A to A's seeded user, for a revoke. */
const freshDelegation = (ctx: IsolationContext) =>
  ownerPrisma.delegation.create({
    data: {
      tenantId: ctx.a.tenant.id,
      delegatorUserId: ctx.a.admin.id,
      delegateUserId: ctx.a.rows.user.id,
      kind: "approvals",
      fromDate: new Date(`${isoDay(2)}T00:00:00.000Z`),
      toDate: new Date(`${isoDay(3)}T00:00:00.000Z`),
      reason: `Sweep ${ctx.unique("delegation")}`,
      createdBy: ctx.a.admin.id,
    },
  });

const freshImportBatch = (tenantId: string, uploadedBy: string) =>
  ownerPrisma.importBatch.create({
    data: {
      tenantId,
      uploadedBy,
      kind: "employees",
      status: "validated",
      fileName: "isolation.csv",
      fileHash: randomUUID(),
    },
  });

const importBatchPath = async (ctx: IsolationContext, suffix = ""): Promise<string> => {
  const batch = await freshImportBatch(ctx.a.tenant.id, ctx.a.admin.id);
  return `${CORE_HR}/imports/${batch.id}${suffix}`;
};

const leaveBatchPath = async (ctx: IsolationContext, suffix = "", foreign = false): Promise<string> => {
  const tenant = foreign ? ctx.b.tenant : ctx.a.tenant;
  const user = foreign ? ctx.b.rows.user : ctx.a.admin;
  const batch = await ownerPrisma.importBatch.create({ data: { tenantId: tenant.id, uploadedBy: user.id,
    kind: "leave_opening_balance", status: "validated", fileName: "leave.csv", fileHash: randomUUID() } });
  return `${LEAVE}/imports/${batch.id}${suffix}`;
};

export const ROUTE_CASES: Record<string, RouteCase> = {
  [`GET ${LEAVE}/me/balances`]: { kind: "tenant", module: "attendance", permission: "leave:read", own: () => ({ path: `${LEAVE}/me/balances`, status: 200 }) },
  [`GET ${LEAVE}/me/ledger`]: { kind: "tenant", module: "attendance", permission: "leave:read", own: () => ({ path: `${LEAVE}/me/ledger`, status: 200 }) },
  [`GET ${LEAVE}/employees`]: { kind: "tenant", module: "attendance", permission: "leave:read", own: () => ({ path: `${LEAVE}/employees`, status: 200 }) },
  [`GET ${LEAVE}/employees/:id/balances`]: { kind: "tenant", module: "attendance", permission: "leave:read",
    foreign: (ctx) => ({ path: `${LEAVE}/employees/${ctx.b.rows.employee.id}/balances` }),
    own: (ctx) => ({ path: `${LEAVE}/employees/${ctx.a.rows.employee.id}/balances`, status: 200 }) },
  [`GET ${LEAVE}/employees/:id/ledger`]: { kind: "tenant", module: "attendance", permission: "leave:read",
    foreign: (ctx) => ({ path: `${LEAVE}/employees/${ctx.b.rows.employee.id}/ledger` }),
    own: (ctx) => ({ path: `${LEAVE}/employees/${ctx.a.rows.employee.id}/ledger`, status: 200 }) },
  [`GET ${LEAVE}/locked/ledger`]: { kind: "tenant", module: "attendance", permission: "attendance:read-locked",
    own: (ctx) => ({ path: `${LEAVE}/locked/ledger?employeeId=${ctx.a.rows.employee.id}&from=2025-01-01&to=2025-01-31`, status: 200 }) },
  [`POST ${LEAVE}/adjustments`]: { kind: "tenant", module: "attendance", permission: "leave:adjust", smuggledInputStatus: { body: 400 },
    foreignRefs: (ctx) => [{ path: `${LEAVE}/adjustments`, body: { employeeId: ctx.b.rows.employee.id, leaveTypeId: ctx.a.rows.leaveType.id,
      direction: "credit", quantity: "1.00", reason: "Probe", idempotencyKey: randomUUID() } },
      { path: `${LEAVE}/adjustments`, body: { employeeId: ctx.a.rows.employee.id, leaveTypeId: ctx.b.rows.leaveType.id,
        direction: "credit", quantity: "1.00", reason: "Probe", idempotencyKey: randomUUID() } }],
    own: (ctx) => ({ path: `${LEAVE}/adjustments`, body: { employeeId: ctx.a.rows.employee.id, leaveTypeId: ctx.a.rows.leaveType.id,
      direction: "credit", quantity: "1.00", reason: "Probe", idempotencyKey: randomUUID() }, status: 409 }) },
  [`GET ${LEAVE}/imports/template.csv`]: { kind: "tenant", module: "attendance", permission: "leave:adjust", own: () => ({ path: `${LEAVE}/imports/template.csv`, status: 200 }) },
  [`POST ${LEAVE}/imports`]: { kind: "tenant", module: "attendance", permission: "leave:adjust", own: () => ({ path: `${LEAVE}/imports`, body: {}, status: 400 }) },
  ...Object.fromEntries(["", "/preview", "/results", "/errors.csv", "/reconciliation.csv"].map((suffix) => [
    `GET ${LEAVE}/imports/:id${suffix}`, { kind: "tenant", module: "attendance", permission: "leave:adjust",
      foreign: async (ctx: IsolationContext) => ({ path: await leaveBatchPath(ctx, suffix, true) }),
      own: async (ctx: IsolationContext) => ({ path: await leaveBatchPath(ctx, suffix), status: 200 }) },
  ])),
  [`POST ${LEAVE}/imports/:id/commit`]: { kind: "tenant", module: "attendance", permission: "leave:adjust", smuggledInputStatus: { body: 400 },
    foreign: async (ctx) => ({ path: await leaveBatchPath(ctx, "/commit", true), body: { mode: "all_or_nothing" } }),
    own: async (ctx) => ({ path: await leaveBatchPath(ctx, "/commit"), body: { mode: "all_or_nothing" }, status: 202 }) },
  [`DELETE ${LEAVE}/imports/:id`]: { kind: "tenant", module: "attendance", permission: "leave:adjust",
    foreign: async (ctx) => ({ path: await leaveBatchPath(ctx, "", true) }),
    own: async (ctx) => ({ path: await leaveBatchPath(ctx), status: 200 }) },
  // The sweep tenant has no published attendance rules; authorized access reaches that configuration gate.
  "GET /api/attendance/me": { kind: "tenant", module: "attendance", permission: ["attendance:read", "attendance:check-in"], own: () => ({ path: "/api/attendance/me", status: 409 }) },
  "GET /api/attendance/me/eligibility": { kind: "tenant", module: "attendance", permission: ["attendance:read", "attendance:check-in"], own: () => ({ path: "/api/attendance/me/eligibility", status: 200 }) },
  "POST /api/attendance/punches": { kind: "tenant", module: "attendance", permission: "attendance:check-in", own: () => ({ path: "/api/attendance/punches", body: { kind: "in", idempotencyKey: randomUUID() }, status: 409 }) },

  // Spec 52-56 (attendance). Own probes run as the sweep's tenant admin; a fresh row is used wherever the call changes state.
  // Strict request schemas refuse a smuggled tenantId in the body (400). Reads that need the published attendance rules,
  // regularization or period policy stop at POLICY_NOT_CONFIGURED (409): the sweep tenant publishes none.
  "GET /api/attendance/me/location-notice": { kind: "tenant", module: "attendance", permission: "attendance:check-in", own: () => ({ path: "/api/attendance/me/location-notice", status: 409 }) },
  "POST /api/attendance/me/location-notice/acknowledge": { kind: "tenant", module: "attendance", permission: "attendance:check-in", smuggledInputStatus: { body: 400 }, own: () => ({ path: "/api/attendance/me/location-notice/acknowledge", body: { version: 1 }, status: 409 }) },
  "GET /api/attendance/location-settings": { kind: "tenant", module: "attendance", permission: "settings:manage", own: () => ({ path: "/api/attendance/location-settings", status: 200 }) },
  "PATCH /api/attendance/location-settings": { kind: "tenant", module: "attendance", permission: "settings:manage", smuggledInputStatus: { body: 400 }, own: () => ({ path: "/api/attendance/location-settings", body: { locationCaptureEnabled: false, punchLocationRetentionDays: 90, missingPunchNoticeAt: "10:00", reason: "Isolation sweep" }, status: 200 }) },
  "POST /api/attendance/location-notice": { kind: "tenant", module: "attendance", permission: "settings:manage", smuggledInputStatus: { body: 400 }, own: () => ({ path: "/api/attendance/location-notice", body: { text: "Location is captured only when you punch, only if your company has turned capture on, and only within your branch radius.", reason: "Isolation sweep" }, status: 200 }) },
  "GET /api/attendance/review": { kind: "tenant", module: "attendance", permission: "attendance:approve", own: () => ({ path: "/api/attendance/review", status: 200 }) },
  "POST /api/attendance/review/:id": { kind: "tenant", module: "attendance", permission: "attendance:approve", smuggledInputStatus: { body: 400 }, own: async (ctx) => { const punch = await ownerPrisma.punchLog.create({ data: { tenantId: ctx.a.tenant.id, deviceId: ctx.a.rows.device.id, employeeId: ctx.a.rows.employee.id, punchedAt: new Date("2025-03-05T04:00:00.000Z") } }); return { path: `/api/attendance/review/${punch.id}`, body: { note: "Isolation sweep" }, status: 409 }; }, foreign: (ctx) => ({ path: `/api/attendance/review/${ctx.b.rows.punchLog.id}`, body: { note: "Isolation sweep" } }) },
  "GET /api/attendance/review/filter-options": { kind: "tenant", module: "attendance", permission: "attendance:approve", own: () => ({ path: "/api/attendance/review/filter-options?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "GET /api/attendance/review/:id": { kind: "tenant", module: "attendance", permission: "attendance:approve", own: async (ctx) => { const punch = await ownerPrisma.punchLog.create({ data: { tenantId: ctx.a.tenant.id, deviceId: ctx.a.rows.device.id, employeeId: ctx.a.rows.employee.id, punchedAt: new Date("2025-03-05T04:05:00.000Z"), reviewFlags: ["out_of_fence"] } }); return { path: `/api/attendance/review/${punch.id}`, status: 200 }; }, foreign: (ctx) => ({ path: `/api/attendance/review/${ctx.b.rows.punchLog.id}` }) },
  "POST /api/attendance/process": { kind: "tenant", module: "attendance", permission: "attendance:correct", smuggledInputStatus: { body: 400 }, own: () => ({ path: "/api/attendance/process", body: { from: "2025-03-01", to: "2025-03-07" }, status: 202 }), foreignRefs: (ctx) => [{ path: "/api/attendance/process", body: { from: "2025-03-01", to: "2025-03-07", employeeIds: [ctx.b.rows.employee.id] } }] },
  "GET /api/attendance/me/regularizations": { kind: "tenant", module: "attendance", permission: "attendance:regularize", own: () => ({ path: "/api/attendance/me/regularizations?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "POST /api/attendance/me/regularizations": { kind: "tenant", module: "attendance", permission: "attendance:regularize", smuggledInputStatus: { body: 400 }, own: () => ({ path: "/api/attendance/me/regularizations", body: { date: "2025-03-05", kind: "missing_out", reason: "Isolation sweep", requestedOutAt: "2025-03-05T18:30:00+05:30" }, status: 409 }) },
  "POST /api/attendance/me/regularizations/:id/withdraw": { kind: "tenant", module: "attendance", permission: "attendance:regularize", own: (ctx) => ({ path: `/api/attendance/me/regularizations/${ctx.a.rows.attendanceRegularization.id}/withdraw`, status: 404 }), foreign: (ctx) => ({ path: `/api/attendance/me/regularizations/${ctx.b.rows.attendanceRegularization.id}/withdraw` }) },
  "GET /api/attendance/me/error-reports": { kind: "tenant", module: "attendance", permission: ["attendance:read", "attendance:check-in"], own: () => ({ path: "/api/attendance/me/error-reports?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "POST /api/attendance/me/error-reports": { kind: "tenant", module: "attendance", permission: ["attendance:read", "attendance:check-in"], smuggledInputStatus: { body: 400 }, own: (ctx) => ({ path: "/api/attendance/me/error-reports", body: { dayId: ctx.a.rows.attendanceDay.id, reason: "Isolation sweep" }, status: 404 }), foreign: (ctx) => ({ path: "/api/attendance/me/error-reports", body: { dayId: ctx.b.rows.attendanceDay.id, reason: "Isolation sweep" } }) },
  "GET /api/attendance/filter-options": { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: "/api/attendance/filter-options?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "GET /api/attendance/exceptions": { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: "/api/attendance/exceptions?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "GET /api/attendance/days": { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: "/api/attendance/days?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "GET /api/attendance/live": { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: "/api/attendance/live", status: 200 }) },
  "GET /api/attendance/me/days": { kind: "tenant", module: "attendance", permission: ["attendance:read", "attendance:check-in"], own: () => ({ path: "/api/attendance/me/days?from=2025-03-01&to=2025-03-31", status: 200 }) },
  "GET /api/attendance/regularizations/:id": { kind: "tenant", module: "attendance", permission: "attendance:read", own: (ctx) => ({ path: `/api/attendance/regularizations/${ctx.a.rows.attendanceRegularization.id}`, status: 409 }), foreign: (ctx) => ({ path: `/api/attendance/regularizations/${ctx.b.rows.attendanceRegularization.id}` }) },
  "GET /api/attendance/regularizations/:id/evidence": { kind: "tenant", module: "attendance", permission: "attendance:read", own: (ctx) => ({ path: `/api/attendance/regularizations/${ctx.a.rows.attendanceRegularization.id}/evidence`, status: 404 }), foreign: (ctx) => ({ path: `/api/attendance/regularizations/${ctx.b.rows.attendanceRegularization.id}/evidence` }) },
  "GET /api/attendance/locked/days": { kind: "tenant", module: "attendance", permission: "attendance:read-locked", own: () => ({ path: "/api/attendance/locked/days?from=2025-01-01&to=2025-01-31", status: 200 }) },
  "GET /api/attendance/locked/adjustments": { kind: "tenant", module: "attendance", permission: "attendance:read-locked", own: () => ({ path: "/api/attendance/locked/adjustments?from=2025-01-01&to=2025-01-31", status: 200 }) },
  "GET /api/attendance/days/:id": { kind: "tenant", module: "attendance", permission: ["attendance:read", "attendance:check-in"], own: (ctx) => ({ path: `/api/attendance/days/${ctx.a.rows.attendanceDay.id}`, status: 200 }), foreign: (ctx) => ({ path: `/api/attendance/days/${ctx.b.rows.attendanceDay.id}` }) },
  "PATCH /api/attendance/days/:id": { kind: "tenant", module: "attendance", permission: "attendance:correct", smuggledInputStatus: { body: 400 }, own: (ctx) => ({ path: `/api/attendance/days/${ctx.a.rows.attendanceDay.id}`, body: { status: "present", reason: "Isolation sweep" }, status: 200 }), foreign: (ctx) => ({ path: `/api/attendance/days/${ctx.b.rows.attendanceDay.id}`, body: { status: "present", reason: "Isolation sweep" } }) },
  "POST /api/attendance/days/:id/unpin": { kind: "tenant", module: "attendance", permission: "attendance:correct", smuggledInputStatus: { body: 400 }, own: async (ctx) => { const day = await ownerPrisma.attendanceDay.create({ data: { tenantId: ctx.a.tenant.id, employeeId: (await ctx.fresh.employee()).id, date: new Date("2025-03-04T00:00:00.000Z"), status: "present", isCorrected: true, correctionReason: "Isolation sweep" } }); return { path: `/api/attendance/days/${day.id}/unpin`, body: { reason: "Isolation sweep" }, status: 200 }; }, foreign: (ctx) => ({ path: `/api/attendance/days/${ctx.b.rows.attendanceDay.id}/unpin`, body: { reason: "Isolation sweep" } }) },
  "GET /api/attendance/lock/entities": { kind: "tenant", module: "attendance", permission: "attendance:lock", own: () => ({ path: "/api/attendance/lock/entities", status: 200 }) },
  "GET /api/attendance/lock/checklist": { kind: "tenant", module: "attendance", permission: "attendance:lock", own: (ctx) => ({ path: `/api/attendance/lock/checklist?legalEntityId=${ctx.a.tenant.legalEntityId}&onDate=2025-03-15`, status: 409 }), foreign: (ctx) => ({ path: `/api/attendance/lock/checklist?legalEntityId=${ctx.b.tenant.legalEntityId}&onDate=2025-03-15` }) },
  "POST /api/attendance/lock": { kind: "tenant", module: "attendance", permission: "attendance:lock", smuggledInputStatus: { body: 400 }, own: async (ctx) => ({ path: "/api/attendance/lock", body: { legalEntityId: (await ctx.fresh.legalEntity()).id, onDate: "2030-06-15", acknowledgeUnreviewed: true, acknowledgePendingRequests: true, acknowledgePendingLeave: true, acknowledgeAbsences: true, acknowledgePinned: true, reason: "Isolation sweep" }, status: 409 }), foreign: (ctx) => ({ path: "/api/attendance/lock", body: { legalEntityId: ctx.b.tenant.legalEntityId, onDate: "2030-06-15", acknowledgeUnreviewed: true, acknowledgePendingRequests: true, acknowledgePendingLeave: true, acknowledgeAbsences: true, acknowledgePinned: true, reason: "Isolation sweep" } }) },
  "POST /api/attendance/lock/:id/reopen": { kind: "tenant", module: "attendance", permission: "attendance:lock", smuggledInputStatus: { body: 400 }, own: async (ctx) => { const lock = await ownerPrisma.periodLock.create({ data: { tenantId: ctx.a.tenant.id, legalEntityId: ctx.a.tenant.legalEntityId, kind: "attendance", periodStart: new Date("2031-01-01T00:00:00.000Z"), periodEnd: new Date("2031-01-31T00:00:00.000Z"), lockedBy: ctx.a.admin.id, reopenedAt: new Date("2031-02-01T00:00:00.000Z"), reopenReason: "Already reopened" } }); return { path: `/api/attendance/lock/${lock.id}/reopen`, body: { reason: "Isolation sweep" }, status: 409 }; }, foreign: (ctx) => ({ path: `/api/attendance/lock/${ctx.b.rows.periodLock.id}/reopen`, body: { reason: "Isolation sweep" } }) },
  "POST /api/attendance/days/:id/override": { kind: "tenant", module: "attendance", permission: "attendance:lock", smuggledInputStatus: { body: 400 }, own: (ctx) => ({ path: `/api/attendance/days/${ctx.a.rows.attendanceDay.id}/override`, body: { status: "present", payableFraction: 1, reason: "Isolation sweep" }, status: 409 }), foreign: (ctx) => ({ path: `/api/attendance/days/${ctx.b.rows.attendanceDay.id}/override`, body: { status: "present", payableFraction: 1, reason: "Isolation sweep" } }) },
  "GET /api/resignations/mine": { kind: "tenant-session", own: () => ({ path: "/api/resignations/mine", status: 200 }) },
  "GET /api/resignations/preview": { kind: "tenant-session", own: () => ({ path: "/api/resignations/preview", status: 409 }) },
  "GET /api/resignations/mine/notice-term": { kind: "tenant-session", own: () => ({ path: "/api/resignations/mine/notice-term", status: 200 }) },
  "POST /api/resignations/mine": { kind: "tenant", permission: "resignation:submit",
    own: () => ({ path: "/api/resignations/mine", body: { category: "career", reason: "Test" }, status: 409 }) },
  "GET /api/resignations/mine/:id": { kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/resignations/mine/${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `/api/resignations/mine/${ctx.a.rows.employee.id}`, status: 404 }) },
  "POST /api/resignations/mine/:id/withdraw": { kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/resignations/mine/${ctx.b.rows.employee.id}/withdraw` }),
    own: (ctx) => ({ path: `/api/resignations/mine/${ctx.a.rows.employee.id}/withdraw`, status: 404 }) },
  "POST /api/resignations/mine/:id/resubmit": { kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/resignations/mine/${ctx.b.rows.employee.id}/resubmit` }),
    own: (ctx) => ({ path: `/api/resignations/mine/${ctx.a.rows.employee.id}/resubmit`, status: 404 }) },
  "GET /api/resignations/approval/:requestId": { kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/resignations/approval/${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `/api/resignations/approval/${ctx.a.rows.employee.id}`, status: 404 }) },
  "GET /api/resignations/managed": { kind: "tenant", module: "core_hr", permission: "resignation:manage",
    own: () => ({ path: "/api/resignations/managed", status: 200 }) },
  "GET /api/resignations/managed/:id": { kind: "tenant", module: "core_hr", permission: "resignation:manage",
    foreign: (ctx) => ({ path: `/api/resignations/managed/${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `/api/resignations/managed/${ctx.a.rows.employee.id}`, status: 404 }) },
  "POST /api/resignations/managed/:id/acceptance": { kind: "tenant", module: "core_hr", permission: "resignation:manage",
    foreign: (ctx) => ({ path: `/api/resignations/managed/${ctx.b.rows.employee.id}/acceptance`, body: { agreedLastWorkingDay: "2030-01-01", finalDecision: "none" } }),
    own: (ctx) => ({ path: `/api/resignations/managed/${ctx.a.rows.employee.id}/acceptance`, body: { agreedLastWorkingDay: "2030-01-01", finalDecision: "none" }, status: 404 }) },
  "GET /api/resignations/employees/:id/notice-override": { kind: "tenant", module: "core_hr", permission: "employee:write",
    foreign: (ctx) => ({ path: `/api/resignations/employees/${ctx.b.rows.employee.id}/notice-override` }),
    own: (ctx) => ({ path: `/api/resignations/employees/${ctx.a.rows.employee.id}/notice-override`, status: 200 }) },
  "PUT /api/resignations/employees/:id/notice-override": { kind: "tenant", module: "core_hr", permission: "employee:write",
    foreign: (ctx) => ({ path: `/api/resignations/employees/${ctx.b.rows.employee.id}/notice-override`, body: { duration: null } }),
    own: (ctx) => ({ path: `/api/resignations/employees/${ctx.a.rows.employee.id}/notice-override`, body: { duration: null }, status: 200 }) },
  // ── holiday calendars (spec 48) ──
  [`GET ${HOLIDAYS}/options`]: { kind: "tenant", module: "attendance", permission: "holiday:manage", own: () => ({ path: `${HOLIDAYS}/options`, status: 200 }) },
  [`GET ${HOLIDAYS}/import-template`]: { kind: "tenant", module: "attendance", permission: "holiday:manage", own: () => ({ path: `${HOLIDAYS}/import-template?year=2030`, status: 200 }) },
  [`GET ${HOLIDAYS}/calendars`]: { kind: "tenant", module: "attendance", permission: "holiday:manage", own: () => ({ path: `${HOLIDAYS}/calendars?year=2030`, status: 200 }) },
  [`POST ${HOLIDAYS}/calendars`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    own: (ctx) => ({ path: `${HOLIDAYS}/calendars`, body: { name: ctx.unique("calendar"), year: 2031, optionalAllowance: 2 }, status: 201 }) },
  [`GET ${HOLIDAYS}/calendars/:id`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}` }),
    own: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.a.rows.holidayCalendar.id}`, status: 200 }) },
  [`GET ${HOLIDAYS}/calendars/:id/export`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/export` }),
    own: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.a.rows.holidayCalendar.id}/export`, status: 200 }) },
  [`PATCH ${HOLIDAYS}/calendars/:id`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}`, body: { optionalAllowance: 3 } }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/calendars/${(await freshHolidayCalendar(ctx)).id}`, body: { optionalAllowance: 3 }, status: 200 }) },
  [`POST ${HOLIDAYS}/calendars/:id/publish`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/publish` }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/calendars/${(await freshHolidayCalendar(ctx)).id}/publish`, status: 200 }) },
  [`POST ${HOLIDAYS}/calendars/:id/copy`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/copy`, body: { name: ctx.unique("copy"), year: 2032 } }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/calendars/${(await freshHoliday(ctx)).calendar.id}/copy`, body: { name: ctx.unique("copy"), year: 2032 }, status: 201 }) },
  [`POST ${HOLIDAYS}/calendars/:id/holidays`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/holidays`, body: { date: "2030-06-01", name: "Probe", kind: "mandatory" } }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/calendars/${(await freshHolidayCalendar(ctx)).id}/holidays`, body: { date: "2031-06-01", name: "Probe", kind: "mandatory" }, status: 201 }) },
  [`POST ${HOLIDAYS}/calendars/:id/assignments`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/assignments`, body: { branchId: null } }),
    foreignRefs: async (ctx) => [{ path: `${HOLIDAYS}/calendars/${(await freshHolidayCalendar(ctx)).id}/assignments`, body: { branchId: ctx.b.rows.branch.id } }],
    own: async (ctx) => ({ path: `${HOLIDAYS}/calendars/${(await freshHolidayCalendar(ctx)).id}/assignments`, body: { branchId: ctx.a.rows.branch.id }, status: 201 }) },
  [`GET ${HOLIDAYS}/calendars/:id/picks`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/picks` }),
    own: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.a.rows.holidayCalendar.id}/picks`, status: 200 }) },
  // The sweep's client sends JSON, so the import routes answer it 400 (upload a CSV); the calendar is looked up first,
  // so tenant B's id is still a 404. holidays-routes.int.test.ts sends real CSV files.
  [`POST ${HOLIDAYS}/calendars/:id/import/preview`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/import/preview` }),
    own: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.a.rows.holidayCalendar.id}/import/preview`, status: 400 }) },
  [`POST ${HOLIDAYS}/calendars/:id/import/confirm`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.b.rows.holidayCalendar.id}/import/confirm` }),
    own: (ctx) => ({ path: `${HOLIDAYS}/calendars/${ctx.a.rows.holidayCalendar.id}/import/confirm`, status: 400 }) },
  [`PATCH ${HOLIDAYS}/holidays/:id`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/holidays/${ctx.b.rows.holiday.id}`, body: { name: "Renamed" } }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/holidays/${(await freshHoliday(ctx)).holiday.id}`, body: { name: "Renamed" }, status: 200 }) },
  [`DELETE ${HOLIDAYS}/holidays/:id`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/holidays/${ctx.b.rows.holiday.id}` }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/holidays/${(await freshHoliday(ctx)).holiday.id}`, status: 200 }) },
  [`PATCH ${HOLIDAYS}/assignments/:id`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/assignments/${ctx.b.rows.holidayCalendarAssignment.id}`, body: { effectiveTo: null } }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/assignments/${(await freshAssignment(ctx)).id}`, body: { effectiveTo: null }, status: 200 }) },
  [`POST ${HOLIDAYS}/picks/:id/revoke`]: { kind: "tenant", module: "attendance", permission: "holiday:manage",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/picks/${ctx.b.rows.employeeOptionalHoliday.id}/revoke`, body: { reason: "Probe reason" } }),
    own: async (ctx) => ({ path: `${HOLIDAYS}/picks/${(await freshPick(ctx)).id}/revoke`, body: { reason: "Probe reason" }, status: 200 }) },
  [`GET ${HOLIDAYS}/me`]: { kind: "tenant-session", own: () => ({ path: `${HOLIDAYS}/me?year=2030`, status: 200 }) },
  [`GET ${HOLIDAYS}/me/upcoming`]: { kind: "tenant-session", own: () => ({ path: `${HOLIDAYS}/me/upcoming`, status: 200 }) },
  "GET /api/roster/me": { kind: "tenant-session", own: () => ({ path: "/api/roster/me?view=week", status: 200 }) },
  // ── shift master (spec 49, `shift:manage`) ──
  [`GET ${SHIFTS}`]: { kind: "tenant", module: "attendance", permission: "shift:manage", own: () => ({ path: SHIFTS, status: 200 }) },
  [`POST ${SHIFTS}`]: { kind: "tenant", module: "attendance", permission: "shift:manage", own: (ctx) => ({ path: SHIFTS, body: shiftBody(ctx), status: 201 }) },
  [`GET ${SHIFTS}/rotations`]: { kind: "tenant", module: "attendance", permission: "shift:manage", own: () => ({ path: `${SHIFTS}/rotations`, status: 200 }) },
  [`POST ${SHIFTS}/rotations`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreignRefs: (ctx) => [{ path: `${SHIFTS}/rotations`, body: rotationBody(ctx, ctx.b.rows.shift.id) }],
    own: (ctx) => ({ path: `${SHIFTS}/rotations`, body: rotationBody(ctx, ctx.a.rows.shift.id), status: 201 }) },
  [`GET ${SHIFTS}/rotations/:id`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await foreignRotation(ctx)).id}` }),
    own: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await freshRotation(ctx)).id}`, status: 200 }) },
  [`PATCH ${SHIFTS}/rotations/:id`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await foreignRotation(ctx)).id}`, body: rotationBody(ctx, ctx.a.rows.shift.id) }),
    own: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await freshRotation(ctx)).id}`, body: rotationBody(ctx, ctx.a.rows.shift.id), status: 200 }) },
  [`POST ${SHIFTS}/rotations/:id/publish`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await foreignRotation(ctx)).id}/publish` }),
    own: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await freshRotation(ctx)).id}/publish`, status: 200 }) },
  [`DELETE ${SHIFTS}/rotations/:id`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await foreignRotation(ctx)).id}` }),
    own: async (ctx) => ({ path: `${SHIFTS}/rotations/${(await freshRotation(ctx)).id}`, status: 204 }) },
  [`GET ${SHIFTS}/defaults`]: { kind: "tenant", module: "attendance", permission: "shift:manage", own: () => ({ path: `${SHIFTS}/defaults`, status: 200 }) },
  [`GET ${SHIFTS}/defaults/history`]: { kind: "tenant", module: "attendance", permission: "shift:manage", own: () => ({ path: `${SHIFTS}/defaults/history`, status: 200 }) },
  // Correcting a default that has not started. The own variant names the company's own shift, which is refused (409) only
  // because nothing would change: the record is visible to its company, and another company's id is 404.
  [`PATCH ${SHIFTS}/defaults/:id`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: async (ctx) => ({ path: `${SHIFTS}/defaults/${(await foreignDefault(ctx)).id}`, body: { shiftId: ctx.a.rows.shift.id } }),
    own: async (ctx) => ({ path: `${SHIFTS}/defaults/${(await freshDefault(ctx)).id}`, body: { shiftId: ctx.a.rows.shift.id }, status: 409 }) },
  [`POST ${SHIFTS}/defaults/:id/remove`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: async (ctx) => ({ path: `${SHIFTS}/defaults/${(await foreignDefault(ctx)).id}/remove`, body: { effectiveFrom: "2031-01-01" } }),
    own: async (ctx) => ({ path: `${SHIFTS}/defaults/${(await freshDefault(ctx)).id}/remove`, body: { effectiveFrom: "2031-01-01" }, status: 200 }) },
  // Each variant sets the default of a new branch, so concurrent variants never meet the "a later default exists" rule.
  [`PUT ${SHIFTS}/defaults`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreignRefs: async (ctx) => [
      { path: `${SHIFTS}/defaults`, body: { branchId: ctx.b.rows.branch.id, shiftId: ctx.a.rows.shift.id, effectiveFrom: "2031-01-01" } },
      { path: `${SHIFTS}/defaults`, body: { branchId: (await ctx.fresh.branch()).id, shiftId: ctx.b.rows.shift.id, effectiveFrom: "2031-01-01" } },
    ],
    own: async (ctx) => ({ path: `${SHIFTS}/defaults`, body: { branchId: (await ctx.fresh.branch()).id, shiftId: ctx.a.rows.shift.id, effectiveFrom: "2031-01-01" }, status: 200 }) },
  [`GET ${SHIFTS}/branch-timezones`]: { kind: "tenant", module: "attendance", permission: "shift:manage", own: () => ({ path: `${SHIFTS}/branch-timezones`, status: 200 }) },
  [`PUT ${SHIFTS}/branch-timezones/:branchId`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: (ctx) => ({ path: `${SHIFTS}/branch-timezones/${ctx.b.rows.branch.id}`, body: { timezone: "Asia/Dubai", effectiveFrom: "2031-01-01" } }),
    own: async (ctx) => ({ path: `${SHIFTS}/branch-timezones/${(await ctx.fresh.branch()).id}`, body: { timezone: "Asia/Dubai", effectiveFrom: "2031-01-01" }, status: 200 }) },
  [`GET ${SHIFTS}/:id`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: (ctx) => ({ path: `${SHIFTS}/${ctx.b.rows.shift.id}` }),
    own: (ctx) => ({ path: `${SHIFTS}/${ctx.a.rows.shift.id}`, status: 200 }) },
  [`POST ${SHIFTS}/:id/versions`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: (ctx) => ({ path: `${SHIFTS}/${ctx.b.rows.shift.id}/versions`, body: { effectiveFrom: "2031-01-01", startTime: "10:00", endTime: "19:00" } }),
    own: async (ctx) => ({ path: `${SHIFTS}/${(await freshShift(ctx)).id}/versions`, body: { effectiveFrom: "2031-01-01", startTime: "10:00", endTime: "19:00" }, status: 201 }) },
  [`GET ${SHIFTS}/:id/history`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: (ctx) => ({ path: `${SHIFTS}/${ctx.b.rows.shift.id}/history` }),
    own: (ctx) => ({ path: `${SHIFTS}/${ctx.a.rows.shift.id}/history`, status: 200 }) },
  [`POST ${SHIFTS}/:id/status`]: { kind: "tenant", module: "attendance", permission: "shift:manage",
    foreign: (ctx) => ({ path: `${SHIFTS}/${ctx.b.rows.shift.id}/status`, body: { status: "inactive" } }),
    own: async (ctx) => ({ path: `${SHIFTS}/${(await freshShift(ctx)).id}/status`, body: { status: "inactive" }, status: 200 }) },
  // ── roster (spec 49: `attendance:read` to read, `roster:assign` to change) ──
  [`GET ${ROSTER}`]: { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: `${ROSTER}?date=2031-01-08`, status: 200 }) },
  [`GET ${ROSTER}/options`]: { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: `${ROSTER}/options`, status: 200 }) },
  [`GET ${ROSTER}/assignment-table`]: { kind: "tenant", module: "attendance", permission: "attendance:read", own: () => ({ path: `${ROSTER}/assignment-table`, status: 200 }) },
  [`GET ${ROSTER}/schedule`]: { kind: "tenant", module: "attendance", permission: "attendance:read",
    foreign: (ctx) => ({ path: `${ROSTER}/schedule?employeeId=${ctx.b.rows.employee.id}&date=2031-01-08` }),
    own: (ctx) => ({ path: `${ROSTER}/schedule?employeeId=${ctx.a.rows.employee.id}&date=2031-01-08`, status: 200 }) },
  [`GET ${ROSTER}/overrides`]: { kind: "tenant", module: "attendance", permission: "attendance:read",
    foreign: (ctx) => ({ path: `${ROSTER}/overrides?employeeId=${ctx.b.rows.employee.id}&from=2031-01-01&to=2031-12-31` }),
    own: (ctx) => ({ path: `${ROSTER}/overrides?employeeId=${ctx.a.rows.employee.id}&from=2031-01-01&to=2031-12-31`, status: 200 }) },
  [`GET ${ROSTER}/assignments`]: { kind: "tenant", module: "attendance", permission: "attendance:read",
    foreign: (ctx) => ({ path: `${ROSTER}/assignments?employeeId=${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `${ROSTER}/assignments?employeeId=${ctx.a.rows.employee.id}`, status: 200 }) },
  [`POST ${ROSTER}/assignments`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreignRefs: async (ctx) => [
      { path: `${ROSTER}/assignments`, body: { employeeId: ctx.b.rows.employee.id, shiftId: ctx.a.rows.shift.id, effectiveFrom: "2031-01-01" } },
      { path: `${ROSTER}/assignments`, body: { employeeId: (await ctx.fresh.employee()).id, shiftId: ctx.b.rows.shift.id, effectiveFrom: "2031-01-01" } },
    ],
    own: async (ctx) => ({ path: `${ROSTER}/assignments`, body: { employeeId: (await ctx.fresh.employee()).id, shiftId: ctx.a.rows.shift.id, effectiveFrom: "2031-01-01" }, status: 201 }) },
  [`POST ${ROSTER}/assignments/:id/end`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreign: async (ctx) => ({ path: `${ROSTER}/assignments/${(await foreignShiftAssignment(ctx)).id}/end`, body: { endDate: "2031-12-31" } }),
    own: async (ctx) => ({ path: `${ROSTER}/assignments/${(await freshShiftAssignment(ctx)).id}/end`, body: { endDate: "2031-06-30" }, status: 200 }) },
  [`DELETE ${ROSTER}/assignments/:id`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreign: async (ctx) => ({ path: `${ROSTER}/assignments/${(await foreignShiftAssignment(ctx)).id}` }),
    own: async (ctx) => ({ path: `${ROSTER}/assignments/${(await freshShiftAssignment(ctx)).id}`, status: 200 }) },
  [`POST ${ROSTER}/overrides`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreignRefs: async (ctx) => [
      { path: `${ROSTER}/overrides`, body: { employeeId: ctx.b.rows.employee.id, date: "2031-03-03", off: true, reason: "Probe" } },
      { path: `${ROSTER}/overrides`, body: { employeeId: (await ctx.fresh.employee()).id, date: "2031-03-03", shiftId: ctx.b.rows.shift.id, reason: "Probe" } },
    ],
    own: async (ctx) => ({ path: `${ROSTER}/overrides`, body: { employeeId: (await ctx.fresh.employee()).id, date: "2031-03-03", shiftId: ctx.a.rows.shift.id, reason: "Probe" }, status: 201 }) },
  [`PATCH ${ROSTER}/overrides/:id`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreign: async (ctx) => ({ path: `${ROSTER}/overrides/${(await foreignRosterOverride(ctx)).id}`, body: { off: true, reason: "Probe" } }),
    own: async (ctx) => ({ path: `${ROSTER}/overrides/${(await freshRosterOverride(ctx)).id}`, body: { off: true, reason: "Probe" }, status: 200 }) },
  [`DELETE ${ROSTER}/overrides/:id`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreign: async (ctx) => ({ path: `${ROSTER}/overrides/${(await foreignRosterOverride(ctx)).id}` }),
    own: async (ctx) => ({ path: `${ROSTER}/overrides/${(await freshRosterOverride(ctx)).id}`, status: 204 }) },
  [`POST ${ROSTER}/bulk/filter/preview`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreignRefs: async (ctx) => [{ path: `${ROSTER}/bulk/filter/preview`, body: { filter: { employeeIds: [(await ctx.fresh.employee()).id] }, shiftId: ctx.b.rows.shift.id, effectiveFrom: "2031-01-01" } }],
    own: async (ctx) => ({ path: `${ROSTER}/bulk/filter/preview`, body: { filter: { employeeIds: [(await ctx.fresh.employee()).id] }, shiftId: ctx.a.rows.shift.id, effectiveFrom: "2031-01-01" }, status: 200 }) },
  // Without the preview's fingerprint a confirm is refused as stale (409) and writes nothing; shift-roster.int.test.ts
  // runs the full preview → confirm.
  [`POST ${ROSTER}/bulk/filter/confirm`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    foreignRefs: async (ctx) => [{ path: `${ROSTER}/bulk/filter/confirm`, body: { filter: { employeeIds: [(await ctx.fresh.employee()).id] }, shiftId: ctx.b.rows.shift.id, effectiveFrom: "2031-01-01" } }],
    own: async (ctx) => ({ path: `${ROSTER}/bulk/filter/confirm`, body: { filter: { employeeIds: [(await ctx.fresh.employee()).id] }, shiftId: ctx.a.rows.shift.id, effectiveFrom: "2031-01-01" }, status: 409 }) },
  // The sweep's client sends JSON, so the CSV routes answer it 400 (upload a CSV); shift-roster.int.test.ts sends real files.
  [`POST ${ROSTER}/bulk/csv/preview`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    own: () => ({ path: `${ROSTER}/bulk/csv/preview?effectiveFrom=2031-01-01`, status: 400 }) },
  [`POST ${ROSTER}/bulk/csv/confirm`]: { kind: "tenant", module: "attendance", permission: "roster:assign",
    own: () => ({ path: `${ROSTER}/bulk/csv/confirm?effectiveFrom=2031-01-01`, status: 400 }) },
  [`GET ${ROSTER}/bulk/template`]: { kind: "tenant", module: "attendance", permission: "roster:assign", own: () => ({ path: `${ROSTER}/bulk/template`, status: 200 }) },
  // The admin's own employee has no branch calendar, so picking tenant A's seeded optional holiday is refused (400);
  // tenant B's holiday id is a 404.
  [`POST ${HOLIDAYS}/me/picks`]: { kind: "tenant-session",
    foreignRefs: (ctx) => [{ path: `${HOLIDAYS}/me/picks`, body: { holidayId: ctx.b.rows.holiday.id } }],
    own: (ctx) => ({ path: `${HOLIDAYS}/me/picks`, body: { holidayId: ctx.a.rows.holiday.id }, status: 400 }) },
  // Tenant A's seeded pick is another employee's: 404, exactly like tenant B's.
  [`POST ${HOLIDAYS}/me/picks/:id/cancel`]: { kind: "tenant-session",
    foreign: (ctx) => ({ path: `${HOLIDAYS}/me/picks/${ctx.b.rows.employeeOptionalHoliday.id}/cancel` }),
    own: (ctx) => ({ path: `${HOLIDAYS}/me/picks/${ctx.a.rows.employeeOptionalHoliday.id}/cancel`, status: 404 }) },
  // ── auth ────────────────────────────────────────────────────────────────────────────────────
  "POST /api/auth/login": { kind: "public" },
  "POST /api/auth/refresh": { kind: "public" },
  "POST /api/auth/logout": { kind: "public" },
  "GET /api/auth/me": { kind: "session" },
  "POST /api/auth/forgot-password": { kind: "public" },
  "POST /api/auth/reset-password": { kind: "public" },
  "POST /api/auth/accept-invite": { kind: "public" },
  "POST /api/auth/change-password": { kind: "session" },
  "GET /api/auth/sessions": { kind: "session" },
  "DELETE /api/auth/sessions": { kind: "session" },
  "DELETE /api/auth/sessions/:id": { kind: "session" },
  // Second factor (spec 32). Verify reads the mfa_challenge cookie, not a session; the rest are the caller's own.
  "POST /api/auth/mfa/verify": { kind: "public" },
  "GET /api/auth/mfa": { kind: "session" },
  "POST /api/auth/mfa/setup": { kind: "session" },
  "POST /api/auth/mfa/confirm": { kind: "session" },
  "POST /api/auth/mfa/disable": { kind: "session" },
  "POST /api/auth/mfa/recovery-codes": { kind: "session" },

  // ── platform console (withPlatformAdmin) ────────────────────────────────────────────────────
  "GET /api/tenants": { kind: "platform" },
  "POST /api/tenants": { kind: "platform" },
  "GET /api/tenants/:id": { kind: "platform" },
  "PATCH /api/tenants/:id/modules/:moduleCode/toggle": { kind: "platform" },
  "PATCH /api/tenants/:id/modules/:moduleCode": { kind: "platform" },
  "GET /api/platform-admins": { kind: "platform" },
  "POST /api/platform-admins/:id/mfa/reset": { kind: "platform" },
  "GET /api/devices": { kind: "platform" },
  "GET /api/devices/unknown": { kind: "platform" },
  "POST /api/devices": { kind: "platform" },
  "PATCH /api/devices/:id": { kind: "platform" },
  "GET /api/jobs/summary": { kind: "platform" },
  "GET /api/jobs/dead": { kind: "platform" },
  "POST /api/jobs/:id/replay": { kind: "platform" },
  "POST /api/jobs/:id/discard": { kind: "platform" },

  // ── core HR: departments and designations ───────────────────────────────────────────────────
  ...org("department", `${CORE_HR}/departments`, "core_hr"),
  ...org("designation", `${CORE_HR}/designations`, "core_hr"),

  // ── core HR: legal entities, branches, cost centres (spec 24) ───────────────────────────────
  ...orgUnit("legalEntity", `${CORE_HR}/legal-entities`, "core_hr", {
    create: (ctx) => ({ name: ctx.unique("entity"), fiscalYearStartMonth: 4 }),
    edit: (ctx) => ({ name: ctx.unique("entity-edit"), fiscalYearStartMonth: 1 }),
  }),
  ...orgUnit("branch", `${CORE_HR}/branches`, "core_hr", {
    create: (ctx) => ({ legalEntityId: ctx.a.tenant.legalEntityId, name: ctx.unique("branch") }),
    edit: (ctx) => ({ name: ctx.unique("branch-edit") }),
    // Creating a branch under tenant B's legal entity must be refused.
    foreignCreate: (ctx) => [{ legalEntityId: ctx.b.rows.legalEntity.id, name: ctx.unique("branch") }],
  }),
  ...orgUnit("costCentre", `${CORE_HR}/cost-centres`, "core_hr", {
    create: (ctx) => ({ code: ctx.unique("cc"), name: "Operations" }),
    edit: (ctx) => ({ code: ctx.unique("cc-edit"), name: "Operations edited" }),
  }),

  // ── core HR: employees ──────────────────────────────────────────────────────────────────────
  [`GET ${CORE_HR}/employees/options`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    own: () => ({ path: `${CORE_HR}/employees/options`, status: 200 }),
  },
  [`GET ${CORE_HR}/employees/managers`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    own: () => ({ path: `${CORE_HR}/employees/managers?q=a`, status: 200 }),
  },
  [`GET ${CORE_HR}/employees`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    own: () => ({ path: `${CORE_HR}/employees?pageSize=100&status=all`, status: 200 }),
  },
  [`GET ${CORE_HR}/employees/export`]: {
    kind: "tenant",
    permission: "employee:export",
    module: "core_hr",
    own: () => ({ path: `${CORE_HR}/employees/export?status=all`, status: 200 }),
  },
  [`POST ${CORE_HR}/imports`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    own: () => ({ path: `${CORE_HR}/imports?kind=employees`, body: {}, status: 400 }),
  },
  [`GET ${CORE_HR}/imports/templates/:kind`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    own: () => ({ path: `${CORE_HR}/imports/templates/employees`, status: 200 }),
  },
  [`GET ${CORE_HR}/imports/:id/preview`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}/preview` };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx), status: 200 }),
  },
  [`GET ${CORE_HR}/imports/:id`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}` };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx), status: 200 }),
  },
  [`POST ${CORE_HR}/imports/:id/commit`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}/commit`, body: { mode: "all_or_nothing" } };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx, "/commit"), body: { mode: "all_or_nothing" }, status: 202 }),
  },
  [`GET ${CORE_HR}/imports/:id/results`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}/results` };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx, "/results"), status: 200 }),
  },
  [`GET ${CORE_HR}/imports/:id/errors.csv`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}/errors.csv` };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx, "/errors.csv"), status: 200 }),
  },
  [`GET ${CORE_HR}/imports/:id/reconciliation.csv`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}/reconciliation.csv` };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx, "/reconciliation.csv"), status: 200 }),
  },
  [`DELETE ${CORE_HR}/imports/:id`]: {
    kind: "tenant",
    permission: "employee:import",
    module: "core_hr",
    foreign: async (ctx) => {
      const batch = await freshImportBatch(ctx.b.tenant.id, ctx.b.rows.user.id);
      return { path: `${CORE_HR}/imports/${batch.id}` };
    },
    own: async (ctx) => ({ path: await importBatchPath(ctx), status: 200 }),
  },
  [`GET ${CORE_HR}/employees/:id`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.a.rows.employee.id}`, status: 200 }),
  },
  [`GET ${CORE_HR}/employees/:id/audit`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/audit` }),
    own: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.a.rows.employee.id}/audit`, status: 200 }),
  },
  [`POST ${CORE_HR}/employees`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    foreignRefs: (ctx) => {
      const base = (field: string, value: string): Probe => ({
        path: `${CORE_HR}/employees`,
        body: employeeBody(
          { code: ctx.unique("ref"), name: "Ref Test", email: null, legalEntityId: ctx.a.tenant.legalEntityId },
          { [field]: value },
        ),
      });
      return [
        base("managerId", ctx.b.rows.employee.id),
        base("departmentId", ctx.b.rows.department.id),
        base("designationId", ctx.b.rows.designation.id),
        base("legalEntityId", ctx.b.rows.legalEntity.id),
        base("branchId", ctx.b.rows.branch.id),
        base("costCentreId", ctx.b.rows.costCentre.id),
      ];
    },
    own: (ctx) => ({
      path: `${CORE_HR}/employees`,
      body: employeeBody(
        { code: ctx.unique("new"), name: "New Hire", email: null, legalEntityId: ctx.a.tenant.legalEntityId },
        { managerId: ctx.a.rows.employee.id },
      ),
      status: 201,
    }),
  },
  [`POST ${CORE_HR}/employees/onboarding`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    foreignRefs: (ctx) => {
      const base = (field: string, value: string): Probe => ({
        path: `${CORE_HR}/employees/onboarding`,
        body: {
          employee: employeeBody({ code: ctx.unique("ref"), name: "Ref Test", email: null, legalEntityId: ctx.a.tenant.legalEntityId }, { [field]: value }),
        },
      });
      return [
        base("managerId", ctx.b.rows.employee.id),
        base("departmentId", ctx.b.rows.department.id),
        base("designationId", ctx.b.rows.designation.id),
        base("legalEntityId", ctx.b.rows.legalEntity.id),
        base("branchId", ctx.b.rows.branch.id),
        base("costCentreId", ctx.b.rows.costCentre.id),
      ];
    },
    own: (ctx) => ({
      path: `${CORE_HR}/employees/onboarding`,
      body: {
        employee: employeeBody({ code: ctx.unique("onb"), name: "Onboarded Hire", email: null, legalEntityId: ctx.a.tenant.legalEntityId }, { managerId: ctx.a.rows.employee.id }),
      },
      status: 201,
    }),
  },
  [`PATCH ${CORE_HR}/employees/:id`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    foreign: (ctx) => ({
      path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}`,
      body: employeeBody(ctx.b.rows.employee, { name: "Hijacked" }),
    }),
    foreignRefs: async (ctx) => {
      const mine = await ctx.fresh.employee();
      const patch = (field: string, value: string): Probe => ({
        path: `${CORE_HR}/employees/${mine.id}`,
        body: employeeBody(mine, { [field]: value }),
      });
      return [
        patch("managerId", ctx.b.rows.employee.id),
        patch("departmentId", ctx.b.rows.department.id),
        patch("designationId", ctx.b.rows.designation.id),
        patch("legalEntityId", ctx.b.rows.legalEntity.id),
        patch("branchId", ctx.b.rows.branch.id),
        patch("costCentreId", ctx.b.rows.costCentre.id),
      ];
    },
    own: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return { path: `${CORE_HR}/employees/${mine.id}`, body: employeeBody(mine, { name: ctx.unique("Renamed") }), status: 200 };
    },
  },
  // Employment history (spec 35). June 2025 is clear of the seeded closed period (January 2025).
  [`GET ${CORE_HR}/employees/:id/history`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/history` }),
    own: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.a.rows.employee.id}/history`, status: 200 }),
  },
  [`GET ${CORE_HR}/employees/:id/as-of`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/as-of?date=2025-06-01` }),
    own: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.a.rows.employee.id}/as-of?date=2025-06-01`, status: 200 }),
  },
  [`POST ${CORE_HR}/employees/:id/events`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    foreign: (ctx) => ({
      path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/events`,
      body: eventBody("manager_change", { managerId: ctx.b.rows.employee.id }),
    }),
    foreignRefs: async (ctx) => {
      const mine = await ctx.fresh.employee();
      const event = (type: string, changes: Record<string, string>): Probe => ({
        path: `${CORE_HR}/employees/${mine.id}/events`,
        body: eventBody(type, changes),
      });
      return [
        event("manager_change", { managerId: ctx.b.rows.employee.id }),
        event("transfer", { departmentId: ctx.b.rows.department.id }),
        event("promotion", { designationId: ctx.b.rows.designation.id }),
        event("transfer", { legalEntityId: ctx.b.rows.legalEntity.id }),
        event("transfer", { branchId: ctx.b.rows.branch.id }),
      ];
    },
    own: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return { path: `${CORE_HR}/employees/${mine.id}/events`, body: eventBody("manager_change", { managerId: ctx.a.rows.employee.id }), status: 201 };
    },
  },
  [`POST ${CORE_HR}/employees/:id/dotted-lines`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    foreign: (ctx) => ({
      path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/dotted-lines`,
      body: dottedBody(ctx.b.rows.employee.id),
    }),
    foreignRefs: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return [{ path: `${CORE_HR}/employees/${mine.id}/dotted-lines`, body: dottedBody(ctx.b.rows.employee.id) }];
    },
    own: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return { path: `${CORE_HR}/employees/${mine.id}/dotted-lines`, body: dottedBody(ctx.a.rows.employee.id), status: 201 };
    },
  },
  [`POST ${CORE_HR}/employees/:id/dotted-lines/:lineId/end`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    foreign: (ctx) => ({
      path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/dotted-lines/${ctx.b.rows.reportingLine.id}/end`,
      body: { effectiveTo: "2025-06-30", reason: "Isolation sweep" },
    }),
    // Tenant B's line under tenant A's own employee: still a 404, and B's line keeps its end.
    foreignRefs: (ctx) => [
      {
        path: `${CORE_HR}/employees/${ctx.a.rows.employee.id}/dotted-lines/${ctx.b.rows.reportingLine.id}/end`,
        body: { effectiveTo: "2025-06-30", reason: "Isolation sweep" },
      },
    ],
    own: async (ctx) => {
      const mine = await ctx.fresh.employee();
      const line = await ownerPrisma.reportingLine.create({
        data: { tenantId: ctx.a.tenant.id, employeeId: mine.id, managerEmployeeId: ctx.a.rows.employee.id, kind: "dotted", effectiveFrom: new Date("2025-06-01T00:00:00.000Z") },
      });
      return { path: `${CORE_HR}/employees/${mine.id}/dotted-lines/${line.id}/end`, body: { effectiveTo: "2025-06-30", reason: "Isolation sweep" }, status: 200 };
    },
  },
  [`GET ${CORE_HR}/employees/code-preview`]: {
    kind: "tenant",
    permission: "employee:write",
    module: "core_hr",
    own: (ctx) => ({ path: `${CORE_HR}/employees/code-preview?legalEntityId=${ctx.a.tenant.legalEntityId}&joinedAt=2026-04-01`, status: 200 }),
  },

  // ── core HR: the record's sections (spec 34). The sweep's admin also holds HR Admin and Payroll Admin, so the
  // field-protected sections are writable on its own data. ──────────────────────────────────────────
  ...recordSection("PUT", "personal", "employee:write", (ctx) => ({ nationality: ctx.unique("Indian").slice(0, 40) })),
  ...recordSection("PUT", "education", "employee:write", (ctx) => ({ items: [{ level: "graduate", institution: ctx.unique("College") }] })),
  ...recordSection("PUT", "emergency-contacts", "employee:write", (ctx) => ({
    items: [{ name: ctx.unique("Contact"), relationship: "Sibling", phone: "+91 90000 11111" }],
  })),
  ...recordSection("PUT", "dependents", "employee:read", (ctx) => ({ items: [{ name: ctx.unique("Child"), relationship: "Daughter" }] })),
  ...recordSection("POST", "bank-accounts", "employee:read", () => ({
    accountNumber: "123456789012",
    ifsc: "HDFC0001234",
    bankName: "HDFC Bank",
    holderName: "Fresh Holder",
    effectiveFrom: "2026-04-01",
  }), 201),
  [`PATCH ${CORE_HR}/employees/:id/bank-accounts/:accountId`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    // Tenant B's employee with B's account, and tenant A's employee with B's account: both 404.
    foreign: (ctx) => ({
      path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/bank-accounts/${ctx.b.rows.bankAccount.id}`,
      body: bankEditBody(),
    }),
    foreignRefs: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return [{ path: `${CORE_HR}/employees/${mine.id}/bank-accounts/${ctx.b.rows.bankAccount.id}`, body: bankEditBody() }];
    },
    own: (ctx) => ({
      path: `${CORE_HR}/employees/${ctx.a.rows.employee.id}/bank-accounts/${ctx.a.rows.bankAccount.id}`,
      body: bankEditBody(ctx.unique("Holder")),
      status: 200,
    }),
  },
  [`PUT ${CORE_HR}/employees/:id/statutory-ids/:type`]: {
    kind: "tenant",
    permission: "employee:read",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${CORE_HR}/employees/${ctx.b.rows.employee.id}/statutory-ids/uan`, body: { idNumber: freshUan() } }),
    own: async (ctx) => {
      const mine = await ctx.fresh.employee();
      return { path: `${CORE_HR}/employees/${mine.id}/statutory-ids/uan`, body: { idNumber: freshUan() }, status: 200 };
    },
  },

  // ── settings (tenant_admin only; no module) ─────────────────────────────────────────────────
  [`GET ${SETTINGS}/company`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/company`, status: 200 }),
  },
  [`PATCH ${SETTINGS}/company`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: (ctx) => ({
      path: `${SETTINGS}/company`,
      body: { name: ctx.a.tenant.name, timezone: "Asia/Kolkata", address: ctx.unique("addr") },
      status: 200,
    }),
  },
  [`GET ${SETTINGS}/users`]: {
    kind: "tenant",
    // "Any of": an Organization Admin reaches this list through `role:assign`, not `settings:manage` (spec 26a).
    permission: ["settings:manage", "role:assign"],
    own: () => ({ path: `${SETTINGS}/users`, status: 200 }),
  },
  [`GET ${SETTINGS}/users/employee-options`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/users/employee-options?q=a`, status: 200 }),
  },
  [`POST ${SETTINGS}/users`]: {
    kind: "tenant",
    permission: "settings:manage",
    foreignRefs: (ctx) => [
      {
        path: `${SETTINGS}/users`,
        body: { name: "Linked", email: `${ctx.unique("link")}@invite.test.example`, role: "employee", employeeId: ctx.b.rows.employee.id },
      },
    ],
    own: (ctx) => ({
      path: `${SETTINGS}/users`,
      body: { name: "Invitee", email: `${ctx.unique("invite")}@invite.test.example`, role: "employee" },
      status: 201,
    }),
  },
  [`GET ${SETTINGS}/security-policy`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/security-policy`, status: 200 }),
  },
  [`PUT ${SETTINGS}/security-policy`]: {
    kind: "tenant",
    permission: "settings:manage",
    // The tenant is the caller's, from the token: a tenantId smuggled into the body or header changes nobody else's policy.
    own: () => ({ path: `${SETTINGS}/security-policy`, body: { lockoutMinutes: 15, idleTimeoutMinutes: 30, maxDelegationDays: 30 }, status: 200 }),
  },
  [`POST ${SETTINGS}/users/:id/resend-invite`]: {
    kind: "tenant",
    permission: "settings:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/resend-invite` }),
    own: async (ctx) => ({ path: `${SETTINGS}/users/${(await ctx.fresh.invitedUser()).id}/resend-invite`, status: 200 }),
  },
  [`DELETE ${SETTINGS}/users/:id/sessions`]: {
    kind: "tenant",
    permission: "settings:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/sessions` }),
    own: async (ctx) => ({ path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/sessions`, status: 200 }),
  },
  [`POST ${SETTINGS}/users/:id/roles`]: {
    kind: "tenant",
    permission: "role:assign",
    foreign: (ctx) => ({
      path: `${SETTINGS}/users/${ctx.b.rows.user.id}/roles`,
      body: { roleId: ctx.a.tenant.roleIds.recruiter, reason: REASON },
    }),
    foreignRefs: async (ctx) => {
      const mine = await ctx.fresh.user("employee");
      return [
        // Tenant B's role on tenant A's user, and tenant B's department as the target of A's own role.
        { path: `${SETTINGS}/users/${mine.id}/roles`, body: { roleId: ctx.b.rows.role.id, reason: REASON } },
        {
          path: `${SETTINGS}/users/${mine.id}/roles`,
          body: { roleId: ctx.a.tenant.roleIds.department_head, scopeDepartmentId: ctx.b.rows.department.id, reason: REASON },
        },
      ];
    },
    own: async (ctx) => ({
      path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/roles`,
      body: { roleId: ctx.a.tenant.roleIds.recruiter, reason: REASON },
      status: 201,
    }),
  },
  [`POST ${SETTINGS}/users/:id/roles/:userRoleId/revoke`]: {
    kind: "tenant",
    permission: "role:assign",
    foreign: (ctx) => ({
      path: `${SETTINGS}/users/${ctx.b.rows.user.id}/roles/${ctx.b.rows.userRole.id}/revoke`,
      body: { reason: REASON },
    }),
    foreignRefs: async (ctx) => {
      const mine = await ctx.fresh.userRole();
      // Tenant A's user with tenant B's assignment id.
      return [{ path: `${SETTINGS}/users/${mine.user.id}/roles/${ctx.b.rows.userRole.id}/revoke`, body: { reason: REASON } }];
    },
    own: async (ctx) => {
      const mine = await ctx.fresh.userRole();
      return { path: `${SETTINGS}/users/${mine.user.id}/roles/${mine.userRole.id}/revoke`, body: { reason: REASON }, status: 200 };
    },
  },
  [`PATCH ${SETTINGS}/users/:id/role`]: {
    kind: "tenant",
    permission: "settings:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/role`, body: { role: "hr", reason: REASON } }),
    own: async (ctx) => ({
      path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/role`,
      body: { role: "manager", reason: REASON },
      status: 200,
    }),
  },
  [`POST ${SETTINGS}/users/:id/disable`]: {
    kind: "tenant",
    permission: "settings:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/disable` }),
    own: async (ctx) => ({
      path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/disable`,
      status: 200,
    }),
  },
  [`POST ${SETTINGS}/users/:id/mfa/reset`]: {
    kind: "tenant",
    permission: ["settings:manage", "role:manage"],
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/mfa/reset`, body: { reason: REASON } }),
    // A person of tenant A's with a second factor on, so there is something to reset.
    own: async (ctx) => {
      const user = await ctx.fresh.user("employee");
      await ownerPrisma.mfaFactor.create({
        data: { userId: user.id, secret: sealTotpSecret(newTotpSecret(), user.tenantId), confirmedAt: new Date() },
      });
      return { path: `${SETTINGS}/users/${user.id}/mfa/reset`, body: { reason: REASON }, status: 200 };
    },
  },
  [`GET ${SETTINGS}/roles`]: {
    kind: "tenant",
    permission: "role:manage",
    own: () => ({ path: `${SETTINGS}/roles`, status: 200 }),
  },
  [`GET ${SETTINGS}/roles/assignment-options`]: {
    kind: "tenant",
    permission: "role:assign",
    own: () => ({ path: `${SETTINGS}/roles/assignment-options`, status: 200 }),
  },
  [`POST ${SETTINGS}/roles/:roleId/clone`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/roles/${ctx.b.rows.role.id}/clone`, body: { name: ctx.unique("clone"), reason: REASON } }),
    own: async (ctx) => ({
      path: `${SETTINGS}/roles/${(await ctx.fresh.role()).id}/clone`,
      body: { name: ctx.unique("clone"), reason: REASON },
      status: 201,
    }),
  },
  [`PATCH ${SETTINGS}/roles/:roleId/grants`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({
      path: `${SETTINGS}/roles/${ctx.b.rows.role.id}/grants`,
      body: { grants: [{ permission: "employee:read", scope: "all" }], reason: REASON },
    }),
    own: async (ctx) => ({
      path: `${SETTINGS}/roles/${(await ctx.fresh.role()).id}/grants`,
      body: { grants: [{ permission: "employee:read", scope: "team" }], reason: REASON },
      status: 200,
    }),
  },
  [`PATCH ${SETTINGS}/roles/:roleId/mfa`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/roles/${ctx.b.rows.role.id}/mfa`, body: { requiresMfa: true, reason: REASON } }),
    own: async (ctx) => ({ path: `${SETTINGS}/roles/${(await ctx.fresh.role()).id}/mfa`, body: { requiresMfa: true, reason: REASON }, status: 200 }),
  },
  [`POST ${SETTINGS}/roles/:roleId/deactivate`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/roles/${ctx.b.rows.role.id}/deactivate`, body: { reason: REASON } }),
    own: async (ctx) => ({ path: `${SETTINGS}/roles/${(await ctx.fresh.role()).id}/deactivate`, body: { reason: REASON }, status: 200 }),
  },
  [`POST ${SETTINGS}/roles/:roleId/reactivate`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/roles/${ctx.b.rows.role.id}/reactivate`, body: { reason: REASON } }),
    own: async (ctx) => ({ path: `${SETTINGS}/roles/${(await ctx.fresh.role()).id}/reactivate`, body: { reason: REASON }, status: 200 }),
  },
  [`GET ${SETTINGS}/access-review`]: {
    kind: "tenant",
    permission: "role:manage",
    own: () => ({ path: `${SETTINGS}/access-review`, status: 200 }),
  },
  [`POST ${SETTINGS}/access-review/:userRoleId/confirm`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/access-review/${ctx.b.rows.userRole.id}/confirm`, body: {} }),
    own: async (ctx) => ({ path: `${SETTINGS}/access-review/${(await ctx.fresh.userRole()).userRole.id}/confirm`, body: {}, status: 200 }),
  },
  [`POST ${SETTINGS}/access-review/:userRoleId/revoke`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/access-review/${ctx.b.rows.userRole.id}/revoke`, body: { reason: REASON } }),
    own: async (ctx) => ({
      path: `${SETTINGS}/access-review/${(await ctx.fresh.userRole()).userRole.id}/revoke`,
      body: { reason: REASON },
      status: 200,
    }),
  },
  // ── individual user permissions (spec 78) ─────────────────────────────────────────────────────
  [`GET ${SETTINGS}/users/:id/permissions`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/permissions` }),
    own: async (ctx) => ({ path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/permissions`, status: 200 }),
  },
  [`PUT ${SETTINGS}/users/:id/permissions`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({
      path: `${SETTINGS}/users/${ctx.b.rows.user.id}/permissions`,
      body: { reason: REASON, fingerprint: overridesFingerprint([]), changes: [{ permission: "document:upload", mode: "deny" }] },
    }),
    foreignRefs: async (ctx) => [
      {
        path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/permissions`,
        body: { reason: REASON, fingerprint: overridesFingerprint([]), changes: [{ permission: "document:view", mode: "allow", scope: "branch", targetId: ctx.b.rows.branch.id }] },
      },
    ],
    own: async (ctx) => ({
      path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/permissions`,
      body: { reason: REASON, fingerprint: overridesFingerprint([]), changes: [{ permission: "document:upload", mode: "deny" }] },
      status: 200,
    }),
  },
  [`POST ${SETTINGS}/users/:id/permissions/reset`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/permissions/reset`, body: { reason: REASON, fingerprint: overridesFingerprint([]) } }),
    own: async (ctx) => ({
      path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/permissions/reset`,
      body: { reason: REASON, fingerprint: overridesFingerprint([]) },
      status: 200,
    }),
  },
  [`GET ${SETTINGS}/users/:id/permissions/history`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/users/${ctx.b.rows.user.id}/permissions/history` }),
    own: async (ctx) => ({ path: `${SETTINGS}/users/${(await ctx.fresh.user("employee")).id}/permissions/history`, status: 200 }),
  },
  [`POST ${SETTINGS}/access-review/overrides/:overrideId/confirm`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: async (ctx) => ({ path: `${SETTINGS}/access-review/overrides/${(await freshForeignOverride(ctx.b.tenant.id, ctx.b.rows.user.id, ctx.a.admin.id)).id}/confirm`, body: { reason: REASON } }),
    own: async (ctx) => ({
      path: `${SETTINGS}/access-review/overrides/${(await freshOverride(ctx.a.tenant.id, (await ctx.fresh.user("employee")).id, ctx.a.admin.id)).id}/confirm`,
      body: { reason: REASON },
      status: 200,
    }),
  },
  [`POST ${SETTINGS}/access-review/overrides/:overrideId/revoke`]: {
    kind: "tenant",
    permission: "role:manage",
    foreign: async (ctx) => ({ path: `${SETTINGS}/access-review/overrides/${(await freshForeignOverride(ctx.b.tenant.id, ctx.b.rows.user.id, ctx.a.admin.id)).id}/revoke`, body: { reason: REASON } }),
    own: async (ctx) => ({
      path: `${SETTINGS}/access-review/overrides/${(await freshOverride(ctx.a.tenant.id, (await ctx.fresh.user("employee")).id, ctx.a.admin.id)).id}/revoke`,
      body: { reason: REASON },
      status: 200,
    }),
  },
  // ── notifications (spec 30) ─────────────────────────────────────────────────────────────────
  "GET /api/notifications": { kind: "tenant-session", own: () => ({ path: "/api/notifications", status: 200 }) },
  "GET /api/notifications/unread-count": { kind: "tenant-session", own: () => ({ path: "/api/notifications/unread-count", status: 200 }) },
  "POST /api/notifications/read-all": { kind: "tenant-session", own: () => ({ path: "/api/notifications/read-all", status: 200 }) },
  "GET /api/notifications/preferences": { kind: "tenant-session", own: () => ({ path: "/api/notifications/preferences", status: 200 }) },
  "PATCH /api/notifications/preferences": {
    kind: "tenant-session",
    own: () => ({ path: "/api/notifications/preferences", body: { changes: [{ type: "NT-01", email: false }] }, status: 200 }),
  },
  "POST /api/notifications/:id/read": {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/notifications/${ctx.b.rows.notification.id}/read` }),
    own: async (ctx) => ({ path: `/api/notifications/${(await ctx.fresh.notification()).id}/read`, status: 200 }),
  },
  [`GET ${SETTINGS}/notification-deliveries`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/notification-deliveries`, status: 200 }),
  },
  [`POST ${SETTINGS}/notification-deliveries/:id/retry`]: {
    kind: "tenant",
    permission: "settings:manage",
    foreign: (ctx) => ({ path: `${SETTINGS}/notification-deliveries/${ctx.b.rows.notificationDelivery.id}/retry` }),
    own: async (ctx) => ({ path: `${SETTINGS}/notification-deliveries/${(await ctx.fresh.failedDelivery()).id}/retry`, status: 200 }),
  },
  // Spec 45: the company's quiet hours and digest live on the caller's own tenant row (the token's tenant, never a parameter).
  [`GET ${SETTINGS}/notification-settings`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/notification-settings`, status: 200 }),
  },
  [`PUT ${SETTINGS}/notification-settings`]: {
    kind: "tenant",
    permission: "settings:manage",
    // A tenantId smuggled into the body or a header changes nobody else's settings.
    own: () => ({
      path: `${SETTINGS}/notification-settings`,
      body: { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:30" },
      status: 200,
    }),
  },
  [`GET ${SETTINGS}/notification-templates`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/notification-templates`, status: 200 }),
  },
  [`PUT ${SETTINGS}/notification-templates/:type/:channel`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: (ctx) => ({
      path: `${SETTINGS}/notification-templates/NT-04/email`,
      body: { subject: `Decision ${ctx.unique("t")}`, body: "{{decidedBy}} {{decision}} your {{requestType}} request." },
      status: 200,
    }),
  },
  [`DELETE ${SETTINGS}/notification-templates/:type/:channel`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/notification-templates/NT-04/email`, status: 200 }),
  },
  [`GET ${SETTINGS}/subscription`]: {
    kind: "tenant",
    permission: "settings:manage",
    own: () => ({ path: `${SETTINGS}/subscription`, status: 200 }),
  },
  // Spec 50: policy groups are tenant-owned and their membership history is retained.
  [`GET ${SETTINGS}/employee-groups`]: {
    kind: "tenant", permission: "policy:configure",
    own: () => ({ path: `${SETTINGS}/employee-groups`, status: 200 }),
  },
  [`GET ${SETTINGS}/employee-groups/employee-options`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { query: 400 },
    own: () => ({ path: `${SETTINGS}/employee-groups/employee-options`, status: 200 }),
  },
  [`POST ${SETTINGS}/employee-groups`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { body: 400 },
    own: (ctx) => ({ path: `${SETTINGS}/employee-groups`, body: { code: ctx.unique("grp"), name: ctx.unique("Policy group") }, status: 201 }),
  },
  [`PATCH ${SETTINGS}/employee-groups/:id`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}`, body: { name: "Changed group" } }),
    own: async (ctx) => ({ path: `${SETTINGS}/employee-groups/${(await ctx.fresh.employeeGroup()).id}`, body: { name: ctx.unique("Updated group") }, status: 200 }),
  },
  [`POST ${SETTINGS}/employee-groups/:id/deactivate`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}/deactivate`, body: { changeReason: "Isolation sweep deactivation" } }),
    own: async (ctx) => ({ path: `${SETTINGS}/employee-groups/${(await ctx.fresh.employeeGroup()).id}/deactivate`, body: { changeReason: "Isolation sweep deactivation" }, status: 200 }),
  },
  [`POST ${SETTINGS}/employee-groups/:id/reactivate`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}/reactivate`, body: { changeReason: "Isolation sweep reactivation" } }),
    own: async (ctx) => ({ path: `${SETTINGS}/employee-groups/${(await ctx.fresh.employeeGroup("inactive")).id}/reactivate`, body: { changeReason: "Isolation sweep reactivation" }, status: 200 }),
  },
  [`GET ${SETTINGS}/employee-groups/:id/members`]: {
    kind: "tenant", permission: "policy:configure",
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}/members` }),
    own: async (ctx) => ({ path: `${SETTINGS}/employee-groups/${(await ctx.fresh.employeeGroup()).id}/members`, status: 200 }),
  },
  [`GET ${SETTINGS}/employee-groups/:id/history`]: {
    kind: "tenant", permission: "policy:configure",
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}/history` }),
    own: async (ctx) => ({ path: `${SETTINGS}/employee-groups/${(await ctx.fresh.employeeGroup()).id}/history`, status: 200 }),
  },
  [`POST ${SETTINGS}/employee-groups/:id/members`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}/members`, body: { employeeIds: [ctx.b.rows.employee.id], effectiveFrom: "2031-01-08", changeReason: "Isolation sweep assignment" } }),
    own: async (ctx) => {
      const [group, employee] = await Promise.all([ctx.fresh.employeeGroup(), ctx.fresh.employee()]);
      return { path: `${SETTINGS}/employee-groups/${group.id}/members`, body: { employeeIds: [employee.id], effectiveFrom: "2031-01-08", changeReason: "Isolation sweep assignment" }, status: 201 };
    },
  },
  [`POST ${SETTINGS}/employee-groups/:id/members/:membershipId/end`]: {
    kind: "tenant", permission: "policy:configure",
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/employee-groups/${ctx.b.rows.employeeGroup.id}/members/${ctx.b.rows.employeeGroup.id}/end`, body: { effectiveFrom: "2031-01-08", changeReason: "Isolation sweep membership end" } }),
    own: async (ctx) => {
      const [group, employee] = await Promise.all([ctx.fresh.employeeGroup(), ctx.fresh.employee()]);
      const membership = await ownerPrisma.employeeGroupMembership.create({ data: { tenantId: ctx.a.tenant.id, groupId: group.id, employeeId: employee.id, effectiveFrom: utcDay("2031-01-01"), assignedBy: ctx.a.admin.id } });
      return { path: `${SETTINGS}/employee-groups/${group.id}/members/${membership.id}/end`, body: { effectiveFrom: "2031-01-08", changeReason: "Isolation sweep membership end" }, status: 200 };
    },
  },
  [`GET ${SETTINGS}/leave-types`]: {
    kind: "tenant", permission: "leave:policy",
    own: () => ({ path: `${SETTINGS}/leave-types`, status: 200 }),
  },
  [`GET ${SETTINGS}/leave-document-types`]: {
    kind: "tenant", permission: "leave:policy",
    own: () => ({ path: `${SETTINGS}/leave-document-types`, status: 200 }),
  },
  [`POST ${SETTINGS}/leave-types`]: {
    kind: "tenant", permission: "leave:policy", smuggledInputStatus: { body: 400 },
    own: (ctx) => ({ path: `${SETTINGS}/leave-types`, body: { code: ctx.unique("LV").replaceAll("-", "_").toUpperCase().slice(0, 32), name: "Study leave", category: "other", paid: true, unit: "day" }, status: 201 }),
  },
  [`PATCH ${SETTINGS}/leave-types/:id`]: {
    kind: "tenant", permission: "leave:policy", smuggledInputStatus: { body: 400 },
    // Tenant B's own leave type: created before the snapshot, so the probe itself changes nothing.
    foreign: (ctx) => ({ path: `${SETTINGS}/leave-types/${ctx.b.rows.leaveType.id}`, body: { name: "Changed" } }),
    own: async (ctx) => {
      const item = await ownerPrisma.leaveType.create({ data: { tenantId: ctx.a.tenant.id, code: ctx.unique("L").replaceAll("-", "_").toUpperCase().slice(0, 32), name: "Study leave", category: "other", paid: true, unit: "day" } });
      return { path: `${SETTINGS}/leave-types/${item.id}`, body: { name: "Updated study leave" }, status: 200 };
    },
  },
  [`POST ${SETTINGS}/leave-types/:id/activate`]: {
    kind: "tenant", permission: "leave:policy",
    foreign: (ctx) => ({ path: `${SETTINGS}/leave-types/${ctx.b.rows.leaveType.id}/activate` }),
    own: async (ctx) => {
      const item = await ownerPrisma.leaveType.create({ data: { tenantId: ctx.a.tenant.id, code: ctx.unique("L").replaceAll("-", "_").toUpperCase().slice(0, 32), name: "Study leave", category: "other", paid: true, unit: "day", status: "inactive" } });
      return { path: `${SETTINGS}/leave-types/${item.id}/activate`, status: 200 };
    },
  },
  [`POST ${SETTINGS}/leave-types/:id/deactivate`]: {
    kind: "tenant", permission: "leave:policy",
    foreign: (ctx) => ({ path: `${SETTINGS}/leave-types/${ctx.b.rows.leaveType.id}/deactivate` }),
    own: async (ctx) => {
      const item = await ownerPrisma.leaveType.create({ data: { tenantId: ctx.a.tenant.id, code: ctx.unique("L").replaceAll("-", "_").toUpperCase().slice(0, 32), name: "Study leave", category: "other", paid: true, unit: "day" } });
      return { path: `${SETTINGS}/leave-types/${item.id}/deactivate`, status: 200 };
    },
  },
  [`GET ${SETTINGS}/policies`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    own: () => ({ path: `${SETTINGS}/policies`, status: 200 }),
  },
  [`GET ${SETTINGS}/policies/:type`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    own: () => ({ path: `${SETTINGS}/policies/employee_id_format`, status: 200 }),
  },
  [`GET ${SETTINGS}/policies/versions/:id/end-impact`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    smuggledInputStatus: { query: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}/end-impact?effectiveFrom=2031-01-01` }),
    own: async (ctx) => {
      const branch = await ctx.fresh.branch();
      const version = await ownerPrisma.policyVersion.create({
        data: {
          tenantId: ctx.a.tenant.id, policyType: "employee_id_format", scopeType: "branch", scopeId: branch.id, version: 1,
          effectiveFrom: utcDay("2030-01-01"), config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 },
          status: "active", changeReason: "Isolation sweep end-impact", createdBy: ctx.a.admin.id,
        },
      });
      return { path: `${SETTINGS}/policies/versions/${version.id}/end-impact?effectiveFrom=2031-01-01`, status: 409 };
    },
  },
  [`POST ${SETTINGS}/policies/:type/preview`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    foreignRefs: (ctx) => [
      { path: `${SETTINGS}/policies/employee_id_format/preview`, body: policyBody(ctx, { scopeType: "entity", scopeId: ctx.b.rows.legalEntity.id }) },
      { path: `${SETTINGS}/policies/employee_id_format/preview`, body: policyBody(ctx, { scopeType: "branch", scopeId: ctx.b.rows.branch.id }) },
    ],
    own: (ctx) => ({ path: `${SETTINGS}/policies/employee_id_format/preview`, body: policyBody(ctx), status: 200 }),
  },
  [`POST ${SETTINGS}/policies/:type/drafts`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    foreignRefs: (ctx) => [
      { path: `${SETTINGS}/policies/employee_id_format/drafts`, body: policyBody(ctx, { scopeType: "entity", scopeId: ctx.b.rows.legalEntity.id }) },
      { path: `${SETTINGS}/policies/employee_id_format/drafts`, body: policyBody(ctx, { scopeType: "branch", scopeId: ctx.b.rows.branch.id }) },
    ],
    // One draft per scope at a time, and the sweep sends this four times at once: each gets a branch of its own.
    own: async (ctx) => {
      const branch = await ctx.fresh.branch();
      return {
        path: `${SETTINGS}/policies/employee_id_format/drafts`,
        body: policyBody(ctx, { scopeType: "branch", scopeId: branch.id, changeReason: "Isolation sweep" }),
        status: 201,
      };
    },
  },
  [`PATCH ${SETTINGS}/policies/versions/:id`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    foreign: (ctx) => ({ path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}`, body: policyEditBody() }),
    own: async (ctx) => ({ path: `${SETTINGS}/policies/versions/${(await ctx.fresh.policyDraft()).id}`, body: policyEditBody(), status: 200 }),
  },
  [`DELETE ${SETTINGS}/policies/versions/:id`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    foreign: (ctx) => ({ path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}` }),
    own: async (ctx) => ({ path: `${SETTINGS}/policies/versions/${(await ctx.fresh.policyDraft()).id}`, status: 200 }),
  },
  [`POST ${SETTINGS}/policies/versions/:id/publish`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    foreign: (ctx) => ({ path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}/publish` }),
    own: async (ctx) => ({ path: `${SETTINGS}/policies/versions/${(await ctx.fresh.policyDraft()).id}/publish`, status: 200 }),
  },
  [`POST ${SETTINGS}/policies/versions/:id/deactivate`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}/deactivate`, body: { effectiveFrom: "2031-01-01", changeReason: "Isolation sweep deactivation" } }),
    own: async (ctx) => {
      const branch = await ctx.fresh.branch();
      const version = await ownerPrisma.policyVersion.create({
        data: {
          tenantId: ctx.a.tenant.id, policyType: "employee_id_format", scopeType: "branch", scopeId: branch.id, version: 1,
          effectiveFrom: utcDay("2030-01-01"), config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 },
          status: "active", changeReason: "Isolation sweep published version", createdBy: ctx.a.admin.id, approvedBy: ctx.a.admin.id,
        },
      });
      return { path: `${SETTINGS}/policies/versions/${version.id}/deactivate`, body: { effectiveFrom: "2031-01-01", changeReason: "Isolation sweep deactivation" }, status: 200 };
    },
  },
  [`POST ${SETTINGS}/policies/versions/:id/cancel`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({ path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}/cancel`, body: { changeReason: "Isolation sweep cancellation" } }),
    own: async (ctx) => {
      const branch = await ctx.fresh.branch();
      const version = await ownerPrisma.policyVersion.create({
        data: {
          tenantId: ctx.a.tenant.id, policyType: "employee_id_format", scopeType: "branch", scopeId: branch.id, version: 1,
          effectiveFrom: utcDay("2030-01-01"), config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 },
          status: "active", changeReason: "Isolation sweep scheduled version", createdBy: ctx.a.admin.id, approvedBy: ctx.a.admin.id,
        },
      });
      return { path: `${SETTINGS}/policies/versions/${version.id}/cancel`, body: { changeReason: "Isolation sweep cancellation" }, status: 200 };
    },
  },
  [`POST ${SETTINGS}/policies/versions/:id/replace`]: {
    kind: "tenant",
    permission: ["policy:configure", "leave:policy"],
    smuggledInputStatus: { body: 400 },
    foreign: (ctx) => ({
      path: `${SETTINGS}/policies/versions/${ctx.b.rows.policyVersion.id}/replace`,
      body: { effectiveFrom: "2031-01-01", config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 }, changeReason: "Isolation sweep replacement" },
    }),
    own: async (ctx) => {
      const branch = await ctx.fresh.branch();
      const version = await ownerPrisma.policyVersion.create({
        data: {
          tenantId: ctx.a.tenant.id, policyType: "employee_id_format", scopeType: "branch", scopeId: branch.id, version: 1,
          effectiveFrom: utcDay("2030-01-01"), config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 },
          status: "active", changeReason: "Isolation sweep scheduled version", createdBy: ctx.a.admin.id, approvedBy: ctx.a.admin.id,
        },
      });
      const body = { effectiveFrom: "2031-01-01", config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 }, changeReason: "Isolation sweep replacement" };
      return { path: `${SETTINGS}/policies/versions/${version.id}/replace`, body, status: 200 };
    },
  },
  [`GET ${SETTINGS}/audit/options`]: {
    kind: "tenant",
    permission: "audit:read",
    own: () => ({ path: `${SETTINGS}/audit/options`, status: 200 }),
  },
  [`GET ${SETTINGS}/audit`]: {
    kind: "tenant",
    permission: "audit:read",
    own: () => ({ path: `${SETTINGS}/audit?pageSize=100`, status: 200 }),
  },
  // The document store (spec 36). Tenant B's document, type and employee are all 404s; a body naming B's employee or
  // type is refused. No bytes are needed: an upload or download link is only a signature.
  [`GET ${DOCUMENTS}/types`]: {
    kind: "tenant",
    permission: "document:view",
    module: "core_hr",
    own: () => ({ path: `${DOCUMENTS}/types`, status: 200 }),
  },
  [`POST ${DOCUMENTS}/types`]: {
    kind: "tenant",
    permission: "document:manage",
    module: "core_hr",
    own: (ctx) => ({ path: `${DOCUMENTS}/types`, body: documentTypeBody({ code: ctx.unique("iso").toLowerCase().replace(/[^a-z0-9]/g, "_") }), status: 201 }),
  },
  [`PATCH ${DOCUMENTS}/types/:id`]: {
    kind: "tenant",
    permission: "document:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${DOCUMENTS}/types/${ctx.b.rows.documentType.id}`, body: documentTypeBody({ status: "active" }) }),
    own: (ctx) => ({ path: `${DOCUMENTS}/types/${ctx.a.rows.documentType.id}`, body: documentTypeBody({ status: "active" }), status: 200 }),
  },
  [`GET ${DOCUMENTS}/expiring`]: {
    kind: "tenant",
    permission: "document:view",
    module: "core_hr",
    own: () => ({ path: `${DOCUMENTS}/expiring?withinDays=365`, status: 200 }),
  },
  [`GET ${DOCUMENTS}/quarantined`]: {
    kind: "tenant",
    permission: "document:manage",
    module: "core_hr",
    own: () => ({ path: `${DOCUMENTS}/quarantined`, status: 200 }),
  },
  [`GET ${DOCUMENTS}/employees/:employeeId`]: {
    kind: "tenant",
    permission: "document:view",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${DOCUMENTS}/employees/${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `${DOCUMENTS}/employees/${ctx.a.rows.employee.id}`, status: 200 }),
  },
  [`POST ${DOCUMENTS}/upload-url`]: {
    kind: "tenant",
    permission: "document:upload",
    module: "core_hr",
    foreignRefs: (ctx) => [
      { path: `${DOCUMENTS}/upload-url`, body: uploadBody(ctx.b.rows.employee.id, ctx.a.rows.documentType.id) },
      { path: `${DOCUMENTS}/upload-url`, body: uploadBody(ctx.a.rows.employee.id, ctx.b.rows.documentType.id) },
    ],
    own: (ctx) => ({ path: `${DOCUMENTS}/upload-url`, body: uploadBody(ctx.a.rows.employee.id, ctx.a.rows.documentType.id), status: 201 }),
  },
  [`POST ${DOCUMENTS}/:id/confirm`]: {
    kind: "tenant",
    permission: "document:upload",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${DOCUMENTS}/${ctx.b.rows.document.id}/confirm` }),
    // Already confirmed by the admin (the session the sweep acts as): confirming again answers with it, unchanged.
    own: async (ctx) => {
      const mine = await freshDocument(ctx, { status: "pending_scan", uploadedBy: ctx.a.admin.id });
      return { path: `${DOCUMENTS}/${mine.id}/confirm`, status: 200 };
    },
  },
  [`GET ${DOCUMENTS}/:id/download`]: {
    kind: "tenant",
    permission: "document:view",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${DOCUMENTS}/${ctx.b.rows.document.id}/download` }),
    own: (ctx) => ({ path: `${DOCUMENTS}/${ctx.a.rows.document.id}/download`, status: 200 }),
  },
  [`POST ${DOCUMENTS}/:id/remove`]: {
    kind: "tenant",
    permission: "document:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${DOCUMENTS}/${ctx.b.rows.document.id}/remove`, body: { reason: "Isolation sweep" } }),
    own: async (ctx) => {
      const mine = await freshDocument(ctx, { status: "clean", uploadedBy: ctx.a.admin.id });
      return { path: `${DOCUMENTS}/${mine.id}/remove`, body: { reason: "Isolation sweep" }, status: 200 };
    },
  },
  // ── approvals (spec 37) ─────────────────────────────────────────────────────────────────────
  // Spec 38: the inbox and the three decisions open to a delegate, who may hold no approval permission, so they are
  // own-data routes whose authority the engine settles per request.
  [`GET ${APPROVALS}/inbox`]: { kind: "tenant-session", own: () => ({ path: `${APPROVALS}/inbox`, status: 200 }) },
  [`GET ${APPROVALS}/mine`]: { kind: "tenant-session", own: () => ({ path: `${APPROVALS}/mine`, status: 200 }) },
  [`POST ${APPROVALS}/bulk-approve`]: {
    kind: "tenant-session",
    own: async (ctx) => ({ path: `${APPROVALS}/bulk-approve`, body: { requestIds: [ctx.a.rows.approvalRequest.id, (await freshApproval(ctx)).id] }, status: 400 }),
  },
  // ── onboarding, tasks and the joining form (spec 46) ───────────────────────────────────────
  [`GET ${ONBOARDING}/templates`]: { kind: "tenant", permission: "onboarding:configure", module: "core_hr", own: () => ({ path: `${ONBOARDING}/templates`, status: 200 }) },
  [`POST ${ONBOARDING}/templates`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreignRefs: (ctx) => [{ path: `${ONBOARDING}/templates`, body: { name: "Sweep", matchType: "designation", matchId: ctx.b.rows.designation.id } }],
    own: async (ctx) => ({ path: `${ONBOARDING}/templates`, body: { name: ctx.unique("Sweep"), matchType: "designation", matchId: (await ctx.fresh.designation()).id }, status: 201 }),
  },
  [`POST ${ONBOARDING}/templates/preview`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreignRefs: (ctx) => [{ path: `${ONBOARDING}/templates/preview`, body: { templateId: ctx.b.rows.onboardingTemplate.id, sample: { joiningDate: "2026-12-10" } } }],
    own: () => ({ path: `${ONBOARDING}/templates/preview`, body: { sample: { joiningDate: "2026-12-10" } }, status: 200 }),
  },
  [`GET ${ONBOARDING}/templates/:id`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/templates/${ctx.b.rows.onboardingTemplate.id}` }),
    own: (ctx) => ({ path: `${ONBOARDING}/templates/${ctx.a.rows.onboardingTemplate.id}`, status: 200 }),
  },
  [`PUT ${ONBOARDING}/templates/:id/draft`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/templates/${ctx.b.rows.onboardingTemplate.id}/draft`, body: { items: [] } }),
    own: async (ctx) => ({ path: `${ONBOARDING}/templates/${(await freshOnboardingTemplate(ctx)).id}/draft`, body: { items: [] }, status: 200 }),
  },
  [`DELETE ${ONBOARDING}/templates/:id/draft`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/templates/${ctx.b.rows.onboardingTemplate.id}/draft` }),
    own: async (ctx) => ({ path: `${ONBOARDING}/templates/${(await freshOnboardingTemplate(ctx)).id}/draft`, status: 200 }),
  },
  [`POST ${ONBOARDING}/templates/:id/publish`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/templates/${ctx.b.rows.onboardingTemplate.id}/publish`, body: { changeReason: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${ONBOARDING}/templates/${(await freshOnboardingTemplate(ctx)).id}/publish`, body: { changeReason: "Isolation sweep" }, status: 200 }),
  },
  [`POST ${ONBOARDING}/templates/:id/archive`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/templates/${ctx.b.rows.onboardingTemplate.id}/archive`, body: { reason: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${ONBOARDING}/templates/${(await freshOnboardingTemplate(ctx)).id}/archive`, body: { reason: "Isolation sweep" }, status: 200 }),
  },
  [`PUT ${ONBOARDING}/settings`]: {
    kind: "tenant",
    permission: "onboarding:configure",
    module: "core_hr",
    own: () => ({ path: `${ONBOARDING}/settings`, body: { joiningFormDays: 30, reason: "Isolation sweep" }, status: 200 }),
  },
  [`GET ${ONBOARDING}/joiners`]: { kind: "tenant", permission: "onboarding:manage", module: "core_hr", own: () => ({ path: `${ONBOARDING}/joiners?status=all`, status: 200 }) },
  [`GET ${ONBOARDING}/joiners/:employeeId`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}` }),
    own: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.a.rows.employee.id}`, status: 200 }),
  },
  [`POST ${ONBOARDING}/joiners/:employeeId/confirm`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}/confirm` }),
    own: async (ctx) => ({ path: `${ONBOARDING}/joiners/${(await freshJoining(ctx)).id}/confirm`, status: 200 }),
  },
  [`POST ${ONBOARDING}/joiners/:employeeId/cancel`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}/cancel`, body: { reason: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${ONBOARDING}/joiners/${(await freshJoining(ctx)).id}/cancel`, body: { reason: "Isolation sweep" }, status: 200 }),
  },
  [`POST ${ONBOARDING}/joiners/:employeeId/reschedule`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}/reschedule`, body: { joiningDate: "2099-01-15", reason: "Isolation sweep" } }),
    own: async (ctx) => ({
      path: `${ONBOARDING}/joiners/${(await freshJoining(ctx)).id}/reschedule`,
      body: { joiningDate: new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10), reason: "Isolation sweep" },
      status: 200,
    }),
  },
  [`POST ${ONBOARDING}/joiners/:employeeId/items/:itemKey/verify`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}/items/personal/verify` }),
    own: async (ctx) => ({ path: `${ONBOARDING}/joiners/${(await freshJoining(ctx)).id}/items/personal/verify`, status: 200 }),
  },
  [`POST ${ONBOARDING}/joiners/:employeeId/items/:itemKey/return`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}/items/personal/return`, body: { reason: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${ONBOARDING}/joiners/${(await freshJoining(ctx)).id}/items/personal/return`, body: { reason: "Isolation sweep" }, status: 200 }),
  },
  [`PUT ${ONBOARDING}/joiners/:employeeId/probation`]: {
    kind: "tenant",
    permission: "onboarding:manage",
    module: "core_hr",
    foreign: (ctx) => ({ path: `${ONBOARDING}/joiners/${ctx.b.rows.employee.id}/probation`, body: { probationEndDate: "2027-03-31", reason: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${ONBOARDING}/joiners/${(await freshJoining(ctx)).id}/probation`, body: { probationEndDate: "2027-03-31", reason: "Isolation sweep" }, status: 200 }),
  },
  "GET /api/tasks": { kind: "tenant-session", own: () => ({ path: "/api/tasks", status: 200 }) },
  "POST /api/tasks/:id/complete": {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/tasks/${ctx.b.rows.task.id}/complete`, body: {} }),
    own: async (ctx) => ({ path: `/api/tasks/${(await freshTask(ctx)).id}/complete`, body: { note: "Isolation sweep" }, status: 200 }),
  },
  // The joining form is the caller's own (no id is ever taken from the request). A.admin has no joining, so it is a 404.
  "GET /api/ess/joining": { kind: "tenant-session", own: () => ({ path: "/api/ess/joining", status: 404 }) },
  "PUT /api/ess/joining/sections/:key": { kind: "tenant-session", own: () => ({ path: "/api/ess/joining/sections/contact", body: { phone: null }, status: 404 }) },
  "POST /api/ess/joining/items/:itemKey/submit": { kind: "tenant-session", own: () => ({ path: "/api/ess/joining/items/contact/submit", status: 404 }) },
  "POST /api/ess/joining/documents/upload-url": {
    kind: "tenant-session",
    foreignRefs: (ctx) => [{ path: "/api/ess/joining/documents/upload-url", body: { typeId: ctx.b.rows.documentType.id, filename: "id.pdf", contentType: "application/pdf", sizeBytes: 100 } }],
    own: (ctx) => ({ path: "/api/ess/joining/documents/upload-url", body: { typeId: ctx.a.rows.documentType.id, filename: "id.pdf", contentType: "application/pdf", sizeBytes: 100 }, status: 404 }),
  },
  "POST /api/ess/joining/documents/:id/confirm": {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/ess/joining/documents/${ctx.b.rows.document.id}/confirm` }),
    // Another employee's document of A's own tenant is a 404 too: the route only confirms the caller's own upload.
    own: (ctx) => ({ path: `/api/ess/joining/documents/${ctx.a.rows.document.id}/confirm`, status: 404 }),
  },
  "GET /api/self-service/profile-changes": { kind: "tenant-session", own: () => ({ path: "/api/self-service/profile-changes", status: 200 }) },
  "POST /api/self-service/profile-changes": {
    kind: "tenant-session",
    own: (ctx) => ({ path: "/api/self-service/profile-changes", body: { kind: "legal_name", name: ctx.unique("New name") }, status: 409 }),
  },
  "PATCH /api/self-service/phone": {
    kind: "tenant-session",
    // A valid, unique mobile number (the route enforces the mobile format, EMP-006): `ctx.unique` is not one.
    own: () => ({ path: "/api/self-service/phone", body: { phone: `+91 9${randomInt(100_000_000, 1_000_000_000)}` }, status: 204 }),
  },
  "GET /api/self-service/profile-changes/:id": {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/self-service/profile-changes/${ctx.b.rows.profileChange.id}` }),
    own: async (ctx) => {
      const row = await ownerPrisma.profileChange.create({ data: { tenantId: ctx.a.tenant.id, employeeId: ctx.a.admin.employeeId!, requesterUserId: ctx.a.admin.id, kind: "legal_name", proposed: {}, summary: [], status: "approved" } });
      return { path: `/api/self-service/profile-changes/${row.id}`, status: 200 };
    },
  },
  "POST /api/self-service/profile-changes/:id/resubmit": {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `/api/self-service/profile-changes/${ctx.b.rows.profileChange.id}/resubmit`, body: { kind: "legal_name", name: "Changed name" } }),
    own: (ctx) => ({ path: `/api/self-service/profile-changes/${ctx.a.rows.profileChange.id}/resubmit`, body: { kind: "legal_name", name: "Changed name" }, status: 404 }),
  },
  [`GET ${APPROVALS}/:id`]: {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `${APPROVALS}/${ctx.b.rows.approvalRequest.id}` }),
    own: (ctx) => ({ path: `${APPROVALS}/${ctx.a.rows.approvalRequest.id}`, status: 200 }),
  },
  [`POST ${APPROVALS}/:id/approve`]: {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `${APPROVALS}/${ctx.b.rows.approvalRequest.id}/approve`, body: {} }),
    own: async (ctx) => ({ path: `${APPROVALS}/${(await freshApproval(ctx)).id}/approve`, body: {}, status: 200 }),
  },
  [`POST ${APPROVALS}/:id/reject`]: {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `${APPROVALS}/${ctx.b.rows.approvalRequest.id}/reject`, body: { comment: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${APPROVALS}/${(await freshApproval(ctx)).id}/reject`, body: { comment: "Isolation sweep" }, status: 200 }),
  },
  [`POST ${APPROVALS}/:id/send-back`]: {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `${APPROVALS}/${ctx.b.rows.approvalRequest.id}/send-back`, body: { comment: "Isolation sweep" } }),
    own: async (ctx) => ({ path: `${APPROVALS}/${(await freshApproval(ctx)).id}/send-back`, body: { comment: "Isolation sweep" }, status: 200 }),
  },
  [`POST ${APPROVALS}/:id/withdraw`]: {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `${APPROVALS}/${ctx.b.rows.approvalRequest.id}/withdraw`, body: {} }),
    own: async (ctx) => ({ path: `${APPROVALS}/${(await freshApproval(ctx, { asRequester: true })).id}/withdraw`, body: {}, status: 200 }),
  },
  // Spec 38: HR moves a stuck step to another approver. The target holds HR Admin's `approval:act` at `all`.
  // Spec 39: the chain configuration routes. A request type is a name, not a record, so these carry no foreign case; the
  // isolation they need is the permission matrix and the fixtures each case builds for its own tenant.
  [`GET ${APPROVALS}/chains`]: {
    kind: "tenant",
    permission: "approval:configure",
    own: () => ({ path: `${APPROVALS}/chains`, status: 200 }),
  },
  [`GET ${APPROVALS}/chains/:type`]: {
    kind: "tenant",
    permission: "approval:configure",
    own: () => ({ path: `${APPROVALS}/chains/${GENERIC_SOURCE}`, status: 200 }),
  },
  [`POST ${APPROVALS}/chains/:type/draft`]: {
    kind: "tenant",
    permission: "approval:configure",
    own: () => ({
      path: `${APPROVALS}/chains/${GENERIC_SOURCE}/draft`,
      body: { steps: [{ kind: "reporting_manager", level: 1 }], changeReason: REASON },
      status: 200,
    }),
  },
  [`POST ${APPROVALS}/chains/:type/preview`]: {
    kind: "tenant",
    permission: "approval:configure",
    own: async (ctx) => {
      await publishChain(ctx.a.tenant, GENERIC_SOURCE, [{ kind: "reporting_manager", level: 1 }]);
      return {
        path: `${APPROVALS}/chains/${GENERIC_SOURCE}/preview`,
        body: { requesterEmployeeId: ctx.a.rows.employee.id, payload: {} },
        status: 200,
      };
    },
  },
  [`POST ${APPROVALS}/chains/:type/publish`]: {
    kind: "tenant",
    permission: "approval:configure",
    own: async (ctx) => {
      // Spec 39: this call's own request type from the pool (see PUBLISH_POOL).
      const type = PUBLISH_POOL[nextPublishType++ % PUBLISH_POOL.length]!;
      // Written as the tenant (row-level security applies to the owner too, so the owner client would see no rows).
      // One draft per type: clear the one an earlier case in this tenant may have left. Versions are unique per tenant.
      await inTenant(ctx.a.tenant.id, () =>
        tenantTransaction(async (tx) => {
          // Same as the service's save: update the draft if there is one, otherwise create it.
          const existing = await tx.approvalChain.findFirst({ where: { requestType: type, status: "draft" } });
          if (existing) {
            await tx.approvalChain.update({ where: { id: existing.id }, data: { steps: [{ kind: "reporting_manager", level: 1 }] } });
          } else {
            const latest = await tx.approvalChain.findFirst({ where: { requestType: type }, orderBy: { version: "desc" }, select: { version: true } });
            await tx.approvalChain.create({
              data: {
                tenantId: ctx.a.tenant.id,
                requestType: type,
                version: (latest?.version ?? 0) + 1,
                steps: [{ kind: "reporting_manager", level: 1 }],
                status: "draft",
                effectiveFrom: new Date("2030-01-01"),
                changeReason: REASON,
                createdBy: "system",
              },
            });
          }
        }),
      );
      return {
        path: `${APPROVALS}/chains/${type}/publish`,
        body: { effectiveFrom: "2030-01-01", requesterEmployeeId: ctx.a.rows.employee.id, payload: {} },
        status: 200,
      };
    },
  },
  [`POST ${APPROVALS}/chains/:type/rollback`]: {
    kind: "tenant",
    permission: "approval:configure",
    own: async (ctx) => {
      const earlier = await publishChain(ctx.a.tenant, GENERIC_SOURCE, [{ kind: "reporting_manager", level: 1 }], { effectiveFrom: "2029-01-01" });
      return {
        path: `${APPROVALS}/chains/${GENERIC_SOURCE}/rollback`,
        body: { version: earlier.version, effectiveFrom: "2031-01-01", changeReason: REASON, requesterEmployeeId: ctx.a.rows.employee.id, payload: {} },
        status: 200,
      };
    },
  },
  [`POST ${APPROVALS}/:id/reassign`]: {
    kind: "tenant",
    permission: "approval:configure",
    foreign: (ctx) => ({ path: `${APPROVALS}/${ctx.b.rows.approvalRequest.id}/reassign`, body: { toUserId: ctx.a.rows.user.id, reason: REASON } }),
    foreignRefs: async (ctx) => [
      { path: `${APPROVALS}/${(await freshApproval(ctx)).id}/reassign`, body: { toUserId: ctx.b.rows.user.id, reason: REASON } },
    ],
    own: async (ctx) => ({
      path: `${APPROVALS}/${(await freshApproval(ctx)).id}/reassign`,
      body: { toUserId: (await ctx.fresh.user("hr")).id, reason: REASON },
      status: 200,
    }),
  },
  // Spec 38: delegations. Giving one needs `approval:act`; listing and revoking are the caller's own.
  [`GET ${APPROVALS}/delegations`]: { kind: "tenant-session", own: () => ({ path: `${APPROVALS}/delegations`, status: 200 }) },
  [`POST ${APPROVALS}/delegations`]: {
    kind: "tenant",
    permission: "approval:act",
    foreignRefs: (ctx) => [{ path: `${APPROVALS}/delegations`, body: delegationBody(ctx.b.rows.user.id) }],
    own: async (ctx) => ({ path: `${APPROVALS}/delegations`, body: delegationBody((await ctx.fresh.user("employee")).id), status: 201 }),
  },
  [`POST ${APPROVALS}/delegations/:id/revoke`]: {
    kind: "tenant-session",
    foreign: (ctx) => ({ path: `${APPROVALS}/delegations/${ctx.b.rows.delegation.id}/revoke`, body: { reason: REASON } }),
    own: async (ctx) => ({ path: `${APPROVALS}/delegations/${(await freshDelegation(ctx)).id}/revoke`, body: { reason: REASON }, status: 200 }),
  },
  [`GET ${SETTINGS}/audit/export`]: {
    kind: "tenant",
    permission: "audit:export",
    own: () => ({ path: `${SETTINGS}/audit/export`, status: 200 }),
  },
};

/**
 * One representative route per permission, for the permission-matrix test. `null` means no route
 * enforces that permission yet — the matrix cell is still pinned by rbac.test.ts, and the entry here
 * must be filled in by the spec that adds the first route (the Record type makes a new permission
 * a compile error until it appears here).
 */
export type PermissionRoute = {
  method: "GET" | "POST";
  path: string;
  /** What a `self`-scoped role gets from this particular route. */
  selfStatus: number;
};

export const PERMISSION_ROUTES: Record<Permission, PermissionRoute | null> = {
  "resignation:submit": null,
  "resignation:manage": { method: "GET", path: "/api/resignations/managed", selfStatus: 403 },
  "employee:read": { method: "GET", path: `${CORE_HR}/employees?pageSize=100&status=all`, selfStatus: 403 },
  // Spec 34: no route is guarded by it — it decides whether the personal sections are in a record's response.
  "employee:read-personal": null,
  "employee:write": { method: "GET", path: `${CORE_HR}/employees/managers`, selfStatus: 403 },
  // Spec 41: the import template download and the directory export are the GET routes guarded by these two.
  "employee:import": { method: "GET", path: `${CORE_HR}/imports/templates/employees`, selfStatus: 403 },
  "employee:export": { method: "GET", path: `${CORE_HR}/employees/export`, selfStatus: 403 },
  "org:manage": { method: "GET", path: `${CORE_HR}/departments`, selfStatus: 403 },
  "attendance:read": null,
  "attendance:correct": null,
  // Spec 54-56: the regularization inbox, HR review, lock checklist and locked-day reads, each a GET the permission guards.
  "attendance:approve": { method: "GET", path: `${ATTENDANCE}/review`, selfStatus: 403 },
  "attendance:regularize": { method: "GET", path: `${ATTENDANCE}/me/regularizations?from=2025-03-01&to=2025-03-31`, selfStatus: 200 },
  "attendance:lock": { method: "GET", path: `${ATTENDANCE}/lock/entities`, selfStatus: 403 },
  "attendance:read-locked": { method: "GET", path: `${ATTENDANCE}/locked/days?from=2025-01-01&to=2025-01-31`, selfStatus: 403 },
  // Coordinates are a field-level grant inside the review and register responses, not a route guard.
  "attendance:read-location": null,
  "attendance:check-in": null,
  "leave:apply": null,
  "leave:read": { method: "GET", path: `${LEAVE}/employees`, selfStatus: 200 },
  "leave:adjust": { method: "GET", path: `${LEAVE}/imports/template.csv`, selfStatus: 403 },
  "leave:approve": null,
  "leave:policy": null,
  "device:map-users": null,
  "report:view": null,
  "report:export": null,
  "settings:manage": { method: "GET", path: `${SETTINGS}/company`, selfStatus: 403 },
  "role:manage": { method: "GET", path: `${SETTINGS}/roles`, selfStatus: 403 },
  "role:assign": { method: "GET", path: `${SETTINGS}/roles/assignment-options`, selfStatus: 403 },
  // Spec 28: the Audit tab and its CSV export.
  "audit:read": { method: "GET", path: `${SETTINGS}/audit/options`, selfStatus: 403 },
  "audit:export": { method: "GET", path: `${SETTINGS}/audit/export`, selfStatus: 403 },
  // Spec 36: the document store. Uploading has only POST routes (they need a body); documents.int.test.ts covers its grants.
  "document:view": { method: "GET", path: `${DOCUMENTS}/expiring`, selfStatus: 403 },
  "document:upload": null,
  "document:manage": { method: "GET", path: `${DOCUMENTS}/quarantined`, selfStatus: 403 },
  // Spec 38: the inbox and decisions open to delegates who hold no permission, so only giving a delegation (a POST with
  // a body) is guarded by `approval:act`; approvals.int.test.ts covers its grants.
  "approval:act": null,
  // Spec 38: HR's view of every delegation of the company (a 403 without `approval:configure`). Spec 39 adds the chain routes.
  "approval:configure": { method: "GET", path: `${APPROVALS}/delegations?scope=all`, selfStatus: 403 },
  // Spec 33: the Policies tab.
  "policy:configure": { method: "GET", path: `${SETTINGS}/policies`, selfStatus: 403 },
  // Spec 48: the Holidays tab's options (branches, departments, designations).
  "holiday:manage": { method: "GET", path: "/api/holidays/options", selfStatus: 403 },
  // Spec 49: the Shifts tab's list, and the roster's bulk-assignment template.
  "shift:manage": { method: "GET", path: "/api/shifts", selfStatus: 403 },
  "roster:assign": { method: "GET", path: "/api/roster/bulk/template", selfStatus: 403 },
  // Spec 46: Settings → Onboarding (templates) and Core HR → Onboarding (joinings).
  "onboarding:configure": { method: "GET", path: "/api/onboarding/templates", selfStatus: 403 },
  "onboarding:manage": { method: "GET", path: "/api/onboarding/joiners", selfStatus: 403 },
  // Added by spec 27 for field-level protection: no route yet (spec 34 is the first entity to need one).
  "field:salary:read": null,
  "field:salary:write": null,
  "field:bank:read": null,
  "field:bank:write": null,
  "field:statutory_id:read": null,
  "field:statutory_id:write": null,
  "field:medical:read": null,
  "field:medical:write": null,
  "field:disciplinary:read": null,
  "field:disciplinary:write": null,
  // Reserved by spec 26 for the payroll and bank-detail features: no route yet.
  "payroll:prepare": null,
  "payroll:approve": null,
  "bank_change:create": null,
  "bank_change:approve": null,
};
