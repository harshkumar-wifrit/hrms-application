import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "./rbac.js";
import { isSensitivePermission } from "./sensitive-permissions.js";

describe("isSensitivePermission", () => {
  it("covers the PRD §7 rule 7 families: field, role, audit, export, payroll and bank details", () => {
    for (const permission of [
      "field:salary",
      "role:manage",
      "role:assign",
      "audit:read",
      "audit:export",
      "employee:export",
      "report:export",
      "payroll:prepare",
      "payroll:approve",
      "bank_change:create",
      "bank_change:approve",
    ]) {
      expect(isSensitivePermission(permission), permission).toBe(true);
    }
  });

  it("leaves everyday permissions alone", () => {
    for (const permission of ["employee:read", "employee:write", "org:manage", "attendance:check-in", "leave:apply", "leave:approve", "settings:manage", "document:view", "approval:act"]) {
      expect(isSensitivePermission(permission), permission).toBe(false);
    }
  });

  it("flags exactly these of today's keys", () => {
    expect(PERMISSIONS.filter(isSensitivePermission)).toEqual([
      "employee:export",
      "report:export",
      "role:manage",
      "role:assign",
      "audit:read",
      "audit:export",
      "field:salary:read",
      "field:salary:write",
      "field:bank:read",
      "field:bank:write",
      "field:statutory_id:read",
      "field:statutory_id:write",
      "field:medical:read",
      "field:medical:write",
      "field:disciplinary:read",
      "field:disciplinary:write",
      "payroll:prepare",
      "payroll:approve",
      "bank_change:create",
      "bank_change:approve",
    ]);
  });
});
