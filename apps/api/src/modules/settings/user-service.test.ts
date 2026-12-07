import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, tenantPrismaMock, writeAuditMock, notifyMock, usersConflictMock, lastAdminMock, sendAuthLinkMock, authorityMock, lockMock, beyondMock } = vi.hoisted(() => {
  const delegate = () => ({
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  });
  const tx = {
    user: delegate(),
    employee: delegate(),
    refreshToken: delegate(),
    passwordResetToken: { ...delegate(), count: vi.fn() },
    roleDefinition: delegate(),
    userRole: { ...delegate(), deleteMany: vi.fn() },
    mfaFactor: delegate(),
    legalEntity: delegate(),
    branch: delegate(),
    department: delegate(),
  };
  return {
    tx,
    tenantPrismaMock: {
      ...tx,
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown, _options?: unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
    notifyMock: vi.fn(),
    usersConflictMock: vi.fn(),
    lastAdminMock: vi.fn(),
    sendAuthLinkMock: vi.fn(),
    authorityMock: vi.fn(),
    lockMock: vi.fn(),
    beyondMock: vi.fn(async (): Promise<Map<string, string | null>> => new Map()),
  };
});

// tenantTransaction() is the interactive-transaction helper; the mock forwards it to the same spy the
// assertions below read, so "a transaction was (not) opened" and its options are checked as before.
vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: tenantPrismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown, options?: unknown) => tenantPrismaMock.$transaction(callback, options),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));
vi.mock("../../lib/access/ownership.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Decision OWN-1: no owner and no legacy owner record in these tests.
  isOrganizationOwner: async () => false,
  outsideWorkforceIds: async () => [],
  workforceWhere: async () => ({}),
  isInWorkforce: async () => true,
  assertInWorkforce: async () => undefined,
}));
// Spec 78 §10: override revalidation runs inside these writes; it is tested in user-permission-service.test.ts and
// user-permissions.int.test.ts. Here nobody holds an override, so it revokes nothing.
vi.mock("./override-revalidation.js", () => ({
  beginOverrideRevalidation: async (_tx: unknown, tenantId: string) => ({ tenantId, userIds: [], snapshot: null }),
  finishOverrideRevalidation: async () => [],
}));
vi.mock("../../lib/notify/notify-role-change.js", () => ({ notifyRoleChange: notifyMock }));
// The invite link itself (issuing it, emailing it) is covered in lib/auth; here only that it is asked for, in this transaction.
vi.mock("../../lib/auth/auth-notices.js", () => ({ sendAuthLink: sendAuthLinkMock }));
vi.mock("../../lib/auth/auth-transaction.js", () => ({
  authScopeOf: (client: unknown, tenantId: string) => ({ db: client, tenantTx: client, tenantId }),
}));
vi.mock("../../lib/access/role-guards.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/access/role-guards.js")>()),
  lockRoleAdministration: lockMock,
  assertUsersConflictFree: usersConflictMock,
  assertNotLastSuperAdmin: lastAdminMock,
}));
// The actor's live authority (fix 09) is read from the database inside the lock; here it is whatever a test says.
vi.mock("../../lib/access/access.js", () => ({ resolveRoleAdminAuthority: authorityMock }));
// PLT-004: which protected administrators the viewer may not change is read from the database; here it is whatever a test says.
vi.mock("../../lib/access/target-protection.js", () => ({
  protectedUsersBeyondAuthority: beyondMock,
  assertMayAdministerUserRoles: async () => undefined,
  assertMayChangeUserAccount: async () => undefined,
}));
vi.mock("bcrypt", () => ({ default: { hash: vi.fn(async () => "placeholder-hash") } }));

import { Prisma } from "../../generated/prisma/client.js";
import {
  changeUserRole,
  disableUser,
  displayName,
  inviteUser,
  listUsers,
  resendInvite,
  revokeUserSessions,
  searchLinkableEmployees,
  toSettingsUser,
} from "./user-service.js";

const ctx = { tenantId: "tenant-a", actorUserId: "admin-1" };
const SUPER_ADMIN = { canAssignRoles: true, canManageRoles: true };
const ORG_ADMIN = { canAssignRoles: true, canManageRoles: false };
const SETTINGS_ONLY = { canAssignRoles: false, canManageRoles: false };

/** The live grants of the templates the primary roles map to, as far as these tests need them. */
const TEMPLATE_GRANTS: Record<string, { permission: string; scope: string }[]> = {
  super_admin: [
    { permission: "settings:manage", scope: "all" },
    { permission: "role:manage", scope: "all" },
    { permission: "role:assign", scope: "all" },
  ],
  hr_admin: [{ permission: "employee:read", scope: "all" }],
  manager: [{ permission: "employee:read", scope: "team" }],
  employee: [],
};

const userRow = (overrides: Record<string, unknown> = {}) => ({
  id: "user-2",
  name: null,
  email: "priya@acme.in",
  role: "hr",
  status: "active",
  lastSignIn: new Date("2026-10-09T03:45:00.000Z"),
  employee: { id: "emp-2", code: "ACM-0011", name: "Priya Sharma" },
  ...overrides,
});

beforeEach(() => {
  for (const delegate of [tx.user, tx.employee, tx.refreshToken, tx.passwordResetToken, tx.roleDefinition, tx.userRole, tx.legalEntity, tx.branch, tx.department]) {
    for (const fn of Object.values(delegate)) fn.mockReset();
  }
  // Every template role exists and is active; the id is derived from the code so the tests can tell them apart.
  tx.roleDefinition.findUnique.mockImplementation(async ({ where }: { where: { tenantId_code: { code: string } } }) => ({
    id: `role-${where.tenantId_code.code}`,
    name: where.tenantId_code.code,
    status: "active",
    grants: TEMPLATE_GRANTS[where.tenantId_code.code] ?? [],
  }));
  tx.userRole.findFirst.mockResolvedValue(null);
  tx.userRole.findMany.mockResolvedValue([]);
  writeAuditMock.mockReset();
  notifyMock.mockReset();
  usersConflictMock.mockReset();
  lastAdminMock.mockReset();
  sendAuthLinkMock.mockReset();
  lockMock.mockReset();
  authorityMock.mockReset();
  authorityMock.mockResolvedValue(SUPER_ADMIN);
  tenantPrismaMock.$transaction.mockClear();
});

describe("displayName", () => {
  it("prefers the linked employee, then the invite name, then the email", () => {
    expect(displayName({ name: "Invite Name", email: "a@b.in", employee: { name: "Employee Name" } })).toBe("Employee Name");
    expect(displayName({ name: "Invite Name", email: "a@b.in", employee: null })).toBe("Invite Name");
    expect(displayName({ name: null, email: "a@b.in", employee: null })).toBe("a@b.in");
  });
});

describe("toSettingsUser", () => {
  it("never carries the password hash and reports 'never signed in' as null", () => {
    const user = toSettingsUser(userRow({ password: "secret-hash", lastSignIn: null }));
    expect(user).not.toHaveProperty("password");
    expect(user.lastSignIn).toBeNull();
  });
});

describe("listUsers", () => {
  it("marks a protected administrator the viewer may not change as not administrable (PLT-004), and everyone else as administrable", async () => {
    tx.user.findMany.mockResolvedValue([userRow({ id: "u-sa" }), userRow({ id: "u-b", employee: { id: "e-b", code: "B", name: "Zed" } })]);
    tx.mfaFactor.findMany.mockResolvedValue([]);
    beyondMock.mockResolvedValue(new Map([["u-sa", "e-sa"]]));
    const users = await listUsers("actor");
    expect(users.find((u) => u.id === "u-sa")?.canAdminister).toBe(false);
    expect(users.find((u) => u.id === "u-b")?.canAdminister).toBe(true);
    expect(beyondMock).toHaveBeenCalledWith(expect.anything(), "actor", "change the roles of");
  });

  it("returns the tenant's users sorted by name", async () => {
    tx.user.findMany.mockResolvedValue([
      userRow({ id: "u-b", employee: { id: "e-b", code: "B", name: "Rahul Verma" } }),
      userRow({ id: "u-a", employee: { id: "e-a", code: "A", name: "Neha Kapoor" } }),
    ]);

    tx.mfaFactor.findMany.mockResolvedValue([{ userId: "u-a" }]);

    const users = await listUsers("actor");

    expect(users.map((u) => u.name)).toEqual(["Neha Kapoor", "Rahul Verma"]);
    // Who has a second factor on (spec 32), so the list offers a reset only where there is one.
    expect(users.map((u) => u.mfaEnrolled)).toEqual([true, false]);
  });

  it("gives each user every role they hold as a chip, templates first, with the part of the company a role is limited to", async () => {
    tx.user.findMany.mockResolvedValue([userRow({ id: "u-a" }), userRow({ id: "u-b", employee: { id: "e-b", code: "B", name: "Zed" } })]);
    tx.userRole.findMany.mockResolvedValue([
      { id: "ur-2", userId: "u-a", roleId: "r-dh", scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: "d1", role: { code: "department_head", name: "Department Head" } },
      { id: "ur-1", userId: "u-a", roleId: "r-hr", scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null, role: { code: "hr_admin", name: "HR Admin" } },
    ]);
    tx.department.findMany.mockResolvedValue([{ id: "d1", name: "Production" }]);

    const users = await listUsers("actor");

    const withRoles = users.find((u) => u.id === "u-a")!;
    expect(withRoles.roles).toEqual([
      { id: "ur-1", roleId: "r-hr", roleCode: "hr_admin", roleName: "HR Admin", scope: null },
      { id: "ur-2", roleId: "r-dh", roleCode: "department_head", roleName: "Department Head", scope: "Department · Production" },
    ]);
    expect(users.find((u) => u.id === "u-b")!.roles).toEqual([]);
  });
});

describe("searchLinkableEmployees", () => {
  it("offers only active employees who have no login, matched on name or code", async () => {
    tx.employee.findMany.mockResolvedValue([]);

    await searchLinkableEmployees(" nik ");

    const args = tx.employee.findMany.mock.calls[0]?.[0];
    expect(args.where.status).toBe("active");
    expect(args.where.user).toEqual({ is: null });
    expect(args.where.OR).toHaveLength(2);
    expect(args.take).toBe(20);
  });

  it("applies no text filter for an empty query", async () => {
    tx.employee.findMany.mockResolvedValue([]);
    await searchLinkableEmployees("  ");
    expect(tx.employee.findMany.mock.calls[0]?.[0].where.OR).toBeUndefined();
  });
});

describe("inviteUser", () => {
  const input = { name: "Nikhil Joshi", email: "nikhil@acme.in", role: "employee" as const, employeeId: "emp-9" };
  const activeEmployee = { status: "active", user: null };

  it("creates an invited user with an unusable placeholder password and one user.invite audit row", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue(activeEmployee);
    tx.user.create.mockResolvedValue(
      userRow({ id: "user-9", name: "Nikhil Joshi", email: input.email, role: "employee", status: "invited", lastSignIn: null }),
    );

    const created = await inviteUser(input, ctx);

    expect(tx.user.create.mock.calls[0]?.[0].data).toMatchObject({
      tenantId: "tenant-a",
      name: "Nikhil Joshi",
      email: "nikhil@acme.in",
      role: "employee",
      status: "invited",
      employeeId: "emp-9",
      password: "placeholder-hash",
    });
    expect(created.status).toBe("invited");
    expect(created.lastSignIn).toBeNull();
    // PLT-008: the person is emailed a single-use invite link, from inside the same transaction.
    expect(sendAuthLinkMock).toHaveBeenCalledTimes(1);
    expect(sendAuthLinkMock).toHaveBeenCalledWith(
      expect.objectContaining({ db: tx, tenantTx: tx, tenantId: "tenant-a" }),
      expect.objectContaining({ id: "user-9", email: "nikhil@acme.in" }),
      "invite",
    );
    // The primary role grants nothing: the login gets the matching template role, granted by the actor.
    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-a", userId: "user-9", roleId: "role-employee", grantedBy: "admin-1" },
    });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "tenant-a",
        actorUserId: "admin-1",
        action: "user.invite",
        recordType: "User",
        recordId: "user-9",
        diff: {
          name: { from: null, to: "Nikhil Joshi" },
          email: { from: null, to: "nikhil@acme.in" },
          role: { from: null, to: "employee" },
          employeeId: { from: null, to: "emp-9" },
        },
      }),
    );
  });

  it("allows a login with no linked employee and leaves employeeId out of the diff", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.user.create.mockResolvedValue(userRow({ employee: null, name: "Ext Accountant", status: "invited" }));

    await inviteUser({ ...input, employeeId: null }, ctx);

    expect(tx.employee.findUnique).not.toHaveBeenCalled();
    expect(tx.user.create.mock.calls[0]?.[0].data.employeeId).toBeNull();
    expect(writeAuditMock.mock.calls[0]?.[1].diff).not.toHaveProperty("employeeId");
  });

  it("rejects an email that already has a login in the tenant, as an error on the email field", async () => {
    tx.user.findFirst.mockResolvedValue({ id: "other" });

    await expect(inviteUser(input, ctx)).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR", field: "email" });
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(sendAuthLinkMock).not.toHaveBeenCalled();
  });

  it("checks the email case-insensitively", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue(activeEmployee);
    tx.user.create.mockResolvedValue(userRow());

    await inviteUser(input, ctx);

    expect(tx.user.findFirst.mock.calls[0]?.[0].where.email).toEqual({ equals: "nikhil@acme.in", mode: "insensitive" });
  });

  it("rejects an employee id that does not resolve in this tenant (another tenant's id looks the same)", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue(null);

    await expect(inviteUser(input, ctx)).rejects.toMatchObject({ status: 400, field: "employeeId" });
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it("rejects an employee who already has a login", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue({ status: "active", user: { id: "u-x" } });

    await expect(inviteUser(input, ctx)).rejects.toMatchObject({ field: "employeeId", message: expect.stringMatching(/already has a login/) });
  });

  it("rejects an exited employee", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue({ status: "exited", user: null });

    await expect(inviteUser(input, ctx)).rejects.toMatchObject({ field: "employeeId" });
  });

  it("turns a unique-constraint race on the email into the same field error", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue(activeEmployee);
    tx.user.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "7" }));

    await expect(inviteUser(input, ctx)).rejects.toMatchObject({ status: 400, field: "email" });
  });

  it("lets other errors through untouched", async () => {
    tx.user.findFirst.mockRejectedValue(new Error("db down"));
    await expect(inviteUser(input, ctx)).rejects.toThrow("db down");
  });

  it("rejects when the audit write fails, so the transaction rolls the new user back", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue(activeEmployee);
    tx.user.create.mockResolvedValue(userRow());
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(inviteUser(input, ctx)).rejects.toThrow("audit down");
  });

  describe("fix 09: an invite gives a role, so it needs the authority to give that role", () => {
    it("refuses an actor without role:assign, before anything is created, emailed or audited", async () => {
      authorityMock.mockResolvedValue(SETTINGS_ONLY);

      await expect(inviteUser(input, ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

      expect(tx.user.create).not.toHaveBeenCalled();
      expect(tx.userRole.create).not.toHaveBeenCalled();
      expect(sendAuthLinkMock).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
    });

    it("refuses an assigner who cannot manage roles an invite as Tenant Admin — no second Super Admin account by the back door", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);

      await expect(inviteUser({ ...input, role: "tenant_admin" as const }, ctx)).rejects.toMatchObject({
        status: 403,
        message: expect.stringMatching(/Only a Super Admin/),
      });
      expect(tx.user.create).not.toHaveBeenCalled();
      expect(sendAuthLinkMock).not.toHaveBeenCalled();
    });

    it("lets an assigner invite with a role that does not manage roles", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);
      tx.user.findFirst.mockResolvedValue(null);
      tx.employee.findUnique.mockResolvedValue({ status: "active", user: null });
      tx.user.create.mockResolvedValue(userRow({ id: "user-9", role: "hr", status: "invited" }));

      await expect(inviteUser({ ...input, role: "hr" as const }, ctx)).resolves.toMatchObject({ status: "invited" });
      expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "user.invite" }));
    });

    it("takes the role-administration lock and reads the actor's authority after it", async () => {
      tx.user.findFirst.mockResolvedValue(null);
      tx.employee.findUnique.mockResolvedValue({ status: "active", user: null });
      tx.user.create.mockResolvedValue(userRow({ id: "user-9", status: "invited" }));

      await inviteUser(input, ctx);

      expect(lockMock).toHaveBeenCalledWith(tx, "tenant-a");
      expect(authorityMock).toHaveBeenCalledWith(tx, "admin-1");
      expect(authorityMock.mock.invocationCallOrder[0]!).toBeGreaterThan(lockMock.mock.invocationCallOrder[0]!);
    });
  });
});

describe("changeUserRole", () => {
  const reason = "Moved to the sales team";
  const change = (role: "tenant_admin" | "hr" | "manager" | "employee") => ({ role, reason });

  it("changes the role and writes one user.role_change audit row with from/to and the reason", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.user.update.mockResolvedValue(userRow({ role: "manager" }));

    const updated = await changeUserRole("user-2", change("manager"), ctx);

    expect(tx.user.update.mock.calls[0]?.[0]).toMatchObject({ where: { id: "user-2" }, data: { role: "manager" } });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      actorUserId: "admin-1",
      action: "user.role_change",
      recordType: "User",
      recordId: "user-2",
      diff: { role: { from: "hr", to: "manager" } },
      reason,
    });
    expect(notifyMock).toHaveBeenCalledWith(tx, expect.objectContaining({ userId: "user-2", action: "user.role_change", reason }));
    expect(updated.role).toBe("manager");
  });

  it("checks the user's whole set of roles for a segregation-of-duties conflict after the swap", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.user.update.mockResolvedValue(userRow({ role: "manager" }));

    await changeUserRole("user-2", change("manager"), ctx);

    expect(usersConflictMock).toHaveBeenCalledWith(tx, ["user-2"]);
    expect(usersConflictMock.mock.invocationCallOrder[0]!).toBeGreaterThan(tx.userRole.create.mock.invocationCallOrder[0]!);
  });

  it("refuses to move the last Super Admin off Super Admin, and changes nothing", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "tenant_admin" }));
    lastAdminMock.mockRejectedValue(Object.assign(new Error("last Super Admin"), { status: 409 }));

    await expect(changeUserRole("user-2", change("hr"), ctx)).rejects.toMatchObject({ status: 409 });

    expect(lastAdminMock).toHaveBeenCalledWith(tx, "user-2");
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("does not ask about the last Super Admin when the old role was not Super Admin", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.user.update.mockResolvedValue(userRow({ role: "manager" }));

    await changeUserRole("user-2", change("manager"), ctx);

    expect(lastAdminMock).not.toHaveBeenCalled();
  });

  it("refuses a primary role whose template has been deactivated, saying how to fix it", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.roleDefinition.findUnique.mockImplementation(async ({ where }: { where: { tenantId_code: { code: string } } }) => ({
      id: `role-${where.tenantId_code.code}`,
      name: "Manager",
      status: where.tenantId_code.code === "manager" ? "inactive" : "active",
    }));

    await expect(changeUserRole("user-2", change("manager"), ctx)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/Manager role is deactivated/),
    });
    expect(tx.userRole.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("swaps the old role's template for the new one, leaving any other role the user holds alone", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.user.update.mockResolvedValue(userRow({ role: "manager" }));

    await changeUserRole("user-2", change("manager"), ctx);

    // Only the untargeted hr_admin assignment goes — a department_head role the user also holds is untouched.
    expect(tx.userRole.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-2", roleId: "role-hr_admin", scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null },
    });
    expect(tx.userRole.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-a", userId: "user-2", roleId: "role-manager", grantedBy: "admin-1" },
    });
  });

  it("does not give the user a role twice if they already hold the new template", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.user.update.mockResolvedValue(userRow({ role: "manager" }));
    tx.userRole.findFirst.mockResolvedValue({ id: "ur-1" });

    await changeUserRole("user-2", change("manager"), ctx);

    expect(tx.userRole.create).not.toHaveBeenCalled();
  });

  it("is a no-op when the role is unchanged", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));

    await changeUserRole("user-2", change("hr"), ctx);

    expect(tx.user.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("refuses to change the admin's own role, before touching the database", async () => {
    await expect(changeUserRole("admin-1", change("employee"), ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(tenantPrismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("404s for a user outside the tenant (the scoped lookup finds nothing)", async () => {
    tx.user.findUnique.mockResolvedValue(null);

    await expect(changeUserRole("foreign", change("hr"), ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("rejects when the audit write fails, so the transaction rolls the role change back", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
    tx.user.update.mockResolvedValue(userRow({ role: "manager" }));
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(changeUserRole("user-2", change("manager"), ctx)).rejects.toThrow("audit down");
  });

  describe("fix 09: a main-role change needs the authority to take the old role and give the new one", () => {
    it("refuses an actor without role:assign and changes nothing", async () => {
      authorityMock.mockResolvedValue(SETTINGS_ONLY);
      tx.user.findUnique.mockResolvedValue(userRow({ role: "employee" }));

      await expect(changeUserRole("user-2", change("hr"), ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.userRole.create).not.toHaveBeenCalled();
      expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
      expect(notifyMock).not.toHaveBeenCalled();
    });

    it("refuses an assigner who cannot manage roles a promotion to Tenant Admin (the super_admin template manages roles)", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);
      tx.user.findUnique.mockResolvedValue(userRow({ role: "employee" }));

      await expect(changeUserRole("user-2", change("tenant_admin"), ctx)).rejects.toMatchObject({
        status: 403,
        message: expect.stringMatching(/Only a Super Admin/),
      });
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
    });

    it("refuses an assigner who cannot manage roles a demotion of a Tenant Admin", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);
      tx.user.findUnique.mockResolvedValue(userRow({ role: "tenant_admin" }));

      await expect(changeUserRole("user-2", change("employee"), ctx)).rejects.toMatchObject({ status: 403 });
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
    });

    it("judges by the template's live grants, not its name: a tenant whose hr_admin template manages roles needs role:manage", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);
      tx.user.findUnique.mockResolvedValue(userRow({ role: "employee" }));
      tx.roleDefinition.findUnique.mockImplementation(async ({ where }: { where: { tenantId_code: { code: string } } }) => ({
        id: `role-${where.tenantId_code.code}`,
        name: where.tenantId_code.code,
        status: "active",
        grants: where.tenantId_code.code === "hr_admin" ? [{ permission: "role:manage", scope: "all" }] : [],
      }));

      await expect(changeUserRole("user-2", change("hr"), ctx)).rejects.toMatchObject({ status: 403 });
      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it("lets an assigner move someone between roles that do not manage roles", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);
      tx.user.findUnique.mockResolvedValue(userRow({ role: "employee" }));
      tx.user.update.mockResolvedValue(userRow({ role: "hr" }));

      await expect(changeUserRole("user-2", change("hr"), ctx)).resolves.toMatchObject({ role: "hr" });
      expect(writeAuditMock).toHaveBeenCalledTimes(1);
    });

    it("reads the actor's authority after taking the lock", async () => {
      tx.user.findUnique.mockResolvedValue(userRow({ role: "hr" }));
      tx.user.update.mockResolvedValue(userRow({ role: "manager" }));

      await changeUserRole("user-2", change("manager"), ctx);

      expect(authorityMock).toHaveBeenCalledWith(tx, "admin-1");
      expect(authorityMock.mock.invocationCallOrder[0]!).toBeGreaterThan(lockMock.mock.invocationCallOrder[0]!);
    });
  });
});

describe("disableUser", () => {
  it("disables the user, revokes every live refresh token, and audits — all in one transaction", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));
    tx.user.update.mockResolvedValue(userRow({ status: "disabled" }));
    tx.refreshToken.updateMany.mockResolvedValue({ count: 2 });

    const updated = await disableUser("user-2", ctx);

    expect(tx.user.update.mock.calls[0]?.[0]).toMatchObject({ where: { id: "user-2" }, data: { status: "disabled" } });
    const revoke = tx.refreshToken.updateMany.mock.calls[0]?.[0];
    expect(revoke.where).toEqual({ userId: "user-2", revokedAt: null });
    expect(revoke.data.revokedAt).toBeInstanceOf(Date);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      actorUserId: "admin-1",
      action: "user.disable",
      recordType: "User",
      recordId: "user-2",
      diff: { status: { from: "active", to: "disabled" } },
    });
    expect(updated.status).toBe("disabled");
    expect(tenantPrismaMock.$transaction).toHaveBeenCalledTimes(1);
  });

  it("disables an invited user too", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ status: "invited" }));
    tx.user.update.mockResolvedValue(userRow({ status: "disabled" }));

    await disableUser("user-2", ctx);

    expect(writeAuditMock.mock.calls[0]?.[1].diff).toEqual({ status: { from: "invited", to: "disabled" } });
  });

  it("is a no-op for an already-disabled user", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ status: "disabled" }));

    await disableUser("user-2", ctx);

    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("refuses to disable the admin's own account, before touching the database", async () => {
    await expect(disableUser("admin-1", ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(tenantPrismaMock.$transaction).not.toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("404s for a user outside the tenant and revokes nothing", async () => {
    tx.user.findUnique.mockResolvedValue(null);

    await expect(disableUser("foreign", ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("rejects when the audit write fails, so the transaction rolls back the disable and the revocation", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));
    tx.user.update.mockResolvedValue(userRow({ status: "disabled" }));
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(disableUser("user-2", ctx)).rejects.toThrow("audit down");
  });

  describe("fix 09: disabling someone who administers roles is guarded like taking their roles away", () => {
    const holding = (code: string, ...permissions: string[]) => ({
      role: { code, grants: permissions.map((permission) => ({ permission, scope: "all" })) },
    });

    it("still lets a settings manager disable someone who administers no roles", async () => {
      authorityMock.mockResolvedValue(SETTINGS_ONLY);
      tx.userRole.findMany.mockResolvedValueOnce([holding("employee", "attendance:self")]);
      tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));
      tx.user.update.mockResolvedValue(userRow({ status: "disabled" }));

      await expect(disableUser("user-2", ctx)).resolves.toMatchObject({ status: "disabled" });
      expect(lastAdminMock).not.toHaveBeenCalled();
    });

    it("refuses a settings manager without role:assign disabling an Organization Admin, and changes nothing", async () => {
      authorityMock.mockResolvedValue(SETTINGS_ONLY);
      tx.userRole.findMany.mockResolvedValueOnce([holding("organization_admin", "role:assign")]);
      tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));

      await expect(disableUser("user-2", ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
    });

    it("refuses an assigner who cannot manage roles disabling a Super Admin (or a copy of one)", async () => {
      authorityMock.mockResolvedValue(ORG_ADMIN);
      tx.userRole.findMany.mockResolvedValueOnce([holding("custom_copy", "role:manage", "role:assign")]);
      tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));

      await expect(disableUser("user-2", ctx)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/Only a Super Admin/) });
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it("refuses to disable the last active Super Admin, revoking no session and writing no audit row", async () => {
      tx.userRole.findMany.mockResolvedValueOnce([holding("super_admin", "role:manage", "role:assign")]);
      tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));
      lastAdminMock.mockRejectedValue(Object.assign(new Error("last Super Admin"), { status: 409 }));

      await expect(disableUser("user-2", ctx)).rejects.toMatchObject({ status: 409 });
      expect(lastAdminMock).toHaveBeenCalledWith(tx, "user-2");
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
    });

    it("lets a Super Admin disable another Super Admin while one remains", async () => {
      tx.userRole.findMany.mockResolvedValueOnce([holding("super_admin", "role:manage", "role:assign")]);
      tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));
      tx.user.update.mockResolvedValue(userRow({ status: "disabled" }));

      await expect(disableUser("user-2", ctx)).resolves.toMatchObject({ status: "disabled" });
      expect(lastAdminMock).toHaveBeenCalledWith(tx, "user-2");
      expect(tx.refreshToken.updateMany).toHaveBeenCalled();
    });

    it("reads only active roles, under the lock, with the actor's authority read after it", async () => {
      tx.user.findUnique.mockResolvedValue(userRow({ status: "active" }));
      tx.user.update.mockResolvedValue(userRow({ status: "disabled" }));

      await disableUser("user-2", ctx);

      expect(tx.userRole.findMany.mock.calls[0]?.[0].where).toEqual({ userId: "user-2", role: { status: "active" } });
      expect(lockMock).toHaveBeenCalledWith(tx, "tenant-a");
      expect(authorityMock.mock.invocationCallOrder[0]!).toBeGreaterThan(lockMock.mock.invocationCallOrder[0]!);
    });
  });
});

describe("resendInvite", () => {
  it("sends a fresh invite to a still-invited user and audits it", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ status: "invited" }));
    tx.passwordResetToken.count.mockResolvedValue(1);
    tx.userRole.findMany.mockResolvedValue([]);

    const item = await resendInvite("user-2", ctx);

    expect(sendAuthLinkMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "tenant-a" }), expect.objectContaining({ id: "user-2" }), "invite");
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "auth.invite_resend", recordType: "User", recordId: "user-2", actorUserId: "admin-1" }),
    );
    expect(item.status).toBe("invited");
  });

  it("is a 404 for a user that is not in this tenant", async () => {
    tx.user.findUnique.mockResolvedValue(null);
    await expect(resendInvite("nope", ctx)).rejects.toMatchObject({ status: 404 });
    expect(sendAuthLinkMock).not.toHaveBeenCalled();
  });

  it.each(["active", "disabled"])("is a 409 for a %s user — there is nothing to resend", async (status) => {
    tx.user.findUnique.mockResolvedValue(userRow({ status }));
    await expect(resendInvite("user-2", ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(sendAuthLinkMock).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("is a 429 after five invites to the same person within the hour, and sends nothing", async () => {
    tx.user.findUnique.mockResolvedValue(userRow({ status: "invited" }));
    tx.passwordResetToken.count.mockResolvedValue(5);

    await expect(resendInvite("user-2", ctx)).rejects.toMatchObject({ status: 429, code: "TOO_MANY_REQUESTS" });
    expect(tx.passwordResetToken.count.mock.calls[0]?.[0].where).toMatchObject({ userId: "user-2", purpose: "invite" });
    expect(sendAuthLinkMock).not.toHaveBeenCalled();
  });
});

describe("revokeUserSessions", () => {
  it("revokes every live session of the user, audits it with the admin as actor, and does not disable the user", async () => {
    tx.user.findUnique.mockResolvedValue({ id: "user-2" });
    tx.refreshToken.updateMany.mockResolvedValue({ count: 3 });

    const result = await revokeUserSessions("user-2", ctx);

    expect(result).toEqual({ revoked: 3 });
    expect(tx.refreshToken.updateMany.mock.calls[0]?.[0].where).toEqual({ userId: "user-2", revokedAt: null });
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      actorUserId: "admin-1",
      action: "session.revoke",
      recordType: "User",
      recordId: "user-2",
      diff: { scope: { from: null, to: "all" }, sessions: { from: null, to: 3 } },
    });
  });

  it("is a 404 for a user outside this tenant, and touches no tokens", async () => {
    tx.user.findUnique.mockResolvedValue(null);
    await expect(revokeUserSessions("other-tenant-user", ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});
