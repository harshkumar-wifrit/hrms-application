import { onboardingTaskScanSchedule } from "../onboarding/onboarding-schedules.js";
import crypto from "node:crypto";
import bcrypt from "bcrypt";
import {
  deriveModuleStatus,
  graceDaysLeft,
  ModuleCode,
  Role,
  UserStatus,
  type BillingBasis,
  type CreateTenantInput,
  type EffectiveModuleStatus,
  type SubStatus,
  type TenantDetail,
  type TenantListItem,
  type TenantModuleDetail,
  type TenantStatus,
  type ToggleTenantModuleInput,
  type UpdateTenantModuleInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { platformPrisma } from "../../lib/prisma.js";
import { AppError } from "../../lib/errors.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { sendAuthLink } from "../../lib/auth/auth-notices.js";
import { inAuthTransaction } from "../../lib/auth/auth-transaction.js";
import { seedRoleTemplates } from "../../lib/access/role-seed.js";
import { PRIMARY_ROLE_TEMPLATE } from "../../lib/access/role-templates.js";
import { employmentEventsSchedule } from "../core-hr/employment-join.js";
import { approvalSlaSchedule, delegationEndSchedule } from "../approvals/approval-schedules.js";
import { importStagingPurgeSchedule } from "../core-hr/import-retention-defaults.js";
import { documentExpirySchedule, seedDocumentTypes } from "../documents/document-type-defaults.js";
import { digestSchedule } from "../notifications/digest-schedule.js";
import { dateOfIso, todayInTimeZone } from "../../lib/dates.js";
import { ATTENDANCE_PERIOD, ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES, ATTENDANCE_RULES_DEFAULTS } from "../../lib/policy/types/attendance-rules.js";
import type { ListTenantsQuery } from "./schema.js";

const PASSWORD_SALT_ROUNDS = 12;
const DEFAULT_TENANT_STATUS: TenantStatus = "active";

// Worst-first: a tenant with even one suspended module needs attention before one that's merely expiring.
const SUBSCRIPTION_SEVERITY: EffectiveModuleStatus[] = ["suspended", "expired", "grace", "expiring", "active"];

export const buildTenantListWhere = (query: ListTenantsQuery): Prisma.TenantWhereInput => ({
  ...(query.search ? { name: { contains: query.search, mode: "insensitive" } } : {}),
  ...(query.status ? { status: query.status } : {}),
});

export const computeSubscriptionStatus = (moduleStatuses: string[]): EffectiveModuleStatus | null => {
  if (moduleStatuses.length === 0) return null;
  return SUBSCRIPTION_SEVERITY.find((status) => moduleStatuses.includes(status)) ?? "active";
};

export const countActiveModules = (moduleStatuses: string[]): number =>
  moduleStatuses.filter((status) => status === "active").length;

type ModuleStatusRow = { status: string; endsAt: Date; graceDays: number };

// The one bridge from a stored TenantModule row to its effective status — everything below that
// shows or counts module status goes through here, which goes through deriveModuleStatus.
const effectiveStatusOf = (row: ModuleStatusRow, now: Date): EffectiveModuleStatus =>
  deriveModuleStatus({ status: row.status as SubStatus, endsAt: row.endsAt, graceDays: row.graceDays }, now);

/** Platform-scope read — counts and subscription status only, never employee names (guardrail). */
export const listTenants = async (query: ListTenantsQuery): Promise<TenantListItem[]> => {
  const tenants = await platformPrisma.tenant.findMany({
    where: buildTenantListWhere(query),
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { employees: true } },
      modules: { select: { status: true, endsAt: true, graceDays: true } },
    },
  });

  const now = new Date();
  return tenants.map((tenant) => {
    const moduleStatuses = tenant.modules.map((tenantModule) => effectiveStatusOf(tenantModule, now) as string);
    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status as TenantStatus,
      // Decision OWN-1: the owner's legacy employee record (older tenants) is not part of the workforce.
      employeeCount: tenant._count.employees - (tenant.legacyOwnerEmployeeId ? 1 : 0),
      activeModuleCount: countActiveModules(moduleStatuses),
      subscriptionStatus: computeSubscriptionStatus(moduleStatuses),
      createdAt: tenant.createdAt.toISOString(),
    };
  });
};

/**
 * Onboards a new tenant: the tenant row, its module subscriptions, and its first Tenant Admin — as
 * a User backed by an Employee (every non-platform_admin User is, per schema.prisma User.employeeId;
 * without one the admin's name has nowhere to live). One transaction, one AuditLog row — all or
 * nothing. The admin's password is an unusable placeholder until they open the invite link emailed
 * to them (spec 31) — sent right after the tenant commits, so a mail problem never undoes onboarding;
 * "Forgot password" on the sign-in page sends a fresh invite to an account still waiting for one.
 */
export const createTenant = async (input: CreateTenantInput, actorUserId: string) => {
  const existingSlug = await platformPrisma.tenant.findUnique({ where: { slug: input.slug } });
  if (existingSlug) {
    throw new AppError(400, "VALIDATION_ERROR", "This slug is already in use");
  }

  // The admin's email must be new across every company (spec 31): sign-in finds the company from the email alone.
  const existingEmail = await platformPrisma.user.findFirst({
    where: { email: { equals: input.adminEmail, mode: "insensitive" } },
    select: { id: true },
  });
  if (existingEmail) throw new AppError(400, "VALIDATION_ERROR", ADMIN_EMAIL_TAKEN, "adminEmail");

  const placeholderPassword = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), PASSWORD_SALT_ROUNDS);

  let created: { tenant: Prisma.TenantModel; adminId: string };
  try {
    created = await platformPrisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: { name: input.name, slug: input.slug, timezone: input.timezone, status: DEFAULT_TENANT_STATUS },
      });

      await tx.tenantModule.createMany({
        data: input.modules.map((module) => ({
          tenantId: tenant.id,
          moduleCode: module.moduleCode,
          seatLimit: module.seatLimit ?? null,
          startsAt: module.startsAt,
          endsAt: module.endsAt,
          graceDays: module.graceDays,
        })),
      });

      // Every employee needs a legal entity, so a tenant starts with one named after the company; the
      // tenant admin renames it or adds more under Core HR → Organization.
      await tx.legalEntity.create({ data: { tenantId: tenant.id, name: tenant.name } });

      // Decision OWN-1: the first admin is the organization OWNER, not an employee — no employee record, no employee code,
      // no join event, no department, manager or policy. Spec 35: the tenant gets its daily schedule for applying
      // future-dated employment events (of the employees it will add).
      await tx.jobSchedule.create({ data: employmentEventsSchedule(tenant.id, tenant.timezone) });

      // Spec 36: the default document types, and the daily scan that sends expiry reminders.
      await seedDocumentTypes(tx, tenant.id);
      await tx.jobSchedule.create({ data: documentExpirySchedule(tenant.id, tenant.timezone) });

      // Spec 38: the approval time limits (every five minutes) and the end of lapsed delegations (daily).
      await tx.jobSchedule.create({ data: approvalSlaSchedule(tenant.id, tenant.timezone) });
      await tx.jobSchedule.create({ data: delegationEndSchedule(tenant.id, tenant.timezone) });

      // Spec 42 (Phase 1 retention): the daily purge of encrypted import staging.
      await tx.jobSchedule.create({ data: importStagingPurgeSchedule(tenant.id, tenant.timezone) });

      // Spec 45 (NTF-003): the 15-minute digest tick. Nothing is sent until a user has the digest on.
      await tx.jobSchedule.create({ data: digestSchedule(tenant.id, tenant.timezone) });

      // Spec 46: the daily onboarding scan (day one, task reminders, overdue notices).
      await tx.jobSchedule.create({ data: onboardingTaskScanSchedule(tenant.id, tenant.timezone) });

      // The 13 role templates are copied into the tenant, and its first admin holds the Super Admin one.
      // `User.role` below is only the primary role label; the UserRole is what grants access.
      const roleIds = await seedRoleTemplates(tx, tenant.id);
      // The owner's name is the login's own (`User.name`): there is no employee record to take it from.
      const admin = await tx.user.create({
        data: {
          tenantId: tenant.id,
          name: input.adminName,
          email: input.adminEmail,
          password: placeholderPassword,
          role: Role.TenantAdmin,
          status: UserStatus.Invited,
          employeeId: null,
        },
      });
      // Decision OWN-1: ownership is recorded on the tenant, apart from roles. The Super Admin role below can later be
      // given to others without making them the owner, and taking it away never removes ownership.
      await tx.tenant.update({ where: { id: tenant.id }, data: { ownerUserId: admin.id } });
      await tx.userRole.create({
        data: {
          tenantId: tenant.id,
          userId: admin.id,
          roleId: roleIds.get(PRIMARY_ROLE_TEMPLATE[Role.TenantAdmin])!,
          grantedBy: actorUserId,
        },
      });

      // New tenants start with the mandatory manager → HR resignation chain. Existing tenants are
      // handled by the additive migration only when they have no resignation chain of their own.
      // Spec 50: starter policies are drafts. A company administrator must review and publish them.
      const starterPolicyDrafts = [
        { policyType: ATTENDANCE_RULES, config: ATTENDANCE_RULES_DEFAULTS },
        { policyType: ATTENDANCE_PERIOD, config: ATTENDANCE_PERIOD_DEFAULTS },
      ] as const;
      const starterEffectiveFrom = todayInTimeZone(tenant.timezone);
      for (const starter of starterPolicyDrafts) {
        const policy = await tx.policyVersion.create({
          data: {
            tenantId: tenant.id,
            policyType: starter.policyType,
            scopeType: "none",
            scopeId: "",
            version: 1,
            effectiveFrom: dateOfIso(starterEffectiveFrom),
            config: starter.config as Prisma.InputJsonValue,
            status: "draft",
            changeReason: "Editable starter draft for review; not active until published.",
            createdBy: admin.id,
          },
        });
        await writeAudit(tx, {
          tenantId: tenant.id,
          actorUserId: admin.id,
          action: "policy.draft_create",
          recordType: "PolicyVersion",
          recordId: policy.id,
          diff: {
            version: { from: null, to: policy.version },
            scope: { from: null, to: "none:" },
            effectiveFrom: { from: null, to: starterEffectiveFrom },
            config: { from: null, to: starter.config },
          },
          reason: "Editable starter draft for review; not active until published.",
        });
      }

      await tx.approvalChain.create({ data: {
        tenantId: tenant.id, requestType: "resignation", version: 1, status: "active",
        effectiveFrom: new Date("2000-01-01T00:00:00.000Z"),
        steps: [{ kind: "reporting_manager", level: 1 }, { kind: "role", roleCode: "hr_admin" }],
        changeReason: "Spec 47 default manager then HR acceptance", createdBy: actorUserId,
      } });

      await writeAudit(tx, {
        tenantId: null,
        actorUserId,
        action: "tenant.create",
        recordType: "Tenant",
        recordId: tenant.id,
        diff: {
          name: { from: null, to: tenant.name },
          slug: { from: null, to: tenant.slug },
          modules: { from: null, to: input.modules.map((module) => module.moduleCode) },
          ownerUserId: { from: null, to: admin.id },
        },
      });

      return { tenant, adminId: admin.id };
    });
  } catch (err) {
    // Closes the race between the pre-checks above and this transaction's inserts: two concurrent
    // requests for the same slug (or admin email) both pass the pre-check, then the DB's unique
    // constraint rejects the loser here instead of letting a raw Prisma error surface as a generic 500.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const slugTaken = await platformPrisma.tenant.findUnique({ where: { slug: input.slug }, select: { id: true } });
      throw slugTaken
        ? new AppError(400, "VALIDATION_ERROR", "This slug is already in use")
        : new AppError(400, "VALIDATION_ERROR", ADMIN_EMAIL_TAKEN, "adminEmail");
    }
    throw err;
  }

  await sendFirstAdminInvite(created.tenant.id, created.adminId);
  return created.tenant;
};

const ADMIN_EMAIL_TAKEN = "A login with this email already exists";

/** Emails the first Tenant Admin their invite link. A failure is logged, not thrown: the tenant is already created. */
const sendFirstAdminInvite = async (tenantId: string, adminId: string): Promise<void> => {
  try {
    await inAuthTransaction(tenantId, async (scope) => {
      const admin = await scope.db.user.findUnique({
        where: { id: adminId },
        select: { id: true, name: true, email: true, employee: { select: { name: true } } },
      });
      if (admin) await sendAuthLink(scope, admin, "invite");
    });
  } catch (err) {
    console.error(`[tenants] could not send the first admin's invite for tenant ${tenantId}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

const MODULE_ORDER: ModuleCode[] = [ModuleCode.CoreHr, ModuleCode.Attendance, ModuleCode.Ess, ModuleCode.Reports];

type ModuleRow = {
  moduleCode: ModuleCode;
  module: { name: string };
  plan: string | null;
  price: { toNumber: () => number } | null;
  billingBasis: string;
  seatLimit: number | null;
  startsAt: Date;
  endsAt: Date;
  graceDays: number;
  status: string;
};

export const toModuleDetail = (row: ModuleRow, seatsUsed: number, now: Date): TenantModuleDetail => {
  const input = { status: row.status as SubStatus, endsAt: row.endsAt, graceDays: row.graceDays };
  return {
    moduleCode: row.moduleCode,
    moduleName: row.module.name,
    plan: row.plan,
    price: row.price ? row.price.toNumber() : null,
    billingBasis: row.billingBasis as BillingBasis,
    seatLimit: row.seatLimit,
    seatsUsed,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    graceDays: row.graceDays,
    storedStatus: row.status as SubStatus,
    effectiveStatus: deriveModuleStatus(input, now),
    graceDaysLeft: graceDaysLeft(input, now),
  };
};

/**
 * Platform-scope read for /admin/tenants/[id] — counts and subscription fields only, never employee
 * names (guardrail). Seats used: Employee Self-Service is licensed per login, so it counts active
 * users; every other module counts active employees.
 */
export const getTenantDetail = async (tenantId: string): Promise<TenantDetail> => {
  const tenant = await platformPrisma.tenant.findUnique({
    where: { id: tenantId },
    include: { modules: { include: { module: true } } },
  });
  if (!tenant) throw new AppError(404, "NOT_FOUND", "Tenant not found");

  const [employees, users, activeUsers, devices] = await Promise.all([
    // Decision OWN-1: the owner's legacy employee record (older tenants) takes no seat.
    platformPrisma.employee.count({ where: { tenantId, status: "active", ...(tenant.legacyOwnerEmployeeId ? { id: { not: tenant.legacyOwnerEmployeeId } } : {}) } }),
    platformPrisma.user.count({ where: { tenantId } }),
    platformPrisma.user.count({ where: { tenantId, status: "active" } }),
    platformPrisma.device.count({ where: { tenantId } }),
  ]);

  const now = new Date();
  const modules = tenant.modules
    .map((row) =>
      toModuleDetail(
        { ...row, moduleCode: row.moduleCode as ModuleCode },
        row.moduleCode === ModuleCode.Ess ? activeUsers : employees,
        now,
      ),
    )
    .sort((a, b) => MODULE_ORDER.indexOf(a.moduleCode) - MODULE_ORDER.indexOf(b.moduleCode));

  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    status: tenant.status as TenantStatus,
    timezone: tenant.timezone,
    createdAt: tenant.createdAt.toISOString(),
    counts: {
      employees,
      users,
      devices,
      activeModules: modules.filter((module) => module.effectiveStatus === "active").length,
    },
    modules,
  };
};

/** Turns a module on or off. Off = stored status `suspended`; its data is untouched (resubscribing restores it). */
export const toggleTenantModule = async (
  tenantId: string,
  moduleCode: ModuleCode,
  input: ToggleTenantModuleInput,
  actorUserId: string,
): Promise<void> => {
  await platformPrisma.$transaction(async (tx) => {
    const current = await tx.tenantModule.findUnique({ where: { tenantId_moduleCode: { tenantId, moduleCode } } });
    if (!current) throw new AppError(404, "NOT_FOUND", "Module subscription not found");

    const nextStatus: SubStatus = input.enabled ? "active" : "suspended";
    if (current.status === nextStatus) return;

    await tx.tenantModule.update({ where: { id: current.id }, data: { status: nextStatus } });
    await writeAudit(tx, {
      tenantId: null,
      actorUserId,
      action: "tenant_module.toggle",
      recordType: "TenantModule",
      recordId: current.id,
      diff: { status: { from: current.status, to: nextStatus } },
    });
  });
};

/** Edits a module's subscription fields. Writes one audit row with only the fields that changed; a no-op writes nothing. */
export const updateTenantModule = async (
  tenantId: string,
  moduleCode: ModuleCode,
  input: UpdateTenantModuleInput,
  actorUserId: string,
): Promise<void> => {
  await platformPrisma.$transaction(async (tx) => {
    const current = await tx.tenantModule.findUnique({ where: { tenantId_moduleCode: { tenantId, moduleCode } } });
    if (!current) throw new AppError(404, "NOT_FOUND", "Module subscription not found");

    // The edit form is date-only, so a date on the same UTC day counts as unchanged — otherwise
    // saving an unrelated field would silently truncate a stored time-of-day and log it as a change.
    const keepIfSameDay = (submitted: Date, stored: Date): Date =>
      submitted.toISOString().slice(0, 10) === stored.toISOString().slice(0, 10) ? stored : submitted;

    const next = {
      plan: input.plan?.length ? input.plan : null,
      price: input.price ?? null,
      billingBasis: input.billingBasis,
      seatLimit: input.seatLimit ?? null,
      startsAt: keepIfSameDay(input.startsAt, current.startsAt),
      endsAt: keepIfSameDay(input.endsAt, current.endsAt),
      graceDays: input.graceDays,
    };
    const before = {
      plan: current.plan,
      price: current.price ? current.price.toNumber() : null,
      billingBasis: current.billingBasis as string,
      seatLimit: current.seatLimit,
      startsAt: current.startsAt.toISOString(),
      endsAt: current.endsAt.toISOString(),
      graceDays: current.graceDays,
    };
    const after = { ...next, startsAt: next.startsAt.toISOString(), endsAt: next.endsAt.toISOString() };

    const diff: AuditDiff = {};
    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      if (before[key] !== after[key]) diff[key] = { from: before[key], to: after[key] };
    }
    if (Object.keys(diff).length === 0) return;

    await tx.tenantModule.update({ where: { id: current.id }, data: next });
    await writeAudit(tx, {
      tenantId: null,
      actorUserId,
      action: "tenant_module.update",
      recordType: "TenantModule",
      recordId: current.id,
      diff,
    });
  });
};
