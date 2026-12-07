// Spec 78 (RBAC-OVR-1): effective access = (role grants ∪ eligible Allows) − eligible Denies, folded in `buildAccess`.
import { describe, expect, it } from "vitest";
import { assignment } from "../../test-support/access.js";
import { buildAccess, can, permissionsOf, resolvedGrant, type AccessAssignment, type AccessOverride } from "./rbac.js";
import { getRoleTemplate } from "./role-templates.js";

const allow = (permission: string, scope: AccessOverride["scope"], target: Partial<Pick<AccessOverride, "scopeEntityId" | "scopeBranchId" | "scopeDepartmentId">> = {}): AccessOverride => ({
  permission,
  effect: "allow",
  scope,
  scopeEntityId: target.scopeEntityId ?? null,
  scopeBranchId: target.scopeBranchId ?? null,
  scopeDepartmentId: target.scopeDepartmentId ?? null,
});
const deny = (permission: string): AccessOverride => ({ permission, effect: "deny", scope: null, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null });

const employeeRole: AccessAssignment = { roleStatus: "active", grants: getRoleTemplate("employee").grants, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null };
const build = (assignments: readonly AccessAssignment[], overrides: readonly AccessOverride[] = [], employeeId: string | null = "emp-self") =>
  buildAccess({ userId: "u1", employeeId, assignments, overrides });

describe("Owner acceptance case: three employees with the Employee role", () => {
  const a = build([employeeRole], [allow("employee:write", "self")]);
  const b = build([employeeRole], [deny("document:upload")]);
  const c = build([employeeRole]);

  it("Employee A gains employee:write at Self only", () => {
    expect(can(a, "employee:write")).toBe("self");
    expect(resolvedGrant(a, "employee:write")).toMatchObject({ self: true, team: false, entityIds: [], branchIds: [], departmentIds: [] });
  });

  it("Employee B loses document:upload", () => {
    expect(can(b, "document:upload")).toBe("none");
    expect(permissionsOf(b)).not.toHaveProperty("document:upload");
  });

  it("Employee C keeps exactly the role defaults, and A and B keep everything else", () => {
    expect(permissionsOf(c)).toEqual(Object.fromEntries(getRoleTemplate("employee").grants.map((grant) => [grant.permission, grant.scope])));
    expect({ ...permissionsOf(a), "employee:write": undefined }).toEqual({ ...permissionsOf(c), "employee:write": undefined });
    expect({ ...permissionsOf(b), "document:upload": undefined }).toEqual({ ...permissionsOf(c), "document:upload": undefined });
  });

  it("resetting A (no overrides) restores role inheritance", () => {
    expect(permissionsOf(build([employeeRole], []))).toEqual(permissionsOf(c));
  });
});

describe("buildAccess with individual overrides", () => {
  it("a Deny beats every role that grants the permission, at every scope including self and masked", () => {
    const access = build([assignment({ "employee:read": "all" }), assignment({ "employee:read": "self" }), assignment({ "employee:read-personal": "masked" })], [deny("employee:read"), deny("employee:read-personal")]);
    expect(can(access, "employee:read")).toBe("none");
    expect(resolvedGrant(access, "employee:read")).toMatchObject({ self: false, team: false, masked: false });
    expect(can(access, "employee:read-personal")).toBe("none");
  });

  it("a targeted Allow adds exactly its target, never a wider reach (placement, not rank)", () => {
    const access = build([assignment({ "document:view": "department" }, { departmentId: "d1" })], [allow("document:view", "branch", { scopeBranchId: "b1" })]);
    expect(resolvedGrant(access, "document:view")).toMatchObject({ departmentIds: ["d1"], branchIds: ["b1"], entityIds: [] });
  });

  it("an Allow at team or self contributes the flag only", () => {
    expect(resolvedGrant(build([], [allow("employee:read", "team")]), "employee:read")).toMatchObject({ scope: "team", team: true, self: false });
    expect(resolvedGrant(build([], [allow("employee:read", "self")]), "employee:read")).toMatchObject({ scope: "self", team: false, self: true });
  });

  it("§5.2/§7: a Team or Self Allow on a login with no employee record contributes nothing, not even the scope label", () => {
    expect(can(build([], [allow("report:view", "team")], null), "report:view")).toBe("none");
    expect(can(build([], [allow("employee:write", "self")], null), "employee:write")).toBe("none");
    expect(permissionsOf(build([], [allow("report:view", "team"), allow("employee:write", "self")], null))).toEqual({});
    // A placement Allow does not depend on the link; and a role's own team grant is unchanged (role behaviour as before).
    expect(can(build([], [allow("report:view", "all")], null), "report:view")).toBe("all");
    expect(can(build([assignment({ "report:view": "team" })], [], null), "report:view")).toBe("team");
  });

  it("a targeted Allow without its target contributes nothing (fails closed)", () => {
    expect(can(build([], [allow("document:view", "branch")]), "document:view")).toBe("none");
  });

  it("ignores an Allow the policy does not permit (a protected key, a Deny-only key, an unlisted scope, an unknown key)", () => {
    const access = build([], [allow("role:manage", "all"), allow("employee:export", "all"), allow("attendance:correct", "self"), allow("payroll:run", "all"), allow("report:view", "masked")]);
    expect(permissionsOf(access)).toEqual({});
  });

  it("ignores a Deny of a protected key, so a stray row can never strip role or security administration", () => {
    const superAdmin: AccessAssignment = { roleStatus: "active", grants: getRoleTemplate("super_admin").grants, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null };
    const access = build([superAdmin], [deny("role:manage"), deny("role:assign"), deny("settings:manage"), deny("audit:read")]);
    expect(can(access, "role:manage")).toBe("all");
    expect(can(access, "role:assign")).toBe("all");
    expect(can(access, "settings:manage")).toBe("all");
    expect(can(access, "audit:read")).toBe("all");
  });

  it("ignores a Deny of an Allow-only key (leave:apply, resignation:submit)", () => {
    const access = build([employeeRole], [deny("leave:apply"), deny("resignation:submit")]);
    expect(can(access, "leave:apply")).toBe("self");
    expect(can(access, "resignation:submit")).toBe("self");
  });

  it("an Allow on an inactive role's permission still applies, and an inactive role still gives nothing", () => {
    const access = build([{ ...assignment({ "report:view": "all" }), roleStatus: "inactive" }], [allow("report:view", "team")]);
    expect(can(access, "report:view")).toBe("team");
  });

  it("without overrides it is exactly the role union (unchanged behaviour)", () => {
    const roles = [assignment({ "employee:read": "team" }), assignment({ "employee:read": "department" }, { departmentId: "d1" })];
    expect(buildAccess({ userId: "u1", employeeId: "emp", assignments: roles })).toEqual(buildAccess({ userId: "u1", employeeId: "emp", assignments: roles, overrides: [] }));
  });
});
