// Spec 42 — audit completeness evidence (PLT-006, AC-01; PRD §13). `test-support/audit-route-registry.ts` names this
// file as the proof for the mutation routes listed below: each one is driven over HTTP through the real Express stack
// (guards included), and the AuditLog row it must leave behind is then read back with the owner client and checked for
// its action, tenant, actor, record type, record id and timestamp. Bank and statutory rows are also checked for
// redaction: the raw number never appears in the stored diff.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type DocumentUploadResponse } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { GENERIC_SOURCE, publishChain, registerGenericApprovalSource } from "../test-support/approvals.js";
import {
  cleanupCreated,
  createEmployee,
  createPlatformAdmin,
  createTenant,
  createUser,
  deleteTenants,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { runImportCommit, runImportValidation } from "../test-support/jobs.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const CORE_HR = "/api/core-hr";
const EMPLOYEES = `${CORE_HR}/employees`;
const LONG_TEST_MS = 120_000;
/** The API and the database share this machine's clock; this only absorbs rounding between the two. */
const CLOCK_SKEW_MS = 2_000;
const IMPORT_HEADERS = "code,name,email,phone,joinedAt,department,designation,legalEntity,branch,costCentre,managerCode,status";

type ExpectedAudit = {
  action: string;
  tenantId: string | null;
  actorUserId: string;
  recordType: string;
  recordId: string;
};

/**
 * The one AuditLog row for `action` on `recordId` written since `since`, checked field by field. Exactly one: a route
 * that wrote the row twice, or not at all, fails here.
 */
const expectAuditRow = async (expected: ExpectedAudit, since: Date): Promise<Prisma.AuditLogModel> => {
  const until = new Date();
  const rows = await ownerPrisma.auditLog.findMany({
    where: {
      action: expected.action,
      recordId: expected.recordId,
      createdAt: { gte: new Date(since.getTime() - CLOCK_SKEW_MS), lte: new Date(until.getTime() + CLOCK_SKEW_MS) },
    },
  });
  expect(rows, `${expected.action} rows for ${expected.recordId}`).toHaveLength(1);
  const row = rows[0]!;
  expect({
    action: row.action,
    tenantId: row.tenantId,
    actorUserId: row.actorUserId,
    recordType: row.recordType,
    recordId: row.recordId,
  }).toEqual(expected);
  expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(since.getTime() - CLOCK_SKEW_MS);
  expect(row.createdAt.getTime()).toBeLessThanOrEqual(until.getTime() + CLOCK_SKEW_MS);
  return row;
};

const put = <T>(client: ApiClient, path: string, body: unknown) => client.request<T>("PUT", path, { body });

describe("Spec 42 audit completeness: every listed mutation route writes its audit row", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let platformUser: TestUser;
  let platform: ApiClient;
  let adminUser: TestUser;
  let admin: ApiClient;
  let hrUser: TestUser;
  let hr: ApiClient;
  let payrollUser: TestUser;
  let payroll: ApiClient;
  let otherPayroll: ApiClient;
  const apiCreatedTenantIds: string[] = [];

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient => createClient(server.baseUrl, tokenFor(user));

  beforeAll(async () => {
    registerGenericApprovalSource();
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    other = await createTenant();
    platformUser = await createPlatformAdmin();
    platform = client(platformUser);
    ({ user: adminUser } = await createUser(tenant, Role.TenantAdmin));
    admin = client(adminUser);
    ({ user: hrUser } = await createUser(tenant, Role.Hr));
    hr = client(hrUser);
    ({ user: payrollUser } = await createUser(tenant, Role.Employee, { templates: ["employee", "payroll_admin"] }));
    payroll = client(payrollUser);
    otherPayroll = client((await createUser(other, Role.Employee, { templates: ["employee", "payroll_admin"] })).user);
  }, LONG_TEST_MS);

  afterAll(async () => {
    await server?.close();
    // Tenants made through POST /api/tenants are not tracked by the factories.
    await deleteTenants(apiCreatedTenantIds);
    await cleanupCreated();
  });

  // ── Platform administration ─────────────────────────────────────────────────────────────────────
  describe("platform", () => {
    it("POST /api/tenants writes tenant.create (platform row, tenantId null)", async () => {
      const marker = Math.random().toString(36).slice(2, 10);
      const since = new Date();
      const response = await platform.post<{ tenant: { id: string } }>("/api/tenants", {
        name: `Audit Co ${marker}`,
        slug: `audit-${marker}`,
        timezone: "Asia/Kolkata",
        adminName: "Audit First Admin",
        adminEmail: `audit-admin-${marker}@audit.test.example`,
        modules: [{ moduleCode: "core_hr", startsAt: "2026-01-01", endsAt: "2027-12-31", graceDays: 0 }],
      });
      expect(response.status, response.text).toBe(201);
      apiCreatedTenantIds.push(response.body.tenant.id);
      await expectAuditRow(
        { action: "tenant.create", tenantId: null, actorUserId: platformUser.id, recordType: "Tenant", recordId: response.body.tenant.id },
        since,
      );
    });

    it("PATCH /api/tenants/:id/modules/:moduleCode writes tenant_module.update", async () => {
      const current = await ownerPrisma.tenantModule.findUniqueOrThrow({ where: { tenantId_moduleCode: { tenantId: tenant.id, moduleCode: "core_hr" } } });
      const since = new Date();
      const response = await platform.patch(`/api/tenants/${tenant.id}/modules/core_hr`, {
        plan: `Gold ${tenant.marker}`,
        price: 125,
        billingBasis: "per_employee_month",
        seatLimit: null,
        startsAt: current.startsAt.toISOString(),
        endsAt: current.endsAt.toISOString(),
        graceDays: 0,
      });
      expect(response.status, response.text).toBe(200);
      await expectAuditRow(
        { action: "tenant_module.update", tenantId: null, actorUserId: platformUser.id, recordType: "TenantModule", recordId: current.id },
        since,
      );
    });

    it("POST /api/devices writes device.register, and PATCH /api/devices/:id writes device.update", async () => {
      const serial = `AUDIT-${tenant.marker.toUpperCase()}`;
      let since = new Date();
      const registered = await platform.post<{ item: { id: string } }>("/api/devices", { serialNumber: serial, tenantId: tenant.id, label: "Gate" });
      expect(registered.status, registered.text).toBe(201);
      const deviceId = registered.body.item.id;
      await expectAuditRow({ action: "device.register", tenantId: null, actorUserId: platformUser.id, recordType: "Device", recordId: deviceId }, since);

      since = new Date();
      const updated = await platform.patch(`/api/devices/${deviceId}`, { label: "Back gate", model: null, tenantId: tenant.id });
      expect(updated.status, updated.text).toBe(200);
      const row = await expectAuditRow({ action: "device.update", tenantId: null, actorUserId: platformUser.id, recordType: "Device", recordId: deviceId }, since);
      expect(row.diff).toMatchObject({ label: { from: "Gate", to: "Back gate" } });
    });
  });

  // ── Organisation ────────────────────────────────────────────────────────────────────────────────
  describe("organisation", () => {
    it("PATCH and DELETE /api/core-hr/departments/:id write department.update and department.delete", async () => {
      const department = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Audit Dept ${tenant.marker}` } });
      let since = new Date();
      const renamed = await admin.patch(`${CORE_HR}/departments/${department.id}`, { name: `Audit Dept Renamed ${tenant.marker}` });
      expect(renamed.status, renamed.text).toBe(200);
      await expectAuditRow({ action: "department.update", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Department", recordId: department.id }, since);

      since = new Date();
      const deleted = await admin.delete(`${CORE_HR}/departments/${department.id}`);
      expect(deleted.status, deleted.text).toBe(200);
      await expectAuditRow({ action: "department.delete", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Department", recordId: department.id }, since);
    });

    it("POST, PATCH and DELETE /api/core-hr/designations write designation.create, designation.update and designation.delete", async () => {
      let since = new Date();
      const created = await admin.post<{ item: { id: string } }>(`${CORE_HR}/designations`, { name: `Audit Role ${tenant.marker}` });
      expect(created.status, created.text).toBe(201);
      const id = created.body.item.id;
      await expectAuditRow({ action: "designation.create", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Designation", recordId: id }, since);

      since = new Date();
      const renamed = await admin.patch(`${CORE_HR}/designations/${id}`, { name: `Audit Role Renamed ${tenant.marker}` });
      expect(renamed.status, renamed.text).toBe(200);
      await expectAuditRow({ action: "designation.update", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Designation", recordId: id }, since);

      since = new Date();
      const deleted = await admin.delete(`${CORE_HR}/designations/${id}`);
      expect(deleted.status, deleted.text).toBe(200);
      await expectAuditRow({ action: "designation.delete", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Designation", recordId: id }, since);
    });

    it("POST /api/core-hr/branches/:id/deactivate and /reactivate write branch.deactivate and branch.reactivate", async () => {
      const branch = await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `Audit Branch ${tenant.marker}` } });
      let since = new Date();
      const off = await admin.post(`${CORE_HR}/branches/${branch.id}/deactivate`);
      expect(off.status, off.text).toBe(200);
      await expectAuditRow({ action: "branch.deactivate", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Branch", recordId: branch.id }, since);

      since = new Date();
      const on = await admin.post(`${CORE_HR}/branches/${branch.id}/reactivate`);
      expect(on.status, on.text).toBe(200);
      await expectAuditRow({ action: "branch.reactivate", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Branch", recordId: branch.id }, since);
    });

    it("POST /api/core-hr/cost-centres/:id/reactivate writes cost_centre.reactivate", async () => {
      const centre = await ownerPrisma.costCentre.create({
        data: { tenantId: tenant.id, code: `AUD-${tenant.marker}`, name: "Audit centre", status: "inactive" },
      });
      const since = new Date();
      const on = await admin.post(`${CORE_HR}/cost-centres/${centre.id}/reactivate`);
      expect(on.status, on.text).toBe(200);
      await expectAuditRow({ action: "cost_centre.reactivate", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "CostCentre", recordId: centre.id }, since);
    });
  });

  // ── Employees ───────────────────────────────────────────────────────────────────────────────────
  describe("employees", () => {
    it("PATCH /api/core-hr/employees/:id writes employee.update", async () => {
      const person = await createEmployee(tenant);
      const since = new Date();
      const response = await hr.patch(`${EMPLOYEES}/${person.id}`, {
        code: person.code,
        name: `Renamed ${tenant.marker}`,
        email: person.email,
        phone: null,
        joinedAt: "2024-01-15",
        departmentId: null,
        designationId: null,
        legalEntityId: tenant.legalEntityId,
        branchId: null,
        costCentreId: null,
        managerId: null,
        status: "active",
      });
      expect(response.status, response.text).toBe(200);
      await expectAuditRow({ action: "employee.update", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "Employee", recordId: person.id }, since);
    });

    it("POST dotted-lines and dotted-lines/:lineId/end write employee.dotted_line_add and employee.dotted_line_end", async () => {
      const person = await createEmployee(tenant);
      const lead = await createEmployee(tenant, { name: `Dotted Lead ${tenant.marker}` });
      let since = new Date();
      const added = await admin.post<{ item: { id: string } }>(`${EMPLOYEES}/${person.id}/dotted-lines`, {
        managerEmployeeId: lead.id,
        effectiveFrom: "2025-01-01",
        reason: "Project lead",
      });
      expect(added.status, added.text).toBe(201);
      await expectAuditRow({ action: "employee.dotted_line_add", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Employee", recordId: person.id }, since);

      since = new Date();
      const ended = await admin.post(`${EMPLOYEES}/${person.id}/dotted-lines/${added.body.item.id}/end`, { effectiveTo: "2025-06-30", reason: "Project over" });
      expect(ended.status, ended.text).toBe(200);
      await expectAuditRow({ action: "employee.dotted_line_end", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Employee", recordId: person.id }, since);
    });

    it("PUT education and dependents write employee.education_update and employee.dependents_update", async () => {
      const person = await createEmployee(tenant);
      let since = new Date();
      const education = await put(hr, `${EMPLOYEES}/${person.id}/education`, {
        items: [{ level: "graduate", institution: "Audit University", yearFrom: 2010, yearTo: 2013 }],
      });
      expect(education.status, education.text).toBe(200);
      await expectAuditRow({ action: "employee.education_update", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "Employee", recordId: person.id }, since);

      since = new Date();
      const dependents = await put(hr, `${EMPLOYEES}/${person.id}/dependents`, {
        items: [{ name: "Audit Dependent", relationship: "Daughter", dateOfBirth: "2019-02-01", isMedicalRelevant: false }],
      });
      expect(dependents.status, dependents.text).toBe(200);
      await expectAuditRow({ action: "employee.dependents_update", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "Employee", recordId: person.id }, since);
    });

    it("PATCH bank-accounts/:accountId writes a redacted bank_account.update; another tenant gets 404 and changes nothing", async () => {
      const person = await createEmployee(tenant);
      const firstNumber = "501002345678";
      const correctedNumber = "609988776655";
      const created = await payroll.post(`${EMPLOYEES}/${person.id}/bank-accounts`, {
        accountNumber: firstNumber,
        ifsc: "HDFC0001234",
        bankName: "HDFC Bank",
        holderName: "Audit Holder",
        effectiveFrom: "2026-04-01",
      });
      expect(created.status, created.text).toBe(201);
      const account = await ownerPrisma.bankAccount.findFirstOrThrow({ where: { tenantId: tenant.id, employeeId: person.id } });
      const path = `${EMPLOYEES}/${person.id}/bank-accounts/${account.id}`;
      const body = { accountNumber: correctedNumber, ifsc: null, bankName: "HDFC Bank", holderName: "Audit Holder", effectiveFrom: "2026-04-01" };

      // Another tenant's payroll admin, same ids: 404, and neither the account nor the audit trail moves.
      const crossSince = new Date();
      const cross = await otherPayroll.patch(path, body);
      expect(cross.status, cross.text).toBe(404);
      expect((await ownerPrisma.bankAccount.findUniqueOrThrow({ where: { id: account.id } })).accountLast4).toBe(firstNumber.slice(-4));
      expect(
        await ownerPrisma.auditLog.count({ where: { action: "bank_account.update", recordId: person.id, createdAt: { gte: new Date(crossSince.getTime() - CLOCK_SKEW_MS) } } }),
      ).toBe(0);

      const since = new Date();
      const updated = await payroll.patch(path, body);
      expect(updated.status, updated.text).toBe(200);
      const row = await expectAuditRow(
        { action: "bank_account.update", tenantId: tenant.id, actorUserId: payrollUser.id, recordType: "Employee", recordId: person.id },
        since,
      );
      const diff = JSON.stringify(row.diff);
      expect(diff).not.toContain(correctedNumber);
      expect(diff).not.toContain(firstNumber);
      expect(row.diff).toMatchObject({ accountNumber: { from: "[protected]", to: "[protected]" }, accountLast4: { to: correctedNumber.slice(-4) } });
    });

    it("PUT statutory-ids/:type writes a redacted statutory_id.create, then statutory_id.update", async () => {
      const person = await createEmployee(tenant);
      const firstPan = "AUDTP1234F";
      const secondPan = "AUDTQ5678K";
      let since = new Date();
      const created = await put(hr, `${EMPLOYEES}/${person.id}/statutory-ids/pan`, { idNumber: firstPan });
      expect(created.status, created.text).toBe(200);
      const createRow = await expectAuditRow(
        { action: "statutory_id.create", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "Employee", recordId: person.id },
        since,
      );
      expect(JSON.stringify(createRow.diff)).not.toContain(firstPan);

      since = new Date();
      const updated = await put(hr, `${EMPLOYEES}/${person.id}/statutory-ids/pan`, { idNumber: secondPan });
      expect(updated.status, updated.text).toBe(200);
      const updateRow = await expectAuditRow(
        { action: "statutory_id.update", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "Employee", recordId: person.id },
        since,
      );
      const diff = JSON.stringify(updateRow.diff);
      expect(diff).not.toContain(secondPan);
      expect(diff).not.toContain(firstPan);
    });
  });

  // ── Bulk import ─────────────────────────────────────────────────────────────────────────────────
  describe("bulk import", () => {
    const upload = async (csv: string): Promise<Response> => {
      const response = await fetch(`${server.baseUrl}${CORE_HR}/imports?kind=employees`, {
        method: "POST",
        headers: { cookie: tokenFor(hrUser).cookie, "content-type": "text/csv", "x-file-name": "employees.csv" },
        body: csv,
      });
      if (response.status === 201) await runImportValidation(((await response.clone().json()) as { batchId: string }).batchId);
      return response;
    };
    const row = (suffix: string) =>
      `AUD-${suffix}-${tenant.marker},Import ${suffix},import-${suffix.toLowerCase()}-${tenant.marker}@audit.test.example,,2024-01-15,,,${tenant.name},,,,active`;

    it("POST /api/core-hr/imports and POST /imports/:id/commit write employee.import.upload and employee.import.commit", async () => {
      let since = new Date();
      const uploaded = await upload(`${IMPORT_HEADERS}\n${row("A")}\n`);
      expect(uploaded.status).toBe(201);
      const { batchId } = (await uploaded.json()) as { batchId: string };
      await expectAuditRow({ action: "employee.import.upload", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "ImportBatch", recordId: batchId }, since);

      const preview = await hr.get<{ validRows: number }>(`${CORE_HR}/imports/${batchId}/preview`);
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body.validRows).toBe(1);

      since = new Date();
      const committed = await hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" });
      expect(committed.status, committed.text).toBe(202);
      // The commit runs as a job (spec 41 on spec 29); its transaction writes the batch's commit audit row.
      expect((await runImportCommit(batchId)).status).toBe("succeeded");
      await expectAuditRow({ action: "employee.import.commit", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "ImportBatch", recordId: batchId }, since);
    });

    it("DELETE /api/core-hr/imports/:id writes employee.import.cancel", async () => {
      const uploaded = await upload(`${IMPORT_HEADERS}\n${row("B")}\n`);
      expect(uploaded.status).toBe(201);
      const { batchId } = (await uploaded.json()) as { batchId: string };
      const since = new Date();
      const cancelled = await hr.delete(`${CORE_HR}/imports/${batchId}`);
      expect(cancelled.status, cancelled.text).toBe(200);
      await expectAuditRow({ action: "employee.import.cancel", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "ImportBatch", recordId: batchId }, since);
    });
  });

  // ── Documents ───────────────────────────────────────────────────────────────────────────────────
  describe("documents", () => {
    it("POST /api/documents/types writes document_type.create", async () => {
      const since = new Date();
      const created = await admin.post<{ item: { id: string } }>("/api/documents/types", {
        code: `audit_${tenant.marker.slice(0, 6)}`,
        name: "Audit evidence",
        isMandatory: false,
        requiresExpiry: false,
        reminderLeadDays: [],
        sensitiveGroup: null,
        employeeCanView: false,
        employeeCanUpload: false,
      });
      expect(created.status, created.text).toBe(201);
      await expectAuditRow(
        { action: "document_type.create", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "DocumentType", recordId: created.body.item.id },
        since,
      );
    });

    it("POST /api/documents/upload-url and /:id/confirm write document.upload and document.confirm", async () => {
      const holder = await createEmployee(tenant);
      const type = await ownerPrisma.documentType.findUniqueOrThrow({ where: { tenantId_code: { tenantId: tenant.id, code: "education_certificate" } } });
      const bytes = Buffer.from("%PDF-1.7\naudit evidence\n%%EOF\n");

      let since = new Date();
      const started = await admin.post<DocumentUploadResponse>("/api/documents/upload-url", {
        employeeId: holder.id,
        typeId: type.id,
        filename: "degree.pdf",
        contentType: "application/pdf",
        sizeBytes: bytes.length,
        expiresOn: null,
      });
      expect(started.status, started.text).toBe(201);
      const documentId = started.body.item.id;
      await expectAuditRow({ action: "document.upload", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Document", recordId: documentId }, since);

      // The link names the configured API address; the bytes go to the same path on the test server.
      const target = `${server.baseUrl}${new URL(started.body.upload.url).pathname}`;
      const stored = await fetch(target, { method: "PUT", headers: started.body.upload.headers, body: new Uint8Array(bytes) });
      expect(stored.status).toBe(200);

      since = new Date();
      const confirmed = await admin.post(`/api/documents/${documentId}/confirm`);
      expect(confirmed.status, confirmed.text).toBe(200);
      await expectAuditRow({ action: "document.confirm", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Document", recordId: documentId }, since);
    });
  });

  // ── Settings ────────────────────────────────────────────────────────────────────────────────────
  describe("settings", () => {
    it("PATCH /api/settings/company writes company.update", async () => {
      const since = new Date();
      const response = await admin.patch("/api/settings/company", {
        name: `Audit Renamed ${tenant.marker}`,
        timezone: "Asia/Kolkata",
        address: "1 Audit Street",
        contactEmail: null,
        contactPhone: null,
      });
      expect(response.status, response.text).toBe(200);
      await expectAuditRow({ action: "company.update", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "Tenant", recordId: tenant.id }, since);
    });

    it("PATCH /api/settings/users/:id/role writes user.role_change", async () => {
      const { user: target } = await createUser(tenant, Role.Employee);
      const since = new Date();
      const response = await admin.patch(`/api/settings/users/${target.id}/role`, { role: "manager", reason: "Leads the audit team" });
      expect(response.status, response.text).toBe(200);
      const row = await expectAuditRow({ action: "user.role_change", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "User", recordId: target.id }, since);
      expect(row.reason).toBe("Leads the audit team");
    });

    it("POST /api/settings/users/:id/disable writes user.disable", async () => {
      const { user: target } = await createUser(tenant, Role.Employee);
      const since = new Date();
      const response = await admin.post(`/api/settings/users/${target.id}/disable`);
      expect(response.status, response.text).toBe(200);
      await expectAuditRow({ action: "user.disable", tenantId: tenant.id, actorUserId: adminUser.id, recordType: "User", recordId: target.id }, since);
    });
  });

  // ── Approvals and self-service ──────────────────────────────────────────────────────────────────
  describe("approvals and self-service", () => {
    let selfUser: TestUser;
    let self: ApiClient;
    const PROFILE_CHANGES = "/api/self-service/profile-changes";
    const address = (line1: string) => ({ line1, city: "Bengaluru", state: "Karnataka", postalCode: "560001", country: "India" });

    beforeAll(async () => {
      const boss = await createEmployee(tenant, { name: `Audit Boss ${tenant.marker}` });
      const subject = await createEmployee(tenant, { name: `Audit Requester ${tenant.marker}`, managerId: boss.id });
      ({ user: selfUser } = await createUser(tenant, Role.Employee, { employee: subject }));
      self = client(selfUser);
      await publishChain(tenant, "profile_change", [{ kind: "role", roleCode: "hr_admin" }]);
    }, LONG_TEST_MS);

    it("profile change submit, send back and resubmit write profile_change.submit, approval.send_back and profile_change.resubmit", async () => {
      let since = new Date();
      const submitted = await self.post<{ item: { id: string; requestId: string } }>(PROFILE_CHANGES, {
        kind: "address",
        currentAddress: address("12 Audit Road"),
        permanentAddress: null,
      });
      expect(submitted.status, submitted.text).toBe(201);
      const { id: changeId, requestId } = submitted.body.item;
      // The service writes recordType "ProfileChange" (the registry's resource column says "ProfileChangeRequest").
      await expectAuditRow({ action: "profile_change.submit", tenantId: tenant.id, actorUserId: selfUser.id, recordType: "ProfileChange", recordId: changeId }, since);

      since = new Date();
      const sentBack = await hr.post(`/api/approvals/${requestId}/send-back`, { comment: "Correct the building number" });
      expect(sentBack.status, sentBack.text).toBe(200);
      const sentRow = await expectAuditRow(
        { action: "approval.send_back", tenantId: tenant.id, actorUserId: hrUser.id, recordType: "ApprovalRequest", recordId: requestId },
        since,
      );
      expect(sentRow.reason).toBe("Correct the building number");

      since = new Date();
      const resubmitted = await self.post(`${PROFILE_CHANGES}/${changeId}/resubmit`, {
        kind: "address",
        currentAddress: address("14 Audit Road"),
        permanentAddress: null,
      });
      expect(resubmitted.status, resubmitted.text).toBe(200);
      await expectAuditRow({ action: "profile_change.resubmit", tenantId: tenant.id, actorUserId: selfUser.id, recordType: "ProfileChange", recordId: changeId }, since);
    });

    it("POST /api/approvals/:id/withdraw writes approval.withdraw", async () => {
      const submitted = await self.post<{ item: { requestId: string } }>(PROFILE_CHANGES, { kind: "legal_name", name: `Audit Legal Name ${tenant.marker}` });
      expect(submitted.status, submitted.text).toBe(201);
      const { requestId } = submitted.body.item;
      const since = new Date();
      const withdrawn = await self.post(`/api/approvals/${requestId}/withdraw`, {});
      expect(withdrawn.status, withdrawn.text).toBe(200);
      await expectAuditRow({ action: "approval.withdraw", tenantId: tenant.id, actorUserId: selfUser.id, recordType: "ApprovalRequest", recordId: requestId }, since);
    });
  });

  describe("approval chain configuration", () => {
    // Its own tenant, so the generic chain's versions here are the only ones.
    let chainTenant: TestTenant;
    let chainHrUser: TestUser;
    let chainHr: ApiClient;
    let staffId: string;
    const CHAINS = "/api/approvals/chains";

    beforeAll(async () => {
      chainTenant = await createTenant({ timezone: "Asia/Kolkata" });
      const boss = await createEmployee(chainTenant, { name: "Chain Boss" });
      const staff = await createEmployee(chainTenant, { name: "Chain Staff", managerId: boss.id });
      await createUser(chainTenant, Role.Manager, { employee: boss });
      staffId = staff.id;
      ({ user: chainHrUser } = await createUser(chainTenant, Role.Hr));
      chainHr = client(chainHrUser);
      await publishChain(chainTenant, GENERIC_SOURCE, [{ kind: "reporting_manager", level: 1 }], { effectiveFrom: "2020-01-01" });
      await publishChain(chainTenant, GENERIC_SOURCE, [{ kind: "role", roleCode: "hr_admin" }], { effectiveFrom: "2021-01-01" });
    }, LONG_TEST_MS);

    it("POST /api/approvals/chains/:type/rollback writes approval_chain.rollback on the new version", async () => {
      const since = new Date();
      const response = await chainHr.post<{ chain: { version: number } }>(`${CHAINS}/${GENERIC_SOURCE}/rollback`, {
        version: 1,
        effectiveFrom: "2022-01-01",
        changeReason: "Back to the manager-only chain",
        requesterEmployeeId: staffId,
        payload: {},
      });
      expect(response.status, response.text).toBe(200);
      expect(response.body.chain.version).toBe(3);
      const restored = await ownerPrisma.approvalChain.findFirstOrThrow({ where: { tenantId: chainTenant.id, requestType: GENERIC_SOURCE, version: 3 } });
      await expectAuditRow(
        { action: "approval_chain.rollback", tenantId: chainTenant.id, actorUserId: chainHrUser.id, recordType: "ApprovalChain", recordId: restored.id },
        since,
      );
    });

    it("POST /api/approvals/chains/:type/draft writes approval_chain.draft_save", async () => {
      const since = new Date();
      const response = await chainHr.post<{ draft: { id: string } }>(`${CHAINS}/${GENERIC_SOURCE}/draft`, {
        steps: [{ kind: "reporting_manager", level: 1 }],
        changeReason: "Draft for the audit test",
      });
      expect(response.status, response.text).toBe(200);
      await expectAuditRow(
        { action: "approval_chain.draft_save", tenantId: chainTenant.id, actorUserId: chainHrUser.id, recordType: "ApprovalChain", recordId: response.body.draft.id },
        since,
      );
    });
  });
});
