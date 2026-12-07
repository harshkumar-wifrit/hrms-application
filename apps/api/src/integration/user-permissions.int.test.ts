// Spec 78 (RBAC-OVR-1) — individual user permission overrides, against real Postgres.
//
// Effective access = (role grants ∪ eligible individual Allows) − eligible individual Denies, resolved only in
// `loadAccess` → `buildAccess`. These tests drive the HTTP routes as each kind of administrator and check the result
// through other routes (`/me`, the employee record), the database (append-only rows, untouched role grants) and the
// audit log and notifications — never by calling the resolver directly.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type SaveUserPermissionsResponse, type UserPermissionsResponse } from "@hrms/shared";
import { mfaPolicy } from "../lib/mfa/policy.js";
import { publishChain, registerGenericApprovalSource, submitGeneric, GENERIC_SOURCE } from "../test-support/approvals.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";
import { tenantTransaction } from "../lib/tenant-scope.js";

const SETTINGS = "/api/settings";
const REASON = "Spec 78 integration";
const rand = (): string => randomBytes(4).toString("hex");

type View = UserPermissionsResponse & ErrorBody;
type Saved = SaveUserPermissionsResponse & ErrorBody;
type Change = { permission: string; mode: "inherit" | "allow" | "deny"; scope?: string; targetId?: string };

describe("spec 78 — individual user permission overrides", () => {
  let server: TestServer;
  let t: TestTenant;
  let other: TestTenant;
  let owner: TestUser;
  let asOwner: ApiClient;

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient => createClient(server.baseUrl, tokenFor({ id: user.id, tenantId: user.tenantId, role: user.role }));

  const view = (who: ApiClient, userId: string) => who.get<View>(`${SETTINGS}/users/${userId}/permissions`);
  const save = async (who: ApiClient, userId: string, changes: Change[], fingerprint?: string) => {
    const fp = fingerprint ?? (await view(who, userId)).body.fingerprint;
    return who.request<Saved>("PUT", `${SETTINGS}/users/${userId}/permissions`, { body: { reason: REASON, fingerprint: fp, changes } });
  };
  const reset = async (who: ApiClient, userId: string) =>
    who.post<Saved>(`${SETTINGS}/users/${userId}/permissions/reset`, { reason: REASON, fingerprint: (await view(who, userId)).body.fingerprint });
  const mePermissions = async (user: TestUser) => (await client(user).get<{ user: { permissions: Record<string, string> } }>("/api/auth/me")).body.user.permissions;
  const active = (userId: string) => ownerPrisma.userPermissionOverride.findMany({ where: { userId, revokedAt: null } });

  /** A custom role written as the owner (no checks, no audit) and given to a new login with no other role. */
  const actorWith = async (tenant: TestTenant, grants: readonly (readonly [string, string, { branchId?: string }?])[]) => {
    const user = (await createUser(tenant, Role.Hr, { templates: [] })).user;
    const suffix = rand();
    const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `custom_${suffix}`, name: `Custom ${suffix}` } });
    let branchId: string | null = null;
    for (const [permission, scope, target] of grants) {
      await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: role.id, permission, scope: scope as never } });
      if (target?.branchId) branchId = target.branchId;
    }
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: user.id, roleId: role.id, grantedBy: "system", scopeBranchId: branchId } });
    return user;
  };

  const newBranch = (tenant: TestTenant, name: string) =>
    ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `${name} ${rand()}` } });

  beforeAll(async () => {
    server = await startTestServer();
    registerGenericApprovalSource();
    t = await createTenant();
    other = await createTenant();
    owner = (await createUser(t, Role.TenantAdmin)).user;
    asOwner = client(owner);
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── Owner acceptance case: three employees with the same Employee role ──────────────────────────
  describe("RBAC-OVR-1 owner acceptance: Employees A, B and C share the Employee role", () => {
    it("A gains personal editing, B loses uploads, C and the shared role are untouched; reset restores A", async () => {
      const a = (await createUser(t, Role.Employee)).user;
      const b = (await createUser(t, Role.Employee)).user;
      const c = (await createUser(t, Role.Employee)).user;
      const grantsBefore = await ownerPrisma.roleGrant.findMany({ where: { roleId: t.roleIds.employee }, orderBy: { permission: "asc" } });
      const cBefore = await mePermissions(c);

      const savedA = await save(asOwner, a.id, [{ permission: "employee:write", mode: "allow", scope: "self" }]);
      expect(savedA.status, savedA.text).toBe(200);
      expect(savedA.body.notified).toBe(true);
      expect(savedA.body.permissions.find((row) => row.permission === "employee:write")).toMatchObject({ inherited: { scope: "none" }, effective: { scope: "self" } });

      const savedB = await save(asOwner, b.id, [{ permission: "document:upload", mode: "deny" }]);
      expect(savedB.status, savedB.text).toBe(200);

      // Next request, no re-login.
      expect((await mePermissions(a))["employee:write"]).toBe("self");
      expect(await mePermissions(b)).not.toHaveProperty("document:upload");
      expect(await mePermissions(c)).toEqual(cBefore);

      // Employee A: the personal section of their own record opens; official employment fields stay refused.
      const detail = await client(a).get<{ item: { canEdit: { personal: boolean; core: boolean }; isSelf: boolean } }>(`/api/core-hr/employees/${a.employeeId}`);
      expect(detail.status, detail.text).toBe(200);
      expect(detail.body.item.canEdit.personal).toBe(true);
      expect(detail.body.item.isSelf).toBe(true);
      // A complete, valid body (as notice-contract-authz does), so the refusal is the own-record rule, not validation.
      const before = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: a.employeeId! } });
      const official = await client(a).patch<ErrorBody>(`/api/core-hr/employees/${a.employeeId}`, {
        name: "Renamed By Self", code: before.code, legalEntityId: before.legalEntityId, joinedAt: before.joinedAt.toISOString().slice(0, 10),
        status: before.status, costCentreId: before.costCentreId, managerId: before.managerId, departmentId: before.departmentId,
        designationId: before.designationId, branchId: before.branchId,
      });
      expect([403, 404], official.text).toContain(official.status);
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: a.employeeId! } })).name).toBe(before.name);

      // The shared role is untouched, and one audit row + one notice per save.
      expect(await ownerPrisma.roleGrant.findMany({ where: { roleId: t.roleIds.employee }, orderBy: { permission: "asc" } })).toEqual(grantsBefore);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: a.id, action: "user_permission.update" } })).toBe(1);
      expect(await ownerPrisma.notification.count({ where: { userId: a.id, type: "USER-PERMISSION-CHANGED" } })).toBe(1);
      expect(await ownerPrisma.notification.count({ where: { userId: c.id, type: "USER-PERMISSION-CHANGED" } })).toBe(0);

      const resetA = await reset(asOwner, a.id);
      expect(resetA.status, resetA.text).toBe(200);
      expect(await active(a.id)).toHaveLength(0);
      expect(await ownerPrisma.userPermissionOverride.findMany({ where: { userId: a.id } })).toMatchObject([{ endReason: "reset" }]);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: a.id, action: "user_permission.reset" } })).toBe(1);
      expect(await mePermissions(a)).not.toHaveProperty("employee:write");
    });

    it("an Allow of personal write at Self opens the mobile number and personal section; a Deny closes them; approvals still apply", async () => {
      const phone = (user: TestUser, value: string) => client(user).request<ErrorBody>("PATCH", "/api/self-service/phone", { body: { phone: value } });
      const storedPhone = async (employeeId: string) => (await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId } })).phone;

      // Allow: a plain employee is refused, then gains exactly what a role's Self write gives.
      const { user: allowed, employee: allowedEmployee } = await createUser(t, Role.Employee);
      expect((await phone(allowed, "+91 90000 11111")).status).toBe(403);
      expect((await save(asOwner, allowed.id, [{ permission: "employee:write", mode: "allow", scope: "self" }])).status).toBe(200);
      expect((await phone(allowed, "+91 90000 11111")).status).toBe(204);
      expect(await storedPhone(allowedEmployee!.id)).toBe("+91 90000 11111");
      const personal = await client(allowed).request<ErrorBody>("PUT", `/api/core-hr/employees/${allowedEmployee!.id}/personal`, { body: { nationality: "Indian" } });
      expect(personal.status, personal.text).toBe(200);
      // Another employee's record stays out of reach.
      const colleague = await createEmployee(t);
      expect((await client(allowed).request<ErrorBody>("PUT", `/api/core-hr/employees/${colleague.id}/personal`, { body: { nationality: "Indian" } })).status).toBe(404);
      // A legal-name change is still a request through the approval chain, never a direct write.
      await createUser(t, Role.Hr);
      await publishChain(t, "profile_change", [{ kind: "role", roleCode: "hr_admin" }]);
      const request = await client(allowed).post<{ item: { status: string } } & ErrorBody>("/api/self-service/profile-changes", { kind: "legal_name", name: "Allowed Renamed" });
      expect(request.status, request.text).toBe(201);
      expect(request.body.item.status).toBe("pending");
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: allowedEmployee!.id } })).name).toBe(allowedEmployee!.name);

      // Deny: a role's Self write is removed for this one user, and Inherit restores it.
      const { user: denied, employee: deniedEmployee } = await createUser(t, Role.Employee);
      const selfWrite = await ownerPrisma.roleDefinition.create({ data: { tenantId: t.id, code: `selfwrite_${rand()}`, name: `Self writer ${rand()}` } });
      await ownerPrisma.roleGrant.create({ data: { tenantId: t.id, roleId: selfWrite.id, permission: "employee:write", scope: "self" } });
      await ownerPrisma.userRole.create({ data: { tenantId: t.id, userId: denied.id, roleId: selfWrite.id, grantedBy: "system" } });
      expect((await phone(denied, "+91 90000 22222")).status).toBe(204);
      expect((await save(asOwner, denied.id, [{ permission: "employee:write", mode: "deny" }])).status).toBe(200);
      expect((await phone(denied, "+91 90000 33333")).status).toBe(403);
      expect(await storedPhone(deniedEmployee!.id)).toBe("+91 90000 22222");
      const deniedDetail = await client(denied).get<{ item: { canEdit: { personal: boolean } } }>(`/api/core-hr/employees/${deniedEmployee!.id}`);
      expect(deniedDetail.body.item.canEdit.personal).toBe(false);
      expect((await save(asOwner, denied.id, [{ permission: "employee:write", mode: "inherit" }])).status).toBe(200);
      expect((await phone(denied, "+91 90000 33333")).status).toBe(204);
    });

    it("an Allow at a branch or legal entity reaches nothing once that place is deactivated, and reactivation does not restore it", async () => {
      const entity = await ownerPrisma.legalEntity.create({ data: { tenantId: t.id, name: `Entity ${rand()}`, legalName: `Entity ${rand()} Pvt Ltd` } });
      const branch = await newBranch(t, "Closing branch");
      // Deactivation is refused while active employees remain, so what an inactive place still holds is exited people.
      const atBranch = await createEmployee(t, { branchId: branch.id, status: "exited" });
      const atEntity = await createEmployee(t, { legalEntityId: entity.id, status: "exited" });
      const { user: reader } = await createUser(t, Role.Employee);
      const read = async (id: string) => (await client(reader).get<ErrorBody>(`/api/core-hr/employees/${id}`)).status;

      for (const [scope, unit, path, employee] of [
        ["branch", branch.id, "/api/core-hr/branches", atBranch.id],
        ["entity", entity.id, "/api/core-hr/legal-entities", atEntity.id],
      ] as const) {
        expect((await save(asOwner, reader.id, [{ permission: "employee:read", mode: "allow", scope, targetId: unit }])).status).toBe(200);
        expect(await read(employee), `${scope} before`).toBe(200);

        const deactivated = await asOwner.post<ErrorBody>(`${path}/${unit}/deactivate`, {});
        expect(deactivated.status, deactivated.text).toBe(200);
        // Next request, no re-login: the inactive place no longer opens anything.
        expect(await read(employee), `${scope} after deactivation`).toBe(404);
        expect(await mePermissions(reader)).not.toHaveProperty("employee:read", scope);

        // The row is ended (history kept, audited, user told), so reactivating the place needs a fresh grant.
        const ended = await ownerPrisma.userPermissionOverride.findMany({ where: { userId: reader.id, permission: "employee:read", scope } });
        expect(ended).toMatchObject([{ endReason: "revalidation" }]);
        expect(ended[0]?.revokedAt).not.toBeNull();
        expect(await ownerPrisma.auditLog.count({ where: { recordId: ended[0]!.id, action: "user_permission.revoke" } })).toBe(1);
        const reactivated = await asOwner.post<ErrorBody>(`${path}/${unit}/reactivate`, {});
        expect(reactivated.status, reactivated.text).toBe(200);
        expect(await read(employee), `${scope} after reactivation`).toBe(404);
        expect(await active(reader.id)).toHaveLength(0);
      }
      expect(await ownerPrisma.notification.count({ where: { userId: reader.id, type: "USER-PERMISSION-CHANGED" } })).toBeGreaterThanOrEqual(4);
    });

    it("a stale Allow whose branch was deactivated outside the service still reaches nothing", async () => {
      const branch = await newBranch(t, "Stale branch");
      const exited = await createEmployee(t, { branchId: branch.id, status: "exited" });
      const { user: reader } = await createUser(t, Role.Employee);
      expect((await save(asOwner, reader.id, [{ permission: "employee:read", mode: "allow", scope: "branch", targetId: branch.id }])).status).toBe(200);
      expect((await client(reader).get(`/api/core-hr/employees/${exited.id}`)).status).toBe(200);
      // A status change no service made (maintenance, or a grant racing a deactivation): read time still fails closed.
      await ownerPrisma.branch.update({ where: { id: branch.id }, data: { status: "inactive" } });
      expect((await client(reader).get(`/api/core-hr/employees/${exited.id}`)).status).toBe(404);
      expect(await active(reader.id)).toHaveLength(1);
    });

    it("a new employee inherits the role defaults with no override rows", async () => {
      const fresh = (await createUser(t, Role.Employee)).user;
      const body = (await view(asOwner, fresh.id)).body;
      expect(body.permissions.every((row) => row.override === null)).toBe(true);
      expect(body.permissions.every((row) => row.effective.scope === row.inherited.scope)).toBe(true);
      expect(await active(fresh.id)).toHaveLength(0);
    });

    it("an individual Deny beats several roles that grant the permission", async () => {
      const multi = (await createUser(t, Role.Employee, { templates: ["employee", "hr_admin"] })).user;
      expect(await save(asOwner, multi.id, [{ permission: "document:upload", mode: "deny" }])).toMatchObject({ status: 200 });
      expect(await mePermissions(multi)).not.toHaveProperty("document:upload");
      const exportBefore = (await mePermissions(multi))["employee:export"];
      expect(exportBefore).toBe("all"); // untouched permissions keep the union
    });
  });

  // ── Guards ────────────────────────────────────────────────────────────────────────────────────
  describe("guards", () => {
    it("refuses your own permissions (403), a protected key (400), a Deny-only Allow (400) and an Allow-only Deny (400)", async () => {
      const self = await save(asOwner, owner.id, [{ permission: "document:upload", mode: "deny" }], "x");
      expect(self.status).toBe(403);
      const target = (await createUser(t, Role.Employee)).user;
      for (const change of [
        { permission: "role:manage", mode: "deny" },
        { permission: "settings:manage", mode: "allow", scope: "all" },
        { permission: "field:salary:read", mode: "allow", scope: "all" },
        { permission: "payroll:approve", mode: "allow", scope: "all" },
        { permission: "employee:export", mode: "allow", scope: "all" },
        { permission: "leave:apply", mode: "deny" },
        { permission: "attendance:correct", mode: "allow", scope: "self" },
      ] as Change[]) {
        const refused = await save(asOwner, target.id, [change]);
        expect(refused.status, `${change.permission} ${change.mode}: ${refused.text}`).toBe(400);
      }
      expect(await active(target.id)).toHaveLength(0);
    });

    it("another tenant's user is a 404 on every route, and a smuggled tenantId is ignored", async () => {
      const foreign = (await createUser(other, Role.Employee)).user;
      expect((await view(asOwner, foreign.id)).status).toBe(404);
      expect((await save(asOwner, foreign.id, [{ permission: "document:upload", mode: "deny" }], "x")).status).toBe(404);
      expect((await asOwner.post(`${SETTINGS}/users/${foreign.id}/permissions/reset`, { reason: REASON, fingerprint: "x" })).status).toBe(404);
      expect((await asOwner.get(`${SETTINGS}/users/${foreign.id}/permissions/history`)).status).toBe(404);
      const mine = (await createUser(t, Role.Employee)).user;
      const smuggled = await asOwner.request<Saved>("PUT", `${SETTINGS}/users/${mine.id}/permissions`, {
        body: { tenantId: other.id, reason: REASON, fingerprint: (await view(asOwner, mine.id)).body.fingerprint, changes: [{ permission: "document:upload", mode: "deny" }] },
      });
      expect(smuggled.status, smuggled.text).toBe(200);
      expect((await active(mine.id))[0]?.tenantId).toBe(t.id);
      expect(await ownerPrisma.userPermissionOverride.count({ where: { tenantId: other.id, userId: mine.id } })).toBe(0);
    });

    it("refuses a stale fingerprint (409) and changes nothing", async () => {
      const target = (await createUser(t, Role.Employee)).user;
      const stale = (await view(asOwner, target.id)).body.fingerprint;
      expect((await save(asOwner, target.id, [{ permission: "document:upload", mode: "deny" }], stale)).status).toBe(200);
      const second = await save(asOwner, target.id, [{ permission: "report:view", mode: "allow", scope: "team" }], stale);
      expect(second.status).toBe(409);
      expect(await active(target.id)).toHaveLength(1);
    });

    it("§8.2 an Allow never reaches beyond the actor's own access, judged by placement", async () => {
      const pune = await newBranch(t, "Pune");
      const delhi = await newBranch(t, "Delhi");
      const actor = await actorWith(t, [["role:manage", "all"], ["document:view", "branch", { branchId: pune.id }]]);
      const target = (await createUser(t, Role.Employee)).user;
      const beyond = await save(client(actor), target.id, [{ permission: "document:view", mode: "allow", scope: "branch", targetId: delhi.id }]);
      expect(beyond.status, beyond.text).toBe(403);
      const wider = await save(client(actor), target.id, [{ permission: "document:view", mode: "allow", scope: "all" }]);
      expect(wider.status).toBe(403);
      const notHeld = await save(client(actor), target.id, [{ permission: "employee:read", mode: "allow", scope: "branch", targetId: pune.id }]);
      expect(notHeld.status).toBe(403);
      const within = await save(client(actor), target.id, [{ permission: "document:view", mode: "allow", scope: "branch", targetId: pune.id }]);
      expect(within.status, within.text).toBe(200);
      const foreignBranch = await ownerPrisma.branch.create({ data: { tenantId: other.id, legalEntityId: other.legalEntityId, name: `Other ${rand()}` } });
      const crossTenantTarget = await save(asOwner, target.id, [{ permission: "document:view", mode: "allow", scope: "branch", targetId: foreignBranch.id }]);
      expect(crossTenantTarget.status).toBe(400);
    });

    it("D-78-4 a role administrator's permissions need an actor who could revoke their roles", async () => {
      const secondAdmin = (await createUser(t, Role.TenantAdmin)).user;
      const managerOnly = await actorWith(t, [["role:manage", "all"], ["employee:read", "all"]]);
      expect((await save(client(managerOnly), secondAdmin.id, [{ permission: "document:upload", mode: "deny" }])).status).toBe(403);
      const ok = await save(asOwner, secondAdmin.id, [{ permission: "document:upload", mode: "deny" }]);
      expect(ok.status, ok.text).toBe(200);
      // Their role administration cannot be touched at all.
      expect((await save(asOwner, secondAdmin.id, [{ permission: "role:manage", mode: "deny" }])).status).toBe(400);
    });

    it("D-78-1 an Allow never bypasses the contract-notice own-record rule, and bulk import cannot be allowed per person", async () => {
      const { user: person, employee } = await createUser(t, Role.Employee);
      const allowed = await save(asOwner, person.id, [
        { permission: "resignation:manage", mode: "allow", scope: "all" },
        { permission: "employee:write", mode: "allow", scope: "self" },
      ]);
      expect(allowed.status, allowed.text).toBe(200);
      expect(await mePermissions(person)).toMatchObject({ "resignation:manage": "all", "employee:write": "self" });

      // The Allow passes the route guard, but changing one's own contract notice is still refused, and nothing is stored.
      const put = await client(person).request("PUT", `/api/resignations/employees/${employee!.id}/notice-override`, { body: { duration: { length: 1, unit: "days" } } });
      expect(put.status, put.text).toBe(403);
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employee!.id }, select: { noticePeriodOverride: true } })).noticePeriodOverride).toBeNull();

      // employee:import is Deny-only (class B): an Allow is refused, so the own-record import protection cannot be reached this way.
      const importAllow = await save(asOwner, person.id, [{ permission: "employee:import", mode: "allow", scope: "all" }]);
      expect(importAllow.status, importAllow.text).toBe(400);
      expect(await mePermissions(person)).not.toHaveProperty("employee:import");
    });

    it("D-78-5 while MFA enforcement is on, an administrator without a confirmed factor cannot change permissions", async () => {
      const actor = await actorWith(t, [["role:manage", "all"], ["document:view", "all"]]);
      const target = (await createUser(t, Role.Employee)).user;
      const fingerprint = (await view(client(actor), target.id)).body.fingerprint;
      const previous = mfaPolicy.enforceRequired;
      mfaPolicy.enforceRequired = true;
      try {
        const refused = await save(client(actor), target.id, [{ permission: "document:upload", mode: "deny" }], fingerprint);
        expect(refused.status).toBe(403);
        expect(refused.body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
      } finally {
        mfaPolicy.enforceRequired = previous;
      }
      expect(await active(target.id)).toHaveLength(0);
    });
  });

  // ── Open responsibilities, SoD, revalidation ─────────────────────────────────────────────────
  describe("D-78-3 open approvals, segregation of duties and role-change revalidation", () => {
    it("refuses (409) to deny approval:act to an approver with a pending step, and changes nothing", async () => {
      const boss = await createEmployee(t, { name: "Approver Boss" });
      const staff = await createEmployee(t, { name: "Requesting Staff", managerId: boss.id });
      const bossUser = (await createUser(t, Role.Manager, { employee: boss })).user;
      const staffUser = (await createUser(t, Role.Employee, { employee: staff })).user;
      await publishChain(t, GENERIC_SOURCE, [{ kind: "reporting_manager" }]);
      const submitted = await submitGeneric(t, staffUser);
      const step = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId: submitted.requestId, status: "pending" } });
      expect(step.resolvedApproverUserId).toBe(bossUser.id);

      const refused = await save(asOwner, bossUser.id, [{ permission: "approval:act", mode: "deny" }]);
      expect(refused.status, refused.text).toBe(409);
      expect(refused.body.error.message).toContain(submitted.requestId);
      expect(await active(bossUser.id)).toHaveLength(0);
      // An unrelated change to the same approver is still fine.
      expect((await save(asOwner, bossUser.id, [{ permission: "document:upload", mode: "deny" }])).status).toBe(200);
    });

    it("§12 segregation of duties counts individual Allows, and a Deny never cures a conflict", async () => {
      const person = (await createUser(t, Role.Employee)).user;
      // A raw Allow row of a SoD half (written as the owner — the API would refuse the key) still counts in the check.
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: person.id, permission: "payroll:approve", effect: "allow", scope: "all", reason: "SoD probe", createdBy: "system" } });
      const assign = await asOwner.post<ErrorBody>(`${SETTINGS}/users/${person.id}/roles`, { roleId: t.roleIds.payroll_admin, reason: REASON });
      expect(assign.status, assign.text).toBe(409);
      expect(await ownerPrisma.userRole.count({ where: { userId: person.id, roleId: t.roleIds.payroll_admin } })).toBe(0);
    });

    it("§10 a role change revokes overrides that are no longer valid, audited, with the user told", async () => {
      const branch = await newBranch(t, "Closing");
      const person = (await createUser(t, Role.Employee)).user;
      expect((await save(asOwner, person.id, [{ permission: "document:view", mode: "allow", scope: "branch", targetId: branch.id }])).status).toBe(200);
      await ownerPrisma.branch.update({ where: { id: branch.id }, data: { status: "inactive" } });

      const assigned = await asOwner.post<{ revokedOverrides: { userId: string; permission: string; rule: string }[] }>(`${SETTINGS}/users/${person.id}/roles`, {
        roleId: t.roleIds.team_lead,
        reason: REASON,
      });
      expect(assigned.status, assigned.text).toBe(201);
      const [row] = await ownerPrisma.userPermissionOverride.findMany({ where: { userId: person.id } });
      expect(row).toMatchObject({ endReason: "revalidation" });
      expect(await ownerPrisma.auditLog.count({ where: { recordId: row!.id, action: "user_permission.revoke" } })).toBe(1);
      // §10/§17: the role change's response names what it revoked, so the Manage roles dialog can tell the administrator.
      expect(assigned.body.revokedOverrides).toEqual([{ userId: person.id, permission: "document:view", rule: "its branch is no longer active" }]);
    });

    it("§10 a role change that revokes nothing says so, and keeps a still-valid override", async () => {
      const person = (await createUser(t, Role.Employee)).user;
      expect((await save(asOwner, person.id, [{ permission: "report:view", mode: "allow", scope: "team" }])).status).toBe(200);
      const assigned = await asOwner.post<{ item: { id: string }; revokedOverrides: unknown[] }>(`${SETTINGS}/users/${person.id}/roles`, { roleId: t.roleIds.team_lead, reason: REASON });
      expect(assigned.status, assigned.text).toBe(201);
      expect(assigned.body.revokedOverrides).toEqual([]);
      const revoked = await asOwner.post<{ ok: boolean; revokedOverrides: unknown[] }>(`${SETTINGS}/users/${person.id}/roles/${assigned.body.item.id}/revoke`, { reason: REASON });
      expect(revoked.status, revoked.text).toBe(200);
      expect(revoked.body).toEqual({ ok: true, revokedOverrides: [] });
      expect(await active(person.id)).toHaveLength(1);
    });
  });

  // ── Access review and history ─────────────────────────────────────────────────────────────────
  describe("§13 access review and history", () => {
    it("lists an active Allow; confirm writes access_review.confirm; revoke ends it with access_review", async () => {
      const person = (await createUser(t, Role.Employee)).user;
      expect((await save(asOwner, person.id, [{ permission: "report:view", mode: "allow", scope: "team" }])).status).toBe(200);
      const [row] = await active(person.id);

      const review = await asOwner.get<{ overrides: { id: string }[] }>(`${SETTINGS}/access-review`);
      expect(review.body.overrides.map((item) => item.id)).toContain(row!.id);

      const confirmed = await asOwner.post(`${SETTINGS}/access-review/overrides/${row!.id}/confirm`, { reason: REASON });
      expect(confirmed.status, confirmed.text).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: row!.id, recordType: "UserPermissionOverride", action: "access_review.confirm" } })).toBe(1);

      const revoked = await asOwner.post(`${SETTINGS}/access-review/overrides/${row!.id}/revoke`, { reason: REASON });
      expect(revoked.status, revoked.text).toBe(200);
      expect(await ownerPrisma.userPermissionOverride.findUniqueOrThrow({ where: { id: row!.id } })).toMatchObject({ endReason: "access_review" });
      expect(await ownerPrisma.auditLog.count({ where: { recordId: row!.id, action: "user_permission.revoke" } })).toBe(1);

      const history = await asOwner.get<{ items: { id: string; endReason: string | null }[] }>(`${SETTINGS}/users/${person.id}/permissions/history`);
      expect(history.body.items).toMatchObject([{ id: row!.id, endReason: "access_review" }]);
    });

    it("RBAC-OVR-1: every active override is listed, Denies of non-sensitive keys included; revoking a Deny restores the role", async () => {
      const person = (await createUser(t, Role.Employee)).user;
      expect((await mePermissions(person))["document:upload"]).toBeDefined();
      expect((await save(asOwner, person.id, [{ permission: "document:upload", mode: "deny" }])).status).toBe(200);
      expect((await mePermissions(person))["document:upload"]).toBeUndefined();
      const [row] = await active(person.id);

      const review = await asOwner.get<{ overrides: { id: string; effect: string; permission: string }[] }>(`${SETTINGS}/access-review`);
      expect(review.body.overrides).toContainEqual(expect.objectContaining({ id: row!.id, effect: "deny", permission: "document:upload" }));

      const revoked = await asOwner.post(`${SETTINGS}/access-review/overrides/${row!.id}/revoke`, { reason: REASON });
      expect(revoked.status, revoked.text).toBe(200);
      expect((await mePermissions(person))["document:upload"]).toBeDefined();
      const after = await asOwner.get<{ overrides: { id: string }[] }>(`${SETTINGS}/access-review`);
      expect(after.body.overrides.map((item) => item.id)).not.toContain(row!.id);
    });

    it("refuses to confirm your own override (403)", async () => {
      const actor = await actorWith(t, [["role:manage", "all"]]);
      const row = await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: actor.id, permission: "report:view", effect: "allow", scope: "all", reason: "Own probe", createdBy: "system" } });
      expect((await client(actor).post(`${SETTINGS}/access-review/overrides/${row.id}/confirm`, { reason: REASON })).status).toBe(403);
    });
  });

  // ── Database ──────────────────────────────────────────────────────────────────────────────────
  describe("database guarantees", () => {
    it("history is append-only for the owner too: no DELETE, no edit of a non-revocation column, no second revocation", async () => {
      const person = (await createUser(t, Role.Employee)).user;
      const row = await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: person.id, permission: "report:view", effect: "allow", scope: "all", reason: "Immutability probe", createdBy: "system" } });
      await expect(ownerPrisma.userPermissionOverride.delete({ where: { id: row.id } })).rejects.toThrow();
      await expect(ownerPrisma.userPermissionOverride.update({ where: { id: row.id }, data: { reason: "Edited reason" } })).rejects.toThrow();
      await ownerPrisma.userPermissionOverride.update({ where: { id: row.id }, data: { revokedAt: new Date(), revokedBy: "system", endReason: "revoked" } });
      await expect(ownerPrisma.userPermissionOverride.update({ where: { id: row.id }, data: { revokedBy: "someone-else" } })).rejects.toThrow();
      // Second active row for the same key is refused by the partial unique index.
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: person.id, permission: "report:view", effect: "deny", reason: "Active again", createdBy: "system" } });
      await expect(
        ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: person.id, permission: "report:view", effect: "deny", reason: "Duplicate", createdBy: "system" } }),
      ).rejects.toThrow();
    });

    it("a Team or Self Allow never moves to another employee: the login's employee link cannot change while one is active", async () => {
      const { user: person, employee } = await createUser(t, Role.Employee);
      const elsewhere = await createEmployee(t);
      expect((await save(asOwner, person.id, [{ permission: "employee:write", mode: "allow", scope: "self" }])).status).toBe(200);

      // Re-linking or unlinking is refused for the owner and for the app role inside the tenant (RLS applies there).
      await expect(ownerPrisma.user.update({ where: { id: person.id }, data: { employeeId: elsewhere.id } })).rejects.toThrow(/User_employee_link_has_team_or_self_override/);
      await expect(ownerPrisma.user.update({ where: { id: person.id }, data: { employeeId: null } })).rejects.toThrow(/User_employee_link_has_team_or_self_override/);
      await expect(
        inTenant(t.id, () => tenantTransaction((tx) => tx.user.update({ where: { id: person.id }, data: { employeeId: elsewhere.id } }))),
      ).rejects.toThrow(/User_employee_link_has_team_or_self_override/);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: person.id } })).employeeId).toBe(employee!.id);
      // Deleting the linked employee would unlink through the foreign key's ON DELETE SET NULL: refused the same way.
      await expect(ownerPrisma.employee.delete({ where: { id: employee!.id } })).rejects.toThrow(/User_employee_link_has_team_or_self_override/);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: person.id } })).employeeId).toBe(employee!.id);

      // Other columns of the login, and an unchanged link, are unaffected.
      await ownerPrisma.user.update({ where: { id: person.id }, data: { name: "Still linked", employeeId: employee!.id } });

      // Once the Self Allow is ended through the service (audited, user told), the link may change.
      expect((await save(asOwner, person.id, [{ permission: "employee:write", mode: "inherit" }])).status).toBe(200);
      await ownerPrisma.user.update({ where: { id: person.id }, data: { employeeId: elsewhere.id } });
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: person.id } })).employeeId).toBe(elsewhere.id);
    });

    it("a stale Team or Self Allow on a login with no employee grants nothing, and blocks a later link to an employee", async () => {
      const { user: person } = await createUser(t, Role.Employee, { withEmployee: false });
      const employee = await createEmployee(t);
      // Written as the owner: the service refuses a Team/Self Allow for a login with no employee record.
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: person.id, permission: "report:view", effect: "allow", scope: "team", reason: "Stale probe", createdBy: "system" } });
      expect((await mePermissions(person))["report:view"]).toBeUndefined();
      await expect(ownerPrisma.user.update({ where: { id: person.id }, data: { employeeId: employee.id } })).rejects.toThrow(/User_employee_link_has_team_or_self_override/);
      // A Deny or a placement Allow does not depend on the link, so it does not block it.
      const { user: other } = await createUser(t, Role.Employee, { withEmployee: false });
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: other.id, permission: "document:upload", effect: "deny", reason: "Deny probe", createdBy: "system" } });
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: t.id, userId: other.id, permission: "report:view", effect: "allow", scope: "all", reason: "All probe", createdBy: "system" } });
      await ownerPrisma.user.update({ where: { id: other.id }, data: { employeeId: employee.id } });
    });
  });
});
