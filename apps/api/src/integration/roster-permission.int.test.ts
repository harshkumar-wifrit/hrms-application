// Spec 49 / PLT-004 (roster permission contract): reading the roster needs `attendance:read`; `roster:assign` changes it and
// never reads it on its own. Covered against real Postgres: a role-based user and an individually granted one, both
// at the API. A `roster:assign` Allow with no `attendance:read` is refused on every roster read, and a read plus assign
// pair works. Nothing is granted automatically: the individual Allow is the only extra.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const R = "/api/roster";
const READS = [`${R}?date=2031-01-06`, `${R}/options`, `${R}/assignment-table`, `${R}/assignments?employeeId=x`];

describe("PLT-004 roster permission contract (spec 49)", { timeout: 300_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const grantIndividually = async (userId: string, permission: string) =>
    ownerPrisma.userPermissionOverride.create({
      data: { tenantId: tenant.id, userId, permission, effect: "allow", scope: "all", reason: "Roster permission probe", createdBy: "system" },
    });

  const expectNoRosterRead = async (client: ApiClient) => {
    for (const path of READS) expect((await client.get(path)).status, path).toBe(403);
  };

  it("role-based: a Department Head (read at department scope, no assign) reads the roster but cannot assign", async () => {
    const { user } = await createUser(tenant, Role.Manager);
    const client = createClient(server.baseUrl, tokenFor(user));
    expect((await client.get(`${R}?date=2031-01-06`)).status).toBe(200);
    const employee = await createEmployee(tenant);
    const assign = await client.post(`${R}/assignments`, { employeeId: employee.id, shiftId: "none", effectiveFrom: "2031-01-01" });
    expect(assign.status).toBe(403);
  });

  it("individual: roster:assign alone (no attendance:read from any role) is refused on every roster read", async () => {
    const { user } = await createUser(tenant, Role.Employee, { templates: [] });
    await grantIndividually(user.id, "roster:assign");
    const client = createClient(server.baseUrl, tokenFor(user));
    await expectNoRosterRead(client);
  });

  it("individual: attendance:read plus roster:assign can read the roster and reach the assign route", async () => {
    const { user } = await createUser(tenant, Role.Employee, { templates: [] });
    await grantIndividually(user.id, "attendance:read");
    await grantIndividually(user.id, "roster:assign");
    const client = createClient(server.baseUrl, tokenFor(user));
    expect((await client.get(`${R}?date=2031-01-06`)).status).toBe(200);
    expect((await client.get(`${R}/options`)).status).toBe(200);
    // Past the guard: an unknown shift is a 404/400, never 403.
    const employee = await createEmployee(tenant);
    const assign = await client.post(`${R}/assignments`, { employeeId: employee.id, shiftId: "none", effectiveFrom: "2031-01-01" });
    expect(assign.status).not.toBe(403);
  });

  it("individual: attendance:read alone reads the roster and cannot assign", async () => {
    const { user } = await createUser(tenant, Role.Employee, { templates: [] });
    await grantIndividually(user.id, "attendance:read");
    const client = createClient(server.baseUrl, tokenFor(user));
    expect((await client.get(`${R}?date=2031-01-06`)).status).toBe(200);
    const employee = await createEmployee(tenant);
    expect((await client.post(`${R}/assignments`, { employeeId: employee.id, shiftId: "none", effectiveFrom: "2031-01-01" })).status).toBe(403);
  });
});
