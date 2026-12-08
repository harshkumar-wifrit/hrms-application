import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";
import { attendanceRulesFor } from "../modules/attendance/attendance-policy.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const POLICIES = "/api/settings/policies";
const SHIFTS = "/api/shifts";

describe("Spec 50 attendance policy configuration", { timeout: 300_000 }, () => {
  let server: TestServer;

  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("requires a published policy and blocks full-day thresholds that exceed scheduled time after unpaid breaks", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client: ApiClient = createClient(server.baseUrl, tokenFor(hr));
    const employee = await createEmployee(tenant);
    await expect(inTenant(tenant.id, () => attendanceRulesFor(employee.id, "2026-12-08"))).rejects.toMatchObject({
      code: "POLICY_NOT_CONFIGURED",
    });

    const shift = await client.post<{ id: string } & ErrorBody>(SHIFTS, {
      code: "SPEC50",
      name: "Spec 50 validation shift",
      kind: "fixed",
      effectiveFrom: "2024-01-01",
      startTime: "09:30",
      endTime: "17:30",
      scheduledBreakMinutes: 30,
      breakPaid: false,
    });
    expect(shift.status, shift.text).toBe(201);

    const config = { ...ATTENDANCE_RULES_DEFAULTS, policyName: "Too Long for Shift", fullDayMinutes: 480 };
    const preview = await client.post<{ canPublish: boolean; issues: string[] } & ErrorBody>(`${POLICIES}/attendance_rules/preview`, {
      scopeType: "none",
      effectiveFrom: "2098-01-01",
      config,
    });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.canPublish).toBe(false);
    expect(preview.body.issues[0]).toMatch(/longest scheduled working time after unpaid breaks \(450 minutes\)/);

    const draft = await client.post<{ item: { id: string } }>(`${POLICIES}/attendance_rules/drafts`, {
      scopeType: "none",
      effectiveFrom: "2098-01-01",
      config,
      changeReason: "Validate scheduled hours before publishing",
    });
    expect(draft.status).toBe(201);
    const published = await client.post<ErrorBody>(`${POLICIES}/versions/${draft.body.item.id}/publish`);
    expect(published.status).toBe(400);
    expect(published.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "config.fullDayMinutes" });
  });

  it("deactivates the latest version on its effective date and records the audit reason", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client: ApiClient = createClient(server.baseUrl, tokenFor(hr));
    const employee = await createEmployee(tenant);
    const draft = await client.post<{ item: { id: string } }>(`${POLICIES}/attendance_rules/drafts`, {
      scopeType: "none",
      effectiveFrom: "2098-01-01",
      config: { ...ATTENDANCE_RULES_DEFAULTS, policyName: "Temporary attendance rules" },
      changeReason: "Set a temporary company attendance policy",
    });
    expect(draft.status).toBe(201);
    expect((await client.post(`${POLICIES}/versions/${draft.body.item.id}/publish`)).status).toBe(200);

    await expect(inTenant(tenant.id, () => attendanceRulesFor(employee.id, "2098-05-31"))).resolves.toMatchObject({
      policyName: "Temporary attendance rules",
      version: 1,
    });
    const response = await client.post<{ item: { effectiveTo: string; status: string } } & ErrorBody>(
      `${POLICIES}/versions/${draft.body.item.id}/deactivate`,
      { effectiveFrom: "2098-06-01", changeReason: "End temporary attendance rules" },
    );
    expect(response.status, response.text).toBe(200);
    expect(response.body.item).toMatchObject({ effectiveTo: "2098-05-31", status: "superseded" });
    await expect(inTenant(tenant.id, () => attendanceRulesFor(employee.id, "2098-06-01"))).rejects.toMatchObject({
      code: "POLICY_NOT_CONFIGURED",
    });
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "policy.deactivate", recordId: draft.body.item.id, reason: "End temporary attendance rules" } })).toBe(1);
  });

  // Scheduled-version lifecycle (spec 50 §3): a version that has not started can be cancelled or replaced; the row and
  // its history stay, and the audit log records each step.
  async function publishScheduled(client: ApiClient, effectiveFrom: string, policyName: string): Promise<string> {
    const draft = await client.post<{ item: { id: string } }>(`${POLICIES}/attendance_rules/drafts`, {
      scopeType: "none",
      effectiveFrom,
      config: { ...ATTENDANCE_RULES_DEFAULTS, policyName },
      changeReason: `Schedule ${policyName}`,
    });
    expect(draft.status, draft.text).toBe(201);
    const published = await client.post(`${POLICIES}/versions/${draft.body.item.id}/publish`);
    expect(published.status, published.text).toBe(200);
    return draft.body.item.id;
  }

  it("cancels a scheduled version: the row stays, it stops applying, the audit records policy.cancel, and it cannot be cancelled twice", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client: ApiClient = createClient(server.baseUrl, tokenFor(hr));
    const employee = await createEmployee(tenant);
    const versionId = await publishScheduled(client, "2098-03-01", "Scheduled rules to withdraw");

    const cancelled = await client.post<{ item: { status: string; effectiveTo: string | null } } & ErrorBody>(
      `${POLICIES}/versions/${versionId}/cancel`,
      { changeReason: "Withdrawn before it started" },
    );
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(cancelled.body.item.status).toBe("cancelled");
    expect(await ownerPrisma.policyVersion.count({ where: { id: versionId, tenantId: tenant.id, status: "cancelled" } })).toBe(1);
    await expect(inTenant(tenant.id, () => attendanceRulesFor(employee.id, "2098-03-05"))).rejects.toMatchObject({
      code: "POLICY_NOT_CONFIGURED",
    });
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "policy.cancel", recordId: versionId, reason: "Withdrawn before it started" } })).toBe(1);

    const again = await client.post<ErrorBody>(`${POLICIES}/versions/${versionId}/cancel`, { changeReason: "Cancel again" });
    expect(again.status).toBe(409);
    expect(await ownerPrisma.policyVersion.count({ where: { tenantId: tenant.id, policyType: "attendance_rules" } })).toBe(1);
  });

  it("replaces a scheduled version: the original is cancelled, the replacement is published from the new date, and the audit records policy.publish", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client: ApiClient = createClient(server.baseUrl, tokenFor(hr));
    const employee = await createEmployee(tenant);
    const versionId = await publishScheduled(client, "2098-03-01", "Rules before correction");

    const replaced = await client.post<{ item: { id: string; status: string; effectiveFrom: string } } & ErrorBody>(
      `${POLICIES}/versions/${versionId}/replace`,
      {
        effectiveFrom: "2098-03-10",
        config: { ...ATTENDANCE_RULES_DEFAULTS, policyName: "Rules after correction" },
        changeReason: "Correct the start date and name",
      },
    );
    expect(replaced.status, replaced.text).toBe(200);
    expect(replaced.body.item).toMatchObject({ status: "active", effectiveFrom: "2098-03-10" });
    expect(await ownerPrisma.policyVersion.findUnique({ where: { id: versionId }, select: { status: true } })).toMatchObject({ status: "cancelled" });

    await expect(inTenant(tenant.id, () => attendanceRulesFor(employee.id, "2098-03-05"))).rejects.toMatchObject({ code: "POLICY_NOT_CONFIGURED" });
    await expect(inTenant(tenant.id, () => attendanceRulesFor(employee.id, "2098-03-12"))).resolves.toMatchObject({ policyName: "Rules after correction" });
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "policy.publish", recordId: replaced.body.item.id } })).toBe(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "policy.cancel", recordId: versionId } })).toBe(1);
  });

  it("refuses a cancel or replace from a role without policy:configure, and changes nothing", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const employeeUser = (await createUser(tenant, Role.Employee)).user;
    const hrClient: ApiClient = createClient(server.baseUrl, tokenFor(hr));
    const versionId = await publishScheduled(hrClient, "2098-04-01", "Protected rules");

    const outsider: ApiClient = createClient(server.baseUrl, tokenFor(employeeUser));
    const cancel = await outsider.post<ErrorBody>(`${POLICIES}/versions/${versionId}/cancel`, { changeReason: "Not mine to cancel" });
    expect(cancel.status).toBe(403);
    const replace = await outsider.post<ErrorBody>(`${POLICIES}/versions/${versionId}/replace`, {
      effectiveFrom: "2098-04-10",
      config: { ...ATTENDANCE_RULES_DEFAULTS, policyName: "Hijacked" },
      changeReason: "Not mine to change",
    });
    expect(replace.status).toBe(403);
    expect(await ownerPrisma.policyVersion.findUnique({ where: { id: versionId }, select: { status: true } })).toMatchObject({ status: "active" });
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: { in: ["policy.cancel", "policy.publish"] }, recordId: versionId } })).toBe(1);
  });
});
