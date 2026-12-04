import { describe, expect, it } from "vitest";
import { buildTenantListWhere, computeSubscriptionStatus, countActiveModules } from "./service.js";

describe("buildTenantListWhere", () => {
  it("returns an empty where clause when no filters are given", () => {
    expect(buildTenantListWhere({})).toEqual({});
  });

  it("filters by case-insensitive name contains when searching", () => {
    expect(buildTenantListWhere({ search: "acme" })).toEqual({
      name: { contains: "acme", mode: "insensitive" },
    });
  });

  it("filters by exact status", () => {
    expect(buildTenantListWhere({ status: "trial" })).toEqual({ status: "trial" });
  });

  it("combines search and status", () => {
    expect(buildTenantListWhere({ search: "acme", status: "active" })).toEqual({
      name: { contains: "acme", mode: "insensitive" },
      status: "active",
    });
  });
});

describe("computeSubscriptionStatus", () => {
  it("returns null when the tenant has no modules", () => {
    expect(computeSubscriptionStatus([])).toBeNull();
  });

  it("returns active when every module is active", () => {
    expect(computeSubscriptionStatus(["active", "active"])).toBe("active");
  });

  it.each([
    [["active", "expiring"], "expiring"],
    [["expiring", "grace"], "grace"],
    [["grace", "expired"], "expired"],
    [["expired", "suspended"], "suspended"],
    [["active", "suspended", "expired"], "suspended"],
  ])("picks the worst status among %j -> %s", (statuses, expected) => {
    expect(computeSubscriptionStatus(statuses)).toBe(expected);
  });
});

describe("countActiveModules", () => {
  it("counts only modules with status active", () => {
    expect(countActiveModules(["active", "expiring", "grace", "active", "expired"])).toBe(2);
  });

  it("returns 0 for an empty list", () => {
    expect(countActiveModules([])).toBe(0);
  });
});
