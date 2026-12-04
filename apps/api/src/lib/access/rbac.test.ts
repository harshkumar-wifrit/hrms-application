import { describe, expect, it } from "vitest";
import { accessFrom, accessWith, assignment } from "../../test-support/access.js";
import { buildAccess, can, hasPermission, isPermission, permissionsOf, PERMISSIONS, resolvedGrant, widerScope } from "./rbac.js";

describe("can / hasPermission", () => {
  it("is the scope a role gives, and none for a permission nobody gave", () => {
    const access = accessWith({ "employee:read": "team" });

    expect(can(access, "employee:read")).toBe("team");
    expect(can(access, "employee:write")).toBe("none");
    expect(hasPermission(access, "employee:read")).toBe(true);
    expect(hasPermission(access, "employee:write")).toBe(false);
  });

  it("gives a user with no roles nothing at all", () => {
    const access = accessFrom([]);
    for (const permission of PERMISSIONS) expect(can(access, permission)).toBe("none");
  });
});

describe("buildAccess — a user's access is the union of their roles (PRD §7 rule 8)", () => {
  it("takes the widest scope any role gives", () => {
    const access = accessFrom([assignment({ "employee:read": "self" }), assignment({ "employee:read": "all" }), assignment({ "employee:read": "team" })]);

    expect(can(access, "employee:read")).toBe("all");
  });

  it("keeps every kind of reach that contributed, not only the widest", () => {
    // A manager who is also a department head: the reporting chain AND the department.
    const access = accessFrom([
      assignment({ "employee:read": "team" }),
      assignment({ "employee:read": "department" }, { departmentId: "d1" }),
    ]);

    expect(resolvedGrant(access, "employee:read")).toMatchObject({ team: true, self: false, departmentIds: ["d1"], branchIds: [], entityIds: [] });
  });

  it("collects the targets of several assignments of the same role", () => {
    const access = accessFrom([
      assignment({ "employee:read": "department" }, { departmentId: "d1" }),
      assignment({ "employee:read": "department" }, { departmentId: "d2" }),
      assignment({ "employee:read": "department" }, { branchId: "b1" }),
    ]);

    const grant = resolvedGrant(access, "employee:read");
    expect([...grant.departmentIds].sort()).toEqual(["d1", "d2"]);
    expect(grant.branchIds).toEqual(["b1"]);
  });

  it("ignores a role that has been deactivated", () => {
    const inactive = { ...assignment({ "employee:write": "all" }), roleStatus: "inactive" as const };

    expect(can(accessFrom([inactive, assignment({ "employee:read": "all" })]), "employee:write")).toBe("none");
  });

  it("fails closed: a targeted grant on an assignment with no target contributes nothing", () => {
    const access = accessFrom([assignment({ "employee:read": "department" })]);

    expect(can(access, "employee:read")).toBe("none");
  });

  it("ignores a permission key it does not know, and an explicit none", () => {
    const access = accessFrom([
      { ...assignment({}), grants: [{ permission: "payroll:run", scope: "all" }, { permission: "employee:read", scope: "none" }] },
    ]);

    expect(access.grants.size).toBe(0);
  });

  it("anchors team and self on the linked employee record", () => {
    expect(accessWith({ "employee:read": "team" }, { employeeId: "emp-7" }).employeeId).toBe("emp-7");
    expect(accessWith({ "employee:read": "team" }, { employeeId: null }).employeeId).toBeNull();
  });

  it("is a pure function of its input", () => {
    const input = { userId: "u1", employeeId: "e1", assignments: [assignment({ "leave:apply": "self" })] };

    expect(buildAccess(input).grants).toEqual(buildAccess(input).grants);
  });
});

describe("permissionsOf — the /me permissions field (spec 26a)", () => {
  it("lists every permission above none, at exactly the scope can() returns, and leaves none out", () => {
    const access = accessWith({ "employee:read": "team", "org:manage": "all" });

    expect(permissionsOf(access)).toEqual({ "employee:read": "team", "org:manage": "all" });
  });

  it("is {} for a user with no roles", () => {
    expect(permissionsOf(accessFrom([]))).toEqual({});
  });
});

describe("scopes", () => {
  it("orders them from the widest reach to none", () => {
    expect(widerScope("self", "team")).toBe("team");
    expect(widerScope("team", "department")).toBe("department");
    expect(widerScope("department", "branch")).toBe("branch");
    expect(widerScope("branch", "entity")).toBe("entity");
    expect(widerScope("entity", "all")).toBe("all");
    expect(widerScope("all", "none")).toBe("all");
    expect(widerScope("none", "self")).toBe("self");
  });

  it("recognises the permission keys", () => {
    expect(isPermission("role:manage")).toBe(true);
    expect(isPermission("payroll:run")).toBe(false);
  });
});
