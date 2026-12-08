import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { todayInTimeZone } from "../lib/dates.js";
import { policyScopeFor } from "../modules/employee-groups/service.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const GROUPS = "/api/settings/employee-groups";
const TODAY = todayInTimeZone("UTC");

type Group = { id: string; code: string; name: string; status: string; memberCount: number };
type Membership = { membershipId: string; employeeId: string; effectiveFrom: string; effectiveTo: string | null; state: string };

type Company = { tenant: TestTenant; hr: ApiClient; employee: ApiClient; audit: (action: string) => Promise<number> };

describe("Spec 50 employee groups", { timeout: 300_000 }, () => {
  let server: TestServer;

  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  const company = async (): Promise<Company> => {
    const tenant = await createTenant();
    const hr = (await createUser(tenant, Role.Hr)).user;
    const employee = (await createUser(tenant, Role.Employee)).user;
    return {
      tenant,
      hr: createClient(server.baseUrl, tokenFor(hr)),
      employee: createClient(server.baseUrl, tokenFor(employee)),
      audit: (action) => ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action } }),
    };
  };

  const createGroup = async (client: ApiClient, code: string, name = code): Promise<Group> => {
    const response = await client.post<{ item: Group }>(GROUPS, { code, name });
    expect(response.status, response.text).toBe(201);
    return response.body.item;
  };

  const assignment = (employeeIds: string[], effectiveFrom = "2026-01-01", effectiveTo: string | null = null) => ({
    employeeIds, effectiveFrom, effectiveTo, changeReason: "Spec 50 group assignment test",
  });

  it("gates group management, scopes data to the tenant, and audits create and deactivate", async () => {
    const a = await company();
    const b = await company();
    const foreignGroup = await createGroup(b.hr, "FOREIGN", "Foreign group");
    expect((await a.employee.get(GROUPS)).status).toBe(403);
    expect((await a.hr.get<{ items: Group[] }>(GROUPS)).body.items).toEqual([]);
    expect((await a.hr.get(`${GROUPS}/${foreignGroup.id}/history`)).status).toBe(404);

    const group = await createGroup(a.hr, "SALES", "Sales group");
    expect(group.code).toBe("SALES");
    expect((await a.hr.post<ErrorBody>(GROUPS, { code: "sales", name: "Duplicate code" })).status).toBe(409);
    expect(await a.audit("employee_group.created")).toBe(1);
    expect((await a.hr.patch<{ item: Group }>(`${GROUPS}/${group.id}`, { name: "Updated sales group" })).body.item.name).toBe("Updated sales group");
    expect(await a.audit("employee_group.updated")).toBe(1);
    const deactivated = await a.hr.post<{ item: Group }>(`${GROUPS}/${group.id}/deactivate`, { changeReason: "No longer in use" });
    expect(deactivated.body.item.status).toBe("inactive");
    expect(await a.audit("employee_group.deactivated")).toBe(1);
    const reactivated = await a.hr.post<{ item: Group }>(`${GROUPS}/${group.id}/reactivate`, { changeReason: "Group is in use again" });
    expect(reactivated.body.item.status).toBe("active");
    expect(await a.audit("employee_group.reactivated")).toBe(1);
  });

  it("searches active employees, filters by existing org fields, bulk assigns, transfers with history, and removes by date", async () => {
    const c = await company();
    const branch = await ownerPrisma.branch.create({ data: { tenantId: c.tenant.id, legalEntityId: c.tenant.legalEntityId, name: `Mumbai ${c.tenant.marker}` } });
    const department = await ownerPrisma.department.create({ data: { tenantId: c.tenant.id, name: `Sales ${c.tenant.marker}` } });
    const one = await createEmployee(c.tenant, { branchId: branch.id, departmentId: department.id, name: `Alex ${c.tenant.marker}` });
    const two = await createEmployee(c.tenant, { branchId: branch.id, departmentId: department.id, name: `Sam ${c.tenant.marker}` });
    const other = await createEmployee(c.tenant, { name: `Other ${c.tenant.marker}` });
    const first = await createGroup(c.hr, "OPS", "Operations");
    const next = await createGroup(c.hr, "SALES", "Sales");
    const search = await c.hr.get<{ items: { id: string; branchId: string | null; departmentId: string | null }[] }>(
      `${GROUPS}/employee-options?departmentId=${department.id}&branchId=${branch.id}`,
    );
    expect(search.body.items.map((item) => item.id).sort()).toEqual([one.id, two.id].sort());
    expect(search.body.items.every((item) => item.branchId === branch.id && item.departmentId === department.id)).toBe(true);

    const assigned = await c.hr.post<{ assigned: number; transferred: number }>(`${GROUPS}/${first.id}/members`, assignment([one.id, two.id]));
    expect(assigned.body).toEqual({ assigned: 2, transferred: 0 });
    expect(await c.audit("employee_group.members_assigned")).toBe(1);
    const transferDate = "2026-06-01";
    const transferred = await c.hr.post<{ assigned: number; transferred: number }>(`${GROUPS}/${next.id}/members`, assignment([one.id], transferDate));
    expect(transferred.body).toEqual({ assigned: 1, transferred: 1 });
    expect(await inTenant(c.tenant.id, () => policyScopeFor(one.id, "2026-05-31"))).toMatchObject({ groupId: first.id });
    expect(await inTenant(c.tenant.id, () => policyScopeFor(one.id, transferDate))).toMatchObject({ groupId: next.id });
    expect((await inTenant(c.tenant.id, () => policyScopeFor(other.id, transferDate))).groupId).toBeNull();
    expect(await c.audit("employee_group.members_transferred")).toBe(1);

    const members = await c.hr.get<{ items: Membership[] }>(`${GROUPS}/${next.id}/members`);
    const member = members.body.items.find((item) => item.employeeId === one.id)!;
    const removed = await c.hr.post(`${GROUPS}/${next.id}/members/${member.membershipId}/end`, {
      effectiveFrom: "2026-07-01", changeReason: "Role changed",
    });
    expect(removed.status).toBe(200);
    const history = await c.hr.get<{ memberships: Membership[]; audit: { action: string; reason: string | null }[] }>(`${GROUPS}/${next.id}/history`);
    expect(history.body.memberships.find((item) => item.membershipId === member.membershipId)).toMatchObject({ effectiveTo: "2026-06-30", state: "ended" });
    expect(history.body.audit.some((item) => item.action === "employee_group.member_removed" && item.reason === "Role changed")).toBe(true);
    expect(await c.audit("employee_group.member_removed")).toBe(1);
  });

  it("enforces non-overlapping memberships in PostgreSQL and retains cancelled and historical ranges", async () => {
    const c = await company();
    const employee = await createEmployee(c.tenant);
    const first = await createGroup(c.hr, "AA", "Group A");
    const second = await createGroup(c.hr, "BB", "Group B");
    const firstRow = await ownerPrisma.employeeGroupMembership.create({ data: {
      tenantId: c.tenant.id, employeeId: employee.id, groupId: first.id,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), assignedBy: "system",
    } });
    await expect(ownerPrisma.employeeGroupMembership.create({ data: {
      tenantId: c.tenant.id, employeeId: employee.id, groupId: second.id,
      effectiveFrom: new Date("2026-06-01T00:00:00.000Z"), assignedBy: "system",
    } })).rejects.toThrow(/EmployeeGroupMembership_no_overlap|conflicting key value violates exclusion/i);
    await ownerPrisma.employeeGroupMembership.update({ where: { id: firstRow.id }, data: { effectiveTo: new Date("2026-05-31T00:00:00.000Z") } });
    await expect(ownerPrisma.employeeGroupMembership.create({ data: {
      tenantId: c.tenant.id, employeeId: employee.id, groupId: second.id,
      effectiveFrom: new Date("2026-06-01T00:00:00.000Z"), assignedBy: "system",
    } })).resolves.toBeTruthy();
    const history = await c.hr.get<{ memberships: Membership[] }>(`${GROUPS}/${first.id}/history`);
    expect(history.body.memberships[0]).toMatchObject({ effectiveFrom: "2026-01-01", effectiveTo: "2026-05-31", state: "ended" });
  });

  it("retains an inactive group's effective policy until the membership ends", async () => {
    const c = await company();
    const employee = await createEmployee(c.tenant);
    const group = await createGroup(c.hr, "INACTIVE", "Inactive group");
    await c.hr.post(`${GROUPS}/${group.id}/members`, assignment([employee.id], TODAY));
    expect((await inTenant(c.tenant.id, () => policyScopeFor(employee.id, TODAY))).groupId).toBe(group.id);
    await c.hr.post(`${GROUPS}/${group.id}/deactivate`, { changeReason: "Test deactivation" });
    expect((await inTenant(c.tenant.id, () => policyScopeFor(employee.id, TODAY))).groupId).toBe(group.id);
    expect((await c.hr.get<{ memberships: Membership[] }>(`${GROUPS}/${group.id}/history`)).body.memberships).toMatchObject([{ state: "current" }]);
  });
});
