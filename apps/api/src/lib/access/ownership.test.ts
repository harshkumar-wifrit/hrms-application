// Decision OWN-1: the organization owner's authority and protection, at the level of the pure resolver and the owner rule.
// The database-backed behaviour (ownership column, triggers, routes) is covered by integration/organization-owner.int.test.ts.
import { describe, expect, it, vi } from "vitest";
import { buildAccess, can, OWNER_PERMISSIONS, PERMISSIONS, PERSONAL_SELF_SERVICE_PERMISSIONS, RESERVED_PERMISSIONS } from "./rbac.js";
import { findSodConflict } from "./sod.js";
import { assertNotOwnerAccount, mayChangeOwnerAccount, OWNER_ACCOUNT_MESSAGE } from "./ownership.js";

describe("OWN-1 owner authority (buildAccess)", () => {
  it("gives the owner every non-personal, non-reserved permission at `all` with no role at all", () => {
    const access = buildAccess({ userId: "owner", employeeId: null, assignments: [], owner: true });
    for (const permission of OWNER_PERMISSIONS) expect(can(access, permission), permission).toBe("all");
    expect(access.owner).toBe(true);
  });

  it("covers every permission key except personal self-service and the reserved keys — new keys are included automatically", () => {
    const excluded = PERMISSIONS.filter((permission) => !OWNER_PERMISSIONS.includes(permission));
    expect(new Set(excluded)).toEqual(new Set([...PERSONAL_SELF_SERVICE_PERMISSIONS, ...RESERVED_PERMISSIONS, "attendance:read-location"]));
    expect(can(buildAccess({ userId: "owner", employeeId: null, assignments: [], owner: true }), "attendance:lock")).toBe("all");
    expect(can(buildAccess({ userId: "owner", employeeId: null, assignments: [], owner: true }), "attendance:read-location")).toBe("none");
  });

  it("never gives the owner personal self-service (clock in, apply for leave, resign) — the owner is not an employee", () => {
    const access = buildAccess({ userId: "owner", employeeId: null, assignments: [], owner: true });
    for (const permission of PERSONAL_SELF_SERVICE_PERMISSIONS) expect(can(access, permission)).toBe("none");
  });

  it("an individual Deny does not reduce the owner's authority", () => {
    const access = buildAccess({
      userId: "owner",
      employeeId: null,
      assignments: [],
      owner: true,
      overrides: [{ permission: "employee:write", effect: "deny", scope: null, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null }],
    });
    expect(can(access, "employee:write")).toBe("all");
  });

  it("a Super Admin role alone does not make someone the owner", () => {
    const access = buildAccess({
      userId: "other-super-admin",
      employeeId: "e-1",
      assignments: [{ roleStatus: "active", grants: [{ permission: "role:manage", scope: "all" }], scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null }],
    });
    expect(access.owner).toBeUndefined();
    expect(can(access, "employee:write")).toBe("none");
  });

  it("the owner's permissions hold no segregation-of-duties pair", () => {
    expect(findSodConflict(new Set(OWNER_PERMISSIONS))).toBeNull();
  });
});

describe("OWN-1 owner account protection", () => {
  const db = (ownerUserId: string | null) => ({
    tenant: { findFirst: vi.fn(async ({ where }: { where: { ownerUserId: string } }) => (where.ownerUserId === ownerUserId ? { id: "t" } : null)) },
  });

  it("refuses anyone but the owner acting on the owner's account, whatever their permissions", async () => {
    await expect(assertNotOwnerAccount(db("owner") as never, "another-super-admin", "owner")).rejects.toMatchObject({ status: 403, message: OWNER_ACCOUNT_MESSAGE });
    expect(await mayChangeOwnerAccount(db("owner") as never, "hr-admin", "owner")).toBe(false);
  });

  it("lets the owner act on their own account, and anyone act on a login that is not the owner's", async () => {
    await expect(assertNotOwnerAccount(db("owner") as never, "owner", "owner")).resolves.toBeUndefined();
    await expect(assertNotOwnerAccount(db("owner") as never, "hr-admin", "employee-login")).resolves.toBeUndefined();
    expect(await mayChangeOwnerAccount(db(null) as never, "hr-admin", "employee-login")).toBe(true);
  });
});
