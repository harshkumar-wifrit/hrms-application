import { describe, expect, it } from "vitest";
import { PERMISSION_KEYS } from "@hrms/shared";
import { NON_DELEGABLE_PERMISSIONS, auditPermissionKeys, isDelegable, rolePermissionKeys } from "./non-delegable.js";

describe("NON_DELEGABLE_PERMISSIONS (PRD §7 rule 4 — role administration, payroll approval and audit access cannot be delegated)", () => {
  it("lists every audit permission, so a new audit:* key cannot ship delegable by accident", () => {
    for (const key of auditPermissionKeys()) expect(NON_DELEGABLE_PERMISSIONS).toContain(key);
    expect(auditPermissionKeys().length).toBeGreaterThanOrEqual(2);
  });

  it("lists every role-administration permission", () => {
    for (const key of rolePermissionKeys()) expect(NON_DELEGABLE_PERMISSIONS).toContain(key);
    expect(rolePermissionKeys().length).toBeGreaterThanOrEqual(2);
  });

  it("only names permissions that exist", () => {
    for (const key of NON_DELEGABLE_PERMISSIONS) expect(PERMISSION_KEYS).toContain(key);
  });

  it("is exactly role administration, payroll approval and audit access", () => {
    expect([...NON_DELEGABLE_PERMISSIONS].sort()).toEqual([...rolePermissionKeys(), "payroll:approve", ...auditPermissionKeys()].sort());
  });

  it("isDelegable refuses those and allows ordinary permissions", () => {
    for (const key of ["audit:read", "audit:export", "role:manage", "role:assign", "payroll:approve"]) expect(isDelegable(key)).toBe(false);
    expect(isDelegable("leave:approve")).toBe(true);
    expect(isDelegable("approval:act")).toBe(true);
  });
});
