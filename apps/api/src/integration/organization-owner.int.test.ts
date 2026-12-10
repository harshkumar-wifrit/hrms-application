// Organization owner (decision OWN-1), against real Postgres. The company's initial Super Admin is its OWNER: a login,
// not an employee, recorded on `Tenant.ownerUserId` apart from roles. The owner holds every permission (except personal
// self-service) at `all` whatever their roles and individual overrides; no delegated administrator — HR Admin, another
// Super Admin, a custom role, several roles at once — can change the owner's account; the owner receives no personal
// employment features; the record an older tenant created for its owner is outside the workforce; and the owner hears
// about meaningful changes made by others, in the same transaction as the change.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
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
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { inTenant } from "../test-support/tenant-context.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { GENERIC_SOURCE, publishChain, registerGenericApprovalSource, submitGeneric } from "../test-support/approvals.js";
import { writeAudit } from "../lib/audit.js";

const EMP = "/api/core-hr/employees";
const SET = "/api/settings";
const rand = (): string => randomBytes(4).toString("hex");

type Session = { user: TestUser; client: ApiClient };

describe("OWN-1 organization owner", () => {
  let server: TestServer;
  let t: TestTenant;
  let other: TestTenant;
  let owner: Session;
  let otherOwner: Session;
  let delegatedSuperAdmin: Session & { employeeId: string };
  let hrAdmin: Session & { employeeId: string };
  let multiRole: Session;
  let ordinary: { id: string };
  let legacyRecord: { id: string };
  const apiTenantIds: string[] = [];

  const session = (user: TestUser): ApiClient => createClient(server.baseUrl, tokenFor(user));

  const patchName = (who: ApiClient, employeeId: string, name: string) =>
    who.request<ErrorBody>("PATCH", `${EMP}/${employeeId}`, {
      body: { name, email: null, phone: null, joinedAt: "2024-01-15", legalEntityId: t.legalEntityId, status: "active" },
    });

  const ownerNotices = (type?: string) =>
    ownerPrisma.notification.findMany({ where: { userId: owner.user.id, ...(type ? { type } : {}) }, orderBy: { createdAt: "asc" } });

  /** The owner's account as a refused write must leave it: roles, overrides, status, sessions and tenant ownership. */
  const ownerFootprint = async () =>
    JSON.stringify({
      roles: await ownerPrisma.userRole.findMany({ where: { userId: owner.user.id }, select: { roleId: true }, orderBy: { id: "asc" } }),
      overrides: await ownerPrisma.userPermissionOverride.count({ where: { userId: owner.user.id } }),
      user: await ownerPrisma.user.findUniqueOrThrow({ where: { id: owner.user.id }, select: { status: true, employeeId: true, name: true } }),
      tokens: await ownerPrisma.refreshToken.count({ where: { userId: owner.user.id, revokedAt: null } }),
      tenant: await ownerPrisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { ownerUserId: true } }),
    });

  beforeAll(async () => {
    server = await startTestServer();
    t = await createTenant();
    other = await createTenant();

    // The owner: a login with no employee record, holding the Super Admin role as `createTenant()` gives it.
    const o = await createUser(t, Role.TenantAdmin, { withEmployee: false });
    await ownerPrisma.tenant.update({ where: { id: t.id }, data: { ownerUserId: o.user.id } });
    owner = { user: o.user, client: session(o.user) };

    const oo = await createUser(other, Role.TenantAdmin, { withEmployee: false });
    await ownerPrisma.tenant.update({ where: { id: other.id }, data: { ownerUserId: oo.user.id } });
    otherOwner = { user: oo.user, client: session(oo.user) };

    // A second Super Admin who IS an employee: a delegated administrator, not the owner.
    const sa = await createUser(t, Role.TenantAdmin);
    delegatedSuperAdmin = { user: sa.user, client: session(sa.user), employeeId: sa.employee!.id };
    const hr = await createUser(t, Role.Hr);
    hrAdmin = { user: hr.user, client: session(hr.user), employeeId: hr.employee!.id };
    const multi = await createUser(t, Role.Hr, { templates: ["hr_admin", "organization_admin", "super_admin"] });
    multiRole = { user: multi.user, client: session(multi.user) };

    ordinary = await createEmployee(t, { name: `Ordinary ${rand()}` });
    // A pre-OWN-1 owner record, kept for history and outside the workforce.
    legacyRecord = await createEmployee(t, { name: `Legacy Owner ${rand()}` });
    await ownerPrisma.tenant.update({ where: { id: t.id }, data: { legacyOwnerEmployeeId: legacyRecord.id } });
    await ownerPrisma.refreshToken.create({
      data: { userId: owner.user.id, tokenHash: `owner-${rand()}`, familyId: `fam-${rand()}`, expiresAt: new Date(Date.now() + 86_400_000) },
    }).catch(() => undefined);
  });

  afterAll(async () => {
    await server?.close();
    await deleteTenants(apiTenantIds);
    await cleanupCreated();
  });

  describe("A. tenant creation makes an owner who is not an employee", () => {
    it("POST /api/tenants: the owner login has a name, no employee record, no ADMIN-0001, no join event, Super Admin, and is the owner", async () => {
      const platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
      const marker = rand();
      const response = await platform.post<{ tenant: { id: string } }>("/api/tenants", {
        name: `Owner Co ${marker}`,
        slug: `owner-${marker}`,
        timezone: "Asia/Kolkata",
        adminName: "Asha Founder",
        adminEmail: `founder-${marker}@owner.test.example`,
        modules: [{ moduleCode: "core_hr", startsAt: "2026-01-01", endsAt: "2027-12-31", graceDays: 0 }],
      });
      expect(response.status, response.text).toBe(201);
      const tenantId = response.body.tenant.id;
      apiTenantIds.push(tenantId);

      const tenant = await ownerPrisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { ownerUserId: true, legacyOwnerEmployeeId: true } });
      const login = await ownerPrisma.user.findUniqueOrThrow({ where: { id: tenant.ownerUserId! }, include: { roles: { include: { role: true } } } });
      expect(login).toMatchObject({ tenantId, name: "Asha Founder", employeeId: null, role: "tenant_admin", status: "invited" });
      expect(login.roles.map((held) => held.role.code)).toEqual(["super_admin"]);
      expect(tenant.legacyOwnerEmployeeId).toBeNull();
      expect(await ownerPrisma.employee.count({ where: { tenantId } })).toBe(0);
      expect(await ownerPrisma.employmentEvent.count({ where: { tenantId } })).toBe(0);
      expect(await ownerPrisma.legalEntity.count({ where: { tenantId } })).toBe(1);
      // Initialisation is preserved: role templates, document types, schedules, the resignation chain, the audit row.
      expect(await ownerPrisma.roleDefinition.count({ where: { tenantId } })).toBe(13);
      expect(await ownerPrisma.documentType.count({ where: { tenantId } })).toBeGreaterThan(0);
      expect(await ownerPrisma.jobSchedule.count({ where: { tenantId } })).toBeGreaterThan(0);
      expect(await ownerPrisma.approvalChain.count({ where: { tenantId, requestType: "resignation" } })).toBe(1);
      const attendanceDrafts = await ownerPrisma.policyVersion.findMany({
        where: { tenantId, policyType: { in: ["attendance_rules", "attendance_period"] } },
        orderBy: { policyType: "asc" },
      });
      expect(attendanceDrafts.map((draft) => [draft.policyType, draft.status, draft.scopeType])).toEqual([
        ["attendance_period", "draft", "none"],
        ["attendance_rules", "draft", "none"],
      ]);
      expect(attendanceDrafts.map((draft) => (draft.config as { policyName: string }).policyName)).toEqual([
        "Monthly Attendance Cycle",
        "Standard Attendance Policy",
      ]);
      // Section 10/11 (tenant consistency): the regularization starter draft joins the two attendance drafts, unpublished.
      expect(await ownerPrisma.policyVersion.findMany({ where: { tenantId, policyType: "regularization" }, select: { status: true } })).toEqual([{ status: "draft" }]);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId, action: "policy.draft_create", recordType: "PolicyVersion" } })).toBe(3);
      const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "tenant.create", recordId: tenantId } });
      expect(audit.diff).toMatchObject({ ownerUserId: { from: null, to: login.id } });
      // The invitation went out (the invite link row exists for the owner).
      expect(await ownerPrisma.passwordResetToken.count({ where: { userId: login.id } })).toBe(1);
    });
  });

  describe("B. owner identity and authority", () => {
    it("/me says owner, with the login's name and no employee identity or personal self-service", async () => {
      const me = await owner.client.get<{ user: { owner: boolean; name: string; employeeId: string | null; employeeCode: string | null; permissions: Record<string, string> } }>("/api/auth/me");
      expect(me.status, me.text).toBe(200);
      expect(me.body.user).toMatchObject({ owner: true, name: owner.user.name, employeeId: null, employeeCode: null });
      expect(me.body.user.permissions["employee:write"]).toBe("all");
      expect(me.body.user.permissions["field:bank:write"]).toBe("all");
      expect(me.body.user.permissions["resignation:submit"]).toBeUndefined();
      expect(me.body.user.permissions["leave:apply"]).toBeUndefined();
    });

    it("a delegated Super Admin who is an employee is not the owner", async () => {
      const me = await delegatedSuperAdmin.client.get<{ user: { owner: boolean; employeeId: string | null } }>("/api/auth/me");
      expect(me.body.user).toMatchObject({ owner: false, employeeId: delegatedSuperAdmin.employeeId });
    });

    it("the owner changes an employee directly, with no approval, and the audit row names the owner", async () => {
      const since = new Date();
      const response = await patchName(owner.client, ordinary.id, `Renamed ${rand()}`);
      expect(response.status, response.text).toBe(200);
      const row = await ownerPrisma.auditLog.findFirst({ where: { recordId: ordinary.id, action: "employee.update", createdAt: { gte: since } } });
      expect(row?.actorUserId).toBe(owner.user.id);
      expect(await ownerPrisma.approvalRequest.count({ where: { tenantId: t.id, submittedAt: { gte: since } } })).toBe(0);
    });

    it("the owner may change a protected administrator's record (they hold authority over every administrator)", async () => {
      const response = await patchName(owner.client, delegatedSuperAdmin.employeeId, `Admin ${rand()}`);
      expect(response.status, response.text).toBe(200);
    });

    it("an individual Deny and the loss of every role do not reduce the owner's authority", async () => {
      await ownerPrisma.userPermissionOverride.create({
        data: { tenantId: t.id, userId: owner.user.id, permission: "employee:write", effect: "deny", reason: "test", createdBy: "system" },
      });
      const held = await ownerPrisma.userRole.findMany({ where: { userId: owner.user.id } });
      await ownerPrisma.userRole.deleteMany({ where: { userId: owner.user.id } });
      try {
        const response = await patchName(owner.client, ordinary.id, `Still ${rand()}`);
        expect(response.status, response.text).toBe(200);
      } finally {
        for (const row of held) await ownerPrisma.userRole.create({ data: { tenantId: row.tenantId, userId: row.userId, roleId: row.roleId, grantedBy: row.grantedBy } });
        await ownerPrisma.$executeRaw`UPDATE "UserPermissionOverride" SET "revokedAt" = now(), "revokedBy" = 'system', "revokeReason" = 'test', "endReason" = 'revoked' WHERE "userId" = ${owner.user.id} AND "revokedAt" IS NULL`;
      }
    });

    it("the owner's authority stops at their own company: another company's employee is 404", async () => {
      const foreign = await createEmployee(other, { name: `Foreign ${rand()}` });
      const response = await owner.client.get<ErrorBody>(`${EMP}/${foreign.id}`);
      expect(response.status).toBe(404);
    });
  });

  describe("C. no personal employment features for the owner", () => {
    it("My Shift & Roster, resignation and profile change requests are refused", async () => {
      expect((await owner.client.get("/api/roster/me")).status).toBe(403);
      expect((await owner.client.get("/api/resignations/mine")).status).toBe(403);
      const submit = await owner.client.post("/api/resignations/mine", { category: "personal", reason: "Testing the owner" });
      expect(submit.status).toBe(403);
    });

    it("an HR Admin who is an employee keeps their own self-service", async () => {
      expect((await hrAdmin.client.get("/api/roster/me")).status).toBe(200);
    });
  });

  describe("D. nobody else changes the owner's account", () => {
    const attempts = (who: () => Session) => [
      ["revoke the owner's Super Admin role", async () => {
        const held = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: owner.user.id } });
        return who().client.post<ErrorBody>(`${SET}/users/${owner.user.id}/roles/${held.id}/revoke`, { reason: "Attempt to remove the owner" });
      }],
      ["disable the owner", () => who().client.post<ErrorBody>(`${SET}/users/${owner.user.id}/disable`, {})],
      ["sign the owner out", () => who().client.delete<ErrorBody>(`${SET}/users/${owner.user.id}/sessions`)],
      ["change the owner's main role", () => who().client.patch<ErrorBody>(`${SET}/users/${owner.user.id}/role`, { role: "employee", reason: "Attempt to demote the owner" })],
      ["reset the owner's second factor", () => who().client.post<ErrorBody>(`${SET}/users/${owner.user.id}/mfa/reset`, { reason: "Attempt to reset the owner" })],
      ["change the owner's individual permissions", async () => {
        const view = await who().client.get<{ fingerprint: string }>(`${SET}/users/${owner.user.id}/permissions`);
        return who().client.request<ErrorBody>("PUT", `${SET}/users/${owner.user.id}/permissions`, {
          body: { reason: "Attempt to restrict the owner", fingerprint: view.body.fingerprint ?? "none", changes: [{ permission: "employee:write", mode: "deny" }] },
        });
      }],
    ] as const;

    for (const [label, actor] of [["another Super Admin", () => delegatedSuperAdmin], ["an HR Admin", () => hrAdmin], ["a holder of several administrative roles", () => multiRole]] as const) {
      for (const [action, attempt] of attempts(actor)) {
        it(`${label} cannot ${action}; nothing changes`, async () => {
          const before = await ownerFootprint();
          const response = await attempt();
          expect(response.status, response.text).toBe(403);
          expect(await ownerFootprint()).toBe(before);
        });
      }
    }

    it("the owner cannot lock themselves out: no self-disable, self-revoke, own main-role change, own override or own second-factor reset", async () => {
      const before = await ownerFootprint();
      const held = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: owner.user.id } });
      expect((await owner.client.post(`${SET}/users/${owner.user.id}/disable`, {})).status).toBe(409);
      expect((await owner.client.post(`${SET}/users/${owner.user.id}/roles/${held.id}/revoke`, { reason: "Removing my own role" })).status).toBe(409);
      expect((await owner.client.patch(`${SET}/users/${owner.user.id}/role`, { role: "employee", reason: "Demoting myself" })).status).toBe(409);
      expect((await owner.client.post(`${SET}/users/${owner.user.id}/mfa/reset`, { reason: "Resetting myself" })).status).toBe(409);
      const view = await owner.client.get<{ fingerprint: string }>(`${SET}/users/${owner.user.id}/permissions`);
      const own = await owner.client.request("PUT", `${SET}/users/${owner.user.id}/permissions`, {
        body: { reason: "Restricting myself", fingerprint: view.body.fingerprint ?? "none", changes: [{ permission: "employee:write", mode: "deny" }] },
      });
      expect(own.status).toBe(403);
      expect(await ownerFootprint()).toBe(before);
    });

    it("the runtime tenant role cannot move ownership or link the owner to an employee record (database triggers)", async () => {
      await expect(inTenant(t.id, () => tenantTransaction((tx) => tx.tenant.update({ where: { id: t.id }, data: { ownerUserId: hrAdmin.user.id } }))))
        .rejects.toThrow(/Tenant_ownership_is_not_changeable/);
      await expect(inTenant(t.id, () => tenantTransaction((tx) => tx.user.update({ where: { id: owner.user.id }, data: { employeeId: ordinary.id } }))))
        .rejects.toThrow(/User_owner_cannot_be_linked_to_employee/);
      expect(JSON.parse(await ownerFootprint()).tenant.ownerUserId).toBe(owner.user.id);
    });
  });

  describe("E. the owner's legacy employee record is outside the workforce", () => {
    it("is absent from the directory and its by-id routes are 404, even for company-wide HR", async () => {
      const list = await hrAdmin.client.get<{ items: { id: string }[] }>(`${EMP}?pageSize=200&status=all`);
      expect(list.status, list.text).toBe(200);
      expect(list.body.items.some((item) => item.id === legacyRecord.id)).toBe(false);
      expect(list.body.items.some((item) => item.id === ordinary.id)).toBe(true);
      expect((await hrAdmin.client.get(`${EMP}/${legacyRecord.id}`)).status).toBe(404);
      expect((await owner.client.get(`${EMP}/${legacyRecord.id}`)).status).toBe(404);
    });

    it("cannot be edited, given a notice term or a document by anyone", async () => {
      const before = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: legacyRecord.id } });
      expect((await patchName(hrAdmin.client, legacyRecord.id, "Hacked")).status).toBe(404);
      expect((await patchName(owner.client, legacyRecord.id, "Hacked")).status).toBe(404);
      const notice = await hrAdmin.client.request<ErrorBody>("PUT", `/api/resignations/employees/${legacyRecord.id}/notice-override`, { body: { duration: { length: 1, unit: "days" } } });
      expect(notice.status).toBe(404);
      expect(await ownerPrisma.employee.findUniqueOrThrow({ where: { id: legacyRecord.id } })).toEqual(before);
    });

    it("cannot be linked to a new login", async () => {
      const response = await delegatedSuperAdmin.client.post<ErrorBody>(`${SET}/users`, {
        name: "Link Attempt", email: `link-${rand()}@owner.test.example`, role: "employee", employeeId: legacyRecord.id,
      });
      expect(response.status).toBe(400);
      expect(await ownerPrisma.user.count({ where: { employeeId: legacyRecord.id } })).toBe(0);
    });
  });

  describe("F. authorization gaps closed (PLT-004)", () => {
    it("company-wide resignation:manage cannot change a protected administrator's notice term", async () => {
      const before = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: delegatedSuperAdmin.employeeId }, select: { noticePeriodOverride: true } });
      const response = await hrAdmin.client.request<ErrorBody>("PUT", `/api/resignations/employees/${delegatedSuperAdmin.employeeId}/notice-override`, { body: { duration: { length: 1, unit: "days" } } });
      expect(response.status, response.text).toBe(403);
      expect(await ownerPrisma.employee.findUniqueOrThrow({ where: { id: delegatedSuperAdmin.employeeId }, select: { noticePeriodOverride: true } })).toEqual(before);
    });

    it("…while an ordinary employee's notice term still changes", async () => {
      const response = await hrAdmin.client.request<ErrorBody>("PUT", `/api/resignations/employees/${ordinary.id}/notice-override`, { body: { duration: { length: 45, unit: "days" } } });
      expect(response.status, response.text).toBe(200);
    });

    it("company-wide document:upload cannot add a document to a protected administrator's record", async () => {
      const type = await ownerPrisma.documentType.findFirst({ where: { tenantId: t.id, status: "active" } });
      if (!type) return;
      const before = await ownerPrisma.document.count({ where: { employeeId: delegatedSuperAdmin.employeeId } });
      const response = await hrAdmin.client.post<ErrorBody>("/api/documents/upload-url", {
        employeeId: delegatedSuperAdmin.employeeId, typeId: type.id, filename: "x.pdf", contentType: "application/pdf", sizeBytes: 100, expiresOn: type.requiresExpiry ? "2030-01-01" : null,
      });
      expect([403, 503]).toContain(response.status);
      expect(await ownerPrisma.document.count({ where: { employeeId: delegatedSuperAdmin.employeeId } })).toBe(before);
    });
  });

  describe("G. the owner hears about what others do", () => {
    it("an HR change to an employee reaches the owner as organization activity, naming the actor and the employee", async () => {
      const before = (await ownerNotices("OWNER-ACTIVITY")).length;
      const name = `Notice ${rand()}`;
      expect((await patchName(hrAdmin.client, ordinary.id, name)).status).toBe(200);
      const notices = await ownerNotices("OWNER-ACTIVITY");
      expect(notices.length).toBe(before + 1);
      const latest = notices.at(-1)!;
      expect(latest).toMatchObject({ tenantId: t.id, title: "Employee details changed", link: `/core-hr/employees/${ordinary.id}`, category: "general" });
      expect(latest.body).toContain(name);
    });

    it("a role given by another administrator reaches the owner as a mandatory security notice", async () => {
      const before = (await ownerNotices("OWNER-SECURITY-ACTIVITY")).length;
      const target = await createUser(t, Role.Employee);
      const role = await ownerPrisma.roleDefinition.findFirstOrThrow({ where: { tenantId: t.id, code: "team_lead" } });
      const response = await delegatedSuperAdmin.client.post(`${SET}/users/${target.user.id}/roles`, { roleId: role.id, reason: "Leads the line" });
      expect(response.status, response.text).toBe(201);
      const notices = await ownerNotices("OWNER-SECURITY-ACTIVITY");
      expect(notices.length).toBe(before + 1);
      expect(notices.at(-1)).toMatchObject({ category: "security", title: "Role given" });
    });

    it("the owner's own change, and a refused (rolled-back) change, tell the owner nothing", async () => {
      const before = (await ownerNotices()).length;
      expect((await patchName(owner.client, ordinary.id, `Own ${rand()}`)).status).toBe(200);
      expect((await patchName(hrAdmin.client, delegatedSuperAdmin.employeeId, "Refused")).status).toBe(403);
      expect((await ownerNotices()).length).toBe(before);
    });

    it("a change rolled back after its audit row tells nobody; its retry that commits tells the owner exactly once", async () => {
      // The notice is written by writeAudit inside the change's own transaction, so it lives or dies with the change.
      const audited = (tx: Parameters<Parameters<typeof tenantTransaction>[0]>[0]) =>
        writeAudit(tx, { tenantId: t.id, actorUserId: hrAdmin.user.id, action: "user_role.assign", recordType: "User", recordId: ordinary.id });
      const before = (await ownerNotices("OWNER-SECURITY-ACTIVITY")).length;
      let attempts = 0;
      const attempt = () => inTenant(t.id, () => tenantTransaction(async (tx) => {
        attempts += 1;
        await audited(tx);
        if (attempts === 1) throw new Error("simulated failure after the audit row");
      }));
      await expect(attempt()).rejects.toThrow(/simulated failure/);
      expect((await ownerNotices("OWNER-SECURITY-ACTIVITY")).length).toBe(before);
      await attempt();
      expect((await ownerNotices("OWNER-SECURITY-ACTIVITY")).length).toBe(before + 1);
    });

    it("another company's activity never reaches this owner", async () => {
      const foreignHr = await createUser(other, Role.Hr);
      const foreignEmployee = await createEmployee(other, { name: `Elsewhere ${rand()}` });
      const before = (await ownerNotices()).length;
      const response = await session(foreignHr.user).request<ErrorBody>("PATCH", `${EMP}/${foreignEmployee.id}`, {
        body: { name: `Elsewhere ${rand()}`, email: null, phone: null, joinedAt: "2024-01-15", legalEntityId: other.legalEntityId, status: "active" },
      });
      expect(response.status, response.text).toBe(200);
      expect((await ownerNotices()).length).toBe(before);
      expect(await ownerPrisma.notification.count({ where: { userId: otherOwner.user.id, type: "OWNER-ACTIVITY" } })).toBeGreaterThan(0);
    });

    it("a bank detail change made by Payroll reaches the owner as a mandatory notice, without the account number", async () => {
      const payroll = await createUser(t, Role.Hr, { templates: ["payroll_admin"] });
      const account = "501004567812";
      const before = (await ownerNotices("OWNER-SECURITY-ACTIVITY")).length;
      const response = await session(payroll.user).post(`${EMP}/${ordinary.id}/bank-accounts`, {
        accountNumber: account, ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Ordinary Person", effectiveFrom: "2026-04-01",
      });
      expect(response.status, response.text).toBe(201);
      const notices = await ownerNotices("OWNER-SECURITY-ACTIVITY");
      expect(notices.length).toBe(before + 1);
      const latest = notices.at(-1)!;
      expect(latest.title).toMatch(/bank details/i);
      expect(latest.category).toBe("security");
      expect(JSON.stringify(latest)).not.toContain(account);
      expect(JSON.stringify(latest)).not.toContain(account.slice(-4) + account.slice(0, 4));
    });

    it("a PAN and a UAN added by HR reach the owner as mandatory notices, without the identity numbers", async () => {
      // Real protected values, in the shapes the assertion below looks for: a PAN, and a 12-digit UAN (an account-like run).
      const pan = "OWNRP4321Q";
      const uan = "100987654321";
      const before = await ownerNotices("OWNER-SECURITY-ACTIVITY");
      for (const [type, idNumber] of [["pan", pan], ["uan", uan]] as const) {
        const response = await hrAdmin.client.request("PUT", `${EMP}/${ordinary.id}/statutory-ids/${type}`, { body: { idNumber } });
        expect(response.status, response.text).toBe(200);
      }
      const added = (await ownerNotices("OWNER-SECURITY-ACTIVITY")).slice(before.length);
      expect(added).toHaveLength(2);
      for (const notice of added) {
        expect(notice).toMatchObject({ title: "Employee statutory details updated", category: "security", link: `/core-hr/employees/${ordinary.id}` });
        // Whole values anywhere in the row; the last four (too short to check against ids) in the text the owner reads.
        for (const value of [pan, uan]) expect(JSON.stringify(notice)).not.toContain(value);
        const text = `${notice.title} ${notice.body}`;
        for (const value of [pan.slice(-4), uan.slice(-4)]) expect(text).not.toContain(value);
        expect(text).not.toMatch(/\b\d{9,18}\b|\b[A-Z]{5}\d{4}[A-Z]\b/);
      }
      // The email is sent from the same row: its job carries only the delivery id, never the notice data.
      const jobs = await ownerPrisma.job.findMany({ where: { tenantId: t.id, type: "notification.email" }, select: { payload: true } });
      for (const job of jobs) for (const value of [pan, uan]) expect(JSON.stringify(job.payload)).not.toContain(value);
    });

    it("no notice text carries a bank account or identity number", async () => {
      // Word-bounded: an account number (9–18 digits) or a PAN. Fixture names cannot trip it by chance: the factory's
      // random suffixes and tenant markers always contain a letter (test-support/fixture-id.ts), and this file's own are
      // eight characters. A match here is a real protected value in a notice.
      // Self-contained: a notice about a protected value is raised here through the real route, so the check never
      // depends on earlier tests having run (a filtered run of this test alone otherwise finds no notices at all).
      const before = (await ownerNotices()).length;
      const response = await hrAdmin.client.request("PUT", `${EMP}/${ordinary.id}/statutory-ids/uan`, { body: { idNumber: "100123456789" } });
      expect(response.status, response.text).toBe(200);
      expect((await ownerNotices()).length).toBeGreaterThan(before);
      expect((await ownerNotices()).length).toBeGreaterThan(0);
      for (const notice of await ownerNotices()) expect(`${notice.title} ${notice.body}`).not.toMatch(/\b\d{9,18}\b|\b[A-Z]{5}\d{4}[A-Z]\b/);
    });
  });

  // Decision OWN-9: an older tenant (`study`) whose owner login still links to the legacy record, because that record is
  // the reporting manager of real employees. The link keeps the reporting and approval relationships; it gives the owner
  // no self-service, and the record stays outside the workforce.
  describe("H. a legacy-linked owner (decision OWN-9)", () => {
    let s: TestTenant;
    let linkedOwner: Session;
    let legacy: Awaited<ReturnType<typeof createEmployee>>;
    let report: Session & { employeeId: string };
    let hr: Session;

    beforeAll(async () => {
      s = await createTenant();
      legacy = await createEmployee(s, { name: `Study Owner ${rand()}` });
      const o = await createUser(s, Role.TenantAdmin, { employee: legacy });
      await ownerPrisma.tenant.update({ where: { id: s.id }, data: { ownerUserId: o.user.id, legacyOwnerEmployeeId: legacy.id } });
      linkedOwner = { user: o.user, client: session(o.user) };
      const reportEmployee = await createEmployee(s, { name: `Study Report ${rand()}`, managerId: legacy.id });
      const r = await createUser(s, Role.Employee, { employee: reportEmployee });
      report = { user: r.user, client: session(r.user), employeeId: reportEmployee.id };
      const h = await createUser(s, Role.Hr);
      hr = { user: h.user, client: session(h.user) };
      await publishChain(s, "profile_change", [{ kind: "reporting_manager", level: 1 }]);
    });

    it("the link is kept, yet /me carries no employee identity and every self-service submission is refused", async () => {
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: linkedOwner.user.id } })).employeeId).toBe(legacy.id);
      const me = await linkedOwner.client.get<{ user: { owner: boolean; employeeId: string | null } }>("/api/auth/me");
      expect(me.status, me.text).toBe(200);
      expect(me.body.user).toMatchObject({ owner: true, employeeId: null });

      const before = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: legacy.id } });
      const submit = await linkedOwner.client.post<ErrorBody>("/api/self-service/profile-changes", { kind: "legal_name", name: "Owner Rename" });
      expect(submit.status).toBe(403);
      const phone = await linkedOwner.client.request<ErrorBody>("PATCH", "/api/self-service/phone", { body: { phone: "+91 98450 00000", acknowledgeDuplicate: false, duplicateReason: null } });
      expect(phone.status).toBe(403);
      const resubmit = await linkedOwner.client.post<ErrorBody>("/api/self-service/profile-changes/any-id/resubmit", { kind: "legal_name", name: "Owner Rename" });
      expect(resubmit.status).toBe(403);
      expect((await linkedOwner.client.get("/api/resignations/mine")).status).toBe(403);
      expect((await linkedOwner.client.get("/api/roster/me")).status).toBe(403);
      expect(await ownerPrisma.profileChange.count({ where: { requesterUserId: linkedOwner.user.id } })).toBe(0);
      expect(await ownerPrisma.employee.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(before);
    });

    it("the owner still decides a report's request as their reporting manager: pending, approved, then in history", async () => {
      const submitted = await report.client.post<{ item: { requestId: string } }>("/api/self-service/profile-changes", { kind: "legal_name", name: `Renamed ${rand()}` });
      expect(submitted.status, submitted.text).toBe(201);
      const requestId = submitted.body.item.requestId;

      type Inbox = { items: { requestId: string; requester: { employeeId: string } }[] };
      const pending = await linkedOwner.client.get<Inbox>("/api/approvals/inbox?status=pending");
      expect(pending.status, pending.text).toBe(200);
      expect(pending.body.items.find((item) => item.requestId === requestId)?.requester.employeeId).toBe(report.employeeId);

      const approved = await linkedOwner.client.post(`/api/approvals/${requestId}/approve`, {});
      expect(approved.status, approved.text).toBe(200);
      const decided = await linkedOwner.client.get<Inbox>("/api/approvals/inbox?status=decided");
      expect(decided.body.items.some((item) => item.requestId === requestId)).toBe(true);
      const step = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId } });
      expect(step).toMatchObject({ resolvedApproverUserId: linkedOwner.user.id, actedByUserId: linkedOwner.user.id, status: "approved" });
    });

    it("HR cannot read or change the legacy record, and it stays out of the directory", async () => {
      const list = await hr.client.get<{ items: { id: string }[] }>(`${EMP}?pageSize=200&status=all`);
      expect(list.status, list.text).toBe(200);
      expect(list.body.items.some((item) => item.id === legacy.id)).toBe(false);
      expect(list.body.items.some((item) => item.id === report.employeeId)).toBe(true);
      expect((await hr.client.get(`${EMP}/${legacy.id}`)).status).toBe(404);
      const bank = await hr.client.post(`${EMP}/${legacy.id}/bank-accounts`, {
        accountNumber: "501009876543", ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Study Owner", effectiveFrom: "2026-02-01",
      });
      // HR Admin holds no bank write at all (403 before any record is read); with it, the record would still be 404.
      expect([403, 404]).toContain(bank.status);
      expect(await ownerPrisma.bankAccount.count({ where: { employeeId: legacy.id } })).toBe(0);
    });

    it("the reports keep the owner as reporting manager, shown by the owner's name and marked, never as an employee profile", async () => {
      const ownerName = `Study Founder ${rand()}`;
      await ownerPrisma.user.update({ where: { id: linkedOwner.user.id }, data: { name: ownerName } });
      type Detail = { item: { manager: { id: string; name: string; organizationOwner?: true } | null } };
      for (const viewer of [hr, report, linkedOwner]) {
        const detail = await viewer.client.get<Detail>(`${EMP}/${report.employeeId}`);
        expect(detail.status, detail.text).toBe(200);
        expect(detail.body.item.manager).toEqual({ id: legacy.id, name: ownerName, organizationOwner: true });
      }
      // The relationship itself is unchanged, and the record behind it is still not an openable profile.
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: report.employeeId } })).managerId).toBe(legacy.id);
      expect((await hr.client.get(`${EMP}/${legacy.id}`)).status).toBe(404);
    });

    it("an ordinary manager is returned unmarked", async () => {
      const boss = await createEmployee(s, { name: `Study Boss ${rand()}` });
      const worker = await createEmployee(s, { name: `Study Worker ${rand()}`, managerId: boss.id });
      const detail = await hr.client.get<{ item: { manager: Record<string, unknown> | null } }>(`${EMP}/${worker.id}`);
      expect(detail.status, detail.text).toBe(200);
      expect(detail.body.item.manager).toEqual({ id: boss.id, name: boss.name });
    });
  });

  // Verification of the existing role model (specs 25/26, approval chains 37/39) driven by the owner: custom roles such as
  // "HR Manager" and "Senior HR Manager" are ordinary clones made through Roles & Permissions — no role name is hardcoded
  // anywhere, and no template is added. Their grants, scopes and assignments work, and an approval chain can name them.
  describe("I. the owner builds custom roles with the existing Roles & Permissions routes", () => {
    const SETTINGS = "/api/settings";
    const REASON = "Owner sets up the HR team";
    let r: TestTenant;
    let rOwner: Session;

    type RoleItem = { item: { id: string; code: string; name: string; isSystem: boolean; basedOn: string | null; status: string } };

    beforeAll(async () => {
      registerGenericApprovalSource();
      r = await createTenant();
      const o = await createUser(r, Role.TenantAdmin, { withEmployee: false });
      await ownerPrisma.tenant.update({ where: { id: r.id }, data: { ownerUserId: o.user.id } });
      rOwner = { user: o.user, client: session(o.user) };
    });

    it("clones HR Manager and Senior HR Manager, scopes a grant, assigns them, and routes a two-step chain through them", async () => {
      const deptA = await ownerPrisma.department.create({ data: { tenantId: r.id, name: `Dept A ${rand()}` } });
      const deptB = await ownerPrisma.department.create({ data: { tenantId: r.id, name: `Dept B ${rand()}` } });
      const inA = await createEmployee(r, { name: `In A ${rand()}`, departmentId: deptA.id });
      const inB = await createEmployee(r, { name: `In B ${rand()}`, departmentId: deptB.id });

      const hmName = `HR Manager ${rand()}`;
      const shmName = `Senior HR Manager ${rand()}`;
      const hm = await rOwner.client.post<RoleItem>(`${SETTINGS}/roles/${r.roleIds.hr_admin}/clone`, { name: hmName, reason: REASON });
      expect(hm.status, hm.text).toBe(201);
      const shm = await rOwner.client.post<RoleItem>(`${SETTINGS}/roles/${r.roleIds.hr_admin}/clone`, { name: shmName, reason: REASON });
      expect(shm.status, shm.text).toBe(201);
      expect(hm.body.item).toMatchObject({ name: hmName, isSystem: false, basedOn: "hr_admin", status: "active" });
      expect(hm.body.item.code).toMatch(/^custom_/);
      expect(shm.body.item.code).not.toBe(hm.body.item.code);
      // Each is audited as the owner's own act.
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: r.id, actorUserId: rOwner.user.id, recordId: { in: [hm.body.item.id, shm.body.item.id] } } })).toBeGreaterThanOrEqual(2);

      // Configurable permissions and scopes: HR Manager reads employees of their own department only.
      const edit = await rOwner.client.patch(`${SETTINGS}/roles/${hm.body.item.id}/grants`, { grants: [{ permission: "employee:read", scope: "department" }], reason: REASON });
      expect(edit.status, edit.text).toBe(200);
      expect((await ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId: hm.body.item.id, permission: "employee:read" } })).scope).toBe("department");
      expect((await ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId: r.roleIds.hr_admin, permission: "employee:read" } })).scope).toBe("all"); // template untouched

      // User assignments, narrowed to a department.
      const hmUser = (await createUser(r, Role.Hr, { withEmployee: false, templates: [] })).user;
      const shmUser = (await createUser(r, Role.Hr, { withEmployee: false, templates: [] })).user;
      const a1 = await rOwner.client.post(`${SETTINGS}/users/${hmUser.id}/roles`, { roleId: hm.body.item.id, scopeDepartmentId: deptA.id, reason: REASON });
      expect(a1.status, a1.text).toBe(201);
      const a2 = await rOwner.client.post(`${SETTINGS}/users/${shmUser.id}/roles`, { roleId: shm.body.item.id, reason: REASON });
      expect(a2.status, a2.text).toBe(201);

      const asHm = session(hmUser);
      expect((await asHm.get(`${EMP}/${inA.id}`)).status).toBe(200);
      expect((await asHm.get(`${EMP}/${inB.id}`)).status).toBe(404);
      const asShm = session(shmUser);
      expect((await asShm.get(`${EMP}/${inA.id}`)).status).toBe(200);
      expect((await asShm.get(`${EMP}/${inB.id}`)).status).toBe(200);

      // Approval-chain compatibility: a chain names the custom roles by code; requests route to their holders in order.
      const CHAINS = "/api/approvals/chains";
      const steps = [{ kind: "role", roleCode: hm.body.item.code }, { kind: "role", roleCode: shm.body.item.code }];
      const draft = await rOwner.client.post(`${CHAINS}/${GENERIC_SOURCE}/draft`, { steps, changeReason: REASON });
      expect(draft.status, draft.text).toBe(200);
      const requester = await createUser(r, Role.Employee, { employee: inA });
      const today = new Date().toISOString().slice(0, 10);
      const published = await rOwner.client.post(`${CHAINS}/${GENERIC_SOURCE}/publish`, { effectiveFrom: today, requesterEmployeeId: inA.id, payload: {} });
      expect(published.status, published.text).toBe(200);

      const submitted = await submitGeneric(r, { id: requester.user.id, employeeId: inA.id });
      const requestId = submitted.requestId;
      const firstStep = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId, status: "pending" } });
      expect(firstStep.resolvedApproverUserId).toBe(hmUser.id);
      expect((await asHm.post(`/api/approvals/${requestId}/approve`, {})).status).toBe(200);
      const secondStep = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId, status: "pending" } });
      expect(secondStep.resolvedApproverUserId).toBe(shmUser.id);
      expect((await asShm.post(`/api/approvals/${requestId}/approve`, {})).status).toBe(200);
      expect((await ownerPrisma.approvalRequest.findUniqueOrThrow({ where: { id: requestId } })).status).toBe("approved");
    });
  });
});
