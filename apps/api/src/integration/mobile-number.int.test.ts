// Mobile number add/update (EMP-006 / SSP-001 / PRD §6.5), against real Postgres. HR saves it through the Personal &
// contact section (`PUT .../personal`, `employee:write`, scope-checked). The employee saves their own through the
// self-service route, which is gated by the same personal write permission, not by being the employee: with that
// permission `none` the route answers 403 and the number stays read-only. Covers: who may write, a number in an invalid
// format, another tenant's record, the duplicate warning, revoke and restore, unrelated fields left alone, and the audit row.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type EmployeeDetail } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const EMPLOYEES = "/api/core-hr/employees";
const SELF_PHONE = "/api/self-service/phone";
const INDIAN = "+91 98450 12345";
const UK = "+44 20 7946 0958";
const NEW = "+91 99887 66554";
// UK is the colleague's number: saving it on the subject is a duplicate warning.

type Detail = { item: EmployeeDetail & { canEdit: { personal: boolean } } };
type ErrorResponse = { error: { code: string; message: string; field?: string; details?: { matches?: unknown[] } } };
const LONG_TEST_MS = 120_000;

describe("mobile number add and update (EMP-006 / SSP-001)", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let otherTenant: TestTenant;
  let subjectId: string;
  let writerId: string;
  let writerAssignmentRoleId: string;
  let hr: ApiClient;
  let auditor: ApiClient;
  let self: ApiClient;
  let writer: ApiClient;
  let outsiderHr: ApiClient;
  let unlinkedHr: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    otherTenant = await createTenant();
    const subject = await createEmployee(tenant, { name: "Mobile Subject" });
    subjectId = subject.id;
    const colleague = await createEmployee(tenant, { name: "Mobile Colleague" });
    await ownerPrisma.employee.update({ where: { id: colleague.id }, data: { phone: UK } });
    const client = (user: { id: string; tenantId: string | null; role: Role }) => createClient(server.baseUrl, tokenFor(user));
    const hrUser = await createUser(tenant, Role.Hr);
    hr = client(hrUser.user);
    auditor = client((await createUser(tenant, Role.Employee, { templates: ["auditor"] })).user);
    // `self` is the plain employee role: its personal write is `none`, so it may read its own number but not change it.
    self = client((await createUser(tenant, Role.Employee, { employee: subject })).user);
    // `writer` is an ordinary employee (the Employee template: read at `self`, personal write `none`) who also holds
    // personal write at `self` through a custom role (what Settings makes when the toggle is set to Self).
    const writerEmployee = await createEmployee(tenant, { name: "Mobile Writer" });
    writerId = writerEmployee.id;
    const writerUser = await createUser(tenant, Role.Employee, { employee: writerEmployee });
    const selfWrite = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `selfwrite_${Date.now()}`, name: "Self writer", status: "active" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: selfWrite.id, permission: "employee:write", scope: "self" } });
    writerAssignmentRoleId = selfWrite.id;
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: writerUser.user.id, roleId: selfWrite.id, grantedBy: hrUser.user.id } });
    writer = client(writerUser.user);
    outsiderHr = client((await createUser(otherTenant, Role.Hr)).user);
    // HR's full personal write, but no employee record of its own: the self-service number has nothing to change.
    unlinkedHr = client((await createUser(tenant, Role.Hr, { withEmployee: false })).user);
  }, LONG_TEST_MS);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const personalPath = (id: string) => `${EMPLOYEES}/${id}/personal`;
  const storedPhone = async (id: string) => (await ownerPrisma.employee.findUniqueOrThrow({ where: { id }, select: { phone: true } })).phone;

  it("HR adds a mobile number to an employee who has none, and the record shows it", async () => {
    const response = await hr.request<Detail>("PUT", personalPath(subjectId), { body: { phone: INDIAN } });
    expect(response.status, response.text).toBe(200);
    expect(response.body.item.phone).toBe(INDIAN);
    const audit = await ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, recordId: subjectId, action: "employee.personal_update" } });
    expect(audit.some((row) => JSON.stringify(row.diff).includes("98450 12345"))).toBe(true);
  });

  it("HR updates an existing number and the new one is what the record returns", async () => {
    const response = await hr.request<Detail>("PUT", personalPath(subjectId), { body: { phone: NEW } });
    expect(response.status, response.text).toBe(200);
    expect(response.body.item.phone).toBe(NEW);
  });

  it("a save that does not send a phone leaves the number alone (wizard and other sections)", async () => {
    const response = await hr.request<Detail>("PUT", personalPath(subjectId), { body: { nationality: "British" } });
    expect(response.status, response.text).toBe(200);
    expect(response.body.item.phone).toBe(NEW);
  });

  it("a blank phone clears the number", async () => {
    const response = await hr.request<Detail>("PUT", personalPath(subjectId), { body: { phone: "", nationality: "British" } });
    expect(response.status, response.text).toBe(200);
    expect(response.body.item.phone).toBeNull();
    await hr.request<Detail>("PUT", personalPath(subjectId), { body: { phone: INDIAN, nationality: "British" } });
  });

  it("an invalid number is a 400 on the phone field, and nothing is saved", async () => {
    for (const bad of ["98450-abc", "+91 12", "9845 0123 4567 8901 2345", "+9+1 98450 12345"]) {
      const response = await hr.request<ErrorResponse>("PUT", personalPath(subjectId), { body: { phone: bad } });
      expect(response.status, bad).toBe(400);
      expect(response.body.error.field, bad).toBe("phone");
    }
    const current = await hr.request<Detail>("GET", `${EMPLOYEES}/${subjectId}`);
    expect(current.body.item.phone).toBe(INDIAN);
  });

  it("a read-only user cannot change the mobile number", async () => {
    const response = await auditor.request<ErrorResponse>("PUT", personalPath(subjectId), { body: { phone: NEW } });
    expect(response.status).toBe(403);
    const current = await hr.request<Detail>("GET", `${EMPLOYEES}/${subjectId}`);
    expect(current.body.item.phone).toBe(INDIAN);
  });

  it("another tenant's HR user gets a 404 for this employee, never a write", async () => {
    const response = await outsiderHr.request<ErrorResponse>("PUT", personalPath(subjectId), { body: { phone: NEW } });
    expect(response.status).toBe(404);
  });

  it("a number another employee already uses is a duplicate warning, saved only with a reason", async () => {
    const first = await hr.request<ErrorResponse>("PUT", personalPath(subjectId), { body: { phone: UK } });
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe("DUPLICATE_SUSPECTED");
    const acknowledged = await hr.request<Detail>("PUT", personalPath(subjectId), {
      body: { phone: UK, acknowledgeDuplicate: true, duplicateReason: "Shared family phone" },
    });
    expect(acknowledged.status, acknowledged.text).toBe(200);
    expect(acknowledged.body.item.phone).toBe(UK);
  });

  it("an employee whose personal write is none gets 403 on their own number, and the stored number stays", async () => {
    const before = await storedPhone(subjectId);
    const response = await self.request<ErrorResponse>("PATCH", SELF_PHONE, { body: { phone: NEW } });
    expect(response.status).toBe(403);
    expect(await storedPhone(subjectId)).toBe(before);
  });

  it("the same employee still reads their own number, and the record says they cannot edit it", async () => {
    const own = await self.request<Detail>("GET", `${EMPLOYEES}/${subjectId}`);
    expect(own.status).toBe(200);
    expect(own.body.item.isSelf).toBe(true);
    expect(own.body.item.canEdit.personal).toBe(false);
    expect(own.body.item.phone).toBe(await storedPhone(subjectId));
  });

  it("an employee with personal write at self adds and updates their own number, and it appears on their record", async () => {
    const add = await writer.request("PATCH", SELF_PHONE, { body: { phone: INDIAN } });
    expect(add.status, add.text).toBe(204);
    const update = await writer.request("PATCH", SELF_PHONE, { body: { phone: NEW } });
    expect(update.status).toBe(204);
    const own = await writer.request<Detail>("GET", `${EMPLOYEES}/${writerId}`);
    expect(own.body.item.phone).toBe(NEW);
    expect(own.body.item.canEdit.personal).toBe(true);
  });

  it("the self-service number is rejected when malformed, and the stored one stays", async () => {
    const response = await writer.request<ErrorResponse>("PATCH", SELF_PHONE, { body: { phone: "call me" } });
    expect(response.status).toBe(400);
    expect(await storedPhone(writerId)).toBe(NEW);
  });

  it("the self-service number is refused for a login with no employee record in this tenant, and nothing changes", async () => {
    const before = await storedPhone(subjectId);
    const auditBefore = await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "employee.phone_self_update" } });
    const response = await unlinkedHr.request<ErrorResponse>("PATCH", SELF_PHONE, { body: { phone: NEW } });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
    expect(await storedPhone(subjectId)).toBe(before);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "employee.phone_self_update" } })).toBe(auditBefore);
  });

  it("the self-writer cannot change another employee's number through the personal section", async () => {
    const before = await storedPhone(subjectId);
    const response = await writer.request<ErrorResponse>("PUT", personalPath(subjectId), { body: { phone: INDIAN } });
    expect(response.status).toBe(404);
    expect(await storedPhone(subjectId)).toBe(before);
  });

  it("revoking personal write removes the self-service number, and restoring it brings it back", async () => {
    await ownerPrisma.roleGrant.deleteMany({ where: { roleId: writerAssignmentRoleId, permission: "employee:write" } });
    const revoked = await writer.request<ErrorResponse>("PATCH", SELF_PHONE, { body: { phone: INDIAN } });
    expect(revoked.status).toBe(403);
    expect(await storedPhone(writerId)).toBe(NEW);
    expect((await writer.request<Detail>("GET", `${EMPLOYEES}/${writerId}`)).body.item.canEdit.personal).toBe(false);

    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: writerAssignmentRoleId, permission: "employee:write", scope: "self" } });
    const restored = await writer.request("PATCH", SELF_PHONE, { body: { phone: INDIAN } });
    expect(restored.status, restored.text).toBe(204);
    expect(await storedPhone(writerId)).toBe(INDIAN);
  });
});
