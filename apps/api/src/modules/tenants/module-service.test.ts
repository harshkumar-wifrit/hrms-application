import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, prismaMock, writeAuditMock } = vi.hoisted(() => {
  const tx = {
    tenantModule: { findUnique: vi.fn(), update: vi.fn() },
  };
  return {
    tx,
    prismaMock: {
      tenant: { findUnique: vi.fn() },
      employee: { count: vi.fn() },
      user: { count: vi.fn() },
      device: { count: vi.fn() },
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
  };
});

// The tenant-scope module reads `appPrisma` at load time; this file never queries it.
vi.mock("../../lib/prisma.js", () => ({ platformPrisma: prismaMock, appPrisma: { $extends: () => ({}) } }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));
// createTenant's invite email is not under test here (see service.test.ts); this file reaches only the module services.
vi.mock("../../lib/auth/auth-transaction.js", () => ({ inAuthTransaction: vi.fn() }));
vi.mock("../../lib/auth/auth-notices.js", () => ({ sendAuthLink: vi.fn() }));

import { getTenantDetail, toggleTenantModule, updateTenantModule } from "./service.js";

const DAY = 24 * 60 * 60 * 1000;
const decimal = (value: number) => ({ toNumber: () => value });

// Stored dates carry a time of day (as the seed's do); the edit form submits date-only values.
const STORED_STARTS = new Date("2026-09-29T10:25:13.318Z");
const STORED_ENDS = new Date("2027-09-29T10:25:13.318Z");

const storedRow = (overrides: Record<string, unknown> = {}) => ({
  id: "tm1",
  tenantId: "t1",
  moduleCode: "core_hr",
  plan: "Standard",
  price: decimal(12000),
  billingBasis: "per_employee_month",
  seatLimit: 300,
  startsAt: STORED_STARTS,
  endsAt: STORED_ENDS,
  graceDays: 0,
  status: "active",
  ...overrides,
});

const editInput = (overrides: Record<string, unknown> = {}) => ({
  plan: "Standard",
  price: 12000,
  billingBasis: "per_employee_month" as const,
  seatLimit: 300,
  startsAt: new Date("2026-09-29T00:00:00.000Z"),
  endsAt: new Date("2027-09-29T00:00:00.000Z"),
  graceDays: 0,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
});

describe("toggleTenantModule", () => {
  it("switching off stores 'suspended' and writes one toggle audit row through the same tx", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await toggleTenantModule("t1", "core_hr", { enabled: false }, "actor1");

    expect(tx.tenantModule.update).toHaveBeenCalledWith({ where: { id: "tm1" }, data: { status: "suspended" } });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: null,
        actorUserId: "actor1",
        action: "tenant_module.toggle",
        recordType: "TenantModule",
        recordId: "tm1",
        diff: { status: { from: "active", to: "suspended" } },
      }),
    );
  });

  it("switching on stores 'active'", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow({ status: "suspended" }));

    await toggleTenantModule("t1", "core_hr", { enabled: true }, "actor1");

    expect(tx.tenantModule.update).toHaveBeenCalledWith({ where: { id: "tm1" }, data: { status: "active" } });
    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ diff: { status: { from: "suspended", to: "active" } } }));
  });

  it("is a no-op — no update, no audit row — when the module is already in that state", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow({ status: "suspended" }));

    await toggleTenantModule("t1", "core_hr", { enabled: false }, "actor1");

    expect(tx.tenantModule.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("404s when the tenant has no such module", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(null);

    await expect(toggleTenantModule("t1", "core_hr", { enabled: false }, "actor1")).rejects.toMatchObject({
      status: 404,
    });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("looks the module up by the tenant in the URL, never anything else", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await toggleTenantModule("t1", "attendance", { enabled: false }, "actor1");

    expect(tx.tenantModule.findUnique).toHaveBeenCalledWith({
      where: { tenantId_moduleCode: { tenantId: "t1", moduleCode: "attendance" } },
    });
  });

  // The mechanism behind checklist item 13: both writes share one transaction callback, so an audit
  // failure rejects the callback and Postgres rolls the module update back. Proven against the real
  // database in the feature's live verification; this pins the wiring.
  it("rejects when the audit write fails, after the module update ran inside the same transaction", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());
    writeAuditMock.mockRejectedValueOnce(new Error("audit failed"));

    await expect(toggleTenantModule("t1", "core_hr", { enabled: false }, "actor1")).rejects.toThrow("audit failed");

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.tenantModule.update).toHaveBeenCalledTimes(1);
  });
});

describe("updateTenantModule", () => {
  it("audits only the fields that changed, as from/to pairs", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await updateTenantModule("t1", "core_hr", editInput({ seatLimit: 1, graceDays: 5 }), "actor1");

    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: null,
        action: "tenant_module.update",
        recordId: "tm1",
        diff: { seatLimit: { from: 300, to: 1 }, graceDays: { from: 0, to: 5 } },
      }),
    );
    expect(tx.tenantModule.update).toHaveBeenCalledWith({
      where: { id: "tm1" },
      data: expect.objectContaining({ seatLimit: 1, graceDays: 5 }),
    });
  });

  it("includes graceDays in the diff", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await updateTenantModule("t1", "core_hr", editInput({ graceDays: 3 }), "actor1");

    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ diff: { graceDays: { from: 0, to: 3 } } }));
  });

  it("is a no-op — no update, no audit row — when nothing changed", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await updateTenantModule("t1", "core_hr", editInput(), "actor1");

    expect(tx.tenantModule.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("treats a date on the same UTC day as unchanged, keeping the stored time of day", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await updateTenantModule("t1", "core_hr", editInput({ seatLimit: 10 }), "actor1");

    const { data } = tx.tenantModule.update.mock.calls[0]![0] as { data: { startsAt: Date; endsAt: Date } };
    expect(data.startsAt).toBe(STORED_STARTS);
    expect(data.endsAt).toBe(STORED_ENDS);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ diff: { seatLimit: { from: 300, to: 10 } } }));
  });

  it("records a date change when the day actually differs", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());
    const newEnd = new Date("2028-01-15T00:00:00.000Z");

    await updateTenantModule("t1", "core_hr", editInput({ endsAt: newEnd }), "actor1");

    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        diff: { endsAt: { from: STORED_ENDS.toISOString(), to: newEnd.toISOString() } },
      }),
    );
  });

  it("normalises an empty plan and a missing price/seat limit to null", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());

    await updateTenantModule("t1", "core_hr", editInput({ plan: "", price: null, seatLimit: null }), "actor1");

    expect(tx.tenantModule.update).toHaveBeenCalledWith({
      where: { id: "tm1" },
      data: expect.objectContaining({ plan: null, price: null, seatLimit: null }),
    });
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        diff: { plan: { from: "Standard", to: null }, price: { from: 12000, to: null }, seatLimit: { from: 300, to: null } },
      }),
    );
  });

  it("never writes the stored status — edits cannot suspend or un-suspend a module", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow({ status: "suspended" }));

    await updateTenantModule("t1", "core_hr", editInput({ graceDays: 2 }), "actor1");

    const { data } = tx.tenantModule.update.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(data).not.toHaveProperty("status");
  });

  it("404s when the tenant has no such module", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(null);

    await expect(updateTenantModule("t1", "core_hr", editInput(), "actor1")).rejects.toMatchObject({ status: 404 });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("rejects when the audit write fails, after the module update ran inside the same transaction", async () => {
    tx.tenantModule.findUnique.mockResolvedValue(storedRow());
    writeAuditMock.mockRejectedValueOnce(new Error("audit failed"));

    await expect(updateTenantModule("t1", "core_hr", editInput({ seatLimit: 2 }), "actor1")).rejects.toThrow(
      "audit failed",
    );

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.tenantModule.update).toHaveBeenCalledTimes(1);
  });
});

describe("getTenantDetail", () => {
  const tenantRow = (modules: Record<string, unknown>[]) => ({
    id: "t1",
    name: "Acme",
    slug: "acme",
    status: "active",
    timezone: "Asia/Kolkata",
    createdAt: new Date("2026-04-01T00:00:00.000Z"),
    modules,
  });
  const moduleRow = (moduleCode: string, overrides: Record<string, unknown> = {}) =>
    storedRow({
      moduleCode,
      module: { name: moduleCode },
      endsAt: new Date(Date.now() + 90 * DAY),
      ...overrides,
    });

  beforeEach(() => {
    prismaMock.employee.count.mockResolvedValue(14);
    prismaMock.device.count.mockResolvedValue(2);
    // user.count is called twice: all users, then active users.
    prismaMock.user.count.mockImplementation(async ({ where }: { where: { status?: string } }) =>
      where.status === "active" ? 4 : 6,
    );
  });

  it("404s for an unknown tenant", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(null);

    await expect(getTenantDetail("nope")).rejects.toMatchObject({ status: 404 });
  });

  it("returns counts, and orders modules core_hr, attendance, ess, reports", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(
      tenantRow([moduleRow("reports"), moduleRow("ess"), moduleRow("core_hr"), moduleRow("attendance")]),
    );

    const detail = await getTenantDetail("t1");

    expect(detail.counts).toEqual({ employees: 14, users: 6, devices: 2, activeModules: 4 });
    expect(detail.modules.map((module) => module.moduleCode)).toEqual(["core_hr", "attendance", "ess", "reports"]);
  });

  it("counts seats per active employee, except Employee Self-Service which counts active users", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(tenantRow([moduleRow("core_hr"), moduleRow("ess")]));

    const detail = await getTenantDetail("t1");

    expect(detail.modules.find((module) => module.moduleCode === "core_hr")?.seatsUsed).toBe(14);
    expect(detail.modules.find((module) => module.moduleCode === "ess")?.seatsUsed).toBe(4);
  });

  it("derives effective status from dates: an expired module with stored 'active' is not counted active", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(
      tenantRow([
        moduleRow("core_hr"),
        moduleRow("reports", { endsAt: new Date(Date.now() - DAY), graceDays: 0 }),
        moduleRow("attendance", { endsAt: new Date(Date.now() - 2 * DAY), graceDays: 5 }),
      ]),
    );

    const detail = await getTenantDetail("t1");
    const byCode = Object.fromEntries(detail.modules.map((module) => [module.moduleCode, module]));

    expect(byCode.reports).toMatchObject({ storedStatus: "active", effectiveStatus: "expired" });
    expect(byCode.attendance).toMatchObject({ effectiveStatus: "grace", graceDaysLeft: 3 });
    expect(detail.counts.activeModules).toBe(1);
  });

  it("serialises price and dates for the wire", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(tenantRow([moduleRow("core_hr")]));

    const [module] = (await getTenantDetail("t1")).modules;

    expect(module).toMatchObject({ price: 12000, billingBasis: "per_employee_month", startsAt: STORED_STARTS.toISOString() });
  });
});
