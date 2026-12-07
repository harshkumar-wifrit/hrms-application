// Spec 40 — self-service request workflow, scoped to the tenant and decided through the shared approval engine.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { publishChain, registerGenericApprovalSource, submitGeneric, GENERIC_SOURCE } from "../test-support/approvals.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const PROFILE_CHANGES = "/api/self-service/profile-changes";
const LONG_TEST_MS = 120_000;

describe("EMP-004 / SSP-002 / MGR-001 / APR-007 self-service requests", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let employeeId: string;
  let employeeUserId: string;
  let self: ApiClient;
  let hr: ApiClient;
  let manager: ApiClient;
  let payroll: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    registerGenericApprovalSource();
    tenant = await createTenant();
    const boss = await createEmployee(tenant, { name: "Request Manager" });
    const subject = await createEmployee(tenant, { name: "Request Employee", managerId: boss.id });
    employeeId = subject.id;
    const subjectUser = await createUser(tenant, Role.Employee, { employee: subject });
    employeeUserId = subjectUser.user.id;
    const hrUser = await createUser(tenant, Role.Hr);
    const managerUser = await createUser(tenant, Role.Manager, { employee: boss });
    const payrollUser = await createUser(tenant, Role.Employee, { templates: ["employee", "payroll_admin"] });
    const client = (user: { id: string; tenantId: string | null; role: Role }) => createClient(server.baseUrl, tokenFor(user));
    self = client(subjectUser.user);
    hr = client(hrUser.user);
    manager = client(managerUser.user);
    payroll = client(payrollUser.user);
    await publishChain(tenant, "profile_change", [{ kind: "role", roleCode: "hr_admin" }]);
    await publishChain(tenant, GENERIC_SOURCE, [{ kind: "reporting_manager", level: 1 }]);
    const initial = await payroll.post(`/api/core-hr/employees/${employeeId}/bank-accounts`, {
      accountNumber: "501002345678", ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Request Employee", effectiveFrom: "2026-01-01",
    });
    expect(initial.status, initial.text).toBe(201);
  }, LONG_TEST_MS);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("holds a new bank account as pending and swaps it only when HR approves", async () => {
    const response = await self.post<{ item: { id: string; requestId: string; lines: Array<{ to: string | null }> } }>(PROFILE_CHANGES, {
      kind: "bank_account", bankAccount: { accountNumber: "501003456789", ifsc: "ICIC0005678", bankName: "ICICI Bank", holderName: "Request Employee", effectiveFrom: "2026-02-01" },
    });
    expect(response.status, response.text).toBe(201);
    expect(response.body.item.lines.some((line) => line.to?.includes("6789"))).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain("501003456789");
    expect(JSON.stringify(response.body)).not.toContain("ICIC0005678");

    const before = await ownerPrisma.bankAccount.findMany({ where: { tenantId: tenant.id, employeeId }, orderBy: { effectiveFrom: "asc" } });
    expect(before.map((account) => account.status)).toEqual(["active", "pending"]);
    expect(before[0]?.isPrimary).toBe(true);
    expect(before[1]?.isPrimary).toBe(false);
    expect(JSON.stringify(before[1]?.accountNumber)).not.toContain("501003456789");

    const detail = await self.get<{ item: { id: string } }>(`${PROFILE_CHANGES}/${response.body.item.id}`);
    expect(detail.status, detail.text).toBe(200);
    const approved = await hr.post(`/api/approvals/${response.body.item.requestId}/approve`, {});
    expect(approved.status, approved.text).toBe(200);

    const after = await ownerPrisma.bankAccount.findMany({ where: { tenantId: tenant.id, employeeId }, orderBy: { effectiveFrom: "asc" } });
    expect(after.map((account) => account.status)).toEqual(["replaced", "active"]);
    expect(after.map((account) => account.isPrimary)).toEqual([false, true]);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, userId: employeeUserId, type: "NT-04" } })).toBeGreaterThan(0);
  });

  it("leaves the active bank account untouched when HR rejects and keeps the comment", async () => {
    const response = await self.post<{ item: { id: string; requestId: string } }>(PROFILE_CHANGES, {
      kind: "bank_account", bankAccount: { accountNumber: "601004567890", ifsc: "SBIN0004321", bankName: "SBI", holderName: "Request Employee", effectiveFrom: "2026-03-01" },
    });
    expect(response.status, response.text).toBe(201);
    const rejected = await hr.post(`/api/approvals/${response.body.item.requestId}/reject`, { comment: "Please provide bank proof" });
    expect(rejected.status, rejected.text).toBe(200);
    const items = await ownerPrisma.bankAccount.findMany({ where: { tenantId: tenant.id, employeeId }, orderBy: { effectiveFrom: "asc" } });
    expect(items.map((account) => account.status)).toEqual(["replaced", "active", "rejected"]);
    expect(items[1]?.isPrimary).toBe(true);
    const audit = await ownerPrisma.auditLog.findFirst({ where: { tenantId: tenant.id, action: "approval.reject", reason: "Please provide bank proof" } });
    expect(audit).not.toBeNull();
  });

  it("audits direct phone edits and requires a reason when a duplicate is confirmed", async () => {
    const colleague = await createEmployee(tenant, { name: "Phone Match" });
    await ownerPrisma.employee.update({ where: { id: colleague.id }, data: { phone: "+1 555 123 4567" } });
    // The direct phone edit is part of the personal section: the plain Employee role (personal write `none`) is
    // refused, and personal write at `self` opens it (mobile-number.int.test.ts covers the permission in full).
    const refused = await self.request("PATCH", "/api/self-service/phone", { body: { phone: "+1 555 987 6543" } });
    expect(refused.status).toBe(403);
    const selfWrite = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `selfwrite_${Date.now()}`, name: "Self writer", status: "active" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: selfWrite.id, permission: "employee:write", scope: "self" } });
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: employeeUserId, roleId: selfWrite.id, grantedBy: "system" } });
    const first = await self.request("PATCH", "/api/self-service/phone", { body: { phone: "+1 555 123 4567" } });
    expect(first.status).toBe(409);
    const confirmed = await self.request("PATCH", "/api/self-service/phone", { body: { phone: "+1 555 123 4567", acknowledgeDuplicate: true, duplicateReason: "This is my personal number" } });
    expect(confirmed.status, confirmed.text).toBe(204);
    const audit = await ownerPrisma.auditLog.findFirst({ where: { tenantId: tenant.id, actorUserId: employeeUserId, action: "employee.phone_self_update", recordId: employeeId } });
    expect(audit?.reason).toBe("This is my personal number");
  }, LONG_TEST_MS);

  it("bulk approves only a low-risk type and does not allow profile changes", async () => {
    const requester = { id: employeeUserId, employeeId };
    const first = await submitGeneric(tenant, requester);
    const second = await submitGeneric(tenant, requester);
    const approved = await manager.post<{ items: Array<{ status: string }> }>("/api/approvals/bulk-approve", { requestIds: [first.requestId, second.requestId] });
    expect(approved.status, approved.text).toBe(200);
    expect(approved.body.items.map((item) => item.status)).toEqual(["approved", "approved"]);

    const protectedRequest = await self.post<{ item: { requestId: string } }>(PROFILE_CHANGES, {
      kind: "legal_name", name: "Updated Legal Name",
    });
    expect(protectedRequest.status, protectedRequest.text).toBe(201);
    const denied = await hr.post("/api/approvals/bulk-approve", { requestIds: [protectedRequest.body.item.requestId, first.requestId] });
    expect(denied.status).toBe(400);
  }, LONG_TEST_MS);

  it("resubmits a sent-back address through the same request and withdraws an identity change", async () => {
    const address = (line1: string) => ({ line1, city: "Bengaluru", state: "Karnataka", postalCode: "560001", country: "India" });
    const submitted = await self.post<{ item: { id: string; requestId: string } }>(PROFILE_CHANGES, {
      kind: "address", currentAddress: address("12 MG Road"), permanentAddress: null,
    });
    expect(submitted.status, submitted.text).toBe(201);
    const sentBack = await hr.post(`/api/approvals/${submitted.body.item.requestId}/send-back`, { comment: "Correct the building number" });
    expect(sentBack.status, sentBack.text).toBe(200);
    const resubmitted = await self.post(`${PROFILE_CHANGES}/${submitted.body.item.id}/resubmit`, {
      kind: "address", currentAddress: address("14 MG Road"), permanentAddress: null,
    });
    expect(resubmitted.status, resubmitted.text).toBe(200);
    const approved = await hr.post(`/api/approvals/${submitted.body.item.requestId}/approve`, {});
    expect(approved.status, approved.text).toBe(200);
    const changed = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { currentAddress: true } });
    expect(changed.currentAddress).toMatchObject({ line1: "14 MG Road" });

    const identity = await self.post<{ item: { id: string; requestId: string } }>(PROFILE_CHANGES, {
      kind: "statutory_id", type: "pan", statutoryId: { idNumber: "ABCDE1234F", expiresOn: null },
    });
    expect(identity.status, identity.text).toBe(201);
    const withdrawn = await self.post(`/api/approvals/${identity.body.item.requestId}/withdraw`, {});
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect(await ownerPrisma.statutoryIdentifier.count({ where: { tenantId: tenant.id, employeeId, type: "pan" } })).toBe(0);
    expect((await ownerPrisma.profileChange.findUniqueOrThrow({ where: { id: identity.body.item.id } })).status).toBe("withdrawn");
  }, LONG_TEST_MS);
});
