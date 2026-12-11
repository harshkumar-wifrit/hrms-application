import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createEmployeeTree, createTenant, createUser, grantRole, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

// Bounded, scoped employee search for the attendance register and punch review filters
// (`GET /api/attendance/filter-options`, `GET /api/attendance/review/filter-options`). Each describe block is an isolated
// tenant, so the markers in names and codes never collide across tests.

type Choices = { employees: { id: string; name: string; code: string }[]; employeesTruncated: boolean };

let server: TestServer;
const RANGE = "from=2026-12-01&to=2026-12-10";

const seedNamed = async (tenant: TestTenant, name: string) => createEmployee(tenant, { name });

describe("attendance employee search (bounded, scoped, tenant-isolated)", { timeout: 120_000 }, () => {
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("matches by name and by employee code, case-insensitively", async () => {
    const tenant = await createTenant();
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const ada = await seedNamed(tenant, `Ada ${tenant.marker}`);
    await seedNamed(tenant, `Grace ${tenant.marker}`);
    const code = (await ownerPrisma.employee.findUniqueOrThrow({ where: { id: ada.id }, select: { code: true } })).code;

    const byName = await client.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${encodeURIComponent(`ada ${tenant.marker}`.toLowerCase())}`);
    expect(byName.status).toBe(200);
    expect(byName.body.employees.map((item) => item.id)).toEqual([ada.id]);

    const byCode = await client.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${encodeURIComponent(code.toLowerCase())}`);
    expect(byCode.body.employees.map((item) => item.id)).toEqual([ada.id]);
  });

  it("returns at most `limit` rows and says whether more matches exist (server cap of 100)", async () => {
    const tenant = await createTenant();
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    // A term only these three carry: HR's own employee record ("Person <suffix> <marker>") also contains the tenant marker,
    // and HR's company-wide reach rightly includes it.
    const term = `Bounded${tenant.marker}`;
    for (const letter of ["Alpha", "Beta", "Gamma"]) await seedNamed(tenant, `${letter} ${term}`);

    const bounded = await client.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${term}&limit=2`);
    expect(bounded.body.employees).toHaveLength(2);
    expect(bounded.body.employeesTruncated).toBe(true);

    const all = await client.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${term}&limit=10`);
    expect(all.body.employees).toHaveLength(3);
    expect(all.body.employeesTruncated).toBe(false);
  });

  it("rejects a limit above the server maximum and an over-long query", async () => {
    const tenant = await createTenant();
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));

    const tooMany = await client.get(`/api/attendance/filter-options?${RANGE}&limit=101`);
    expect(tooMany.status).toBe(400);
    const tooLong = await client.get(`/api/attendance/filter-options?${RANGE}&q=${"x".repeat(101)}`);
    expect(tooLong.status).toBe(400);
  });

  it("keeps a chosen employee in the list even when the search does not match them", async () => {
    const tenant = await createTenant();
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const chosen = await seedNamed(tenant, `Chosen ${tenant.marker}`);

    const response = await client.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=nomatch-${tenant.marker}&employeeId=${chosen.id}`);

    expect(response.body.employees.map((item) => item.id)).toEqual([chosen.id]);
  });

  it("never returns another tenant's employee, even for an exact name", async () => {
    const mine = await createTenant();
    const theirs = await createTenant();
    const hr = (await createUser(mine, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    await seedNamed(theirs, `Foreign ${theirs.marker}`);

    const response = await client.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${encodeURIComponent(`Foreign ${theirs.marker}`)}`);

    expect(response.status).toBe(200);
    expect(response.body.employees).toEqual([]);
  });

  it("applies the same bounded search on the punch-review route (attendance:approve)", async () => {
    const tenant = await createTenant();
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    await seedNamed(tenant, `Review ${tenant.marker}`);

    const response = await client.get<Choices>(`/api/attendance/review/filter-options?${RANGE}&q=${tenant.marker}&limit=1`);

    expect(response.status).toBe(200);
    expect(response.body.employees).toHaveLength(1);
  });

  it("refuses the picker to a grant of `self` alone (an ordinary employee), on both routes", async () => {
    // The Employee template holds attendance:read at `self` (spec 55: everyone sees their own days, at /me/days). The
    // filter-options routes are the register's and punch review's directory picker, so `self` alone is a 403 there, as on
    // the employees directory — never a list holding only the caller.
    const tenant = await createTenant();
    const { user } = await createUser(tenant, Role.Employee);
    const client = createClient(server.baseUrl, tokenFor(user));
    await seedNamed(tenant, `Colleague ${tenant.marker}`);

    const response = await client.get(`/api/attendance/filter-options?${RANGE}&q=anyone`);
    expect(response.status).toBe(403);
    expect((await client.get(`/api/attendance/review/filter-options?${RANGE}`)).status).toBe(403);
    // Their own attendance stays readable through self-service.
    expect((await client.get(`/api/attendance/me/days?${RANGE}`)).status).toBe(200);
  });

  it("gives a manager only their reporting chain, and a department-scoped HR Executive only their department", async () => {
    const tenant = await createTenant();
    const tree = await createEmployeeTree(tenant);
    const manager = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Manager, { employee: tree.manager })).user));
    const teamIds = (await manager.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${tenant.marker}&limit=100`)).body.employees.map((item) => item.id);
    expect(teamIds).toEqual(expect.arrayContaining([tree.direct.id, tree.indirect.id]));
    expect(teamIds).not.toContain(tree.top.id);
    expect(teamIds).not.toContain(tree.outsider.id);
    // Punch review follows attendance:approve, which the Manager template also gives at team.
    const reviewIds = (await manager.get<Choices>(`/api/attendance/review/filter-options?${RANGE}&q=${tenant.marker}&limit=100`)).body.employees.map((item) => item.id);
    expect(reviewIds).not.toContain(tree.outsider.id);

    const department = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Search department ${tenant.marker}` } });
    const inside = await createEmployee(tenant, { name: `Inside ${tenant.marker}`, departmentId: department.id });
    const executiveUser = await createUser(tenant, Role.Hr, { templates: [] });
    await grantRole(tenant, executiveUser.user.id, "hr_executive", { scopeDepartmentId: department.id });
    const executive = createClient(server.baseUrl, tokenFor(executiveUser.user));
    const scoped = await executive.get<Choices>(`/api/attendance/filter-options?${RANGE}&q=${tenant.marker}&limit=100`);
    expect(scoped.status).toBe(200);
    expect(scoped.body.employees.map((item) => item.id)).toEqual([inside.id]);
  });

  it("refuses the picker after an individual Deny of attendance:read, on the next request", async () => {
    const tenant = await createTenant();
    const hr = await createUser(tenant, Role.Hr);
    const client = createClient(server.baseUrl, tokenFor(hr.user));
    expect((await client.get(`/api/attendance/filter-options?${RANGE}`)).status).toBe(200);
    const admin = await createUser(tenant, Role.TenantAdmin);
    await ownerPrisma.userPermissionOverride.create({ data: { tenantId: tenant.id, userId: hr.user.id,
      permission: "attendance:read", effect: "deny", reason: "Search regression", createdBy: admin.user.id } });
    expect((await client.get(`/api/attendance/filter-options?${RANGE}`)).status).toBe(403);
  });
});
