// Spec 25 — the role model (PLT-004, MGR-003; PRD §7 rules 3 and 8), against real Postgres. The permission
// matrix for the four old roles is in permissions.int.test.ts (the "before and after"); the cross-tenant and RLS
// sides of the three new tables are in the generated sweeps (isolation / rls / tenant-scope). This file is the
// behaviour: scoped roles, the union of several roles, "a change applies on the next request", nobody raising
// their own permissions, and the rules for scope targets.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { resolveAccess } from "../lib/access/access.js";
import { can, resolvedGrant } from "../lib/access/rbac.js";
import { ROLE_TEMPLATES } from "../lib/access/role-templates.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  changeManager,
  cleanupCreated,
  createEmployee,
  createEmployeeTree,
  createPlatformAdmin,
  createTenant,
  createUser,
  deleteTenants,
  grantRole,
  snapshotTenant,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { employeeBody } from "../test-support/route-cases.js";
import { inTenant } from "../test-support/tenant-context.js";

const CORE_HR = "/api/core-hr";
const SETTINGS = "/api/settings";
const LIST = `${CORE_HR}/employees?pageSize=100&status=all`;
const rand = (): string => randomBytes(4).toString("hex");
const REASON = "Integration test";

type Listed = { items: { id: string }[] };
type UserRoleResponse = { item: { id: string; roleCode: string; scopeDepartmentId: string | null } };

describe("PLT-004 / MGR-003 role model", () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let admin: ApiClient;
  let adminUser: TestUser;
  const extraTenantIds: string[] = [];

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient =>
    createClient(server.baseUrl, tokenFor({ id: user.id, tenantId: user.tenantId, role: user.role }));

  const ids = async (who: ApiClient): Promise<string[]> => {
    const response = await who.get<Listed>(LIST);
    expect(response.status, response.text).toBe(200);
    return response.body.items.map((item) => item.id);
  };

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant();
    b = await createTenant();
    adminUser = (await createUser(a, Role.TenantAdmin)).user;
    admin = client(adminUser);
  });

  afterAll(async () => {
    await server?.close();
    await deleteTenants(extraTenantIds);
    await cleanupCreated();
  });

  // ── Seeding ──────────────────────────────────────────────────────────────────────────────────
  describe("the 13 templates", () => {
    it("PLT-004 every tenant has its own copy of each template, grants and all, and the tenant's first admin holds Super Admin", async () => {
      const platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
      const slug = `roles-${rand()}`;
      const response = await platform.post<{ tenant: { id: string } }>("/api/tenants", {
        name: `Roles Co ${slug}`,
        slug,
        timezone: "Asia/Kolkata",
        adminName: "First Admin",
        adminEmail: `admin-${slug}@roles.test.example`,
        modules: [{ moduleCode: "core_hr", startsAt: "2026-01-01", endsAt: "2027-01-01" }],
      });
      expect(response.status, response.text).toBe(201);
      const tenantId = response.body.tenant.id;
      extraTenantIds.push(tenantId);

      const roles = await ownerPrisma.roleDefinition.findMany({ where: { tenantId }, include: { grants: true } });
      expect(roles.map((role) => role.code).sort()).toEqual(ROLE_TEMPLATES.map((template) => template.code).sort());
      expect(roles.every((role) => role.isSystem && role.status === "active")).toBe(true);
      for (const template of ROLE_TEMPLATES) {
        const stored = roles.find((role) => role.code === template.code)!;
        expect(
          stored.grants.map((grant) => `${grant.permission}=${grant.scope}`).sort(),
          template.code,
        ).toEqual(template.grants.map((grant) => `${grant.permission}=${grant.scope}`).sort());
        expect(stored.grants.every((grant) => grant.tenantId === tenantId)).toBe(true);
      }

      const adminLogin = await ownerPrisma.user.findFirstOrThrow({ where: { tenantId } });
      const held = await ownerPrisma.userRole.findMany({ where: { userId: adminLogin.id }, include: { role: true } });
      expect(held.map((row) => row.role.code)).toEqual(["super_admin"]);
    });

    it("every login created through the factories holds exactly the template its primary role maps to", async () => {
      const expected: [Role, string][] = [
        [Role.TenantAdmin, "super_admin"],
        [Role.Hr, "hr_admin"],
        [Role.Manager, "manager"],
        [Role.Employee, "employee"],
      ];
      for (const [role, code] of expected) {
        const { user } = await createUser(a, role);
        const held = await ownerPrisma.userRole.findMany({ where: { userId: user.id }, include: { role: true } });
        expect(held.map((row) => row.role.code), role).toEqual([code]);
      }
    });
  });

  // ── Scoped roles ─────────────────────────────────────────────────────────────────────────────
  describe("an HR Executive scoped to one department", () => {
    let deptX: { id: string };
    let deptY: { id: string };
    let inX: { id: string; code: string; name: string; email: string | null; legalEntityId: string };
    let inY: { id: string; code: string; name: string; email: string | null; legalEntityId: string };
    let exec: ApiClient;

    beforeAll(async () => {
      deptX = await ownerPrisma.department.create({ data: { tenantId: a.id, name: `Dept X ${rand()}` } });
      deptY = await ownerPrisma.department.create({ data: { tenantId: a.id, name: `Dept Y ${rand()}` } });
      inX = await createEmployee(a, { departmentId: deptX.id });
      inY = await createEmployee(a, { departmentId: deptY.id });
      const { user } = await createUser(a, Role.Hr, { templates: [] });
      await grantRole(a, user.id, "hr_executive", { scopeDepartmentId: deptX.id });
      exec = client(user);
    });

    it("sees only that department's employees, and another department's id is a 404", async () => {
      const visible = await ids(exec);
      expect(visible).toContain(inX.id);
      expect(visible).not.toContain(inY.id);

      expect((await exec.get(`${CORE_HR}/employees/${inX.id}`)).status).toBe(200);
      expect((await exec.get(`${CORE_HR}/employees/${inY.id}`)).status).toBe(404);
      expect((await exec.get(`${CORE_HR}/employees/${inY.id}/audit`)).status).toBe(404);
    });

    it("can edit inside the department, but another department's employee is a 404 and cannot be moved in or out", async () => {
      const rename = await exec.patch<ErrorBody>(
        `${CORE_HR}/employees/${inX.id}`,
        employeeBody(inX, { departmentId: deptX.id, name: `Renamed ${rand()}` }),
      );
      expect(rename.status, rename.text).toBe(200);

      const elsewhere = await exec.patch(`${CORE_HR}/employees/${inY.id}`, employeeBody(inY, { departmentId: deptX.id }));
      expect(elsewhere.status).toBe(404);
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: inY.id } })).departmentId).toBe(deptY.id);

      // A move is a transfer event (spec 35): out of the department is outside the writer's scope.
      const moveOut = await exec.post<ErrorBody>(`${CORE_HR}/employees/${inX.id}/events`, {
        type: "transfer",
        effectiveDate: "2025-06-01",
        reason: "Move out",
        changes: { departmentId: deptY.id },
      });
      expect(moveOut.status).toBe(403);
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: inX.id } })).departmentId).toBe(deptX.id);
    });

    it("can hire into the department but not outside it", async () => {
      const body = (departmentId: string | null) =>
        employeeBody({ code: `HX-${rand()}`, name: "New Hire", email: null, legalEntityId: a.legalEntityId }, { departmentId });

      expect((await exec.post(`${CORE_HR}/employees`, body(deptX.id))).status).toBe(201);
      expect((await exec.post(`${CORE_HR}/employees`, body(deptY.id))).status).toBe(403);
      expect((await exec.post(`${CORE_HR}/employees`, body(null))).status).toBe(403);
    });

    it("has only the grants of the role: no settings, no roles, no org structure", async () => {
      for (const path of [`${SETTINGS}/company`, `${SETTINGS}/roles`, `${CORE_HR}/departments`]) {
        expect((await exec.get(path)).status, path).toBe(403);
      }
    });
  });

  describe("a branch- or entity-scoped assignment reaches the matching placement", () => {
    it("a role targeted at a branch sees that branch's employees only", async () => {
      const branch = await ownerPrisma.branch.create({ data: { tenantId: a.id, legalEntityId: a.legalEntityId, name: `Br ${rand()}` } });
      const other = await ownerPrisma.branch.create({ data: { tenantId: a.id, legalEntityId: a.legalEntityId, name: `Br ${rand()}` } });
      const inBranch = await createEmployee(a, { branchId: branch.id });
      const inOther = await createEmployee(a, { branchId: other.id });
      const { user } = await createUser(a, Role.Hr, { templates: [] });
      await grantRole(a, user.id, "hr_executive", { scopeBranchId: branch.id });

      const visible = await ids(client(user));

      expect(visible).toContain(inBranch.id);
      expect(visible).not.toContain(inOther.id);
    });
  });

  // ── Multi-role union, applied on the next request ────────────────────────────────────────────
  describe("a user holding several roles", () => {
    it("MGR-003 gets the union, and a revoke applies on the very next request with no re-login", async () => {
      const tree = await createEmployeeTree(a);
      const deptHeadDept = await ownerPrisma.department.create({ data: { tenantId: a.id, name: `Dept H ${rand()}` } });
      const inDept = await createEmployee(a, { departmentId: deptHeadDept.id });
      const { user } = await createUser(a, Role.Manager, { employee: tree.manager });
      const multi = client(user); // one token, used for every request below — never refreshed

      const before = await ids(multi);
      expect(before).toEqual(expect.arrayContaining([tree.direct.id, tree.indirect.id]));
      expect(before).not.toContain(inDept.id);

      const assigned = await admin.post<UserRoleResponse>(`${SETTINGS}/users/${user.id}/roles`, {
        roleId: a.roleIds.department_head,
        scopeDepartmentId: deptHeadDept.id,
        reason: REASON,
      });
      expect(assigned.status, assigned.text).toBe(201);
      expect(assigned.body.item).toMatchObject({ roleCode: "department_head", scopeDepartmentId: deptHeadDept.id });

      const union = await ids(multi);
      expect(union).toEqual(expect.arrayContaining([tree.direct.id, tree.indirect.id, inDept.id]));
      expect(union).not.toContain(tree.top.id); // the manager's own manager is in neither role's reach

      const revoked = await admin.post(`${SETTINGS}/users/${user.id}/roles/${assigned.body.item.id}/revoke`, { reason: REASON });
      expect(revoked.status, revoked.text).toBe(200);

      const after = await ids(multi);
      expect(after).toEqual(expect.arrayContaining([tree.direct.id, tree.indirect.id]));
      expect(after).not.toContain(inDept.id);
    });

    it("resolveAccess is the union: the widest scope, with every contributing reach kept", async () => {
      const dept = await ownerPrisma.department.create({ data: { tenantId: a.id, name: `Dept U ${rand()}` } });
      const { user } = await createUser(a, Role.Manager); // manager template
      await grantRole(a, user.id, "department_head", { scopeDepartmentId: dept.id });
      await grantRole(a, user.id, "auditor");

      const access = await inTenant(a.id, () => resolveAccess(user.id));

      expect(can(access, "employee:read")).toBe("all"); // auditor
      expect(can(access, "leave:approve")).toBe("department"); // manager's team and department head's department
      expect(resolvedGrant(access, "leave:approve")).toMatchObject({ team: true, departmentIds: [dept.id] });
      expect(can(access, "settings:manage")).toBe("none"); // nobody gave it
    });

    it("a deactivated role stops counting on the next request", async () => {
      const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: a.id, code: `custom-${rand()}`, name: "Directory reader" } });
      await ownerPrisma.roleGrant.create({ data: { tenantId: a.id, roleId: role.id, permission: "employee:read", scope: "all" } });
      const { user } = await createUser(a, Role.Employee, { templates: [] });
      await ownerPrisma.userRole.create({ data: { tenantId: a.id, userId: user.id, roleId: role.id, grantedBy: "system" } });
      const reader = client(user);

      expect((await reader.get(LIST)).status).toBe(200);

      await ownerPrisma.roleDefinition.update({ where: { id: role.id }, data: { status: "inactive" } });
      expect((await reader.get(LIST)).status).toBe(403);

      await ownerPrisma.roleDefinition.update({ where: { id: role.id }, data: { status: "active" } });
      expect((await reader.get(LIST)).status).toBe(200);
    });
  });

  describe("the reporting chain is live (PRD §7 rule 3)", () => {
    it("MGR-003 `team` follows a manager change on the next request", async () => {
      const tree = await createEmployeeTree(a);
      const { user } = await createUser(a, Role.Manager, { employee: tree.manager });
      const manager = client(user);

      expect(await ids(manager)).toEqual(expect.arrayContaining([tree.direct.id, tree.indirect.id]));
      expect((await manager.get(`${CORE_HR}/employees/${tree.indirect.id}`)).status).toBe(200);

      // HR moves `direct` (and with them `indirect`) under someone else — a new primary reporting line (spec 35).
      await changeManager(tree.direct.id, tree.outsider.id, "2025-01-01");

      const after = await ids(manager);
      expect(after).not.toContain(tree.direct.id);
      expect(after).not.toContain(tree.indirect.id);
      expect((await manager.get(`${CORE_HR}/employees/${tree.direct.id}`)).status).toBe(404);
      expect((await manager.get(`${CORE_HR}/employees/${tree.indirect.id}`)).status).toBe(404);
    });
  });

  // ── Nobody raises their own permissions ──────────────────────────────────────────────────────
  describe("self-escalation", () => {
    it("assigning yourself a role is a 409, and so is taking one of your own away", async () => {
      const own = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: adminUser.id } });
      const before = await ownerPrisma.userRole.count({ where: { userId: adminUser.id } });

      const assign = await admin.post<ErrorBody>(`${SETTINGS}/users/${adminUser.id}/roles`, { roleId: a.roleIds.auditor, reason: REASON });
      expect(assign.status).toBe(409);
      expect(assign.body.error.code).toBe("CONFLICT");

      expect((await admin.post(`${SETTINGS}/users/${adminUser.id}/roles/${own.id}/revoke`, { reason: REASON })).status).toBe(409);
      expect(await ownerPrisma.userRole.count({ where: { userId: adminUser.id } })).toBe(before);
    });

    it("editing a grant on a role you hold is a 409 and changes nothing", async () => {
      const superAdminGrants = await ownerPrisma.roleGrant.findMany({ where: { roleId: a.roleIds.super_admin }, orderBy: { id: "asc" } });

      const response = await admin.patch<ErrorBody>(`${SETTINGS}/roles/${a.roleIds.super_admin}/grants`, {
        grants: [{ permission: "audit:export", scope: "none" }],
        reason: REASON,
      });

      expect(response.status).toBe(409);
      expect(await ownerPrisma.roleGrant.findMany({ where: { roleId: a.roleIds.super_admin }, orderBy: { id: "asc" } })).toEqual(superAdminGrants);
    });

    it("another admin can edit that role's grants, and the holder feels it on their next request", async () => {
      const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: a.id, code: `edit-${rand()}`, name: "Editable" } });
      await ownerPrisma.roleGrant.create({ data: { tenantId: a.id, roleId: role.id, permission: "employee:read", scope: "all" } });
      const { user } = await createUser(a, Role.Employee, { templates: [] });
      await ownerPrisma.userRole.create({ data: { tenantId: a.id, userId: user.id, roleId: role.id, grantedBy: "system" } });
      const holder = client(user);
      expect((await holder.get(LIST)).status).toBe(200);

      const edit = await admin.patch(`${SETTINGS}/roles/${role.id}/grants`, { grants: [{ permission: "employee:read", scope: "none" }], reason: REASON });
      expect(edit.status, edit.text).toBe(200);

      expect((await holder.get(LIST)).status).toBe(403);
      const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: role.id, action: "role.update_grants" } });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.diff).toEqual({ "employee:read": { from: "all", to: "none" } });
    });
  });

  // ── Scope targets ────────────────────────────────────────────────────────────────────────────
  describe("scope targets are validated on assignment", () => {
    let target: TestUser;
    let dept: { id: string };

    beforeAll(async () => {
      target = (await createUser(a, Role.Employee)).user;
      dept = await ownerPrisma.department.create({ data: { tenantId: a.id, name: `Dept T ${rand()}` } });
    });

    const assign = (body: Record<string, unknown>) => admin.post<ErrorBody>(`${SETTINGS}/users/${target.id}/roles`, { reason: REASON, ...body });

    it("a role that needs a target, given none, is a 400 — and so is giving two", async () => {
      const none = await assign({ roleId: a.roleIds.hr_executive });
      expect(none.status).toBe(400);
      expect(none.body.error.code).toBe("VALIDATION_ERROR");

      const two = await assign({ roleId: a.roleIds.hr_executive, scopeDepartmentId: dept.id, scopeEntityId: a.legalEntityId });
      expect(two.status).toBe(400);
      expect(await ownerPrisma.userRole.count({ where: { userId: target.id, roleId: a.roleIds.hr_executive } })).toBe(0);
    });

    it("a target on a role that is not limited to part of the company is a 400", async () => {
      const response = await assign({ roleId: a.roleIds.manager, scopeDepartmentId: dept.id });
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("scopeDepartmentId");
    });

    it("another tenant's department, branch or legal entity as the target is a 400, never a quiet success", async () => {
      const foreignDept = await ownerPrisma.department.create({ data: { tenantId: b.id, name: `Foreign ${rand()}` } });
      const foreignBranch = await ownerPrisma.branch.create({ data: { tenantId: b.id, legalEntityId: b.legalEntityId, name: `Foreign ${rand()}` } });

      for (const body of [
        { roleId: a.roleIds.hr_executive, scopeDepartmentId: foreignDept.id },
        { roleId: a.roleIds.hr_executive, scopeBranchId: foreignBranch.id },
        { roleId: a.roleIds.hr_executive, scopeEntityId: b.legalEntityId },
      ]) {
        expect((await assign(body)).status, JSON.stringify(body)).toBe(400);
      }
      expect(await ownerPrisma.userRole.count({ where: { userId: target.id } })).toBe(1); // only the backfilled employee role
    });

    it("a valid target is accepted, and assigning the same role and target again is a 409", async () => {
      const first = await assign({ roleId: a.roleIds.hr_executive, scopeDepartmentId: dept.id });
      expect(first.status, first.text).toBe(201);

      const again = await assign({ roleId: a.roleIds.hr_executive, scopeDepartmentId: dept.id });
      expect(again.status).toBe(409);
    });

    it("every change writes an audit row naming who, what and the target", async () => {
      const rows = await ownerPrisma.auditLog.findMany({
        where: { recordId: target.id, action: "user_role.assign" },
        orderBy: { createdAt: "asc" },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tenantId: a.id, actorUserId: adminUser.id });
      expect(rows[0]!.diff).toEqual({ role: { from: null, to: "hr_executive" }, scopeDepartmentId: { from: null, to: dept.id } });
    });
  });

  // ── Other tenants ────────────────────────────────────────────────────────────────────────────
  describe("another tenant's roles", () => {
    it("PLT-004 B's role id, user id, assignment id and role grants are all 404, and B is untouched", async () => {
      const bUser = (await createUser(b, Role.Employee)).user;
      const bAssignment = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: bUser.id } });
      const mine = (await createUser(a, Role.Employee)).user;
      const before = await snapshotTenant(b.id);

      const results = await Promise.all([
        admin.post(`${SETTINGS}/users/${mine.id}/roles`, { roleId: b.roleIds.recruiter, reason: REASON }),
        admin.post(`${SETTINGS}/users/${bUser.id}/roles`, { roleId: a.roleIds.recruiter, reason: REASON }),
        admin.post(`${SETTINGS}/users/${bUser.id}/roles/${bAssignment.id}/revoke`, { reason: REASON }),
        admin.post(`${SETTINGS}/users/${mine.id}/roles/${bAssignment.id}/revoke`, { reason: REASON }),
        admin.patch(`${SETTINGS}/roles/${b.roleIds.recruiter}/grants`, { grants: [{ permission: "employee:read", scope: "all" }], reason: REASON }),
      ]);

      for (const response of results) {
        expect(response.status, response.text).toBe(404);
        expect(response.text).not.toContain(b.id);
      }
      expect(await snapshotTenant(b.id)).toBe(before);
    });

    it("the roles listing holds this tenant's roles and nobody else's", async () => {
      const response = await admin.get<{ roles: { id: string }[] }>(`${SETTINGS}/roles`);

      expect(response.status).toBe(200);
      const listed = response.body.roles.map((role) => role.id);
      expect(listed).toEqual(expect.arrayContaining(Object.values(a.roleIds)));
      expect(listed).not.toEqual(expect.arrayContaining(Object.values(b.roleIds)));
      const owners = await ownerPrisma.roleDefinition.findMany({ where: { id: { in: listed } }, select: { tenantId: true } });
      expect(new Set(owners.map((row) => row.tenantId))).toEqual(new Set([a.id]));
    });

    it("a tenantId in the body is ignored: the assignment lands in the caller's tenant", async () => {
      const mine = (await createUser(a, Role.Employee)).user;

      const response = await admin.post<UserRoleResponse>(`${SETTINGS}/users/${mine.id}/roles`, {
        roleId: a.roleIds.recruiter,
        tenantId: b.id,
        reason: REASON,
      });

      expect(response.status, response.text).toBe(201);
      const stored = await ownerPrisma.userRole.findUniqueOrThrow({ where: { id: response.body.item.id } });
      expect(stored.tenantId).toBe(a.id);
    });
  });

  // ── The employee role, and old tokens ────────────────────────────────────────────────────────
  describe("the employee role", () => {
    it("is refused on the employees directory by its grants, and still has a session of its own", async () => {
      const { user, employee } = await createUser(a, Role.Employee);
      const own = client(user);

      expect((await own.get(LIST)).status).toBe(403);
      // Spec 34: `self` opens the caller's own record (and only that one), not the directory.
      expect((await own.get(`${CORE_HR}/employees/${employee!.id}`)).status).toBe(200);
      expect((await own.get("/api/auth/me")).status).toBe(200);

      const access = await inTenant(a.id, () => resolveAccess(user.id));
      expect(can(access, "employee:read")).toBe("self");
      expect(can(access, "attendance:read")).toBe("self");
    });
  });

  describe("tokens carry no authority", () => {
    it("a token minted before the migration, with the primary role in its payload, still works — and grants only what the user's roles do", async () => {
      const { user } = await createUser(a, Role.Hr);
      // Exactly the pre-migration shape: { userId, tenantId, role }. Nothing about roles in it.
      const old = createClient(server.baseUrl, tokenFor({ id: user.id, tenantId: a.id, role: Role.Hr }));

      expect((await old.get(LIST)).status).toBe(200);
      expect((await old.get(`${SETTINGS}/company`)).status).toBe(403);
    });

    it("a token claiming a higher role than the user holds gets nothing extra", async () => {
      const { user } = await createUser(a, Role.Hr);
      const lying = createClient(server.baseUrl, tokenFor({ id: user.id, tenantId: a.id, role: Role.TenantAdmin }));

      expect((await lying.get(`${SETTINGS}/roles`)).status).toBe(403);
      expect((await lying.get(`${SETTINGS}/company`)).status).toBe(403);
    });

    it("a login whose roles were all taken away can still sign in but reaches nothing", async () => {
      const { user } = await createUser(a, Role.Hr, { templates: [] });
      const bare = client(user);

      expect((await bare.get("/api/auth/me")).status).toBe(200);
      expect((await bare.get(LIST)).status).toBe(403);
      expect((await bare.get(`${CORE_HR}/departments`)).status).toBe(403);
    });
  });
});
