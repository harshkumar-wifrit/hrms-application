import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, tenantPrismaMock, writeAuditMock, notifyMock, usersConflictMock, lastAdminMock, authorityMock, lockMock } = vi.hoisted(() => {
  const delegate = () => ({
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    count: vi.fn(),
  });
  const tx = {
    user: delegate(),
    roleDefinition: delegate(),
    roleGrant: delegate(),
    userRole: delegate(),
    legalEntity: delegate(),
    branch: delegate(),
    department: delegate(),
  };
  return {
    tx,
    tenantPrismaMock: { ...tx, $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) },
    writeAuditMock: vi.fn(),
    notifyMock: vi.fn(),
    usersConflictMock: vi.fn(),
    lastAdminMock: vi.fn(),
    authorityMock: vi.fn(),
    lockMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: tenantPrismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => tenantPrismaMock.$transaction(callback),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));
// Spec 78 §10: override revalidation runs inside these writes; it is tested in user-permission-service.test.ts and
// user-permissions.int.test.ts. Here nobody holds an override, so it revokes nothing.
vi.mock("./override-revalidation.js", () => ({
  beginOverrideRevalidation: async (_tx: unknown, tenantId: string) => ({ tenantId, userIds: [], snapshot: null }),
  finishOverrideRevalidation: async () => [],
}));
vi.mock("../../lib/notify/notify-role-change.js", () => ({ notifyRoleChange: notifyMock }));
// The pure conflict check on a role's own grants runs for real; the checks that read other rows are stubbed
// here and exercised against their own mocked reads in role-guards.test.ts.
vi.mock("../../lib/access/role-guards.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/access/role-guards.js")>()),
  lockRoleAdministration: lockMock,
  assertUsersConflictFree: usersConflictMock,
  assertNotLastSuperAdmin: lastAdminMock,
}));

// The actor's live authority (fix 09) is read from the database inside the lock; here it is whatever a test says.
vi.mock("../../lib/access/access.js", () => ({ resolveRoleAdminAuthority: authorityMock }));
// PLT-004: the target's own protection reads the target's effective access (roles and overrides). It has its own unit
// tests (target-protection.test.ts) and runs against real Postgres (target-protection.int.test.ts); here it is a no-op.
vi.mock("../../lib/access/target-protection.js", () => ({ assertMayAdministerUserRoles: async () => undefined }));

import { Prisma } from "../../generated/prisma/client.js";
import { PERMISSIONS } from "../../lib/access/rbac.js";
import {
  assignRole,
  cloneRole,
  deactivateRole,
  listAssignmentOptions,
  listRolesMatrix,
  reactivateRole,
  revokeRole,
  roleNeedsTarget,
  setRoleRequiresMfa,
  updateRoleGrants,
} from "./role-service.js";

const ctx = { tenantId: "tenant-a", actorUserId: "admin-1" };
const SUPER_ADMIN = { canAssignRoles: true, canManageRoles: true };
const ORG_ADMIN = { canAssignRoles: true, canManageRoles: false };
const NO_AUTHORITY = { canAssignRoles: false, canManageRoles: false };
const reason = "Quarterly access change";

const input = (overrides: Record<string, unknown> = {}) => ({
  roleId: "role-1",
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
  reason,
  ...overrides,
});

const role = (overrides: Record<string, unknown> = {}) => ({
  id: "role-1",
  code: "hr_admin",
  name: "HR Admin",
  status: "active",
  grants: [{ scope: "all" }],
  ...overrides,
});

const created = (overrides: Record<string, unknown> = {}) => ({
  id: "ur-1",
  userId: "user-2",
  roleId: "role-1",
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
  grantedBy: "admin-1",
  grantedAt: new Date("2026-10-16T10:00:00.000Z"),
  role: { code: "hr_admin", name: "HR Admin" },
  ...overrides,
});

beforeEach(() => {
  for (const delegate of Object.values(tx)) for (const fn of Object.values(delegate)) fn.mockReset();
  writeAuditMock.mockReset();
  notifyMock.mockReset();
  usersConflictMock.mockReset();
  lastAdminMock.mockReset();
  lockMock.mockReset();
  authorityMock.mockReset();
  authorityMock.mockResolvedValue(SUPER_ADMIN);
  tenantPrismaMock.$transaction.mockClear();
  tx.user.findUnique.mockResolvedValue({ id: "user-2" });
  tx.roleDefinition.findUnique.mockResolvedValue(role());
  tx.userRole.findFirst.mockResolvedValue(null);
  tx.userRole.findMany.mockResolvedValue([]);
  tx.userRole.create.mockResolvedValue(created());
});

describe("roleNeedsTarget", () => {
  it("is true only when some grant is a targeted scope", () => {
    expect(roleNeedsTarget([{ scope: "all" }, { scope: "self" }])).toBe(false);
    expect(roleNeedsTarget([{ scope: "team" }])).toBe(false);
    expect(roleNeedsTarget([{ scope: "all" }, { scope: "department" }])).toBe(true);
    expect(roleNeedsTarget([{ scope: "branch" }])).toBe(true);
    expect(roleNeedsTarget([{ scope: "entity" }])).toBe(true);
  });
});

describe("assignRole", () => {
  it("refuses to give the actor a role, before touching the database — nobody raises their own permissions", async () => {
    await expect(assignRole("admin-1", input(), ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(tenantPrismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("gives the user the role and writes one user_role.assign audit row, with the reason, in the same transaction", async () => {
    const item = await assignRole("user-2", input(), ctx);

    expect(tx.userRole.create.mock.calls[0]?.[0].data).toEqual({
      tenantId: "tenant-a",
      userId: "user-2",
      roleId: "role-1",
      scopeEntityId: null,
      scopeBranchId: null,
      scopeDepartmentId: null,
      grantedBy: "admin-1",
    });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "tenant-a",
        actorUserId: "admin-1",
        action: "user_role.assign",
        recordType: "User",
        recordId: "user-2",
        diff: { role: { from: null, to: "hr_admin" } },
        reason,
      }),
    );
    expect(notifyMock).toHaveBeenCalledWith(tx, expect.objectContaining({ userId: "user-2", action: "user_role.assign", reason }));
    expect(item).toMatchObject({ id: "ur-1", roleCode: "hr_admin", grantedAt: "2026-10-16T10:00:00.000Z" });
  });

  it("checks the user's whole set of roles for a segregation-of-duties conflict after the write, and a conflict rolls the assignment back", async () => {
    await assignRole("user-2", input(), ctx);
    expect(usersConflictMock).toHaveBeenCalledWith(tx, ["user-2"]);
    expect(usersConflictMock.mock.invocationCallOrder[0]!).toBeGreaterThan(tx.userRole.create.mock.invocationCallOrder[0]!);

    writeAuditMock.mockClear();
    usersConflictMock.mockRejectedValue(Object.assign(new Error("This would let one person both prepare and approve payroll"), { status: 409 }));
    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({ status: 409 });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("404s for a user or a role outside the tenant (the scoped lookup finds nothing)", async () => {
    tx.user.findUnique.mockResolvedValue(null);
    await expect(assignRole("foreign-user", input(), ctx)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    tx.user.findUnique.mockResolvedValue({ id: "user-2" });
    tx.roleDefinition.findUnique.mockResolvedValue(null);
    await expect(assignRole("user-2", input({ roleId: "foreign-role" }), ctx)).rejects.toMatchObject({ status: 404 });

    expect(tx.userRole.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("lets only someone who can manage roles give a role that manages roles — an assigner could otherwise make a Super Admin", async () => {
    const superAdmin = role({ code: "super_admin", name: "Super Admin", grants: [{ permission: "role:manage", scope: "all" }, { permission: "report:view", scope: "all" }] });
    tx.roleDefinition.findUnique.mockResolvedValue(superAdmin);

    authorityMock.mockResolvedValueOnce(ORG_ADMIN);
    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: expect.stringMatching(/Only a Super Admin/),
    });
    expect(tx.userRole.create).not.toHaveBeenCalled();

    await expect(assignRole("user-2", input(), ctx)).resolves.toBeDefined();
  });

  it("lets an assigner give any other role, including one that assigns roles", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ code: "organization_admin", grants: [{ permission: "role:assign", scope: "all" }] }));

    authorityMock.mockResolvedValue(ORG_ADMIN);
    await expect(assignRole("user-2", input(), ctx)).resolves.toBeDefined();
  });

  it("fix 09: reads the actor's authority after taking the lock, and refuses one who no longer holds role:assign", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ code: "recruiter", grants: [{ permission: "employee:read", scope: "all" }] }));
    authorityMock.mockResolvedValue(NO_AUTHORITY);

    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    expect(authorityMock).toHaveBeenCalledWith(tx, "admin-1");
    expect(authorityMock.mock.invocationCallOrder[0]!).toBeGreaterThan(lockMock.mock.invocationCallOrder[0]!);
    expect(tx.userRole.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("refuses an inactive role as an error on roleId", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ status: "inactive" }));

    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({ status: 400, field: "roleId" });
  });

  it("requires a target for a role whose grants are targeted scopes (400)", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ code: "hr_executive", name: "HR Executive", grants: [{ scope: "department" }] }));

    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      message: expect.stringMatching(/HR Executive must be limited/),
    });
    expect(tx.userRole.create).not.toHaveBeenCalled();
  });

  it("refuses a target on a role that is not limited to part of the company (400)", async () => {
    await expect(assignRole("user-2", input({ scopeDepartmentId: "dept-1" }), ctx)).rejects.toMatchObject({
      status: 400,
      field: "scopeDepartmentId",
    });
  });

  it("refuses more than one target (400)", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ grants: [{ scope: "department" }] }));

    await expect(assignRole("user-2", input({ scopeDepartmentId: "d1", scopeBranchId: "b1" }), ctx)).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    ["scopeDepartmentId", "department"],
    ["scopeBranchId", "branch"],
    ["scopeEntityId", "legalEntity"],
  ] as const)("checks that %s is one of the tenant's own — another tenant's id looks the same as a missing one", async (field, model) => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ grants: [{ scope: "department" }] }));
    tx[model].findUnique.mockResolvedValue(null);

    await expect(assignRole("user-2", input({ [field]: "foreign" }), ctx)).rejects.toMatchObject({ status: 400, field });
    expect(tx.userRole.create).not.toHaveBeenCalled();
  });

  it("accepts a department target the tenant owns and records it in the audit diff", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(role({ code: "department_head", grants: [{ scope: "department" }] }));
    tx.department.findUnique.mockResolvedValue({ id: "d1" });
    tx.userRole.create.mockResolvedValue(created({ scopeDepartmentId: "d1" }));

    await assignRole("user-2", input({ scopeDepartmentId: "d1" }), ctx);

    expect(tx.userRole.create.mock.calls[0]?.[0].data).toMatchObject({ scopeDepartmentId: "d1" });
    expect(writeAuditMock.mock.calls[0]?.[1].diff).toEqual({
      role: { from: null, to: "department_head" },
      scopeDepartmentId: { from: null, to: "d1" },
    });
  });

  it("409s when the user already holds the role with the same scope", async () => {
    tx.userRole.findFirst.mockResolvedValue({ id: "ur-existing" });

    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(tx.userRole.create).not.toHaveBeenCalled();
  });

  it("turns a unique-index race into the same 409", async () => {
    tx.userRole.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "7" }));

    await expect(assignRole("user-2", input(), ctx)).rejects.toMatchObject({ status: 409 });
  });

  it("rejects when the audit write fails, so the transaction rolls the assignment back", async () => {
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(assignRole("user-2", input(), ctx)).rejects.toThrow("audit down");
  });
});

describe("revokeRole", () => {
  it("refuses to take the actor's own role away, before touching the database", async () => {
    await expect(revokeRole("admin-1", "ur-1", { reason }, ctx)).rejects.toMatchObject({ status: 409 });
    expect(tenantPrismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("deletes the assignment and writes one user_role.revoke audit row with the reason", async () => {
    tx.userRole.findFirst.mockResolvedValue(created({ scopeDepartmentId: "d1", role: { id: "role-1", code: "hr_admin", name: "HR Admin" } }));

    await revokeRole("user-2", "ur-1", { reason }, ctx);

    expect(tx.userRole.findFirst.mock.calls[0]?.[0].where).toEqual({ id: "ur-1", userId: "user-2" });
    expect(tx.userRole.delete).toHaveBeenCalledWith({ where: { id: "ur-1" } });
    expect(lastAdminMock).not.toHaveBeenCalled();
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "user_role.revoke",
        recordId: "user-2",
        diff: { role: { from: "hr_admin", to: null }, scopeDepartmentId: { from: "d1", to: null } },
        reason,
      }),
    );
    expect(notifyMock).toHaveBeenCalledWith(tx, expect.objectContaining({ userId: "user-2", action: "user_role.revoke" }));
  });

  it("404s when the assignment is not that user's, or not in the tenant", async () => {
    tx.userRole.findFirst.mockResolvedValue(null);

    await expect(revokeRole("user-2", "ur-foreign", { reason }, ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.userRole.delete).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("lets only someone who can manage roles take away a role that manages roles", async () => {
    tx.userRole.findFirst.mockResolvedValue(
      created({ role: { id: "role-sa", code: "super_admin", name: "Super Admin", grants: [{ permission: "role:manage", scope: "all" }] } }),
    );

    authorityMock.mockResolvedValue(ORG_ADMIN);
    await expect(revokeRole("user-2", "ur-1", { reason }, ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    expect(tx.userRole.delete).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("refuses to take Super Admin from the last Super Admin, and deletes nothing", async () => {
    tx.userRole.findFirst.mockResolvedValue(created({ role: { id: "role-sa", code: "super_admin", name: "Super Admin" } }));
    lastAdminMock.mockRejectedValue(Object.assign(new Error("last Super Admin"), { status: 409 }));

    await expect(revokeRole("user-2", "ur-1", { reason }, ctx)).rejects.toMatchObject({ status: 409 });

    expect(lastAdminMock).toHaveBeenCalledWith(tx, "user-2");
    expect(tx.userRole.delete).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

describe("cloneRole", () => {
  const source = (overrides: Record<string, unknown> = {}) => ({
    id: "role-hr",
    code: "hr_admin",
    name: "HR Admin",
    isSystem: true,
    basedOn: null,
    grants: [
      { permission: "employee:read", scope: "all" },
      { permission: "report:view", scope: "team" },
    ],
    ...overrides,
  });
  const newRole = { id: "role-new", code: "custom_hr_lite", name: "HR Lite", isSystem: false, status: "active", basedOn: "hr_admin" };

  beforeEach(() => {
    tx.roleDefinition.findUnique.mockResolvedValue(source());
    tx.roleDefinition.findFirst.mockResolvedValue(null);
    tx.roleDefinition.findMany.mockResolvedValue([]);
    tx.roleDefinition.create.mockResolvedValue(newRole);
  });

  it("copies the grants into a new custom role based on the template, and audits it with the reason", async () => {
    const item = await cloneRole("role-hr", { name: "HR Lite", reason }, ctx);

    expect(tx.roleDefinition.create.mock.calls[0]?.[0].data).toEqual({
      tenantId: "tenant-a",
      code: "custom_hr_lite",
      name: "HR Lite",
      isSystem: false,
      basedOn: "hr_admin",
    });
    expect(tx.roleGrant.createMany).toHaveBeenCalledWith({
      data: [
        { tenantId: "tenant-a", roleId: "role-new", permission: "employee:read", scope: "all" },
        { tenantId: "tenant-a", roleId: "role-new", permission: "report:view", scope: "team" },
      ],
    });
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "role.clone",
        recordType: "RoleDefinition",
        recordId: "role-new",
        diff: { name: { from: null, to: "HR Lite" }, basedOn: { from: null, to: "hr_admin" } },
        reason,
      }),
    );
    expect(item).toMatchObject({ id: "role-new", isSystem: false, basedOn: "hr_admin", userCount: 0 });
  });

  it("keeps pointing at the original template when a custom role is cloned", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(source({ code: "custom_hr_lite", isSystem: false, basedOn: "hr_admin" }));

    await cloneRole("role-custom", { name: "HR Lite 2", reason }, ctx);

    expect(tx.roleDefinition.create.mock.calls[0]?.[0].data.basedOn).toBe("hr_admin");
  });

  it("numbers the code when it is taken", async () => {
    tx.roleDefinition.findMany.mockResolvedValue([{ code: "custom_hr_lite" }, { code: "custom_hr_lite_2" }]);

    await cloneRole("role-hr", { name: "HR Lite", reason }, ctx);

    expect(tx.roleDefinition.create.mock.calls[0]?.[0].data.code).toBe("custom_hr_lite_3");
  });

  it("404s for a role outside the tenant", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(null);

    await expect(cloneRole("foreign", { name: "HR Lite", reason }, ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.roleDefinition.create).not.toHaveBeenCalled();
  });

  it("refuses a name another role already has, as an error on name", async () => {
    tx.roleDefinition.findFirst.mockResolvedValue({ id: "other" });

    await expect(cloneRole("role-hr", { name: "hr lite", reason }, ctx)).rejects.toMatchObject({ status: 400, field: "name" });
    expect(tx.roleDefinition.create).not.toHaveBeenCalled();
  });

  it("turns a unique-code race into the same name error", async () => {
    tx.roleDefinition.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "7" }));

    await expect(cloneRole("role-hr", { name: "HR Lite", reason }, ctx)).rejects.toMatchObject({ status: 400, field: "name" });
  });

  it("rejects when the audit write fails, so the clone is rolled back", async () => {
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(cloneRole("role-hr", { name: "HR Lite", reason }, ctx)).rejects.toThrow("audit down");
  });
});

describe("updateRoleGrants", () => {
  const editable = (grants: { id: string; permission: string; scope: string }[] = [], overrides: Record<string, unknown> = {}) => ({
    id: "role-1",
    code: "recruiter",
    name: "Recruiter",
    isSystem: true,
    status: "active",
    basedOn: null,
    grants,
    ...overrides,
  });
  const edit = (grants: { permission: string; scope: string }[]) => ({ grants: grants as never, reason });

  beforeEach(() => {
    tx.roleDefinition.findUnique.mockResolvedValue(editable([{ id: "g1", permission: "report:view", scope: "all" }]));
    tx.userRole.findFirst.mockResolvedValue(null);
    tx.userRole.findMany.mockResolvedValue([{ userId: "u1" }, { userId: "u1" }, { userId: "u2" }]);
    tx.userRole.count.mockResolvedValue(0);
  });

  it("404s for a role outside the tenant", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(null);

    await expect(updateRoleGrants("foreign", edit([{ permission: "report:view", scope: "all" }]), ctx)).rejects.toMatchObject({ status: 404 });
  });

  it("409s when the actor holds the role — nobody raises their own permissions", async () => {
    tx.userRole.findFirst.mockResolvedValue({ id: "ur-mine" });

    await expect(updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "self" }]), ctx)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    });
    expect(tx.userRole.findFirst.mock.calls[0]?.[0].where).toEqual({ roleId: "role-1", userId: "admin-1" });
    expect(tx.roleGrant.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("400s for a permission key that does not exist", async () => {
    await expect(updateRoleGrants("role-1", edit([{ permission: "payroll:run", scope: "all" }]), ctx)).rejects.toMatchObject({
      status: 400,
      field: "grants",
    });
  });

  it("400s for a personal self-service key at any scope but self (spec 54: regularization is the employee's own)", async () => {
    for (const permission of ["attendance:regularize", "attendance:check-in", "leave:apply", "resignation:submit"]) {
      await expect(updateRoleGrants("role-1", edit([{ permission, scope: "all" }]), ctx)).rejects.toMatchObject({ status: 400, field: "grants" });
    }
    expect(tx.roleGrant.update).not.toHaveBeenCalled();
    expect(tx.roleGrant.create).not.toHaveBeenCalled();
  });

  it("updates, creates and removes grants, and writes one role.update_grants row with only the changes and the reason", async () => {
    await updateRoleGrants(
      "role-1",
      edit([
        { permission: "report:view", scope: "none" }, // existing → removed
        { permission: "employee:read", scope: "team" }, // new → created
        { permission: "report:export", scope: "none" }, // already none → nothing
      ]),
      ctx,
    );

    expect(tx.roleGrant.delete).toHaveBeenCalledWith({ where: { id: "g1" } });
    expect(tx.roleGrant.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-a", roleId: "role-1", permission: "employee:read", scope: "team" },
    });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock.mock.calls[0]?.[1]).toMatchObject({
      action: "role.update_grants",
      recordType: "RoleDefinition",
      recordId: "role-1",
      diff: { "report:view": { from: "all", to: "none" }, "employee:read": { from: "none", to: "team" } },
      reason,
    });
    expect(notifyMock).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "role.update_grants", roleId: "role-1" }));
  });

  it("changes the scope of an existing grant in place and returns the role with its distinct holders", async () => {
    const item = await updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "team" }]), ctx);

    expect(tx.roleGrant.update).toHaveBeenCalledWith({ where: { id: "g1" }, data: { scope: "team" } });
    expect(tx.roleGrant.create).not.toHaveBeenCalled();
    expect(item).toMatchObject({ id: "role-1", userCount: 2 });
  });

  it("writes nothing, and checks nothing, when nothing changes", async () => {
    await updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "all" }]), ctx);

    expect(tx.roleGrant.update).not.toHaveBeenCalled();
    expect(tx.roleGrant.create).not.toHaveBeenCalled();
    expect(tx.roleGrant.delete).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(usersConflictMock).not.toHaveBeenCalled();
  });

  it("refuses a role that would hold both halves of a segregation-of-duties pair, naming the pair — before any write", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(editable([{ id: "g1", permission: "payroll:prepare", scope: "all" }]));

    await expect(updateRoleGrants("role-1", edit([{ permission: "payroll:approve", scope: "all" }]), ctx)).rejects.toMatchObject({
      status: 409,
      message: "This would let one person both prepare and approve payroll (payroll:prepare + payroll:approve)",
    });
    expect(tx.roleGrant.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("checks every holder's union of roles after the write, by name, and a conflict rolls the edit back", async () => {
    await updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "team" }]), ctx);
    expect(usersConflictMock).toHaveBeenCalledWith(tx, ["u1", "u2"], { named: true });
    expect(usersConflictMock.mock.invocationCallOrder[0]!).toBeGreaterThan(tx.roleGrant.update.mock.invocationCallOrder[0]!);

    writeAuditMock.mockClear();
    usersConflictMock.mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 }));
    await expect(updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "self" }]), ctx)).rejects.toMatchObject({ status: 409 });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("does not look at holders of an inactive role — it gives them nothing", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(editable([{ id: "g1", permission: "report:view", scope: "all" }], { status: "inactive" }));

    await updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "team" }]), ctx);

    expect(usersConflictMock).not.toHaveBeenCalled();
  });

  it("refuses to make a grant department-limited while holders have no department set, saying how many", async () => {
    tx.userRole.count.mockResolvedValue(2);

    await expect(updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "department" }]), ctx)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/2 assignments of Recruiter have no department, branch or legal entity set/),
    });
    expect(tx.userRole.count.mock.calls[0]?.[0].where).toEqual({
      roleId: "role-1",
      scopeEntityId: null,
      scopeBranchId: null,
      scopeDepartmentId: null,
    });
    expect(tx.roleGrant.update).not.toHaveBeenCalled();
  });

  it("does not ask about limits when the edit makes no grant limited", async () => {
    await updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "team" }]), ctx);

    expect(tx.userRole.count).not.toHaveBeenCalled();
  });

  it("rejects when the audit write fails, so the transaction rolls the grant change back", async () => {
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(updateRoleGrants("role-1", edit([{ permission: "report:view", scope: "team" }]), ctx)).rejects.toThrow("audit down");
  });
});

describe("deactivateRole / reactivateRole", () => {
  const row = (status: string) => ({ id: "role-1", code: "recruiter", name: "Recruiter", isSystem: false, status, basedOn: null });

  beforeEach(() => {
    tx.roleDefinition.findUnique.mockResolvedValue(row("active"));
    tx.roleDefinition.update.mockResolvedValue(row("inactive"));
    tx.userRole.findMany.mockResolvedValue([]);
  });

  it("404s for a role outside the tenant", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(null);

    await expect(deactivateRole("foreign", { reason }, ctx)).rejects.toMatchObject({ status: 404 });
  });

  it("is refused with the user count while people still hold the role", async () => {
    tx.userRole.findMany.mockResolvedValue([{ userId: "u1" }, { userId: "u2" }, { userId: "u2" }]);

    await expect(deactivateRole("role-1", { reason }, ctx)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/^2 users still hold Recruiter/),
    });
    expect(tx.roleDefinition.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("deactivates a role nobody holds and audits it with the reason", async () => {
    const item = await deactivateRole("role-1", { reason }, ctx);

    expect(tx.roleDefinition.update.mock.calls[0]?.[0]).toMatchObject({ where: { id: "role-1" }, data: { status: "inactive" } });
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "role.deactivate", diff: { status: { from: "active", to: "inactive" } }, reason }),
    );
    expect(notifyMock).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "role.deactivate" }));
    expect(item.status).toBe("inactive");
  });

  it("is a no-op, with no audit row, when the role is already inactive", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(row("inactive"));

    const item = await deactivateRole("role-1", { reason }, ctx);

    expect(item.status).toBe("inactive");
    expect(tx.roleDefinition.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("reactivates an inactive role and audits it", async () => {
    tx.roleDefinition.findUnique.mockResolvedValue(row("inactive"));
    tx.roleDefinition.update.mockResolvedValue(row("active"));

    const item = await reactivateRole("role-1", { reason }, ctx);

    expect(tx.roleDefinition.update.mock.calls[0]?.[0]).toMatchObject({ data: { status: "active" } });
    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "role.reactivate", reason }));
    expect(item.status).toBe("active");
  });

  it("rejects when the audit write fails, so the status change is rolled back", async () => {
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(deactivateRole("role-1", { reason }, ctx)).rejects.toThrow("audit down");
  });
});

describe("listRolesMatrix", () => {
  it("has a row per permission and a column per role, templates in PRD order before custom roles, with distinct holder counts", async () => {
    tenantPrismaMock.roleDefinition.findMany.mockResolvedValue([
      { id: "r-custom", code: "custom_a", name: "Custom A", isSystem: false, status: "active", basedOn: "employee", grants: [{ permission: "report:view", scope: "self" }] },
      { id: "r-emp", code: "employee", name: "Employee", isSystem: true, status: "active", basedOn: null, grants: [{ permission: "employee:read", scope: "self" }] },
      { id: "r-sa", code: "super_admin", name: "Super Admin", isSystem: true, status: "active", basedOn: null, grants: [{ permission: "employee:read", scope: "all" }] },
    ]);
    tenantPrismaMock.userRole.findMany.mockResolvedValue([
      { roleId: "r-emp", userId: "u1" },
      { roleId: "r-emp", userId: "u2" },
      { roleId: "r-emp", userId: "u2" }, // the same person, a second scope
      { roleId: "r-sa", userId: "u3" },
    ]);

    const matrix = await listRolesMatrix();

    expect(matrix.roles.map((r) => r.code)).toEqual(["super_admin", "employee", "custom_a"]);
    expect(matrix.roles.map((r) => r.userCount)).toEqual([1, 2, 0]);
    expect(matrix.roles.find((r) => r.code === "custom_a")?.basedOn).toBe("employee");
    expect(matrix.rows.map((row) => row.permission)).toEqual([...PERMISSIONS]);
    const read = matrix.rows.find((row) => row.permission === "employee:read");
    expect(read?.scopes).toEqual({ super_admin: "all", employee: "self", custom_a: "none" });
  });
});

describe("listAssignmentOptions", () => {
  it("offers only active roles, says which need a target, and the active places a role can be limited to", async () => {
    tenantPrismaMock.roleDefinition.findMany.mockResolvedValue([
      { id: "r-dh", code: "department_head", name: "Department Head", isSystem: true, grants: [{ scope: "department" }, { scope: "self" }] },
      { id: "r-sa", code: "super_admin", name: "Super Admin", isSystem: true, grants: [{ scope: "all" }] },
    ]);
    tenantPrismaMock.legalEntity.findMany.mockResolvedValue([{ id: "le1", name: "Acme Pvt Ltd" }]);
    tenantPrismaMock.branch.findMany.mockResolvedValue([{ id: "b1", name: "Pune", legalEntityId: "le1" }]);
    tenantPrismaMock.department.findMany.mockResolvedValue([{ id: "d1", name: "Production" }]);

    const options = await listAssignmentOptions();

    expect(tenantPrismaMock.roleDefinition.findMany.mock.calls[0]?.[0].where).toEqual({ status: "active" });
    expect(options.roles).toEqual([
      { id: "r-sa", code: "super_admin", name: "Super Admin", isSystem: true, needsTarget: false },
      { id: "r-dh", code: "department_head", name: "Department Head", isSystem: true, needsTarget: true },
    ]);
    expect(options.entities).toEqual([{ id: "le1", name: "Acme Pvt Ltd" }]);
    expect(options.branches).toEqual([{ id: "b1", name: "Pune", legalEntityId: "le1" }]);
    expect(options.departments).toEqual([{ id: "d1", name: "Production" }]);
  });
});

describe("decision 09-6: role management reads the actor's role:manage again inside the lock", () => {
  const roleRow = { id: "role-1", code: "custom_x", name: "Custom X", isSystem: false, status: "active", basedOn: null, requiresMfa: false, grants: [] };
  const writes = () => [
    tx.roleDefinition.create,
    tx.roleDefinition.update,
    tx.roleGrant.create,
    tx.roleGrant.createMany,
    tx.roleGrant.update,
    tx.roleGrant.delete,
    writeAuditMock,
    notifyMock,
  ];

  const attempts: [string, () => Promise<unknown>][] = [
    ["cloneRole", () => cloneRole("role-1", { name: "Copy", reason }, ctx)],
    ["updateRoleGrants", () => updateRoleGrants("role-1", { grants: [{ permission: "report:view", scope: "all" }], reason }, ctx)],
    ["setRoleRequiresMfa", () => setRoleRequiresMfa("role-1", { requiresMfa: true, reason }, ctx)],
    ["deactivateRole", () => deactivateRole("role-1", { reason }, ctx)],
    ["reactivateRole", () => reactivateRole("role-1", { reason }, ctx)],
  ];

  beforeEach(() => {
    tx.roleDefinition.findUnique.mockResolvedValue({ ...roleRow, status: "inactive" });
    tx.roleDefinition.findFirst.mockResolvedValue(null);
    tx.roleDefinition.findMany.mockResolvedValue([]);
  });

  it.each(attempts)("%s: refused (403) with nothing written when the actor no longer holds role:manage", async (_name, attempt) => {
    authorityMock.mockResolvedValue(ORG_ADMIN);

    await expect(attempt()).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
    expect(tx.roleDefinition.findUnique).not.toHaveBeenCalled();
  });

  it.each(attempts)("%s: the authority is read after the lock, with the actor's id, in the same transaction", async (_name, attempt) => {
    authorityMock.mockResolvedValue(NO_AUTHORITY);

    await expect(attempt()).rejects.toMatchObject({ status: 403 });
    expect(authorityMock).toHaveBeenCalledWith(tx, "admin-1");
    expect(authorityMock.mock.invocationCallOrder[0]!).toBeGreaterThan(lockMock.mock.invocationCallOrder[0]!);
  });
});
