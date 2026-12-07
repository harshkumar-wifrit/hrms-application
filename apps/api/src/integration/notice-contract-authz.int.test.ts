import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { createEmployee, createTenant, createUser, cleanupCreated, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

/**
 * Contract notice overrides are an HR decision about someone else's contract. An ordinary employee reads their own
 * applicable term (read-only). Nobody changes their own official employment record or contract term, whatever their
 * grant reaches. Authorised HR (`employee:write` on another person) keeps create, update and remove, all audited.
 */
describe("Contract notice authority and own-record protection", { timeout: 120_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let subjectId: string;
  let subjectClient: ApiClient;
  let selfWriterClient: ApiClient;
  let selfWriterEmployeeId: string;
  let hrClient: ApiClient;
  let hrEmployeeId: string;
  let managerClient: ApiClient;
  let outsiderClient: ApiClient;
  let teamNoticeClient: ApiClient;
  let teamNoticeUserId: string;
  let teamWriterClient: ApiClient;
  let bossId: string;
  let writerReportId: string;
  let costCentreId: string;

  const doPut = (client: ApiClient, path: string, body: unknown) => client.request("PUT", path, { body });
  const override = (id: string) => `/api/resignations/employees/${id}/notice-override`;
  const auditRows = (recordId: string) => ownerPrisma.auditLog.findMany({ where: { recordId, action: "employee.notice_override_update" } });
  const storedOverride = async (id: string) => (await ownerPrisma.employee.findUniqueOrThrow({ where: { id }, select: { noticePeriodOverride: true } })).noticePeriodOverride;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    const other = await createTenant();
    const boss = await createEmployee(tenant, { name: "Notice manager" });
    const subject = await createEmployee(tenant, { name: "Notice subject", managerId: boss.id });
    subjectId = subject.id;
    const subjectUser = await createUser(tenant, Role.Employee, { employee: subject });
    const selfWriterEmployee = await createEmployee(tenant, { name: "Self writer", managerId: boss.id });
    selfWriterEmployeeId = selfWriterEmployee.id;
    const hr = await createUser(tenant, Role.Hr);
    hrEmployeeId = hr.employee!.id;
    const manager = await createUser(tenant, Role.Manager, { employee: boss });
    const outsider = await createUser(other, Role.Hr);

    // A manager whose custom role gives generic `employee:write` over their reporting line (team scope), and nothing else
    // that touches contract terms. This is the grant that must not set a direct report's notice.
    const writerBoss = await createEmployee(tenant, { name: "Team writer manager" });
    writerReportId = (await createEmployee(tenant, { name: "Team writer report", managerId: writerBoss.id })).id;
    const teamWriter = await createUser(tenant, Role.Employee, { employee: writerBoss, templates: [] });
    const teamWriteRole = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `teamwrite_${Date.now()}`, name: "Team writer", status: "active" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: teamWriteRole.id, permission: "employee:write", scope: "team" } });
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: teamWriter.user.id, roleId: teamWriteRole.id, grantedBy: hr.user.id } });

    // The same reporting line, but with the notice-term authority (`resignation:manage`, team scope): a positive control.
    // Each login links to one employee, so the notice holder is a separate manager with their own report.
    const noticeBoss = await createEmployee(tenant, { name: "Team notice manager" });
    const teamNotice = await createUser(tenant, Role.Employee, { employee: noticeBoss, templates: [] });
    const teamNoticeRole = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `teamnotice_${Date.now()}`, name: "Team notice", status: "active" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: teamNoticeRole.id, permission: "resignation:manage", scope: "team" } });
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: teamNotice.user.id, roleId: teamNoticeRole.id, grantedBy: hr.user.id } });
    teamWriterClient = createClient(server.baseUrl, tokenFor(teamWriter.user));
    teamNoticeClient = createClient(server.baseUrl, tokenFor(teamNotice.user));
    teamNoticeUserId = teamNotice.user.id;
    bossId = noticeBoss.id;

    // A custom role whose only write is `employee:write` at `self`: the generic self-write that must not be honoured.
    const selfWriter = await createUser(tenant, Role.Employee, { employee: selfWriterEmployee, templates: [] });
    const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `selfwrite_${Date.now()}`, name: "Self writer", status: "active" } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: role.id, permission: "employee:write", scope: "self" } });
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: selfWriter.user.id, roleId: role.id, grantedBy: hr.user.id } });

    const costCentre = await ownerPrisma.costCentre.create({ data: { tenantId: tenant.id, code: `CC-${Date.now()}`, name: "Notice cost centre" } });
    costCentreId = costCentre.id;

    await ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType: "notice_period", scopeType: "none", scopeId: "", version: 1,
      status: "active", effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
      config: { schemaVersion: 1, probation: { length: 15, unit: "days" }, confirmed: { length: 60, unit: "days" } },
      changeReason: "Test notice", createdBy: hr.user.id,
    } });

    const client = (u: typeof subjectUser.user) => createClient(server.baseUrl, tokenFor(u));
    subjectClient = client(subjectUser.user);
    selfWriterClient = client(selfWriter.user);
    hrClient = client(hr.user);
    managerClient = client(manager.user);
    outsiderClient = client(outsider.user);
  }, 120_000);

  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("lets an ordinary employee read their own applicable term, with the company default and its source", async () => {
    const response = await subjectClient.get<{ item: unknown }>("/api/resignations/mine/notice-term");
    expect(response.status, response.text).toBe(200);
    expect(response.body.item).toEqual({ duration: { length: 60, unit: "days" }, source: "policy", policyVersion: 1,
      companyDefault: { length: 60, unit: "days" }, override: null });
  });

  it("refuses an ordinary employee every write to their own contract notice, and stores nothing", async () => {
    const put = await doPut(subjectClient, override(subjectId), { duration: { length: 1, unit: "days" } });
    expect(put.status).toBe(403);
    expect(await storedOverride(subjectId)).toBeNull();
    expect((await subjectClient.get(override(subjectId))).status).toBe(403);
  });

  it("refuses an ordinary employee a write to another employee's notice", async () => {
    const put = await doPut(subjectClient, override(hrEmployeeId), { duration: { length: 1, unit: "days" } });
    expect(put.status).toBe(403);
    expect(await storedOverride(hrEmployeeId)).toBeNull();
  });

  it("refuses a manager without employee:write, so an override is not set from the reporting line", async () => {
    const put = await doPut(managerClient, override(subjectId), { duration: { length: 2, unit: "months" } });
    expect(put.status).toBe(403);
    expect(await storedOverride(subjectId)).toBeNull();
  });

  it("refuses a manager whose custom role has employee:write over their team: no read, no write, nothing stored", async () => {
    const put = await doPut(teamWriterClient, override(writerReportId), { duration: { length: 2, unit: "months" } });
    expect(put.status, put.text).toBe(403);
    expect((await teamWriterClient.get(override(writerReportId))).status).toBe(403);
    expect(await storedOverride(writerReportId)).toBeNull();
    expect(await auditRows(writerReportId)).toHaveLength(0);
  });

  it("lets a team-scoped notice-term holder set and read a direct report's override, audited with the actor", async () => {
    const report = await createEmployee(tenant, { name: "Team notice report", managerId: bossId });
    const put = await doPut(teamNoticeClient, override(report.id), { duration: { length: 30, unit: "days" } });
    expect(put.status, put.text).toBe(200);
    expect(await storedOverride(report.id)).toEqual({ length: 30, unit: "days" });
    const seen = await teamNoticeClient.get<{ item: { duration: unknown } }>(override(report.id));
    expect(seen.body.item.duration).toEqual({ length: 30, unit: "days" });
    const audit = await auditRows(report.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorUserId).toBe(teamNoticeUserId);
  });

  it("refuses a self-scoped employee:write holder any override of their own, and stores nothing", async () => {
    const put = await doPut(selfWriterClient, override(selfWriterEmployeeId), { duration: { length: 1, unit: "days" } });
    expect(put.status, put.text).toBe(403);
    expect(await storedOverride(selfWriterEmployeeId)).toBeNull();
    expect(await auditRows(selfWriterEmployeeId)).toHaveLength(0);
  });

  it("refuses HR a change to their own contract notice, even with employee:write over the whole tenant", async () => {
    const put = await doPut(hrClient, override(hrEmployeeId), { duration: { length: 1, unit: "days" } });
    expect(put.status, put.text).toBe(403);
    expect(await storedOverride(hrEmployeeId)).toBeNull();
  });

  // The self-scoped writer never reaches their own record on these routes (404, as before), so only "nothing changed" is
  // asserted for the PATCH. HR's whole-tenant scope does reach their own record, which is where the own-record rule bites.
  it("refuses HR a change to their own job record (cost centre), and changes nothing", async () => {
    const before = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: hrEmployeeId } });
    const response = await hrClient.patch(`/api/core-hr/employees/${hrEmployeeId}`, {
      name: before.name, code: before.code, legalEntityId: before.legalEntityId, joinedAt: before.joinedAt.toISOString().slice(0, 10),
      status: before.status, costCentreId, managerId: before.managerId, departmentId: before.departmentId,
      designationId: before.designationId, branchId: before.branchId,
    });
    expect(response.status, response.text).toBe(403);
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: hrEmployeeId } })).costCentreId).toBe(before.costCentreId);
  });

  it("refuses a self-scoped employee:write holder a change to their own job, and changes nothing", async () => {
    const before = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: selfWriterEmployeeId } });
    const response = await selfWriterClient.patch(`/api/core-hr/employees/${selfWriterEmployeeId}`, {
      name: before.name, code: before.code, legalEntityId: before.legalEntityId, joinedAt: before.joinedAt.toISOString().slice(0, 10),
      status: before.status, costCentreId, managerId: before.managerId, departmentId: before.departmentId,
      designationId: before.designationId, branchId: before.branchId,
    });
    expect([403, 404]).toContain(response.status);
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: selfWriterEmployeeId } })).costCentreId).toBe(before.costCentreId);
  });

  it("refuses HR an employment event on their own record", async () => {
    const response = await hrClient.post(`/api/core-hr/employees/${hrEmployeeId}/events`, {
      type: "designation_change", effectiveDate: new Date().toISOString().slice(0, 10), reason: "Self change attempt",
      changes: { designationId: "no-such-designation" },
    });
    expect(response.status, response.text).toBe(403);
  });

  it("refuses a self-scoped employee:write holder an employment event on their own record", async () => {
    const response = await selfWriterClient.post(`/api/core-hr/employees/${selfWriterEmployeeId}/events`, {
      type: "designation_change", effectiveDate: new Date().toISOString().slice(0, 10), reason: "Self change attempt",
      changes: { designationId: "no-such-designation" },
    });
    expect(response.status, response.text).toBe(403);
  });

  it("refuses another tenant's HR the notice of this tenant's employee (404, nothing changed)", async () => {
    const put = await doPut(outsiderClient, override(subjectId), { duration: { length: 1, unit: "months" } });
    expect(put.status).toBe(404);
    expect(await storedOverride(subjectId)).toBeNull();
  });

  it("lets authorised HR create, update and remove an override on another employee, each audited", async () => {
    const created = await doPut(hrClient, override(subjectId), { duration: { length: 3, unit: "months" } });
    expect(created.status, created.text).toBe(200);
    expect(await storedOverride(subjectId)).toEqual({ length: 3, unit: "months" });

    const updated = await doPut(hrClient, override(subjectId), { duration: { length: 45, unit: "days" } });
    expect(updated.status, updated.text).toBe(200);
    expect(await storedOverride(subjectId)).toEqual({ length: 45, unit: "days" });

    const seen = await hrClient.get<{ item: { duration: unknown } }>(override(subjectId));
    expect(seen.body.item.duration).toEqual({ length: 45, unit: "days" });

    const audit = await auditRows(subjectId);
    expect(audit).toHaveLength(2);
    expect(audit.map((row) => (row.diff as { noticePeriodOverride: { to: unknown } }).noticePeriodOverride.to)).toEqual([
      { length: 3, unit: "months" }, { length: 45, unit: "days" },
    ]);
  });

  it("shows the employee the override while it stands, then restores the company policy when HR removes it", async () => {
    const withOverride = await subjectClient.get<{ item: unknown }>("/api/resignations/mine/notice-term");
    expect(withOverride.body.item).toMatchObject({ duration: { length: 45, unit: "days" }, source: "contract", override: { length: 45, unit: "days" } });

    const removed = await doPut(hrClient, override(subjectId), { duration: null });
    expect(removed.status, removed.text).toBe(200);
    expect(await storedOverride(subjectId)).toBeNull();

    const restored = await subjectClient.get<{ item: unknown }>("/api/resignations/mine/notice-term");
    expect(restored.body.item).toMatchObject({ duration: { length: 60, unit: "days" }, source: "policy", override: null, companyDefault: { length: 60, unit: "days" } });

    const preview = await subjectClient.get<{ calculation: { duration: unknown; source: { kind: string } } }>("/api/resignations/preview");
    expect(preview.body.calculation).toMatchObject({ duration: { length: 60, unit: "days" }, source: { kind: "policy" } });

    expect(await auditRows(subjectId)).toHaveLength(3);
  });
});
