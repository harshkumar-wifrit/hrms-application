import { describe, expect, it } from "vitest";
import { PRD_PHASE1_GRANTS, PRD_PHASE1_PINNED } from "../../test-support/fixtures/prd-matrix.fixture.js";
import { ROLE_TEMPLATES, ROLE_TEMPLATE_CODES } from "./role-templates.js";
import { SOD_CONFLICTS, findSodConflict } from "./sod.js";
import { PERMISSIONS, type Permission, type Scope } from "./rbac.js";

const mismatch = (role: string, permission: Permission, actual: Scope | undefined, expected: Scope | undefined): string | null =>
  actual === expected ? null : `${role} ${permission}: expected ${expected ?? "denied"}, received ${actual ?? "denied"}`;

describe("Spec 42 PRD §7 Phase 1 authorization matrix", () => {
  it("checks grants, denials and scopes for all 13 role templates", () => {
    const problems: string[] = [];
    for (const [permission, expectedByRole] of Object.entries({ ...PRD_PHASE1_GRANTS, ...PRD_PHASE1_PINNED }) as [Permission, Record<string, Scope>][]) {
      for (const role of ROLE_TEMPLATE_CODES) {
        const template = ROLE_TEMPLATES.find((item) => item.code === role)!;
        const shipped = template.grants.find((grant) => grant.permission === permission)?.scope;
        // Controlled negative run: mutate this test's in-memory view, never the role template or database.
        const actual = process.env.SPEC42_MUTATE_GRANT === "1" && role === "manager" && permission === "employee:read" ? "all" : shipped;
        const problem = mismatch(role, permission, actual, expectedByRole[role]);
        if (problem) problems.push(problem);
      }
    }
    expect(problems).toEqual([]);
  });

  it("accounts for every permission key exactly once (PRD row or pinned interpretation)", () => {
    const both = Object.keys(PRD_PHASE1_GRANTS).filter((key) => key in PRD_PHASE1_PINNED);
    const missing = PERMISSIONS.filter((permission) => !(permission in PRD_PHASE1_GRANTS) && !(permission in PRD_PHASE1_PINNED));
    expect(both, "listed twice").toEqual([]);
    expect(missing, `Permissions with no PRD §7 row or pinned interpretation: ${missing.join(", ")}`).toEqual([]);
  });

  it("identifies the exact role and permission when a grant changes", () => {
    expect(mismatch("manager", "employee:read", "all", "team")).toBe("manager employee:read: expected team, received all");
  });

  it("keeps every default template free of PRD segregation conflicts", () => {
    expect(SOD_CONFLICTS.map((item) => item.permissions)).toEqual([
      ["payroll:prepare", "payroll:approve"],
      ["bank_change:create", "bank_change:approve"],
    ]);
    for (const template of ROLE_TEMPLATES) {
      expect(findSodConflict(new Set(template.grants.map((grant) => grant.permission))), template.code).toBeNull();
    }
  });
});
