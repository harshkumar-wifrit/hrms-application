import { beforeEach, describe, expect, it, vi } from "vitest";

const { tenantPrismaMock } = vi.hoisted(() => ({
  tenantPrismaMock: { tenantModule: { findMany: vi.fn() }, employee: { count: vi.fn() }, user: { count: vi.fn() } },
}));
vi.mock("../../lib/tenant-scope.js", () => ({ tenantPrisma: tenantPrismaMock }));
vi.mock("../../lib/access/ownership.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Decision OWN-1: no owner and no legacy owner record in these tests.
  isOrganizationOwner: async () => false,
  outsideWorkforceIds: async () => [],
  workforceWhere: async () => ({}),
  isInWorkforce: async () => true,
  assertInWorkforce: async () => undefined,
}));

import { getSubscription } from "./subscription-service.js";

const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);

const moduleRow = (moduleCode: string, name: string, overrides: Record<string, unknown> = {}) => ({
  moduleCode,
  module: { name },
  plan: "Growth",
  price: { toNumber: () => 4999 },
  billingBasis: "flat_month",
  seatLimit: 300,
  startsAt: daysFromNow(-100),
  endsAt: daysFromNow(200),
  graceDays: 0,
  status: "active",
  ...overrides,
});

beforeEach(() => {
  tenantPrismaMock.tenantModule.findMany.mockReset();
  tenantPrismaMock.employee.count.mockReset();
  tenantPrismaMock.user.count.mockReset();
  tenantPrismaMock.employee.count.mockResolvedValue(248);
  tenantPrismaMock.user.count.mockResolvedValue(198);
});

describe("getSubscription", () => {
  it("reads the subscriptions of the tenant it was given", async () => {
    tenantPrismaMock.tenantModule.findMany.mockResolvedValue([]);

    await getSubscription("tenant-a");

    expect(tenantPrismaMock.tenantModule.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: "tenant-a" } }));
  });

  it("never exposes plan, price or billing basis to the tenant", async () => {
    tenantPrismaMock.tenantModule.findMany.mockResolvedValue([moduleRow("core_hr", "Core HR")]);

    const { modules } = await getSubscription("tenant-a");

    const [row] = modules;
    expect(row).toBeDefined();
    expect(Object.keys(row!).sort()).toEqual(
      ["effectiveStatus", "endsAt", "graceDaysLeft", "moduleCode", "moduleName", "seatLimit", "seatsUsed"].sort(),
    );
    expect(JSON.stringify(modules)).not.toMatch(/price|plan|billing|4999|Growth/i);
  });

  it("counts active employees as seats, except Employee Self-Service which counts active users", async () => {
    tenantPrismaMock.tenantModule.findMany.mockResolvedValue([moduleRow("core_hr", "Core HR"), moduleRow("ess", "Employee Self-Service")]);

    const { modules } = await getSubscription("tenant-a");

    expect(modules.find((m) => m.moduleCode === "core_hr")?.seatsUsed).toBe(248);
    expect(modules.find((m) => m.moduleCode === "ess")?.seatsUsed).toBe(198);
  });

  it("derives the status from the dates the way the platform console does (spec 10), not from the stored column", async () => {
    tenantPrismaMock.tenantModule.findMany.mockResolvedValue([
      moduleRow("core_hr", "Core HR", { status: "active", endsAt: daysFromNow(-3), graceDays: 0 }),
      moduleRow("attendance", "Attendance & Leave", { status: "active", endsAt: daysFromNow(5) }),
      moduleRow("ess", "Employee Self-Service", { status: "suspended" }),
      moduleRow("reports", "Reports", { status: "active", endsAt: daysFromNow(-1), graceDays: 4 }),
    ]);

    const { modules } = await getSubscription("tenant-a");

    expect(Object.fromEntries(modules.map((m) => [m.moduleCode, m.effectiveStatus]))).toEqual({
      core_hr: "expired",
      attendance: "expiring",
      ess: "suspended",
      reports: "grace",
    });
    expect(modules.find((m) => m.moduleCode === "reports")?.graceDaysLeft).toBeGreaterThan(0);
  });

  it("lists modules in the product's order regardless of storage order", async () => {
    tenantPrismaMock.tenantModule.findMany.mockResolvedValue([
      moduleRow("reports", "Reports"),
      moduleRow("core_hr", "Core HR"),
      moduleRow("ess", "Employee Self-Service"),
      moduleRow("attendance", "Attendance & Leave"),
    ]);

    const { modules } = await getSubscription("tenant-a");

    expect(modules.map((m) => m.moduleCode)).toEqual(["core_hr", "attendance", "ess", "reports"]);
  });

  it("returns the seat limit as null when the platform set none", async () => {
    tenantPrismaMock.tenantModule.findMany.mockResolvedValue([moduleRow("reports", "Reports", { seatLimit: null })]);

    const { modules } = await getSubscription("tenant-a");

    expect(modules[0]?.seatLimit).toBeNull();
  });
});
