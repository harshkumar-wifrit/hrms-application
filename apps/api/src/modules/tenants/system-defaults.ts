// The ONE list of system-owned infrastructure every tenant must have (tenant consistency, 2026-12-09 audit).
//
// Used by three callers, so no second list can drift from the first:
//   - `createTenant` (a new company: every item is missing, so the plan is the whole list),
//   - the demo seed (`prisma/seed.ts`),
//   - tenant reconciliation (`system-reconcile.ts`, an existing company; dry-run by default).
//
// The rule that makes this safe for existing companies: `planSystemDefaults` only ever ADDS what is missing (by code,
// by job type, by policy type). It never changes a row that exists, never restores a grant an administrator removed,
// and never publishes a policy. Anything that differs from the definition is reported for administrator review.
//
// Role templates and document types have their own shared definitions (`role-templates.ts`, `document-type-defaults.ts`);
// they are read here, not copied.
import type { Prisma } from "../../generated/prisma/client.js";
import { ROLE_TEMPLATES, getRoleTemplate, type RoleTemplateCode } from "../../lib/access/role-templates.js";
import { copyRoleTemplate } from "../../lib/access/role-seed.js";
import { ATTENDANCE_PERIOD, ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES, ATTENDANCE_RULES_DEFAULTS } from "../../lib/policy/types/attendance-rules.js";
import { REGULARIZATION_DEFAULTS, REGULARIZATION_POLICY } from "../../lib/policy/types/regularization.js";
import { writeAudit } from "../../lib/audit.js";
import { enqueue } from "../../jobs/enqueue.js";
import { dateOfIso, todayInTimeZone } from "../../lib/dates.js";
import { employmentEventsSchedule } from "../core-hr/employment-join.js";
import { approvalSlaSchedule, delegationEndSchedule } from "../approvals/approval-schedules.js";
import { importStagingPurgeSchedule } from "../core-hr/import-retention-defaults.js";
import { DEFAULT_DOCUMENT_TYPES, documentExpirySchedule } from "../documents/document-type-defaults.js";
import { digestSchedule } from "../notifications/digest-schedule.js";
import { onboardingTaskScanSchedule } from "../onboarding/onboarding-schedules.js";
import { locationRetentionSchedule } from "../attendance/location-retention.js";
import { ATTENDANCE_PROCESS_JOB, attendanceProcessSchedule } from "../attendance/processing-job.js";
import { missingPunchNoticeSchedule } from "../attendance/missing-punch-notice.js";
import { autoClockOutSchedule } from "../attendance/auto-clock-out.js";
import { attendanceLockReminderSchedule } from "../attendance/lock-reminders.js";

type ScheduleRow = { type: string; cron: string; timezone: string; enabled: boolean };
export type SystemJobSchedule = { tenantId: string; type: string; cron: string; timezone: string };

/** Every job schedule a tenant gets, in the tenant's own zone. Adding a scheduled job means adding it here. */
export const systemJobSchedules = (tenantId: string, timezone: string): SystemJobSchedule[] => [
  employmentEventsSchedule(tenantId, timezone), // spec 35: apply future-dated employment events
  documentExpirySchedule(tenantId, timezone), // spec 36: expiry reminders
  approvalSlaSchedule(tenantId, timezone), // spec 38: approval time limits
  delegationEndSchedule(tenantId, timezone), // spec 38: lapsed delegations end
  importStagingPurgeSchedule(tenantId, timezone), // spec 42: encrypted import staging retention
  digestSchedule(tenantId, timezone), // spec 45: notification digest tick
  onboardingTaskScanSchedule(tenantId, timezone), // spec 46: onboarding scan
  locationRetentionSchedule(tenantId, timezone), // attendance: punch location retention
  attendanceProcessSchedule(tenantId, timezone), // attendance: nightly processing
  missingPunchNoticeSchedule(tenantId, timezone), // attendance: missing-punch notices
  attendanceLockReminderSchedule(tenantId, timezone), // attendance: pre-lock reminders
  autoClockOutSchedule(tenantId, timezone), // attendance: automatic clock-out of sessions past their deadline
];

/**
 * Starter policy drafts. Drafts are inert until an administrator publishes them: no effective date is invented for a
 * published version, and a tenant that already has any version of a type keeps its own history untouched.
 */
export const STARTER_POLICY_DRAFTS = [
  { policyType: ATTENDANCE_RULES, config: ATTENDANCE_RULES_DEFAULTS },
  { policyType: ATTENDANCE_PERIOD, config: ATTENDANCE_PERIOD_DEFAULTS },
  { policyType: REGULARIZATION_POLICY, config: REGULARIZATION_DEFAULTS },
] as const;

/** Spec 47 (decision 47-3): the company default resignation chain — manager, then HR acceptance. */
export const DEFAULT_RESIGNATION_CHAIN = {
  requestType: "resignation",
  effectiveFrom: new Date("2000-01-01T00:00:00.000Z"),
  steps: [{ kind: "reporting_manager", level: 1 }, { kind: "role", roleCode: "hr_admin" }],
  changeReason: "Spec 47 default manager then HR acceptance",
} as const;

/**
 * Spec 54: the company default regularization chain — the reporting manager (who must also hold `attendance:approve`; the
 * engine checks it). Every company gets it here, at creation or through reconciliation, never inline when an employee
 * first submits a request (that made the employee the author of a company-wide configuration change).
 */
export const DEFAULT_REGULARIZATION_CHAIN = {
  requestType: "regularization",
  effectiveFrom: new Date("2000-01-01T00:00:00.000Z"),
  steps: [{ kind: "reporting_manager", level: 1 }],
  changeReason: "Spec 54 default reporting manager approval",
} as const;

/** The job type of the catch-up run queued when reconciliation adds the attendance schedule (section 16). */
export const ATTENDANCE_CATCHUP_KEY_PREFIX = "tenant-reconcile:attendance-catchup";

export type SystemAddition =
  | { kind: "job_schedule"; key: string; schedule: SystemJobSchedule }
  | { kind: "document_type"; key: string; code: string }
  | { kind: "role_template"; key: string; code: RoleTemplateCode }
  | { kind: "policy_draft"; key: string; policyType: string; config: Record<string, unknown> }
  | { kind: "resignation_chain"; key: string }
  | { kind: "regularization_chain"; key: string };

/** Something that differs from the definition or needs a decision. Reported, never changed by reconciliation. */
export type SystemReview = { area: string; key: string; message: string };

export type SystemPlan = {
  additions: SystemAddition[];
  /** Existing rows that match the definition (or were deliberately customised), listed so the report is complete. */
  preserved: { area: string; key: string; message: string }[];
  reviews: SystemReview[];
};

type PlanDb = Pick<Prisma.TransactionClient, "jobSchedule" | "documentType" | "roleDefinition" | "policyVersion" | "approvalChain" | "tenant">;

/**
 * Reads a tenant and returns what would be added, without writing anything. Safe in dry-run and inside a transaction.
 * Role grants are compared to their template only to REPORT: a missing grant is never restored automatically (it may be
 * an intended removal), and an extra grant is a customisation.
 */
export const planSystemDefaults = async (db: PlanDb, tenantId: string): Promise<SystemPlan> => {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, timezone: true, ownerUserId: true } });
  const plan: SystemPlan = { additions: [], preserved: [], reviews: [] };

  // Job schedules: one per type. A missing one is added; an existing one is never edited.
  const schedules = (await db.jobSchedule.findMany({ where: { tenantId }, select: { type: true, cron: true, timezone: true, enabled: true } })) as ScheduleRow[];
  for (const schedule of systemJobSchedules(tenantId, tenant.timezone)) {
    const existing = schedules.filter((row) => row.type === schedule.type);
    const key = schedule.type;
    if (existing.length === 0) {
      plan.additions.push({ kind: "job_schedule", key, schedule });
      continue;
    }
    if (existing.length > 1) plan.reviews.push({ area: "job_schedule", key, message: `${existing.length} schedules share this job type; none was removed.` });
    const active = existing.find((row) => row.enabled);
    if (!active) {
      plan.reviews.push({ area: "job_schedule", key, message: "The schedule exists but is disabled; reconciliation does not re-enable it." });
    } else if (active.cron !== schedule.cron || active.timezone !== schedule.timezone) {
      plan.reviews.push({ area: "job_schedule", key, message: `Schedule differs from the standard (${active.cron} ${active.timezone}; standard ${schedule.cron} ${schedule.timezone}). Left as configured.` });
    } else {
      plan.preserved.push({ area: "job_schedule", key, message: "Present and matching the standard." });
    }
  }

  // Document types: by code. A missing system type is added; an existing type is kept as it is.
  const docTypes = await db.documentType.findMany({ where: { tenantId }, select: { code: true } });
  const haveDocTypes = new Set(docTypes.map((row) => row.code));
  for (const type of DEFAULT_DOCUMENT_TYPES) {
    if (haveDocTypes.has(type.code)) plan.preserved.push({ area: "document_type", key: type.code, message: "Present." });
    else plan.additions.push({ kind: "document_type", key: type.code, code: type.code });
  }

  // Roles: a template the tenant lacks entirely is copied. A present role is compared to its template for the report only.
  const roles = await db.roleDefinition.findMany({ where: { tenantId }, select: { id: true, code: true, isSystem: true, grants: { select: { permission: true, scope: true } } } });
  const roleByCode = new Map(roles.filter((role) => role.isSystem).map((role) => [role.code, role]));
  for (const template of ROLE_TEMPLATES) {
    const role = roleByCode.get(template.code);
    if (!role) {
      plan.additions.push({ kind: "role_template", key: template.code, code: template.code });
      continue;
    }
    const have = new Map<string, string>(role.grants.map((grant) => [grant.permission, grant.scope]));
    const want = new Map<string, string>(template.grants.map((grant) => [grant.permission, grant.scope]));
    for (const [permission, scope] of want) {
      if (!have.has(permission)) {
        plan.reviews.push({ area: "role_grant", key: `${template.code}:${permission}`, message: `Standard grant ${permission} at ${scope} is not held by the tenant's ${template.code} role. Not restored: it may be an intended removal. Administrator decision.` });
      } else if (have.get(permission) !== scope) {
        plan.reviews.push({ area: "role_grant", key: `${template.code}:${permission}`, message: `Scope is ${have.get(permission)}; the standard is ${scope}. Left as configured.` });
      }
    }
    for (const [permission, scope] of have) {
      if (!want.has(permission)) plan.preserved.push({ area: "role_grant", key: `${template.code}:${permission}`, message: `Customised grant ${permission} at ${scope}; preserved.` });
    }
  }
  for (const role of roles) {
    if (!role.isSystem) plan.preserved.push({ area: "role", key: role.code, message: "Custom role; not touched." });
  }

  // Starter policy drafts: only for a type with no version at all. Any existing history is preserved as it is.
  for (const starter of STARTER_POLICY_DRAFTS) {
    const versions = await db.policyVersion.count({ where: { tenantId, policyType: starter.policyType } });
    if (versions === 0) plan.additions.push({ kind: "policy_draft", key: starter.policyType, policyType: starter.policyType, config: starter.config as Record<string, unknown> });
    else plan.preserved.push({ area: "policy", key: starter.policyType, message: `${versions} version(s) exist; no draft added. Historical versions are never changed.` });
  }

  // Resignation: the company default chain exists or is added. A department override is its own scope and is preserved.
  const defaultChains = await db.approvalChain.count({ where: { tenantId, requestType: DEFAULT_RESIGNATION_CHAIN.requestType, departmentId: null } });
  if (defaultChains === 0) plan.additions.push({ kind: "resignation_chain", key: DEFAULT_RESIGNATION_CHAIN.requestType });
  else plan.preserved.push({ area: "approval_chain", key: "resignation", message: "Company default chain present; versions preserved." });

  // Regularization: same rule as resignation (spec 54). Any existing version, active or not, is the company's own history.
  const regularizationChains = await db.approvalChain.count({ where: { tenantId, requestType: DEFAULT_REGULARIZATION_CHAIN.requestType, departmentId: null } });
  if (regularizationChains === 0) plan.additions.push({ kind: "regularization_chain", key: DEFAULT_REGULARIZATION_CHAIN.requestType });
  else plan.preserved.push({ area: "approval_chain", key: "regularization", message: "Company default chain present; versions preserved." });

  if (!tenant.ownerUserId) plan.reviews.push({ area: "owner", key: "ownerUserId", message: "No Organization Owner is recorded. Ownership is an administrator decision and is not changed here." });

  return plan;
};

/**
 * Everything a brand-new tenant receives EXCEPT its role templates, which `createTenant` copies itself so it can hand the
 * first admin the Super Admin role. Same definitions as the planner, so a new company and a reconciled one match.
 */
export const freshSystemAdditions = (tenantId: string, timezone: string): SystemAddition[] => [
  ...systemJobSchedules(tenantId, timezone).map((schedule): SystemAddition => ({ kind: "job_schedule", key: schedule.type, schedule })),
  ...DEFAULT_DOCUMENT_TYPES.map((type): SystemAddition => ({ kind: "document_type", key: type.code, code: type.code })),
  ...STARTER_POLICY_DRAFTS.map((starter): SystemAddition => ({ kind: "policy_draft", key: starter.policyType, policyType: starter.policyType, config: starter.config as Record<string, unknown> })),
  { kind: "resignation_chain", key: DEFAULT_RESIGNATION_CHAIN.requestType },
  { kind: "regularization_chain", key: DEFAULT_REGULARIZATION_CHAIN.requestType },
];

/**
 * Writes additions in the caller's transaction. Idempotent by construction: the planner only emits what is missing, so a
 * second run writes nothing. `draftAuthorUserId` is the `createdBy` of new drafts and the resignation chain. `catchUp` is
 * set only by reconciliation of an existing company (section 16); a new company has no attendance to catch up.
 */
export const applySystemAdditions = async (
  tx: Prisma.TransactionClient,
  tenantId: string,
  additions: SystemAddition[],
  options: { draftAuthorUserId: string; actorUserId: string; catchUp: boolean },
): Promise<Record<string, number>> => {
  const written: Record<string, number> = {};
  const count = (area: string) => {
    written[area] = (written[area] ?? 0) + 1;
  };

  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant.timezone);

  for (const addition of additions) {
    switch (addition.kind) {
      case "job_schedule":
        await tx.jobSchedule.create({ data: addition.schedule });
        count("job_schedule");
        break;
      case "document_type": {
        const definition = DEFAULT_DOCUMENT_TYPES.find((type) => type.code === addition.code);
        if (!definition) throw new Error(`Unknown standard document type: ${addition.code}`);
        await tx.documentType.create({ data: { ...definition, tenantId } });
        count("document_type");
        break;
      }
      case "role_template":
        await copyRoleTemplate(tx, tenantId, getRoleTemplate(addition.code));
        count("role_template");
        break;
      case "policy_draft": {
        const version = await tx.policyVersion.create({
          data: {
            tenantId,
            policyType: addition.policyType,
            scopeType: "none",
            scopeId: "",
            version: 1,
            effectiveFrom: dateOfIso(today),
            config: addition.config as Prisma.InputJsonObject,
            status: "draft",
            changeReason: "Editable starter draft for review; not active until published.",
            createdBy: options.draftAuthorUserId,
          },
        });
        await writeAudit(tx, {
          tenantId,
          actorUserId: options.actorUserId,
          action: "policy.draft_create",
          recordType: "PolicyVersion",
          recordId: version.id,
          diff: {
            version: { from: null, to: 1 },
            scope: { from: null, to: "none:" },
            effectiveFrom: { from: null, to: today },
            config: { from: null, to: addition.config },
          },
          reason: "Editable starter draft for review; not active until published.",
        });
        count("policy_draft");
        break;
      }
      case "resignation_chain":
      case "regularization_chain": {
        const chain = addition.kind === "resignation_chain" ? DEFAULT_RESIGNATION_CHAIN : DEFAULT_REGULARIZATION_CHAIN;
        await tx.approvalChain.create({
          data: {
            tenantId,
            requestType: chain.requestType,
            version: 1,
            status: "active",
            effectiveFrom: chain.effectiveFrom,
            steps: chain.steps as unknown as Prisma.InputJsonValue,
            changeReason: chain.changeReason,
            createdBy: options.draftAuthorUserId,
          },
        });
        count(addition.kind);
        break;
      }
    }
  }

  // Section 16: a schedule added to an existing company runs once now (bounded: the processor's default window is two
  // days), so attendance that was due before the schedule existed is processed without waiting for the next night.
  // Idempotent: the key is per tenant and reused.
  if (options.catchUp && additions.some((addition) => addition.kind === "job_schedule" && addition.schedule.type === ATTENDANCE_PROCESS_JOB)) {
    await enqueue(tx, { type: ATTENDANCE_PROCESS_JOB, payload: {}, tenantId, idempotencyKey: `${ATTENDANCE_CATCHUP_KEY_PREFIX}:${tenantId}` });
    count("attendance_catchup_job");
  }

  return written;
};
