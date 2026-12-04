import { describe, expect, it } from "vitest";
import { isMfaMandatoryRole } from "./mandatory-roles.js";

describe("roles PLT-002 makes require a second factor", () => {
  it.each(["super_admin", "payroll_admin"])("%s itself", (code) => {
    expect(isMfaMandatoryRole({ code, basedOn: null })).toBe(true);
  });

  it("a copy of either, so cloning cannot be a way round it", () => {
    expect(isMfaMandatoryRole({ code: "custom_payroll_lead", basedOn: "payroll_admin" })).toBe(true);
    expect(isMfaMandatoryRole({ code: "custom_owner", basedOn: "super_admin" })).toBe(true);
  });

  it.each(["hr_admin", "manager", "employee", "auditor"])("not %s, which a tenant may add to but PLT-002 does not name", (code) => {
    expect(isMfaMandatoryRole({ code, basedOn: null })).toBe(false);
    expect(isMfaMandatoryRole({ code: "custom_x", basedOn: code })).toBe(false);
  });
});
