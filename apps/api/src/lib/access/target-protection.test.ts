// PLT-004 unit tests: the protected-account checks, with the database reads stubbed. The rule itself
// (`administratorRefusal`) is tested in role-guards.test.ts; the same paths run against real Postgres in
// integration/target-protection.int.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAccess, type Access, type AccessAssignment } from "./rbac.js";

const state = vi.hoisted(() => ({
  accessByUser: new Map<string, Access>(),
  authority: { canAssignRoles: false, canManageRoles: false },
}));

vi.mock("./access.js", () => ({
  loadAccess: vi.fn(async (_tx: unknown, user: { id: string }) => state.accessByUser.get(user.id) ?? buildAccess({ userId: user.id, employeeId: null, assignments: [] })),
  resolveRoleAdminAuthority: vi.fn(async () => state.authority),
  // Pass-through: every candidate is re-tested by the caller's predicate in these tests.
  keepEffectiveHolders: vi.fn(async (_tx: unknown, ids: readonly string[], test: (access: Access) => boolean) =>
    ids.filter((id) => test(state.accessByUser.get(id) ?? buildAccess({ userId: id, employeeId: null, assignments: [] }))),
  ),
}));

// Decision OWN-1: these tests run outside a tenant context, with no legacy owner record.
vi.mock("./ownership.js", async (importOriginal) => ({ ...(await importOriginal<object>()), outsideWorkforceIds: async () => [] }));

import { AppError } from "../errors.js";
import { assertMayAdministerUserRoles, assertMayChangeEmployeeAccount, isProtectedAdministrator, protectedEmployeesBeyondAuthority } from "./target-protection.js";

const role = (grants: { permission: string; scope: string }[]): AccessAssignment => ({
  roleStatus: "active",
  grants: grants as AccessAssignment["grants"],
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
});

const accessOf = (userId: string, employeeId: string | null, grants: { permission: string; scope: string }[]): Access =>
  buildAccess({ userId, employeeId, assignments: grants.length ? [role(grants)] : [] });

const ORDINARY = [{ permission: "employee:write", scope: "all" }, { permission: "roster:assign", scope: "all" }];
const ORG_ADMIN = [{ permission: "role:assign", scope: "all" }, { permission: "employee:write", scope: "all" }];
const SUPER_ADMIN = [{ permission: "role:manage", scope: "all" }, { permission: "role:assign", scope: "all" }];

/** A transaction with the reads the checks make: the employee's login, the lock, and the users of a run. */
const makeTx = (logins: Record<string, { id: string; employeeId: string } | null> = {}) => {
  const tx = {
    user: {
      findFirst: vi.fn(async ({ where }: { where: { employeeId: string } }) => logins[where.employeeId] ?? null),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const access = state.accessByUser.get(where.id);
        return access ? { id: where.id, employeeId: access.employeeId } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, employeeId: state.accessByUser.get(id)?.employeeId ?? null })),
      ),
    },
    userRole: {
      findMany: vi.fn(async () => [{ userId: "sa" }, { userId: "oa" }, { userId: "hr" }]),
    },
    userPermissionOverride: { findMany: vi.fn(async () => []) },
    // Decision OWN-1: no owner recorded in these tests (the owner rule has its own tests).
    tenant: { findFirst: vi.fn(async () => ({ ownerUserId: null })), findUnique: vi.fn(async () => ({ legacyOwnerEmployeeId: null })) },
    $executeRaw: vi.fn(async () => 0),
  };
  return tx;
};

const ACTOR = { tenantId: "t1", actorUserId: "hr" };

describe("PLT-004 target protection", () => {
  beforeEach(() => {
    state.accessByUser = new Map([
      ["hr", accessOf("hr", "e-hr", ORDINARY)],
      ["sa", accessOf("sa", "e-sa", SUPER_ADMIN)],
      ["oa", accessOf("oa", "e-oa", ORG_ADMIN)],
      ["emp", accessOf("emp", "e-emp", [{ permission: "employee:read", scope: "self" }])],
    ]);
    state.authority = { canAssignRoles: false, canManageRoles: false };
  });

  it("classifies a protected administrator by an administrative permission, not by a role name", () => {
    expect(isProtectedAdministrator(accessOf("hr", "e", ORDINARY))).toBe(false);
    expect(isProtectedAdministrator(accessOf("oa", "e", ORG_ADMIN))).toBe(true);
    expect(isProtectedAdministrator(accessOf("sa", "e", SUPER_ADMIN))).toBe(true);
    expect(isProtectedAdministrator(accessOf("x", "e", [{ permission: "settings:manage", scope: "all" }]))).toBe(true);
  });

  describe("assertMayChangeEmployeeAccount", () => {
    it("an employee with no login, or an ordinary login, costs one lookup and takes no lock", async () => {
      const tx = makeTx({ "e-emp": { id: "emp", employeeId: "e-emp" }, "e-none": null });
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-emp")).resolves.toBeUndefined();
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-none")).resolves.toBeUndefined();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it("refuses an HR-style actor (company-wide employee:write, no role administration) on a Super Admin, under the lock", async () => {
      const tx = makeTx({ "e-sa": { id: "sa", employeeId: "e-sa" } });
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-sa")).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it("refuses role:assign on a Super Admin (role:manage is needed for a role manager)", async () => {
      state.authority = { canAssignRoles: true, canManageRoles: false };
      const tx = makeTx({ "e-sa": { id: "sa", employeeId: "e-sa" } });
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-sa")).rejects.toThrow(/Only a Super Admin can change the record of someone who manages roles/);
    });

    it("lets role:assign change an Organization Admin's record, and a role manager change a Super Admin's", async () => {
      const tx = makeTx({ "e-oa": { id: "oa", employeeId: "e-oa" }, "e-sa": { id: "sa", employeeId: "e-sa" } });
      state.authority = { canAssignRoles: true, canManageRoles: false };
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-oa")).resolves.toBeUndefined();
      state.authority = { canAssignRoles: true, canManageRoles: true };
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-sa")).resolves.toBeUndefined();
    });

    it("reads the action into the refusal, so a roster change says so", async () => {
      const tx = makeTx({ "e-oa": { id: "oa", employeeId: "e-oa" } });
      await expect(assertMayChangeEmployeeAccount(tx as never, ACTOR, "e-oa", "change the roster of")).rejects.toThrow(/change the roster of someone/);
    });
  });

  describe("assertMayAdministerUserRoles", () => {
    it("the role being given is not the only thing at stake: a Super Admin's roles need role:manage", async () => {
      const tx = makeTx();
      await expect(assertMayAdministerUserRoles(tx as never, { canAssignRoles: true, canManageRoles: false }, "sa", "change the roles of")).rejects.toMatchObject({ status: 403 });
      await expect(assertMayAdministerUserRoles(tx as never, { canAssignRoles: true, canManageRoles: true }, "sa", "change the roles of")).resolves.toBeUndefined();
    });

    it("an ordinary person's roles need only the authority over the role itself (checked by the caller)", async () => {
      const tx = makeTx();
      await expect(assertMayAdministerUserRoles(tx as never, { canAssignRoles: false, canManageRoles: false }, "emp", "change the roles of")).resolves.toBeUndefined();
    });
  });

  describe("protectedEmployeesBeyondAuthority", () => {
    it("names the protected administrators the actor may not change, by employee id, and no one else", async () => {
      state.authority = { canAssignRoles: true, canManageRoles: false };
      const tx = makeTx();
      const excluded = await protectedEmployeesBeyondAuthority(tx as never, "hr", "change the roster of");
      expect([...excluded]).toEqual(["e-sa"]);
    });

    it("excludes nobody for a Super Admin actor, who may change every administrator", async () => {
      state.authority = { canAssignRoles: true, canManageRoles: true };
      expect([...(await protectedEmployeesBeyondAuthority(makeTx() as never, "hr", "change the roster of"))]).toEqual([]);
    });
  });
});
