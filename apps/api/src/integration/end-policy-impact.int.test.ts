import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

// Spec 50 End Policy impact (PRD AC-03 / PLT-007): the counts, fallbacks, gaps and validation the administrator sees before
// confirming an end date. Expected counts are read back from the database, so the test does not assume a headcount.

const POLICIES = "/api/settings/policies";

type Impact = {
  endsOn: string;
  scopeLabel: string;
  affectedEmployees: number | null;
  webAttendanceEmployees: number | null;
  uncoveredFrom: string | null;
  uncoveredTo: string | null;
  warnings: string[];
  issues: string[];
};

describe("Spec 50 End Policy impact", { timeout: 300_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  const attendanceVersion = (tenant: TestTenant, adminId: string, options: {
    scopeType: "none" | "entity";
    scopeId?: string;
    from: string;
    status?: "active" | "superseded";
    to?: string;
    version?: number;
    webPunchEnabled: boolean;
    policyName: string;
  }) => ownerPrisma.policyVersion.create({
    data: {
      tenantId: tenant.id,
      policyType: "attendance_rules",
      scopeType: options.scopeType,
      scopeId: options.scopeId ?? "",
      version: options.version ?? 1,
      effectiveFrom: new Date(`${options.from}T00:00:00Z`),
      effectiveTo: options.to ? new Date(`${options.to}T00:00:00Z`) : null,
      config: { ...ATTENDANCE_RULES_DEFAULTS, policyName: options.policyName, webPunchEnabled: options.webPunchEnabled },
      status: options.status ?? "active",
      changeReason: options.policyName,
      createdBy: adminId,
      approvedBy: adminId,
    },
  });

  const periodVersion = (tenant: TestTenant, adminId: string, options: { scopeType: "none" | "entity"; scopeId?: string; from: string; policyName: string }) =>
    ownerPrisma.policyVersion.create({
      data: {
        tenantId: tenant.id,
        policyType: "attendance_period",
        scopeType: options.scopeType,
        scopeId: options.scopeId ?? "",
        version: 1,
        effectiveFrom: new Date(`${options.from}T00:00:00Z`),
        config: { ...ATTENDANCE_PERIOD_DEFAULTS, policyName: options.policyName },
        status: "active",
        changeReason: options.policyName,
        createdBy: adminId,
        approvedBy: adminId,
      },
    });

  const legalEntity = (tenant: TestTenant, name: string) =>
    ownerPrisma.legalEntity.create({ data: { tenantId: tenant.id, name: `${name} ${tenant.marker}` } });

  const activeEmployeesIn = (tenant: TestTenant, legalEntityId?: string) =>
    ownerPrisma.employee.count({ where: { tenantId: tenant.id, status: "active", ...(legalEntityId ? { legalEntityId } : {}) } });

  const impact = (client: ApiClient, versionId: string, effectiveFrom: string) =>
    client.get<Impact & ErrorBody>(`${POLICIES}/versions/${versionId}/end-impact?effectiveFrom=${effectiveFrom}`);

  it("counts every active employee who loses the company policy, and every one loses web attendance with no fallback", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const version = await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2026-01-01", webPunchEnabled: true, policyName: "Company rules" });
    await createEmployee(tenant);
    await createEmployee(tenant);
    await createEmployee(tenant, { status: "exited" });

    const response = await impact(client, version.id, "2027-01-01");
    expect(response.status, response.text).toBe(200);
    const active = await activeEmployeesIn(tenant);
    expect(response.body).toMatchObject({
      endsOn: "2026-12-31",
      scopeLabel: "Company-wide",
      affectedEmployees: active,
      webAttendanceEmployees: active,
      uncoveredFrom: "2027-01-01",
      uncoveredTo: null,
      issues: [],
    });
    expect(response.body.warnings[0]).toMatch(/may have no attendance policy from 1 January 2027/);
  });

  it("keeps employees covered by their own legal entity policy, so only the other entity's employees lose cover", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const entityB = await legalEntity(tenant, "Entity B");
    const companyVersion = await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2026-01-01", webPunchEnabled: true, policyName: "Company rules" });
    await attendanceVersion(tenant, hr.id, { scopeType: "entity", scopeId: entityB.id, from: "2026-01-01", webPunchEnabled: true, policyName: "Entity B rules" });
    await createEmployee(tenant);
    await createEmployee(tenant, { legalEntityId: entityB.id });
    await createEmployee(tenant, { legalEntityId: entityB.id });

    const response = await impact(client, companyVersion.id, "2027-01-01");
    expect(response.status, response.text).toBe(200);
    const onlyEntityA = await activeEmployeesIn(tenant, tenant.legalEntityId);
    expect(onlyEntityA).toBeGreaterThan(0);
    expect(response.body.affectedEmployees).toBe(onlyEntityA);
    expect(response.body.webAttendanceEmployees).toBe(onlyEntityA);
  });

  it("counts a web-attendance loss, not an uncovered employee, when the fallback has web attendance switched off", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const entityB = await legalEntity(tenant, "Entity B");
    await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2026-01-01", webPunchEnabled: false, policyName: "Company rules (no web)" });
    const entityVersion = await attendanceVersion(tenant, hr.id, { scopeType: "entity", scopeId: entityB.id, from: "2026-01-01", webPunchEnabled: true, policyName: "Entity B rules (web)" });
    await createEmployee(tenant, { legalEntityId: entityB.id });
    await createEmployee(tenant, { legalEntityId: entityB.id });

    const response = await impact(client, entityVersion.id, "2027-01-01");
    expect(response.status, response.text).toBe(200);
    expect(response.body.scopeLabel).toBe(`Legal entity Entity B ${tenant.marker}`);
    // The company policy still covers them, so nobody is uncovered, but web attendance goes.
    expect(response.body.affectedEmployees).toBe(0);
    expect(response.body.webAttendanceEmployees).toBe(await activeEmployeesIn(tenant, entityB.id));
    expect(response.body.webAttendanceEmployees).toBeGreaterThan(0);
    expect(response.body.warnings.join(" ")).toMatch(/may lose web attendance/);
    expect(response.body.uncoveredFrom).toBeNull();
  });

  it("refuses to end a superseded version, and ending the latest one leaves an open-ended gap", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    await createEmployee(tenant);
    const older = await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2026-01-01", to: "2027-02-28", status: "superseded", webPunchEnabled: true, policyName: "Older rules" });
    const latest = await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2027-03-01", version: 2, webPunchEnabled: true, policyName: "Latest rules" });

    const refused = await impact(client, older.id, "2027-01-01");
    expect(refused.status).toBe(200);
    expect(refused.body.issues).toEqual(["Only the latest published version can be ended."]);
    expect(refused.body.affectedEmployees).toBeNull();

    // Ending the latest version on 1 June 2027: nothing comes after it, so the gap runs open-ended.
    const ending = await impact(client, latest.id, "2027-06-01");
    expect(ending.status).toBe(200);
    expect(ending.body.affectedEmployees).toBe(await activeEmployeesIn(tenant));
    expect(ending.body.uncoveredFrom).toBe("2027-06-01");
    expect(ending.body.uncoveredTo).toBeNull();
  });

  it("validates the chosen end date and the version before counting anyone", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    await createEmployee(tenant);
    const version = await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2027-03-01", webPunchEnabled: true, policyName: "Rules" });

    // A date equal to today is not after today.
    const today = await impact(client, version.id, "2026-12-08");
    expect(today.body.issues.join(" ")).toMatch(/Choose a date after today/);
    expect(today.body.affectedEmployees).toBeNull();

    const onStart = await impact(client, version.id, "2027-03-01");
    expect(onStart.body.issues.join(" ")).toMatch(/Choose a date after this version started \(1 March 2027\)/);

    const malformed = await impact(client, version.id, "2027-13-45");
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("VALIDATION_ERROR");

    const notAttendance = await ownerPrisma.policyVersion.create({
      data: {
        tenantId: tenant.id, policyType: "employee_id_format", scopeType: "none", scopeId: "", version: 1,
        effectiveFrom: new Date("2027-03-01T00:00:00Z"), config: { schemaVersion: 1, prefix: "ISO", separator: "-", padLength: 4, startAt: 1 },
        status: "active", changeReason: "Not attendance", createdBy: hr.id, approvedBy: hr.id,
      },
    });
    const wrongType = await impact(client, notAttendance.id, "2027-06-01");
    expect(wrongType.status).toBe(409);
    expect(wrongType.body.error.code).toBe("CONFLICT");
  });

  it("refuses an employee who may not read the policy, and returns nothing about it", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const version = await attendanceVersion(tenant, hr.id, { scopeType: "none", from: "2026-01-01", webPunchEnabled: true, policyName: "Rules" });
    const employeeUser = (await createUser(tenant, Role.Employee)).user;
    const response = await impact(createClient(server.baseUrl, tokenFor(employeeUser)), version.id, "2027-01-01");
    expect(response.status).toBe(403);
    expect(response.text).not.toMatch(/affectedEmployees/);
  });

  it("reports a company period with no later period as uncovered, and an entity period over a company period as covered", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const entityB = await legalEntity(tenant, "Entity B");

    const alone = await periodVersion(tenant, hr.id, { scopeType: "none", from: "2026-01-01", policyName: "Company period" });
    const gap = await impact(client, alone.id, "2027-01-01");
    expect(gap.status).toBe(200);
    expect(gap.body.uncoveredFrom).toBe("2027-01-01");
    expect(gap.body.warnings[0]).toMatch(/No attendance period applies from 1 January 2027/);
    expect(gap.body.affectedEmployees).toBeNull();

    // An entity period ending while the company period still covers the entity: no gap.
    const entityPeriod = await periodVersion(tenant, hr.id, { scopeType: "entity", scopeId: entityB.id, from: "2026-01-01", policyName: "Entity B period" });
    const covered = await impact(client, entityPeriod.id, "2027-01-01");
    expect(covered.status).toBe(200);
    expect(covered.body.uncoveredFrom).toBeNull();
    expect(covered.body.warnings.join(" ")).toMatch(/Another attendance period applies after this one ends/);
  });
});
