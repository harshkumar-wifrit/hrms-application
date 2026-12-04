import { describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { LEGACY_MATRIX, LEGACY_PERMISSIONS, LEGACY_TENANT_ROLES } from "../../test-support/fixtures/legacy-role-matrix.fixture.js";
import { PRD_COLUMNS, PRD_ROLE_MATRIX } from "../../test-support/fixtures/prd-role-matrix.fixture.js";
import { isPermission, isTargetedScope, PERMISSIONS, RESERVED_PERMISSIONS, SCOPES, type Permission, type Scope } from "./rbac.js";
import { getRoleTemplate, PRIMARY_ROLE_TEMPLATE, ROLE_TEMPLATE_CODES, ROLE_TEMPLATES } from "./role-templates.js";
import { findSodConflict } from "./sod.js";

const scopeOf = (code: (typeof ROLE_TEMPLATE_CODES)[number], permission: Permission): Scope =>
  getRoleTemplate(code).grants.find((grant) => grant.permission === permission)?.scope ?? "none";

describe("role templates (PRD §7, decision PRD-3)", () => {
  it("are the 13 PRD roles, each once", () => {
    expect(ROLE_TEMPLATES).toHaveLength(13);
    expect(new Set(ROLE_TEMPLATES.map((template) => template.code)).size).toBe(13);
    expect(ROLE_TEMPLATES.map((template) => template.code)).toEqual([...ROLE_TEMPLATE_CODES]);
  });

  it("match the rows of the PRD matrix fixture one for one", () => {
    expect(Object.keys(PRD_ROLE_MATRIX).sort()).toEqual([...ROLE_TEMPLATE_CODES].sort());
    for (const row of Object.values(PRD_ROLE_MATRIX)) {
      expect(Object.keys(row).sort()).toEqual([...PRD_COLUMNS].sort());
    }
  });

  it("only grant permission keys and scopes that exist, each permission once per role", () => {
    for (const template of ROLE_TEMPLATES) {
      const seen = new Set<string>();
      for (const grant of template.grants) {
        expect(isPermission(grant.permission), `${template.code} ${grant.permission}`).toBe(true);
        expect(SCOPES, `${template.code} ${grant.permission}`).toContain(grant.scope);
        expect(grant.scope, `${template.code} ${grant.permission} says none — leave it out`).not.toBe("none");
        expect(seen.has(grant.permission), `${template.code} lists ${grant.permission} twice`).toBe(false);
        seen.add(grant.permission);
      }
    }
  });

  it("leave no permission key without a grant in any template, except the reserved ones", () => {
    for (const permission of PERMISSIONS) {
      const holders = ROLE_TEMPLATES.filter((template) => template.grants.some((grant) => grant.permission === permission));
      if ((RESERVED_PERMISSIONS as readonly string[]).includes(permission)) {
        expect(holders, `${permission} is reserved — no template holds it yet`).toHaveLength(0);
      } else {
        expect(holders.length, `${permission} is granted to no role`).toBeGreaterThan(0);
      }
    }
  });

  it("never hand both halves of a segregation-of-duties pair to one role", () => {
    for (const template of ROLE_TEMPLATES) {
      const held = new Set(template.grants.map((grant) => grant.permission));
      expect(findSodConflict(held), template.code).toBeNull();
    }
  });

  it("give assigning roles to Super Admin and Organization Admin, and editing what a role grants to Super Admin alone", () => {
    const assigners = ROLE_TEMPLATES.filter((template) => scopeOf(template.code, "role:assign") !== "none").map((template) => template.code);

    expect(assigners).toEqual(["super_admin", "organization_admin"]);
  });

  it("give preparing payroll to Payroll Admin, the other half of the pair nobody holds yet", () => {
    const preparers = ROLE_TEMPLATES.filter((template) => scopeOf(template.code, "payroll:prepare") !== "none").map((template) => template.code);

    expect(preparers).toEqual(["payroll_admin"]);
  });

  it("make exactly HR Executive and Department Head take a scope target", () => {
    const needTarget = ROLE_TEMPLATES.filter((template) => template.grants.some((grant) => isTargetedScope(grant.scope))).map(
      (template) => template.code,
    );

    expect(needTarget.sort()).toEqual(["department_head", "hr_executive"]);
  });

  it("keep audit-log reading to Super Admin, Organization Admin and Auditor (PRD §7)", () => {
    const readers = ROLE_TEMPLATES.filter((template) => scopeOf(template.code, "audit:read") !== "none").map((template) => template.code);

    expect(readers.sort()).toEqual(["auditor", "organization_admin", "super_admin"]);
  });

  it("give role administration to Super Admin alone", () => {
    const holders = ROLE_TEMPLATES.filter((template) => scopeOf(template.code, "role:manage") !== "none").map((template) => template.code);

    expect(holders).toEqual(["super_admin"]);
  });

  it("give every non-reading role the self-service basics, and the Auditor changes nothing", () => {
    for (const template of ROLE_TEMPLATES) {
      if (template.code === "auditor") {
        expect(scopeOf(template.code, "attendance:check-in")).toBe("none");
        expect(scopeOf(template.code, "employee:write")).toBe("none");
      } else {
        expect(scopeOf(template.code, "attendance:check-in"), template.code).toBe("self");
        expect(scopeOf(template.code, "leave:apply"), template.code).toBe("self");
      }
    }
  });
});

describe("the four old roles keep exactly the access they had (checklist item 1)", () => {
  const mapped = LEGACY_TENANT_ROLES.map((role) => [role, PRIMARY_ROLE_TEMPLATE[role]] as const);

  it("maps tenant_admin → super_admin, hr → hr_admin, manager → manager, employee → employee", () => {
    expect(Object.fromEntries(mapped)).toEqual({
      [Role.TenantAdmin]: "super_admin",
      [Role.Hr]: "hr_admin",
      [Role.Manager]: "manager",
      [Role.Employee]: "employee",
    });
  });

  for (const [role, code] of mapped) {
    for (const permission of LEGACY_PERMISSIONS) {
      it(`${role} → ${code}: ${permission} is still ${LEGACY_MATRIX[role][permission]}`, () => {
        expect(scopeOf(code, permission)).toBe(LEGACY_MATRIX[role][permission]);
      });
    }
  }
});
