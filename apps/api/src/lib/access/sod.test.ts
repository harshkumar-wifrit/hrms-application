import { describe, expect, it } from "vitest";
import { isPermission } from "./rbac.js";
import { assertNoSodConflict, findSodConflict, grantedPermissions, SOD_CONFLICTS, sodMessage } from "./sod.js";

describe("SOD_CONFLICTS", () => {
  it("name only permission keys that exist, two different ones per rule", () => {
    for (const { permissions } of SOD_CONFLICTS) {
      expect(isPermission(permissions[0]), permissions[0]).toBe(true);
      expect(isPermission(permissions[1]), permissions[1]).toBe(true);
      expect(permissions[0]).not.toBe(permissions[1]);
    }
  });

  it("ship the PRD §7 rule 2 pairs: prepare × approve payroll, create × approve a bank change", () => {
    expect(SOD_CONFLICTS.map((rule) => rule.permissions)).toEqual([
      ["payroll:prepare", "payroll:approve"],
      ["bank_change:create", "bank_change:approve"],
    ]);
  });
});

describe("findSodConflict", () => {
  it("finds a pair when both halves are held, in either order", () => {
    expect(findSodConflict(new Set(["payroll:approve", "report:view", "payroll:prepare"]))?.permissions).toEqual(["payroll:prepare", "payroll:approve"]);
    expect(findSodConflict(new Set(["bank_change:approve", "bank_change:create"]))?.permissions).toEqual(["bank_change:create", "bank_change:approve"]);
  });

  it("finds nothing when only one half is held, or neither", () => {
    expect(findSodConflict(new Set(["payroll:prepare"]))).toBeNull();
    expect(findSodConflict(new Set(["payroll:approve", "bank_change:create"]))).toBeNull(); // halves of different rules
    expect(findSodConflict(new Set())).toBeNull();
  });
});

describe("sodMessage", () => {
  it("names what one person would be able to do and the pair of keys", () => {
    expect(sodMessage(SOD_CONFLICTS[0]!)).toBe("This would let one person both prepare and approve payroll (payroll:prepare + payroll:approve)");
  });
});

describe("grantedPermissions", () => {
  it("ignores a grant at scope none and a key that does not exist", () => {
    const granted = grantedPermissions([
      { permission: "payroll:prepare", scope: "all" },
      { permission: "payroll:approve", scope: "none" },
      { permission: "payroll:run", scope: "all" },
    ]);

    expect([...granted]).toEqual(["payroll:prepare"]);
  });

  it("counts a grant at any real scope — a pair is a conflict however narrow either half is", () => {
    const granted = grantedPermissions([
      { permission: "payroll:prepare", scope: "department" },
      { permission: "payroll:approve", scope: "self" },
    ]);

    expect(findSodConflict(granted)).not.toBeNull();
  });
});

describe("assertNoSodConflict", () => {
  it("throws a 409 naming the pair, and passes a set without one", () => {
    expect(() => assertNoSodConflict(new Set(["payroll:prepare", "payroll:approve"]))).toThrowError(
      expect.objectContaining({ status: 409, code: "CONFLICT", message: expect.stringContaining("payroll:prepare + payroll:approve") }),
    );
    expect(() => assertNoSodConflict(new Set(["payroll:prepare"]))).not.toThrow();
  });
});
