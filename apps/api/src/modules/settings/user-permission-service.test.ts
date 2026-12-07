// Spec 78: the pure parts of the individual-permission service. The database paths (guards inside the lock, RLS,
// escalation against real placements, open approvals) are covered by integration/user-permissions.int.test.ts.
import { describe, expect, it } from "vitest";
import { PERMISSION_KEYS } from "@hrms/shared";
import { buildAccess, type AccessAssignment, type Scope } from "../../lib/access/rbac.js";
import { getRoleTemplate } from "../../lib/access/role-templates.js";
import { actorCoversAllow, explainPermissions, overridesFingerprint, overrideState, protectedAdministratorRefusal } from "./user-permission-service.js";
import { overrideInvalidity } from "./override-revalidation.js";

const row = (overrides: Partial<Parameters<typeof overridesFingerprint>[0][number]> & { id: string }) => ({
  permission: "document:upload",
  effect: "deny" as const,
  scope: null,
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
  ...overrides,
});

describe("overridesFingerprint", () => {
  it("is stable whatever the row order, and changes when any row changes", () => {
    const a = row({ id: "o1" });
    const b = row({ id: "o2", permission: "employee:write", effect: "allow" as never, scope: "self" });
    expect(overridesFingerprint([a, b])).toBe(overridesFingerprint([b, a]));
    expect(overridesFingerprint([a])).not.toBe(overridesFingerprint([a, b]));
    expect(overridesFingerprint([])).not.toBe(overridesFingerprint([a]));
    expect(overridesFingerprint([])).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("overrideState (audit diff values)", () => {
  it("names inherit, deny and allow with scope and target", () => {
    expect(overrideState(null)).toBe("inherit");
    expect(overrideState({ effect: "deny", scope: null, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null })).toBe("deny");
    expect(overrideState({ effect: "allow", scope: "self", scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null })).toBe("allow:self");
    expect(overrideState({ effect: "allow", scope: "branch", scopeEntityId: null, scopeBranchId: "b1", scopeDepartmentId: null })).toBe("allow:branch:b1");
  });
});

describe("D-78-4 protected administrators", () => {
  const superAdminGrants = getRoleTemplate("super_admin").grants;
  const orgAdminGrants = getRoleTemplate("organization_admin").grants;

  it("anyone may have an ordinary user's permissions changed by a role manager", () => {
    expect(protectedAdministratorRefusal({ canAssignRoles: true, canManageRoles: true }, getRoleTemplate("employee").grants)).toBeNull();
  });

  it("a role administrator needs an actor who could revoke their roles", () => {
    expect(protectedAdministratorRefusal({ canAssignRoles: true, canManageRoles: true }, superAdminGrants)).toBeNull();
    expect(protectedAdministratorRefusal({ canAssignRoles: false, canManageRoles: true }, orgAdminGrants)).toMatch(/give and take away roles/);
    expect(protectedAdministratorRefusal({ canAssignRoles: true, canManageRoles: false }, superAdminGrants)).toMatch(/Only a Super Admin/);
  });
});

describe("§8.2 escalation guard (placement, never rank)", () => {
  const tx = {} as never; // only the `self` case reads the database
  const actor = (grants: AccessAssignment[]) => buildAccess({ userId: "actor", employeeId: "emp-actor", assignments: grants });
  const role = (permission: string, scope: string, target: Partial<AccessAssignment> = {}): AccessAssignment => ({
    roleStatus: "active",
    grants: [{ permission, scope: scope as never }],
    scopeEntityId: null,
    scopeBranchId: null,
    scopeDepartmentId: null,
    ...target,
  });
  const target = (scope: string, ids: { e?: string; b?: string; d?: string; le?: string } = {}) => ({
    scope: scope as never,
    scopeEntityId: ids.e ?? null,
    scopeBranchId: ids.b ?? null,
    scopeDepartmentId: ids.d ?? null,
    legalEntityOfBranch: ids.le ?? null,
  });
  const subject = { employeeId: "emp-subject" };

  it("an actor cannot allow a permission they do not hold", async () => {
    expect(await actorCoversAllow(tx, actor([]), "document:view", target("branch", { b: "b1", le: "e1" }), subject)).toBe(false);
  });

  it("all covers everything except via the self lookup", async () => {
    const a = actor([role("document:view", "all")]);
    for (const t of [target("all"), target("entity", { e: "e1" }), target("branch", { b: "b1", le: "e1" }), target("department", { d: "d1" }), target("team")]) {
      expect(await actorCoversAllow(tx, a, "document:view", t, subject)).toBe(true);
    }
  });

  it("a branch is covered by the same branch or its legal entity, never by another branch", async () => {
    expect(await actorCoversAllow(tx, actor([role("document:view", "branch", { scopeBranchId: "b1" })]), "document:view", target("branch", { b: "b1", le: "e1" }), subject)).toBe(true);
    expect(await actorCoversAllow(tx, actor([role("document:view", "entity", { scopeEntityId: "e1" })]), "document:view", target("branch", { b: "b1", le: "e1" }), subject)).toBe(true);
    expect(await actorCoversAllow(tx, actor([role("document:view", "branch", { scopeBranchId: "b2" })]), "document:view", target("branch", { b: "b1", le: "e1" }), subject)).toBe(false);
  });

  it("a department reach never covers a branch or the whole company, and team needs all", async () => {
    const a = actor([role("document:view", "department", { scopeDepartmentId: "d1" })]);
    expect(await actorCoversAllow(tx, a, "document:view", target("department", { d: "d1" }), subject)).toBe(true);
    expect(await actorCoversAllow(tx, a, "document:view", target("department", { d: "d2" }), subject)).toBe(false);
    expect(await actorCoversAllow(tx, a, "document:view", target("branch", { b: "b1", le: "e1" }), subject)).toBe(false);
    expect(await actorCoversAllow(tx, a, "document:view", target("all"), subject)).toBe(false);
    expect(await actorCoversAllow(tx, actor([role("document:view", "team")]), "document:view", target("team"), subject)).toBe(false);
  });
});

describe("explainPermissions (the drawer's view; never used to authorise)", () => {
  const employeeRole: AccessAssignment = { roleStatus: "active", grants: getRoleTemplate("employee").grants, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null };
  const roleAccess = buildAccess({ userId: "u", employeeId: "e", assignments: [employeeRole] });
  const now = new Date("2026-12-06T10:00:00.000Z");
  const override = (permission: string, effect: "allow" | "deny", scope: Scope | null) => ({
    id: `o-${permission}`, userId: "u", permission, effect, scope, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null,
    reason: "Because", createdBy: "admin", createdAt: now, revokedAt: null, revokedBy: null, revokeReason: null, endReason: null,
  });
  const explain = (overrides: ReturnType<typeof override>[]) =>
    explainPermissions({
      roleAccess,
      effective: buildAccess({ userId: "u", employeeId: "e", assignments: [employeeRole], overrides }),
      overrides,
      sources: new Map([["document:upload", [{ roleName: "Employee", scope: "self", target: null }]]]),
      targetNames: { entity: new Map(), branch: new Map(), department: new Map() },
      names: new Map([["admin", "Anita Rao"]]),
    });

  it("lists every key once, with inherited, override, effective and eligibility", () => {
    const rows = explain([override("document:upload", "deny", null), override("employee:write", "allow", "self")]);
    expect(rows.map((r) => r.permission)).toEqual([...PERMISSION_KEYS]);
    const upload = rows.find((r) => r.permission === "document:upload")!;
    expect(upload).toMatchObject({ inherited: { scope: "self" }, effective: { scope: "none" }, override: { effect: "deny", createdBy: "Anita Rao" }, noEffect: false });
    expect(rows.find((r) => r.permission === "employee:write")).toMatchObject({ inherited: { scope: "none" }, effective: { scope: "self" }, noEffect: false });
    expect(rows.find((r) => r.permission === "role:manage")!.eligibility).toMatchObject({ allow: false, deny: false });
  });

  it("flags an override that changes nothing today", () => {
    const rows = explain([override("document:view", "allow", "self"), override("report:export", "deny", null)]);
    expect(rows.find((r) => r.permission === "document:view")!.noEffect).toBe(true);
    expect(rows.find((r) => r.permission === "report:export")!.noEffect).toBe(true);
  });
});

describe("§10 revalidation outcomes", () => {
  const facts = { hasEmployee: true, activeEntityIds: new Set(["e1"]), activeBranchIds: new Set(["b1"]), departmentIds: new Set(["d1"]) };
  const r = (overrides: Partial<Parameters<typeof overrideInvalidity>[0]>) => ({
    id: "o", userId: "u", permission: "document:view", effect: "allow" as const, scope: "branch", scopeEntityId: null, scopeBranchId: "b1", scopeDepartmentId: null, ...overrides,
  });

  it("keeps a valid override", () => {
    expect(overrideInvalidity(r({}), facts)).toBeNull();
    expect(overrideInvalidity(r({ effect: "deny", scope: null, scopeBranchId: null, permission: "document:upload" }), facts)).toBeNull();
  });

  it("revokes an override whose key or scope is no longer eligible", () => {
    expect(overrideInvalidity(r({ permission: "role:manage", scope: "all", scopeBranchId: null }), facts)).toMatch(/no longer be allowed/);
    expect(overrideInvalidity(r({ effect: "deny", scope: null, scopeBranchId: null, permission: "leave:apply" }), facts)).toMatch(/no longer be denied/);
  });

  it("revokes an Allow whose target is no longer active", () => {
    expect(overrideInvalidity(r({ scopeBranchId: "b-closed" }), facts)).toMatch(/branch is no longer active/);
    expect(overrideInvalidity(r({ scope: "entity", scopeBranchId: null, scopeEntityId: "e-closed" }), facts)).toMatch(/legal entity/);
    expect(overrideInvalidity(r({ scope: "department", scopeBranchId: null, scopeDepartmentId: "d-gone" }), facts)).toMatch(/department/);
  });

  it("revokes a team or self Allow when the user has no employee record", () => {
    expect(overrideInvalidity(r({ scope: "self", scopeBranchId: null, permission: "employee:write" }), { ...facts, hasEmployee: false })).toMatch(/no employee record/);
  });
});
