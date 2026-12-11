import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type ErrorBody, type TestServer } from "../test-support/http.js";
import { inTenant } from "../test-support/tenant-context.js";
import { checkEligibility, leaveRulesFor } from "../modules/leave/rules-service.js";
import { balanceOf } from "../modules/leave/ledger-service.js";
import type { LeaveRulesConfig } from "../lib/policy/types/leave-rules.js";

const policies = "/api/settings/policies";
const types = "/api/settings/leave-types";
const rule = (leaveTypeId: string, changes: Record<string, unknown> = {}): LeaveRulesConfig["rules"][number] => ({
  leaveTypeId,
  eligibility: { genders: null, minimumTenureDays: 0, probation: "allowed", probationCap: null, ...changes },
  application: { halfDayAllowed: true, minimumNoticeDays: 0, maximumBackdateDays: 0, maximumConsecutive: null, documentThreshold: null, documentTypeId: null },
  balance: { overdraftAllowed: false, maximumOverdraft: "0", insufficientBalance: "block" },
  accrual: { frequency: "none", annualGrant: null, monthlyAmount: null, monthlyDay: null, proRata: "none", joiningDayCutoff: null, rounding: "none", probation: "accrue_unusable" },
  leaveYearStartMonth: null,
  carryForward: { cap: "0", expiryMonths: null, excess: "lapse", maximumEncashable: null },
} as LeaveRulesConfig["rules"][number]);
const config = (leaveTypeId: string, changes: Record<string, unknown> = {}): LeaveRulesConfig => ({ schemaVersion: 1, policyName: "Leave eligibility", rules: [rule(leaveTypeId, changes)] });

describe("Spec 57 leave configuration", { timeout: 300_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  const setup = async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const admin = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(admin));
    const employee = await createEmployee(tenant);
    const created = await client.post<{ item: { id: string } }>(types, { code: "MAT", name: "Maternity Leave", category: "maternity", paid: true, unit: "day" });
    expect(created.status, created.text).toBe(201);
    return { tenant, admin, client, employee, leaveTypeId: created.body.item.id };
  };
  const publish = async (client: ReturnType<typeof createClient>, leaveTypeId: string, from: string, changes: Record<string, unknown> = {}, scope: Record<string, unknown> = {}) => {
    const draft = await client.post<{ item: { id: string } }>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: from, config: config(leaveTypeId, changes), changeReason: "Review leave eligibility", ...scope });
    expect(draft.status, draft.text).toBe(201);
    const published = await client.post<{ item: { id: string; version: number } }>(`${policies}/versions/${draft.body.item.id}/publish`);
    expect(published.status, published.text).toBe(200);
    return published.body.item;
  };

  it("checks configured gender without returning the employee's gender", async () => {
    const s = await setup();
    await ownerPrisma.employee.update({ where: { id: s.employee.id }, data: { gender: "male" } });
    await publish(s.client, s.leaveTypeId, "2025-01-01", { genders: ["female"] });
    const result = await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2026-01-01"));
    expect(result.eligible).toBe(false);
    expect(result.reasons[0]).toContain("eligible genders: female");
    expect(JSON.stringify(result)).not.toContain('"gender":"male"');
  });

  it("requires configuration when no policy or no rule block applies", async () => {
    const s = await setup();
    await expect(inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2026-01-01"))).rejects.toMatchObject({ code: "POLICY_NOT_CONFIGURED" });
    const second = await s.client.post<{ item: { id: string } }>(types, { code: "STUDY", name: "Study leave", category: "other", paid: true, unit: "hour" });
    expect(second.status).toBe(201);
    await publish(s.client, s.leaveTypeId, "2025-01-01");
    await expect(inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, second.body.item.id, "2026-01-01"))).rejects.toMatchObject({ code: "POLICY_NOT_CONFIGURED" });
  });

  it("enforces minimum tenure at the exact boundary", async () => {
    const s = await setup();
    await publish(s.client, s.leaveTypeId, "2024-01-15", { minimumTenureDays: 90 });
    expect((await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2024-04-13"))).eligible).toBe(false);
    expect((await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2024-04-14"))).eligible).toBe(true);
  });

  it("writes one audit row for each leave type change", async () => {
    const s = await setup();
    await s.client.patch(`${types}/${s.leaveTypeId}`, { name: "Maternity leave (statutory)" });
    await s.client.post(`${types}/${s.leaveTypeId}/deactivate`);
    await s.client.post(`${types}/${s.leaveTypeId}/activate`);
    const rows = await ownerPrisma.auditLog.findMany({ where: { tenantId: s.tenant.id, recordId: s.leaveTypeId }, orderBy: { createdAt: "asc" } });
    expect(rows.map((row) => row.action)).toEqual(["leave_type.create", "leave_type.update", "leave_type.inactive", "leave_type.active"]);
  });

  it("treats an employee without a probation end date as not on probation", async () => {
    const s = await setup();
    await publish(s.client, s.leaveTypeId, "2025-01-01", { probation: "not_allowed" });
    expect((await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2026-01-01"))).eligible).toBe(true);
    await ownerPrisma.employee.update({ where: { id: s.employee.id }, data: { probationEndDate: new Date("2026-06-30T00:00:00.000Z") } });
    const onProbation = await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2026-01-01"));
    expect(onProbation).toMatchObject({ eligible: false, onProbation: true });
    expect(onProbation.reasons[0]).toContain("not available during probation");
  });

  it("shows the ledger balance with availability unavailable when no policy applies", async () => {
    const s = await setup();
    const balance = await inTenant(s.tenant.id, () => balanceOf(s.employee.id, s.leaveTypeId, "2026-01-01"));
    expect(balance).toMatchObject({ balance: "0.00", available: null, spendableAvailable: null, overdraftAllowance: null });
  });

  it("resolves historical versions, the rule, and entity fiscal-year inheritance", async () => {
    const s = await setup();
    await ownerPrisma.legalEntity.update({ where: { id: s.tenant.legalEntityId }, data: { fiscalYearStartMonth: 7 } });
    await publish(s.client, s.leaveTypeId, "2025-01-01", { minimumTenureDays: 1 });
    await publish(s.client, s.leaveTypeId, "2026-01-01", { minimumTenureDays: 2 });
    const old = await inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2025-12-31"));
    const next = await inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2026-01-01"));
    expect(old.policy.version).toBe(1);
    expect(next.policy.version).toBe(2);
    expect(next.leaveYearStartMonth).toBe(7);
  });

  it("uses historical placement and group precedence over branch and company rules", async () => {
    const s = await setup();
    const branch = await ownerPrisma.branch.create({ data: { tenantId: s.tenant.id, legalEntityId: s.tenant.legalEntityId, name: "West branch" } });
    const group = await ownerPrisma.employeeGroup.create({ data: { tenantId: s.tenant.id, code: "WEST", name: "West group", createdBy: s.admin.id } });
    await publish(s.client, s.leaveTypeId, "2025-01-01", { minimumTenureDays: 10 });
    await publish(s.client, s.leaveTypeId, "2025-01-01", { minimumTenureDays: 20 }, { scopeType: "branch", scopeId: branch.id });
    await publish(s.client, s.leaveTypeId, "2025-01-01", { minimumTenureDays: 30 }, { scopeType: "group", scopeId: group.id });
    await ownerPrisma.employmentEvent.create({ data: { tenantId: s.tenant.id, employeeId: s.employee.id, type: "transfer", effectiveDate: new Date("2025-06-01T00:00:00Z"), changes: { branchId: { from: null, to: branch.id } }, createdBy: s.admin.id } });
    await ownerPrisma.employee.update({ where: { id: s.employee.id }, data: { branchId: branch.id } });
    await ownerPrisma.employeeGroupMembership.create({ data: { tenantId: s.tenant.id, employeeId: s.employee.id, groupId: group.id, effectiveFrom: new Date("2025-09-01T00:00:00Z"), assignedBy: s.admin.id } });
    const before = await inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2025-05-31"));
    const after = await inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2025-07-01"));
    const grouped = await inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2025-10-01"));
    expect(before.policy.scopeType).toBe("none");
    expect(after.policy.scopeType).toBe("branch");
    expect(grouped.policy.scopeType).toBe("group");
  });

  it("keeps history when a leave type is deactivated", async () => {
    const s = await setup();
    await publish(s.client, s.leaveTypeId, "2025-01-01");
    expect((await s.client.post(`${types}/${s.leaveTypeId}/deactivate`)).status).toBe(200);
    const historical = await inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, s.leaveTypeId, "2025-06-01"));
    expect(historical.policy.version).toBe(1);
    expect((await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2026-01-01"))).eligible).toBe(false);
  });

  it("rejects a cross-tenant leave type reference and duplicate tenant codes", async () => {
    const s = await setup();
    const other = await setup();
    const duplicate = await s.client.post(types, { code: "MAT", name: "Another name", category: "other", paid: true, unit: "day" });
    expect(duplicate.status).toBe(409);
    const foreign = await s.client.post<ErrorBody>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: config(other.leaveTypeId), changeReason: "Invalid reference" });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error?.field).toBe("config.rules.0.leaveTypeId");
    await expect(inTenant(s.tenant.id, () => leaveRulesFor(other.employee.id, s.leaveTypeId, "2026-01-01"))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(inTenant(s.tenant.id, () => leaveRulesFor(s.employee.id, other.leaveTypeId, "2026-01-01"))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a document type from another tenant", async () => {
    const s = await setup();
    const other = await setup();
    const document = await ownerPrisma.documentType.findFirstOrThrow({ where: { tenantId: other.tenant.id } });
    const input = config(s.leaveTypeId);
    input.rules[0]!.application.documentThreshold = "1";
    input.rules[0]!.application.documentTypeId = document.id;
    const response = await s.client.post<ErrorBody>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: input, changeReason: "Invalid document" });
    expect(response.status).toBe(400);
    expect(response.body.error.field).toBe("config.rules.0.application.documentTypeId");
  });

  it("names the invalid carry-forward field and preserves accrual quarters", async () => {
    const s = await setup();
    const bad = config(s.leaveTypeId);
    bad.rules[0]!.carryForward.cap = "-1";
    const invalid = await s.client.post<ErrorBody>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: bad, changeReason: "Invalid cap" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error?.field).toBe("config.rules.0.carryForward.cap");
    const valid = config(s.leaveTypeId);
    valid.rules[0]!.accrual = { ...valid.rules[0]!.accrual, frequency: "monthly", monthlyAmount: "1.75", monthlyDay: 1 };
    const draft = await s.client.post(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: valid, changeReason: "Quarter precision" });
    expect(draft.status).toBe(201);
  });

  it("keeps day quantities in half-day steps and preserves hour quantities without conversion", async () => {
    const s = await setup();
    const day = config(s.leaveTypeId);
    day.rules[0]!.carryForward.cap = "0.25";
    const invalid = await s.client.post<ErrorBody>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: day, changeReason: "Day precision" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.field).toBe("config.rules.0.carryForward.cap");
    const hour = await s.client.post<{ item: { id: string } }>(types, { code: "SHORT", name: "Short leave", category: "other", paid: true, unit: "hour" });
    expect(hour.status).toBe(201);
    const hourly = config(hour.body.item.id);
    hourly.rules[0]!.application.halfDayAllowed = false;
    hourly.rules[0]!.carryForward.cap = "0.25";
    const accepted = await s.client.post(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: hourly, changeReason: "Hour precision" });
    expect(accepted.status).toBe(201);
  });

  it("requires leave:policy for publish without changing other policy types", async () => {
    const s = await setup();
    const draft = await s.client.post<{ item: { id: string } }>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2098-01-01", config: config(s.leaveTypeId), changeReason: "Authorization" });
    expect(draft.status).toBe(201);
    const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: s.tenant.id, code: "policy-only", name: "Policy only" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: s.tenant.id, roleId: role.id, permission: "policy:configure", scope: "all" } });
    const user = (await createUser(s.tenant, Role.Employee)).user;
    await ownerPrisma.userRole.deleteMany({ where: { userId: user.id } });
    await ownerPrisma.userRole.create({ data: { tenantId: s.tenant.id, userId: user.id, roleId: role.id, grantedBy: s.admin.id } });
    const denied = createClient(server.baseUrl, tokenFor(user));
    expect((await denied.post(`${policies}/versions/${draft.body.item.id}/publish`)).status).toBe(403);
    await ownerPrisma.roleGrant.create({ data: { tenantId: s.tenant.id, roleId: role.id, permission: "leave:policy", scope: "all" } });
    expect((await denied.post(`${policies}/versions/${draft.body.item.id}/publish`)).status).toBe(200);
    await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: user.id, permission: "leave:policy", effect: "deny", reason: "Review separation of duties", createdBy: s.admin.id } });
    const next = await s.client.post<{ item: { id: string } }>(`${policies}/leave_rules/drafts`, { scopeType: "none", effectiveFrom: "2099-01-01", config: config(s.leaveTypeId), changeReason: "Override check" });
    expect(next.status).toBe(201);
    expect((await denied.post(`${policies}/versions/${next.body.item.id}/publish`)).status).toBe(403);
  });
});
