// Spec 26 — role administration (PLT-004; PRD §7 rules 2, 5, 6, 7, 8), against real Postgres: clone and edit
// roles, assign and revoke them, segregation of duties across a person's whole set of roles, deactivation,
// the last-Super-Admin rule, the reason on every audit row (and the audit row rolling back with the change),
// and the access review. The model itself (scopes, the union, "applies on the next request") is
// roles.int.test.ts; cross-tenant and RLS sweeps over the new routes are generated from the route manifest.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createTenant,
  createUser,
  snapshotTenant,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { withFailingAudit, type Injection } from "../test-support/failing-audit.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

const CORE_HR = "/api/core-hr";
const SETTINGS = "/api/settings";
const LIST = `${CORE_HR}/employees?pageSize=100&status=all`;
const REASON = "Quarterly access change";
const PAYROLL_PAIR = "payroll:prepare + payroll:approve";
const rand = (): string => randomBytes(4).toString("hex");

type RoleResponse = { item: { id: string; code: string; name: string; isSystem: boolean; status: string; basedOn: string | null; userCount: number } };
type UserRoleResponse = { item: { id: string; roleCode: string } };
type ReviewResponse = {
  items: {
    id: string;
    userId: string;
    roleName: string;
    sensitivePermissions: string[];
    lastConfirmedAt: string | null;
    lastConfirmedBy: string | null;
  }[];
};

describe("PLT-004 role administration", () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let admin: ApiClient;
  let adminUser: TestUser;

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient =>
    createClient(server.baseUrl, tokenFor({ id: user.id, tenantId: user.tenantId, role: user.role }));

  /** A custom role written straight to the database as the owner — no checks, no audit. */
  const customRole = async (
    tenant: TestTenant,
    grants: readonly (readonly [string, string])[],
    options: { name?: string; status?: "active" | "inactive" } = {},
  ) => {
    const suffix = rand();
    const role = await ownerPrisma.roleDefinition.create({
      data: { tenantId: tenant.id, code: `custom_${suffix}`, name: options.name ?? `Custom ${suffix}`, status: options.status ?? "active" },
    });
    for (const [permission, scope] of grants) {
      await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: role.id, permission, scope: scope as never } });
    }
    return role;
  };

  const give = (tenant: TestTenant, userId: string, roleId: string) =>
    ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId, roleId, grantedBy: "system" } });

  const bareUser = async (tenant: TestTenant, role: Role = Role.Employee) => (await createUser(tenant, role, { templates: [] })).user;

  const assign = (who: ApiClient, userId: string, body: Record<string, unknown>) =>
    who.post<UserRoleResponse & ErrorBody>(`${SETTINGS}/users/${userId}/roles`, { reason: REASON, ...body });

  const revoke = (who: ApiClient, userId: string, userRoleId: string, body: Record<string, unknown> = { reason: REASON }) =>
    who.post<ErrorBody>(`${SETTINGS}/users/${userId}/roles/${userRoleId}/revoke`, body);

  const rolesOf = (userId: string) => ownerPrisma.userRole.count({ where: { userId } });
  const audit = (recordId: string, action: string) => ownerPrisma.auditLog.findMany({ where: { recordId, action }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant();
    b = await createTenant();
    adminUser = (await createUser(a, Role.TenantAdmin)).user;
    admin = client(adminUser);
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── 1. Clone, edit, assign ───────────────────────────────────────────────────────────────────
  describe("clone, edit and assign a role", () => {
    it("PLT-004 a clone of HR Admin with one grant removed, assigned to someone, is felt on their very next request", async () => {
      const cloned = await admin.post<RoleResponse>(`${SETTINGS}/roles/${a.roleIds.hr_admin}/clone`, { name: `HR lite ${rand()}`, reason: REASON });
      expect(cloned.status, cloned.text).toBe(201);
      expect(cloned.body.item).toMatchObject({ isSystem: false, status: "active", basedOn: "hr_admin", userCount: 0 });
      const cloneId = cloned.body.item.id;

      // A copy of the template's grants — not a reference to them.
      const template = await ownerPrisma.roleGrant.findMany({ where: { roleId: a.roleIds.hr_admin } });
      const copied = await ownerPrisma.roleGrant.findMany({ where: { roleId: cloneId } });
      expect(copied.map((grant) => `${grant.permission}=${grant.scope}`).sort()).toEqual(template.map((grant) => `${grant.permission}=${grant.scope}`).sort());

      const edit = await admin.patch<RoleResponse>(`${SETTINGS}/roles/${cloneId}/grants`, {
        grants: [{ permission: "org:manage", scope: "none" }],
        reason: REASON,
      });
      expect(edit.status, edit.text).toBe(200);
      expect(await ownerPrisma.roleGrant.count({ where: { roleId: a.roleIds.hr_admin, permission: "org:manage" } })).toBe(1); // the template is untouched

      const holder = await bareUser(a, Role.Hr);
      const session = client(holder);
      expect((await session.get(LIST)).status).toBe(403);

      expect((await assign(admin, holder.id, { roleId: cloneId })).status).toBe(201);

      expect((await session.get(LIST)).status).toBe(200); // employee:read came with the clone
      expect((await session.get(`${CORE_HR}/departments`)).status).toBe(403); // org:manage did not
      const control = client((await createUser(a, Role.Hr)).user); // the unedited template still has it
      expect((await control.get(`${CORE_HR}/departments`)).status).toBe(200);
    });

    it("refuses a name another role already has, in any case", async () => {
      const name = `Taken ${rand()}`;
      expect((await admin.post(`${SETTINGS}/roles/${a.roleIds.employee}/clone`, { name, reason: REASON })).status).toBe(201);

      const again = await admin.post<ErrorBody>(`${SETTINGS}/roles/${a.roleIds.employee}/clone`, { name: name.toUpperCase(), reason: REASON });

      expect(again.status).toBe(400);
      expect(again.body.error.field).toBe("name");
    });

    it("an edit that would make a grant department-limited is refused while an assignment has no department", async () => {
      const role = await customRole(a, [["employee:read", "all"]]);
      const holder = await bareUser(a);
      await give(a, holder.id, role.id);

      const edit = await admin.patch<ErrorBody>(`${SETTINGS}/roles/${role.id}/grants`, {
        grants: [{ permission: "employee:read", scope: "department" }],
        reason: REASON,
      });

      expect(edit.status).toBe(409);
      expect(edit.body.error.message).toMatch(/no department, branch or legal entity set/);
      expect((await ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId: role.id } })).scope).toBe("all");
    });

    it("an edit that changes nothing writes nothing", async () => {
      const role = await customRole(a, [["report:view", "all"]]);

      const response = await admin.patch(`${SETTINGS}/roles/${role.id}/grants`, { grants: [{ permission: "report:view", scope: "all" }], reason: REASON });

      expect(response.status).toBe(200);
      expect(await audit(role.id, "role.update_grants")).toHaveLength(0);
    });

    it("the Users list shows every role a person holds, with the department a role is limited to", async () => {
      const dept = await ownerPrisma.department.create({ data: { tenantId: a.id, name: `Chip Dept ${rand()}` } });
      const user = await bareUser(a);
      expect((await assign(admin, user.id, { roleId: a.roleIds.employee })).status).toBe(201);
      expect((await assign(admin, user.id, { roleId: a.roleIds.department_head, scopeDepartmentId: dept.id })).status).toBe(201);

      const users = await admin.get<{ items: { id: string; roles: { roleCode: string; scope: string | null }[] }[] }>(`${SETTINGS}/users`);

      expect(users.status, users.text).toBe(200);
      expect(users.body.items.find((item) => item.id === user.id)?.roles).toEqual([
        expect.objectContaining({ roleCode: "department_head", scope: `Department · ${dept.name}` }),
        expect.objectContaining({ roleCode: "employee", scope: null }),
      ]);
    });
  });

  // ── 2 & 3. Segregation of duties ─────────────────────────────────────────────────────────────
  describe("segregation of duties (PRD §7 rules 2, 5, 8)", () => {
    it("PLT-004 two roles that are each fine alone are refused together, naming the pair, and nothing is assigned", async () => {
      const approver = await customRole(a, [["payroll:approve", "all"]]);
      const preparer = await bareUser(a);
      const approverUser = await bareUser(a);

      // Each alone is fine: payroll_admin to one person, the approver role to another.
      expect((await assign(admin, preparer.id, { roleId: a.roleIds.payroll_admin })).status).toBe(201);
      expect((await assign(admin, approverUser.id, { roleId: approver.id })).status).toBe(201);

      // Together they are not.
      const both = await assign(admin, preparer.id, { roleId: approver.id });
      expect(both.status).toBe(409);
      expect(both.body.error.message).toBe(`This would let one person both prepare and approve payroll (${PAYROLL_PAIR})`);
      expect(await rolesOf(preparer.id)).toBe(1);

      const other = await assign(admin, approverUser.id, { roleId: a.roleIds.payroll_admin });
      expect(other.status).toBe(409);
      expect(await rolesOf(approverUser.id)).toBe(1);
    });

    it("the same rule applies when a grant is edited: a holder's other roles count", async () => {
      const role = await customRole(a, [["report:view", "all"]]);
      const person = await bareUser(a);
      await give(a, person.id, a.roleIds.payroll_admin);
      await give(a, person.id, role.id);

      const edit = await admin.patch<ErrorBody>(`${SETTINGS}/roles/${role.id}/grants`, {
        grants: [{ permission: "payroll:approve", scope: "all" }],
        reason: REASON,
      });

      expect(edit.status).toBe(409);
      expect(edit.body.error.message).toContain(PAYROLL_PAIR);
      expect(await ownerPrisma.roleGrant.count({ where: { roleId: role.id, permission: "payroll:approve" } })).toBe(0);
      expect(await audit(role.id, "role.update_grants")).toHaveLength(0);
    });

    it("a role that holds both halves itself is refused, even with nobody in it", async () => {
      const role = await customRole(a, [["payroll:prepare", "all"]]);

      const edit = await admin.patch<ErrorBody>(`${SETTINGS}/roles/${role.id}/grants`, {
        grants: [{ permission: "payroll:approve", scope: "department" }],
        reason: REASON,
      });

      expect(edit.status).toBe(409);
      expect(edit.body.error.message).toContain(PAYROLL_PAIR);
    });

    it("the bank-detail pair is a rule too", async () => {
      const role = await customRole(a, [["bank_change:create", "all"]]);

      const edit = await admin.patch<ErrorBody>(`${SETTINGS}/roles/${role.id}/grants`, {
        grants: [{ permission: "bank_change:approve", scope: "all" }],
        reason: REASON,
      });

      expect(edit.status).toBe(409);
      expect(edit.body.error.message).toContain("bank_change:create + bank_change:approve");
    });

    it("an inactive role gives nothing, so it cannot make a conflict", async () => {
      const dormant = await customRole(a, [["payroll:approve", "all"]], { status: "inactive" });
      const person = await bareUser(a);
      await give(a, person.id, a.roleIds.payroll_admin);
      await give(a, person.id, dormant.id);

      const other = await customRole(a, [["report:view", "all"]]);
      expect((await assign(admin, person.id, { roleId: other.id })).status).toBe(201);
    });

    it("two conflicting assignments racing each other: exactly one wins", async () => {
      const approver = await customRole(a, [["payroll:approve", "all"]]);
      const person = await bareUser(a);

      const results = await Promise.all([
        assign(admin, person.id, { roleId: a.roleIds.payroll_admin }),
        assign(admin, person.id, { roleId: approver.id }),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
      expect(await rolesOf(person.id)).toBe(1);
    });
  });

  // ── 4. Deactivate ────────────────────────────────────────────────────────────────────────────
  describe("remove = deactivate", () => {
    it("PLT-004 a role two people hold is refused with the count; once they are reassigned it deactivates, and can come back", async () => {
      const role = await customRole(a, [["report:view", "all"]]);
      const u1 = await bareUser(a);
      const u2 = await bareUser(a);
      const first = await give(a, u1.id, role.id);
      const second = await give(a, u2.id, role.id);

      const blocked = await admin.post<ErrorBody>(`${SETTINGS}/roles/${role.id}/deactivate`, { reason: REASON });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error.message).toMatch(/^2 users still hold /);
      expect((await ownerPrisma.roleDefinition.findUniqueOrThrow({ where: { id: role.id } })).status).toBe("active");

      expect((await revoke(admin, u1.id, first.id)).status).toBe(200);
      expect((await revoke(admin, u2.id, second.id)).status).toBe(200);

      const done = await admin.post<RoleResponse>(`${SETTINGS}/roles/${role.id}/deactivate`, { reason: REASON });
      expect(done.status, done.text).toBe(200);
      expect(done.body.item.status).toBe("inactive");
      expect((await assign(admin, u1.id, { roleId: role.id })).status).toBe(400); // an inactive role cannot be given

      const back = await admin.post<RoleResponse>(`${SETTINGS}/roles/${role.id}/reactivate`, { reason: REASON });
      expect(back.status, back.text).toBe(200);
      expect((await assign(admin, u1.id, { roleId: role.id })).status).toBe(201);

      const rows = [...(await audit(role.id, "role.deactivate")), ...(await audit(role.id, "role.reactivate"))];
      expect(rows.map((row) => row.reason)).toEqual([REASON, REASON]);
    });

    it("a deactivated template cannot be a person's main role, and says how to fix it", async () => {
      const c = await createTenant();
      const owner = (await createUser(c, Role.TenantAdmin)).user;
      const ownerClient = client(owner);
      const target = (await createUser(c, Role.Employee)).user;

      expect((await ownerClient.post(`${SETTINGS}/roles/${c.roleIds.manager}/deactivate`, { reason: REASON })).status).toBe(200);
      const refused = await ownerClient.patch<ErrorBody>(`${SETTINGS}/users/${target.id}/role`, { role: "manager", reason: REASON });
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/Manager role is deactivated/);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: target.id } })).role).toBe("employee");

      expect((await ownerClient.post(`${SETTINGS}/roles/${c.roleIds.manager}/reactivate`, { reason: REASON })).status).toBe(200);
      expect((await ownerClient.patch(`${SETTINGS}/users/${target.id}/role`, { role: "manager", reason: REASON })).status).toBe(200);
    });
  });

  // ── 5. The last Super Admin ──────────────────────────────────────────────────────────────────
  describe("the company always keeps a Super Admin", () => {
    it("PLT-004 revoking the last Super Admin is refused; a disabled one does not count; with a second active one it goes through", async () => {
      const c = await createTenant();
      const only = (await createUser(c, Role.TenantAdmin)).user;
      // The acting admin manages roles through a custom role, so they are not themselves a Super Admin.
      const managerRole = await customRole(c, [["role:manage", "all"], ["role:assign", "all"]]);
      const manager = await bareUser(c, Role.Hr);
      await give(c, manager.id, managerRole.id);
      const asManager = client(manager);
      const assignment = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: only.id } });

      const last = await revoke(asManager, only.id, assignment.id);
      expect(last.status).toBe(409);
      expect(last.body.error.message).toMatch(/last Super Admin/);
      expect(await rolesOf(only.id)).toBe(1);

      const disabled = (await createUser(c, Role.TenantAdmin, { status: "disabled" })).user;
      expect((await revoke(asManager, only.id, assignment.id)).status).toBe(409); // a login that cannot sign in is not a safety net

      await ownerPrisma.user.update({ where: { id: disabled.id }, data: { status: "active" } });
      expect((await revoke(asManager, only.id, assignment.id)).status).toBe(200);
      expect(await rolesOf(only.id)).toBe(0);
    });

    it("moving the last Super Admin to another main role is refused too", async () => {
      const c = await createTenant();
      const only = (await createUser(c, Role.TenantAdmin)).user;
      // Super Admin alone holds settings:manage, so the acting admin here is a second login with a custom role carrying it.
      // Since fix 09 a main-role change is role administration too, so the role also carries role:assign and role:manage
      // (with settings:manage alone the change is now a 403 before the last-Super-Admin rule is reached).
      const helperRole = await customRole(c, [["settings:manage", "all"], ["role:assign", "all"], ["role:manage", "all"]]);
      const helper = await bareUser(c);
      await give(c, helper.id, helperRole.id);

      const refused = await client(helper).patch<ErrorBody>(`${SETTINGS}/users/${only.id}/role`, { role: "hr", reason: REASON });

      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/last Super Admin/);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: only.id } })).role).toBe("tenant_admin");
    });
  });

  // ── 6. Reason and audit ──────────────────────────────────────────────────────────────────────
  describe("every change carries a reason and writes one audit row", () => {
    it("PLT-004 assign, revoke, clone, edit and deactivate each write exactly one row, with the reason and the actor", async () => {
      const user = await bareUser(a);
      const assigned = await assign(admin, user.id, { roleId: a.roleIds.recruiter, reason: "Covering recruitment for Q4" });
      expect(assigned.status, assigned.text).toBe(201);
      const revoked = await revoke(admin, user.id, assigned.body.item.id, { reason: "Recruitment covered" });
      expect(revoked.status).toBe(200);

      const assignRows = await audit(user.id, "user_role.assign");
      const revokeRows = await audit(user.id, "user_role.revoke");
      expect(assignRows).toHaveLength(1);
      expect(revokeRows).toHaveLength(1);
      expect(assignRows[0]).toMatchObject({ tenantId: a.id, actorUserId: adminUser.id, reason: "Covering recruitment for Q4" });
      expect(assignRows[0]!.diff).toEqual({ role: { from: null, to: "recruiter" } });
      expect(revokeRows[0]).toMatchObject({ actorUserId: adminUser.id, reason: "Recruitment covered" });
      expect(revokeRows[0]!.diff).toEqual({ role: { from: "recruiter", to: null } });

      const cloned = await admin.post<RoleResponse>(`${SETTINGS}/roles/${a.roleIds.recruiter}/clone`, { name: `Audited ${rand()}`, reason: "New hiring track" });
      const roleId = cloned.body.item.id;
      await admin.patch(`${SETTINGS}/roles/${roleId}/grants`, { grants: [{ permission: "report:view", scope: "team" }], reason: "Needs a team view" });
      await admin.post(`${SETTINGS}/roles/${roleId}/deactivate`, { reason: "Track cancelled" });

      expect((await audit(roleId, "role.clone")).map((row) => row.reason)).toEqual(["New hiring track"]);
      const edits = await audit(roleId, "role.update_grants");
      expect(edits).toHaveLength(1);
      expect(edits[0]).toMatchObject({ reason: "Needs a team view", actorUserId: adminUser.id });
      expect(edits[0]!.diff).toEqual({ "report:view": { from: "none", to: "team" } });
      expect((await audit(roleId, "role.deactivate")).map((row) => row.reason)).toEqual(["Track cancelled"]);
    });

    it("a missing, blank or too-short reason is a 400 on reason, for every write", async () => {
      const role = await customRole(a, [["report:view", "all"]]);
      const user = await bareUser(a);
      const held = await give(a, user.id, role.id);

      for (const reason of [undefined, "", "   ", "ab"]) {
        const body = reason === undefined ? {} : { reason };
        const responses = [
          await admin.post<ErrorBody>(`${SETTINGS}/users/${user.id}/roles`, { roleId: a.roleIds.recruiter, ...body }),
          await admin.post<ErrorBody>(`${SETTINGS}/users/${user.id}/roles/${held.id}/revoke`, body),
          await admin.post<ErrorBody>(`${SETTINGS}/roles/${role.id}/clone`, { name: `No reason ${rand()}`, ...body }),
          await admin.patch<ErrorBody>(`${SETTINGS}/roles/${role.id}/grants`, { grants: [{ permission: "report:view", scope: "team" }], ...body }),
          await admin.post<ErrorBody>(`${SETTINGS}/roles/${role.id}/deactivate`, body),
          await admin.patch<ErrorBody>(`${SETTINGS}/users/${user.id}/role`, { role: "hr", ...body }),
        ];
        for (const response of responses) {
          expect(response.status, `${JSON.stringify(reason)}: ${response.text}`).toBe(400);
          expect(response.body.error.field).toBe("reason");
        }
      }
      expect(await ownerPrisma.userRole.count({ where: { id: held.id } })).toBe(1);
    });

    for (const injection of ["on-insert", "at-commit"] as const satisfies readonly Injection[]) {
      it(`a failed audit row (${injection}) rolls the change back: assign, revoke, clone, edit and deactivate leave nothing behind`, async () => {
        const target = await bareUser(a);
        const heldRole = await customRole(a, [["report:view", "all"]]);
        const holder = await bareUser(a);
        const heldAssignment = await give(a, holder.id, heldRole.id);
        const editable = await customRole(a, [["report:view", "all"]]);
        const emptyRole = await customRole(a, []);
        const cloneName = `Rolled back ${rand()}`;

        await withFailingAudit(adminUser.id, injection, async () => {
          const responses = [
            await assign(admin, target.id, { roleId: a.roleIds.recruiter }),
            await revoke(admin, holder.id, heldAssignment.id),
            await admin.post(`${SETTINGS}/roles/${a.roleIds.recruiter}/clone`, { name: cloneName, reason: REASON }),
            await admin.patch(`${SETTINGS}/roles/${editable.id}/grants`, { grants: [{ permission: "report:view", scope: "team" }], reason: REASON }),
            await admin.post(`${SETTINGS}/roles/${emptyRole.id}/deactivate`, { reason: REASON }),
          ];
          for (const response of responses) expect(response.status, response.text).toBe(500);
        });

        expect(await rolesOf(target.id)).toBe(0);
        expect(await ownerPrisma.userRole.count({ where: { id: heldAssignment.id } })).toBe(1);
        expect(await ownerPrisma.roleDefinition.count({ where: { tenantId: a.id, name: cloneName } })).toBe(0);
        expect((await ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId: editable.id } })).scope).toBe("all");
        expect((await ownerPrisma.roleDefinition.findUniqueOrThrow({ where: { id: emptyRole.id } })).status).toBe("active");

        // Control: with the trigger gone the same requests succeed, so the zeros above mean "rolled back".
        expect((await assign(admin, target.id, { roleId: a.roleIds.recruiter })).status).toBe(201);
        expect((await admin.post(`${SETTINGS}/roles/${emptyRole.id}/deactivate`, { reason: REASON })).status).toBe(200);
      });
    }
  });

  // ── 7. Who may do what ───────────────────────────────────────────────────────────────────────
  describe("Organization Admin assigns, Super Admin edits; everyone else gets nothing", () => {
    it("PLT-004 an Organization Admin can assign and revoke roles but gets 403 on editing, cloning, deactivating and the access review", async () => {
      const orgAdmin = client((await createUser(a, Role.Hr, { templates: ["organization_admin"] })).user);
      const target = await bareUser(a);
      const role = await customRole(a, [["report:view", "all"]]);

      const options = await orgAdmin.get<{ roles: { id: string }[] }>(`${SETTINGS}/roles/assignment-options`);
      expect(options.status, options.text).toBe(200);
      expect(options.body.roles.map((item) => item.id)).toContain(role.id);

      const assigned = await assign(orgAdmin, target.id, { roleId: role.id });
      expect(assigned.status, assigned.text).toBe(201);
      expect((await revoke(orgAdmin, target.id, assigned.body.item.id)).status).toBe(200);

      // Nor can they hand out — or take away — a role that itself manages roles: that would make a Super Admin.
      const superAdmin = (await createUser(a, Role.TenantAdmin)).user;
      const superAdminAssignment = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: superAdmin.id } });
      const promote = await assign(orgAdmin, target.id, { roleId: a.roleIds.super_admin });
      expect(promote.status, promote.text).toBe(403);
      expect(promote.body.error.message).toMatch(/Only a Super Admin/);
      expect(await rolesOf(target.id)).toBe(0);
      expect((await revoke(orgAdmin, superAdmin.id, superAdminAssignment.id)).status).toBe(403);
      expect(await ownerPrisma.userRole.count({ where: { id: superAdminAssignment.id } })).toBe(1);
      // A Super Admin can, of course.
      expect((await assign(admin, target.id, { roleId: a.roleIds.super_admin })).status).toBe(201);
      await ownerPrisma.userRole.deleteMany({ where: { userId: target.id } });

      const forbidden = [
        await orgAdmin.get(`${SETTINGS}/roles`),
        await orgAdmin.patch(`${SETTINGS}/roles/${a.roleIds.hr_admin}/grants`, { grants: [{ permission: "org:manage", scope: "none" }], reason: REASON }),
        await orgAdmin.post(`${SETTINGS}/roles/${a.roleIds.hr_admin}/clone`, { name: `Nope ${rand()}`, reason: REASON }),
        await orgAdmin.post(`${SETTINGS}/roles/${role.id}/deactivate`, { reason: REASON }),
        await orgAdmin.post(`${SETTINGS}/roles/${role.id}/reactivate`, { reason: REASON }),
        await orgAdmin.get(`${SETTINGS}/access-review`),
      ];
      for (const response of forbidden) expect(response.status, response.text).toBe(403);
      expect(await ownerPrisma.roleGrant.count({ where: { roleId: a.roleIds.hr_admin, permission: "org:manage" } })).toBe(1);
    });

    for (const [name, role] of [["a Manager", Role.Manager], ["an Employee", Role.Employee], ["an HR Admin", Role.Hr]] as const) {
      it(`PLT-004 ${name} gets 403 on every role-administration route`, async () => {
        const who = client((await createUser(a, role)).user);
        const target = await bareUser(a);
        const heldRole = await customRole(a, [["report:view", "all"]]);
        const held = await give(a, target.id, heldRole.id);

        const responses = [
          await who.get(`${SETTINGS}/roles`),
          await who.get(`${SETTINGS}/roles/assignment-options`),
          await who.post(`${SETTINGS}/roles/${heldRole.id}/clone`, { name: `Nope ${rand()}`, reason: REASON }),
          await who.patch(`${SETTINGS}/roles/${heldRole.id}/grants`, { grants: [{ permission: "report:view", scope: "none" }], reason: REASON }),
          await who.post(`${SETTINGS}/roles/${heldRole.id}/deactivate`, { reason: REASON }),
          await who.post(`${SETTINGS}/roles/${heldRole.id}/reactivate`, { reason: REASON }),
          await who.post(`${SETTINGS}/users/${target.id}/roles`, { roleId: a.roleIds.recruiter, reason: REASON }),
          await who.post(`${SETTINGS}/users/${target.id}/roles/${held.id}/revoke`, { reason: REASON }),
          await who.get(`${SETTINGS}/access-review`),
          await who.post(`${SETTINGS}/access-review/${held.id}/confirm`, {}),
          await who.post(`${SETTINGS}/access-review/${held.id}/revoke`, { reason: REASON }),
        ];
        for (const response of responses) expect(response.status, response.text).toBe(403);
        expect(await ownerPrisma.userRole.count({ where: { id: held.id } })).toBe(1);
      });
    }
  });

  // ── 7a. GET /api/settings/users: "any of" settings:manage / role:assign (spec 26a) ─────────────
  describe("GET /api/settings/users opens on settings:manage OR role:assign", () => {
    it("200 for an Organization Admin (role:assign only, no settings:manage); 403 for neither; another tenant's users never appear", async () => {
      const orgAdmin = client((await createUser(a, Role.Hr, { templates: ["organization_admin"] })).user);
      const neither = client((await createUser(a, Role.Employee, { templates: ["employee"] })).user);
      const bUser = (await createUser(b, Role.TenantAdmin)).user;

      type UsersResponse = { items: { id: string }[] };

      const asOrgAdmin = await orgAdmin.get<UsersResponse>(`${SETTINGS}/users`);
      expect(asOrgAdmin.status, asOrgAdmin.text).toBe(200);
      expect(asOrgAdmin.body.items.map((item) => item.id)).not.toContain(bUser.id);

      const asNeither = await neither.get<ErrorBody>(`${SETTINGS}/users`);
      expect(asNeither.status, asNeither.text).toBe(403);
      expect(asNeither.body.error.code).toBe("FORBIDDEN");
    });
  });

  // ── 8. Access review ─────────────────────────────────────────────────────────────────────────
  describe("access review (PRD §7 rule 7)", () => {
    it("PLT-004 lists exactly the assignments holding a sensitive permission, and Confirm and Revoke work and are audited", async () => {
      const d = await createTenant();
      const reviewer = (await createUser(d, Role.TenantAdmin)).user; // Super Admin: role:manage, audit:*, *:export
      const reviewerClient = client(reviewer);

      const auditor = (await createUser(d, Role.Employee, { templates: ["auditor"] })).user; // audit:*, report:export
      const hr = (await createUser(d, Role.Hr)).user; // employee:export, report:export
      const manager = (await createUser(d, Role.Manager)).user; // report:export (team)
      const employee = (await createUser(d, Role.Employee)).user; // nothing sensitive
      const disabledAuditor = (await createUser(d, Role.Employee, { templates: ["auditor"], status: "disabled" })).user;
      const dormant = await customRole(d, [["audit:read", "all"]], { status: "inactive" });
      const dormantUser = await bareUser(d);
      await give(d, dormantUser.id, dormant.id);
      const noScope = await customRole(d, [["employee:read", "all"], ["audit:export", "none"]]);
      const noScopeUser = await bareUser(d);
      await give(d, noScopeUser.id, noScope.id);

      const expected = new Set(
        (
          await ownerPrisma.userRole.findMany({ where: { userId: { in: [reviewer.id, auditor.id, hr.id, manager.id] } }, select: { id: true } })
        ).map((row) => row.id),
      );

      const review = await reviewerClient.get<ReviewResponse>(`${SETTINGS}/access-review`);
      expect(review.status, review.text).toBe(200);
      expect(new Set(review.body.items.map((item) => item.id))).toEqual(expected);
      const forUsers = review.body.items.map((item) => item.userId);
      for (const left of [employee.id, disabledAuditor.id, dormantUser.id, noScopeUser.id]) expect(forUsers).not.toContain(left);
      const auditorRow = review.body.items.find((item) => item.userId === auditor.id)!;
      // Spec 27 gives Auditor a masked read on every protected field group — all five are sensitive (field:*).
      expect(auditorRow.sensitivePermissions).toEqual([
        "audit:export",
        "audit:read",
        "field:bank:read",
        "field:disciplinary:read",
        "field:medical:read",
        "field:salary:read",
        "field:statutory_id:read",
        "report:export",
      ]);
      expect(auditorRow.lastConfirmedAt).toBeNull();

      // Confirm: recorded against the assignment, with the note, and shown with who and when.
      const confirmed = await reviewerClient.post(`${SETTINGS}/access-review/${auditorRow.id}/confirm`, { note: "Needed for the March audit" });
      expect(confirmed.status, confirmed.text).toBe(200);
      const rows = await audit(auditorRow.id, "access_review.confirm");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorUserId: reviewer.id, recordType: "UserRole", reason: "Needed for the March audit" });
      const again = await reviewerClient.get<ReviewResponse>(`${SETTINGS}/access-review`);
      const confirmedRow = again.body.items.find((item) => item.id === auditorRow.id)!;
      expect(confirmedRow.lastConfirmedAt).not.toBeNull();
      expect(confirmedRow.lastConfirmedBy).not.toBeNull();

      // You cannot review your own access.
      const ownRow = review.body.items.find((item) => item.userId === reviewer.id)!;
      expect((await reviewerClient.post(`${SETTINGS}/access-review/${ownRow.id}/confirm`, {})).status).toBe(409);
      expect((await reviewerClient.post(`${SETTINGS}/access-review/${ownRow.id}/revoke`, { reason: REASON })).status).toBe(409);

      // Revoke needs a reason; with one, the access is gone on the person's next request and the revoke is audited.
      const auditorSession = client(auditor);
      expect((await auditorSession.get(LIST)).status).toBe(200);
      const noReason = await reviewerClient.post<ErrorBody>(`${SETTINGS}/access-review/${auditorRow.id}/revoke`, {});
      expect(noReason.status).toBe(400);
      expect(noReason.body.error.field).toBe("reason");
      const gone = await reviewerClient.post(`${SETTINGS}/access-review/${auditorRow.id}/revoke`, { reason: "Audit finished" });
      expect(gone.status, gone.text).toBe(200);
      expect((await auditorSession.get(LIST)).status).toBe(403);
      const revokeRows = await audit(auditor.id, "user_role.revoke");
      expect(revokeRows).toHaveLength(1);
      expect(revokeRows[0]).toMatchObject({ actorUserId: reviewer.id, reason: "Audit finished" });
      const last = await reviewerClient.get<ReviewResponse>(`${SETTINGS}/access-review`);
      expect(last.body.items.map((item) => item.id)).not.toContain(auditorRow.id);
    });
  });

  // ── 9. Other tenants ─────────────────────────────────────────────────────────────────────────
  describe("another tenant's roles and assignments", () => {
    it("PLT-004 B's role, user and assignment ids are all 404 through every new route, and B is untouched", async () => {
      const bRole = await customRole(b, [["report:view", "all"]]);
      const bUser = await bareUser(b);
      const bAssignment = await give(b, bUser.id, bRole.id);
      const mine = await bareUser(a);
      const before = await snapshotTenant(b.id);

      const responses = await Promise.all([
        admin.post(`${SETTINGS}/roles/${bRole.id}/clone`, { name: `Stolen ${rand()}`, reason: REASON }),
        admin.patch(`${SETTINGS}/roles/${bRole.id}/grants`, { grants: [{ permission: "report:view", scope: "none" }], reason: REASON }),
        admin.post(`${SETTINGS}/roles/${bRole.id}/deactivate`, { reason: REASON }),
        admin.post(`${SETTINGS}/roles/${bRole.id}/reactivate`, { reason: REASON }),
        assign(admin, bUser.id, { roleId: a.roleIds.recruiter }),
        assign(admin, mine.id, { roleId: bRole.id }),
        revoke(admin, bUser.id, bAssignment.id),
        revoke(admin, mine.id, bAssignment.id),
        admin.post(`${SETTINGS}/access-review/${bAssignment.id}/confirm`, {}),
        admin.post(`${SETTINGS}/access-review/${bAssignment.id}/revoke`, { reason: REASON }),
      ]);

      for (const response of responses) {
        expect(response.status, response.text).toBe(404);
        expect(response.text).not.toContain(b.id);
      }
      expect(await snapshotTenant(b.id)).toBe(before);
    });

    it("the access review and the assignment options hold this tenant's rows and nobody else's", async () => {
      const review = await admin.get<ReviewResponse>(`${SETTINGS}/access-review`);
      const options = await admin.get<{ roles: { id: string }[]; departments: { id: string }[] }>(`${SETTINGS}/roles/assignment-options`);
      const bDepartment = await ownerPrisma.department.create({ data: { tenantId: b.id, name: `B only ${rand()}` } });

      const owners = await ownerPrisma.userRole.findMany({ where: { id: { in: review.body.items.map((item) => item.id) } }, select: { tenantId: true } });
      expect(new Set(owners.map((row) => row.tenantId))).toEqual(new Set([a.id]));
      expect(options.body.roles.map((role) => role.id)).not.toEqual(expect.arrayContaining(Object.values(b.roleIds)));
      expect(options.body.departments.map((department) => department.id)).not.toContain(bDepartment.id);
    });
  });

  // ── Wiring ───────────────────────────────────────────────────────────────────────────────────
  describe("the user cannot be told apart from a stale view", () => {
    it("a permission-less Organization Admin token claiming Super Admin gets nothing extra", async () => {
      const orgAdmin = (await createUser(a, Role.Hr, { templates: ["organization_admin"] })).user;
      const lying = createClient(server.baseUrl, tokenFor({ id: orgAdmin.id, tenantId: a.id, role: Role.TenantAdmin }));

      expect((await lying.get(`${SETTINGS}/roles`)).status).toBe(403);
      expect((await lying.get(`${SETTINGS}/roles/assignment-options`)).status).toBe(200); // role:assign is what they really hold
    });
  });
});
