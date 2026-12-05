import { describe, expect, it, vi } from "vitest";
import {
  assertGrantsConflictFree,
  assertMayAdministerRole,
  assertMayDisableHolder,
  assertMayManageRoles,
  assertNotLastSuperAdmin,
  assertUsersConflictFree,
  grantsRoleManagement,
  lockRoleAdministration,
} from "./role-guards.js";

const makeTx = () => ({
  userRole: { findMany: vi.fn(), count: vi.fn() },
  user: { findUnique: vi.fn() },
  $executeRaw: vi.fn(),
});

const held = (userId: string, ...permissions: [string, string?][]) => ({
  userId,
  role: { grants: permissions.map(([permission, scope]) => ({ permission, scope: scope ?? "all" })) },
});

describe("lockRoleAdministration", () => {
  it("takes a transaction-scoped advisory lock keyed by the tenant", async () => {
    const tx = makeTx();

    await lockRoleAdministration(tx as never, "tenant-a");

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, key] = tx.$executeRaw.mock.calls[0]!;
    expect(strings.join("?")).toContain("pg_advisory_xact_lock");
    expect(key).toBe("role-admin:tenant-a");
  });
});

describe("assertUsersConflictFree", () => {
  it("passes when nobody holds both halves of a pair — each role alone is fine", async () => {
    const tx = makeTx();
    tx.userRole.findMany.mockResolvedValue([held("u1", ["payroll:prepare"]), held("u2", ["payroll:approve"])]);

    await expect(assertUsersConflictFree(tx as never, ["u1", "u2"])).resolves.toBeUndefined();
  });

  it("refuses when the union of one person's roles holds both halves, naming the pair", async () => {
    const tx = makeTx();
    tx.userRole.findMany.mockResolvedValue([held("u1", ["payroll:prepare"]), held("u1", ["payroll:approve"], ["report:view"])]);

    await expect(assertUsersConflictFree(tx as never, ["u1"])).rejects.toMatchObject({
      status: 409,
      message: "This would let one person both prepare and approve payroll (payroll:prepare + payroll:approve)",
    });
  });

  it("looks only at active roles of the people asked about", async () => {
    const tx = makeTx();
    tx.userRole.findMany.mockResolvedValue([]);

    await assertUsersConflictFree(tx as never, ["u1", "u2"]);

    expect(tx.userRole.findMany.mock.calls[0]?.[0].where).toEqual({ userId: { in: ["u1", "u2"] }, role: { status: "active" } });
  });

  it("does not query at all for nobody", async () => {
    const tx = makeTx();

    await assertUsersConflictFree(tx as never, []);

    expect(tx.userRole.findMany).not.toHaveBeenCalled();
  });

  it("names the person when asked, for an edit that touches several", async () => {
    const tx = makeTx();
    tx.userRole.findMany.mockResolvedValue([held("u1", ["bank_change:create"], ["bank_change:approve"])]);
    tx.user.findUnique.mockResolvedValue({ name: null, email: "priya@acme.in", employee: { name: "Priya Sharma" } });

    await expect(assertUsersConflictFree(tx as never, ["u1"], { named: true })).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/\(bank_change:create \+ bank_change:approve\) for Priya Sharma$/),
    });
  });

  it("a grant at scope none gives nothing, so it is not half of a pair", async () => {
    const tx = makeTx();
    tx.userRole.findMany.mockResolvedValue([held("u1", ["payroll:prepare"], ["payroll:approve", "none"])]);

    await expect(assertUsersConflictFree(tx as never, ["u1"])).resolves.toBeUndefined();
  });
});

describe("assertGrantsConflictFree", () => {
  it("refuses a single role holding both halves, and passes one that does not", () => {
    expect(() =>
      assertGrantsConflictFree([
        { permission: "payroll:prepare", scope: "all" },
        { permission: "payroll:approve", scope: "team" },
      ]),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    expect(() => assertGrantsConflictFree([{ permission: "payroll:prepare", scope: "all" }])).not.toThrow();
  });
});

describe("assertNotLastSuperAdmin", () => {
  it("passes while another active login holds Super Admin", async () => {
    const tx = makeTx();
    tx.userRole.count.mockResolvedValue(1);

    await expect(assertNotLastSuperAdmin(tx as never, "u1")).resolves.toBeUndefined();
  });

  it("refuses with a 409 when nobody else holds it", async () => {
    const tx = makeTx();
    tx.userRole.count.mockResolvedValue(0);

    await expect(assertNotLastSuperAdmin(tx as never, "u1")).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: expect.stringMatching(/last Super Admin/),
    });
  });

  it("fix 09: counts only other people, on an active role, whose login is active — an invited login cannot sign in either", async () => {
    const tx = makeTx();
    tx.userRole.count.mockResolvedValue(1);

    await assertNotLastSuperAdmin(tx as never, "u1");

    expect(tx.userRole.count.mock.calls[0]?.[0].where).toEqual({
      userId: { not: "u1" },
      role: { code: "super_admin", status: "active" },
      user: { status: "active" },
    });
  });
});

describe("fix 09: who may administer which role", () => {
  const SUPER_ADMIN = { canAssignRoles: true, canManageRoles: true };
  const ORG_ADMIN = { canAssignRoles: true, canManageRoles: false };
  const NEITHER = { canAssignRoles: false, canManageRoles: false };
  const manages = [{ permission: "role:manage", scope: "all" }];
  const assigns = [{ permission: "role:assign", scope: "all" }];
  const plain = [{ permission: "employee:read", scope: "all" }];

  it("grantsRoleManagement ignores a role:manage grant at scope none", () => {
    expect(grantsRoleManagement(manages)).toBe(true);
    expect(grantsRoleManagement([{ permission: "role:manage", scope: "none" }])).toBe(false);
  });

  it("assertMayAdministerRole: role:assign for any role, role:manage as well for a role that manages roles", () => {
    expect(() => assertMayAdministerRole(NEITHER, plain)).toThrowError(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
    expect(() => assertMayAdministerRole(ORG_ADMIN, plain)).not.toThrow();
    expect(() => assertMayAdministerRole(ORG_ADMIN, assigns)).not.toThrow();
    expect(() => assertMayAdministerRole(ORG_ADMIN, manages)).toThrowError(expect.objectContaining({ status: 403 }));
    expect(() => assertMayAdministerRole(SUPER_ADMIN, manages)).not.toThrow();
  });

  it("decision 09-6 assertMayManageRoles: only role:manage passes — role:assign alone does not", () => {
    expect(() => assertMayManageRoles(SUPER_ADMIN)).not.toThrow();
    expect(() => assertMayManageRoles(ORG_ADMIN)).toThrowError(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
    expect(() => assertMayManageRoles(NEITHER)).toThrowError(expect.objectContaining({ status: 403 }));
  });

  it("assertMayDisableHolder: anyone may be disabled on settings:manage unless they administer roles", () => {
    expect(() => assertMayDisableHolder(NEITHER, plain)).not.toThrow();
    expect(() => assertMayDisableHolder(NEITHER, [])).not.toThrow();
    expect(() => assertMayDisableHolder(NEITHER, assigns)).toThrowError(expect.objectContaining({ status: 403 }));
    expect(() => assertMayDisableHolder(ORG_ADMIN, assigns)).not.toThrow();
    expect(() => assertMayDisableHolder(ORG_ADMIN, [...plain, ...manages])).toThrowError(expect.objectContaining({ status: 403 }));
    expect(() => assertMayDisableHolder(SUPER_ADMIN, manages)).not.toThrow();
  });
});
