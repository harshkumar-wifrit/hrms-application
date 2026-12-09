// Tenant consistency (2026-12-09 audit): reconciliation of system-owned infrastructure, against real Postgres.
// Two independent companies, a newly provisioned company, a dry run that writes nothing, an apply that writes only what is
// missing, idempotency, preservation of customised grants and of an intentional removal, the owner, policy history,
// the timezone of inherited schedules, the missing-policy isolation in attendance processing, and module suspension.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ModuleCode, createTenantSchema } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { cleanupCreated, createEmployee, createPlatformAdmin, createTenant, deleteTenants, type TestTenant, type TestUser } from "../test-support/factories.js";
import { inTenant } from "../test-support/tenant-context.js";
import { reconcileTenant } from "../modules/tenants/system-reconcile.js";
import { createTenant as provisionTenant, getTenantDetail } from "../modules/tenants/service.js";
import { systemJobSchedules } from "../modules/tenants/system-defaults.js";
import { getCompany, updateCompany } from "../modules/settings/company-service.js";
import { processDays } from "../modules/attendance/process-days.js";
import { unusableModuleReason } from "../jobs/runner.js";
import { registerJobHandlers } from "../jobs/handlers.js";
import { ATTENDANCE_RULES, ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";

const snapshot = async (tenantId: string) => {
  const [schedules, documentTypes, roles, grants, policies, chains, reconcileAudits] = await Promise.all([
    ownerPrisma.jobSchedule.count({ where: { tenantId } }),
    ownerPrisma.documentType.count({ where: { tenantId } }),
    ownerPrisma.roleDefinition.count({ where: { tenantId } }),
    ownerPrisma.roleGrant.count({ where: { tenantId } }),
    ownerPrisma.policyVersion.count({ where: { tenantId } }),
    ownerPrisma.approvalChain.count({ where: { tenantId } }),
    ownerPrisma.auditLog.count({ where: { tenantId, action: "tenant.reconcile" } }),
  ]);
  return { schedules, documentTypes, roles, grants, policies, chains, reconcileAudits };
};

describe("tenant consistency: reconciliation of system infrastructure", () => {
  const provisionedIds: string[] = [];
  let a: TestTenant;
  let b: TestTenant;
  let operator: TestUser;

  beforeAll(async () => {
    // The catch-up job of an existing company is enqueued, so its handler type must be registered (as the API and worker do).
    registerJobHandlers();
    // Factory companies start with roles and document types only: the standard schedules, drafts and chain are missing.
    a = await createTenant({ name: "Reconcile A" });
    b = await createTenant({ name: "Reconcile B" });
    operator = await createPlatformAdmin();
  });

  afterAll(async () => {
    await deleteTenants(provisionedIds);
    await cleanupCreated();
  });

  it("dry run reports the missing standard infrastructure and writes nothing", async () => {
    const before = await snapshot(a.id);
    const report = await reconcileTenant(a.id, { apply: false });

    expect(report.mode).toBe("dry-run");
    expect(report.written).toEqual({});
    const keys = report.additions.map((addition) => addition.key);
    expect(keys).toEqual(expect.arrayContaining(["attendance.process", "attendance_rules", "attendance_period", "regularization", "resignation"]));
    expect(await snapshot(a.id)).toEqual(before);
  });

  it("apply writes exactly the missing items, audits them, and leaves the other company untouched", async () => {
    const bBefore = await snapshot(b.id);
    const report = await reconcileTenant(a.id, { apply: true, operatorEmail: operator.email });

    expect(report.mode).toBe("apply");
    expect(report.written.job_schedule).toBe(systemJobSchedules(a.id, "Asia/Kolkata").length);
    expect(report.written.policy_draft).toBe(3);
    expect(report.written.approval_chain).toBeUndefined();
    expect(report.written.resignation_chain).toBe(1);

    const drafts = await ownerPrisma.policyVersion.findMany({ where: { tenantId: a.id }, select: { status: true } });
    expect(drafts.every((draft) => draft.status === "draft")).toBe(true);
    const audit = await ownerPrisma.auditLog.findFirst({ where: { tenantId: a.id, action: "tenant.reconcile" } });
    expect(audit?.actorUserId).toBe(operator.id);

    expect(await snapshot(b.id)).toEqual(bBefore);
  });

  it("a second apply changes nothing and never duplicates a schedule", async () => {
    const before = await snapshot(a.id);
    const again = await reconcileTenant(a.id, { apply: true, operatorEmail: operator.email });

    expect(again.additions).toEqual([]);
    expect(again.written).toEqual({});
    expect(await snapshot(a.id)).toEqual(before);

    const schedules = await ownerPrisma.jobSchedule.findMany({ where: { tenantId: a.id }, select: { type: true } });
    expect(new Set(schedules.map((schedule) => schedule.type)).size).toBe(schedules.length);
  });

  it("apply refuses without a platform administrator as the recorded actor", async () => {
    await expect(reconcileTenant(b.id, { apply: true })).rejects.toThrow(/--operator/);
    await expect(reconcileTenant(b.id, { apply: true, operatorEmail: "nobody@platform.test.example" })).rejects.toThrow(/--operator/);
  });

  it("a newly provisioned company is already complete: nothing to add, nothing to review", async () => {
    const adminEmail = `admin-${Date.now()}@provision.test.example`;
    const input = createTenantSchema.parse({
      name: "Provisioned Co",
      slug: `prov-${Date.now()}`,
      timezone: "Asia/Kolkata",
      adminName: "Provisioned Admin",
      adminEmail,
      modules: [{ moduleCode: "core_hr", startsAt: "2026-01-01", endsAt: "2027-12-31", graceDays: 0 }],
    });
    const tenant = await provisionTenant(input, operator.id);
    provisionedIds.push(tenant.id);
    const report = await reconcileTenant(tenant.id, { apply: false });
    expect(report.additions).toEqual([]);
    expect(report.reviews).toEqual([]);
  });

  it("a removed grant is reported for review and never restored; custom grants are preserved", async () => {
    // An administrator removed Super Admin's resignation grant on purpose; HR Admin got a custom role-administration grant.
    await ownerPrisma.roleGrant.deleteMany({ where: { tenantId: a.id, roleId: a.roleIds.super_admin, permission: "resignation:manage" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: a.id, roleId: a.roleIds.hr_admin, permission: "role:manage", scope: "all" } });

    const report = await reconcileTenant(a.id, { apply: true, operatorEmail: operator.email });

    expect(report.reviews.some((item) => item.key === "super_admin:resignation:manage")).toBe(true);
    expect(report.preserved.some((item) => item.key === "hr_admin:role:manage")).toBe(true);
    expect(await ownerPrisma.roleGrant.count({ where: { tenantId: a.id, roleId: a.roleIds.super_admin, permission: "resignation:manage" } })).toBe(0);
    expect(await ownerPrisma.roleGrant.count({ where: { tenantId: a.id, roleId: a.roleIds.hr_admin, permission: "role:manage" } })).toBe(1);
  });

  it("a company's own policy history is never added to, and a missing type gets only a draft", async () => {
    await ownerPrisma.policyVersion.create({
      data: {
        tenantId: b.id, policyType: ATTENDANCE_RULES, scopeType: "none", scopeId: "", version: 1,
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), config: ATTENDANCE_RULES_DEFAULTS, status: "active",
        changeReason: "Published by the company", createdBy: operator.id,
      },
    });

    await reconcileTenant(b.id, { apply: true, operatorEmail: operator.email });

    const rules = await ownerPrisma.policyVersion.findMany({ where: { tenantId: b.id, policyType: ATTENDANCE_RULES }, select: { status: true, version: true } });
    expect(rules).toEqual([{ status: "active", version: 1 }]);
  });

  it("a customised schedule is reported and left as configured; a disabled one is not re-enabled", async () => {
    await ownerPrisma.jobSchedule.updateMany({ where: { tenantId: a.id, type: "attendance.process" }, data: { cron: "30 3 * * *" } });
    await ownerPrisma.jobSchedule.updateMany({ where: { tenantId: a.id, type: "documents.expiry-scan" }, data: { enabled: false } });

    const report = await reconcileTenant(a.id, { apply: true, operatorEmail: operator.email });

    expect(report.reviews.find((item) => item.key === "attendance.process")?.message).toMatch(/Left as configured/);
    expect(report.reviews.find((item) => item.key === "documents.expiry-scan")?.message).toMatch(/disabled/);
    expect((await ownerPrisma.jobSchedule.findFirst({ where: { tenantId: a.id, type: "attendance.process" } }))?.cron).toBe("30 3 * * *");
    expect((await ownerPrisma.jobSchedule.findFirst({ where: { tenantId: a.id, type: "documents.expiry-scan" } }))?.enabled).toBe(false);
  });

  it("never changes the Organization Owner: a company without one is reported, not given one", async () => {
    const report = await reconcileTenant(a.id, { apply: true, operatorEmail: operator.email });
    expect(report.reviews.some((item) => item.area === "owner")).toBe(true);
    expect((await ownerPrisma.tenant.findUniqueOrThrow({ where: { id: a.id }, select: { ownerUserId: true } })).ownerUserId).toBeNull();
  });

  it("a timezone change moves inherited schedules and keeps one configured on its own zone", async () => {
    const c = await createTenant({ name: "Timezone C", timezone: "Asia/Kolkata" });
    await reconcileTenant(c.id, { apply: true, operatorEmail: operator.email });
    await ownerPrisma.jobSchedule.updateMany({ where: { tenantId: c.id, type: "documents.expiry-scan" }, data: { timezone: "UTC" } });

    const current = await inTenant(c.id, () => getCompany(c.id));
    await inTenant(c.id, () => updateCompany({ name: current.name, timezone: "Asia/Dubai", address: current.address ?? null,
      contactEmail: current.contactEmail ?? null, contactPhone: current.contactPhone ?? null } as Parameters<typeof updateCompany>[0], { tenantId: c.id, actorUserId: operator.id }));

    expect((await ownerPrisma.jobSchedule.findFirst({ where: { tenantId: c.id, type: "attendance.process" } }))?.timezone).toBe("Asia/Dubai");
    expect((await ownerPrisma.jobSchedule.findFirst({ where: { tenantId: c.id, type: "documents.expiry-scan" } }))?.timezone).toBe("UTC");
  });

  it("missing attendance policy blocks the affected days, writes nothing for them, and is reported with its reason", async () => {
    // A company with no published attendance rules: every employee-day is blocked, and none is fabricated.
    const d = await createTenant({ name: "No policy D" });
    const first = await createEmployee(d, { name: "Blocked One" });
    const second = await createEmployee(d, { name: "Blocked Two" });
    const result = await inTenant(d.id, () => processDays("2026-11-02", "2026-11-02", [first.id, second.id], "reprocess"));

    expect(result.blocked).toBe(2);
    expect(result.processed).toBe(0);
    expect(result.blockedSample.map((item) => item.reason).join(" ")).toMatch(/No published/);
    expect(await ownerPrisma.attendanceDay.count({ where: { tenantId: d.id, employeeId: { in: [first.id, second.id] } } })).toBe(0);
  });

  it("module suspension: an inactive or unsubscribed module skips its company jobs; an active one runs them", async () => {
    expect(await unusableModuleReason(a.id, ModuleCode.CoreHr)).toBeNull();

    await ownerPrisma.tenantModule.updateMany({ where: { tenantId: a.id, moduleCode: ModuleCode.Attendance }, data: { status: "suspended" } });
    expect(await unusableModuleReason(a.id, ModuleCode.Attendance)).toMatch(/suspended/);
    await ownerPrisma.tenantModule.updateMany({ where: { tenantId: a.id, moduleCode: ModuleCode.Attendance }, data: { status: "active" } });
    expect(await unusableModuleReason(a.id, ModuleCode.Attendance)).toBeNull();

    const narrow = await createTenant({ name: "Core only", modules: [ModuleCode.CoreHr] });
    expect(await unusableModuleReason(narrow.id, ModuleCode.Attendance)).toMatch(/not subscribed/);
    expect((await getTenantDetail(narrow.id)).modules.map((module) => module.moduleCode)).toEqual([ModuleCode.CoreHr]);
  });
});
