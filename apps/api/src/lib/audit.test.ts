import { beforeEach, describe, expect, it, vi } from "vitest";

// vi.mock factories can only reference variables whose name starts with "mock" — vi.hoisted lifts
// these above the (also hoisted) vi.mock call below so the factory can close over them.
const { platformAuditLogMock, tenantAuditLogMock } = vi.hoisted(() => ({
  platformAuditLogMock: {
    create: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
  },
  tenantAuditLogMock: {
    findMany: vi.fn(),
    count: vi.fn(),
  },
}));

// audit.ts pulls in tenant-scope.ts, which calls appPrisma.$extends(...) at module load time — stub
// $extends to hand back a fake tenantPrisma instead of needing a real DATABASE_URL (same pattern as
// tenant-scope.test.ts).
vi.mock("./prisma.js", () => ({
  platformPrisma: { auditLog: platformAuditLogMock },
  appPrisma: { $extends: vi.fn(() => ({ auditLog: tenantAuditLogMock })) },
}));

import { buildAuditLogWhere, listPlatformAuditLogs, listTenantAuditLogs, writeAudit } from "./audit.js";
import { runAsJob, runWithRequestContext } from "./request-context.js";
// Side-effecting import: registers the fixture's protected field names (salaryMonthly, bankAccountNumber,
// ...) so the redaction tests below have something real to redact, the same registry spec 34's entity
// will add itself to later.
import "../test-support/fixtures/field-protection.fixtures.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("writeAudit", () => {
  it("writes one AuditLog row with the exact fields passed in", async () => {
    const create = vi.fn();
    const tx = { auditLog: { create } };

    await writeAudit(tx, {
      tenantId: "tenant-a",
      actorUserId: "user-1",
      action: "employee.update",
      recordType: "Employee",
      recordId: "emp-1",
      diff: { name: { from: "Old Name", to: "New Name" } },
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: {
        tenantId: "tenant-a",
        actorUserId: "user-1",
        action: "employee.update",
        recordType: "Employee",
        recordId: "emp-1",
        diff: { name: { from: "Old Name", to: "New Name" } },
        // No request is open in a unit test, so the row says so rather than inventing a caller.
        ip: null,
        userAgent: null,
        source: "system",
        correlationId: null,
      },
    });
  });

  it("stamps the request's IP, user agent, correlation id and source — callers never pass them (spec 28)", async () => {
    const create = vi.fn();

    await runWithRequestContext(
      { ip: "203.0.113.7", userAgent: "Mozilla/5.0 Test", correlationId: "corr-1234567", source: "web" },
      () =>
        writeAudit(
          { auditLog: { create } },
          { tenantId: "tenant-a", actorUserId: "user-1", action: "employee.update", recordType: "Employee", recordId: "emp-1" },
        ),
    );

    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0 Test",
      correlationId: "corr-1234567",
      source: "web",
    });
  });

  it("records a change made by a background job as source 'job', with no IP", async () => {
    const create = vi.fn();

    await runAsJob(
      () => writeAudit({ auditLog: { create } }, { tenantId: "tenant-a", actorUserId: "user-1", action: "x.y", recordType: "X", recordId: "1" }),
      "job-corr-1234",
    );

    expect(create.mock.calls[0]?.[0].data).toMatchObject({ source: "job", ip: null, userAgent: null, correlationId: "job-corr-1234" });
  });

  it("writes the throttle key only when the caller gives one", async () => {
    const create = vi.fn();
    const base = { tenantId: "tenant-a", actorUserId: "user-1", action: "sensitive.read", recordType: "Employee", recordId: "emp-1" };

    await writeAudit({ auditLog: { create } }, { ...base, throttleKey: "user-1:Employee:emp-1:salary" });
    await writeAudit({ auditLog: { create } }, base);

    expect(create.mock.calls[0]?.[0].data.throttleKey).toBe("user-1:Employee:emp-1:salary");
    expect(create.mock.calls[1]?.[0].data.throttleKey).toBeUndefined();
  });

  it("uses the id a caller asks for, and lets the database choose one otherwise", async () => {
    const create = vi.fn();
    const base = { tenantId: "tenant-a", actorUserId: "user-1", action: "audit.export", recordType: "AuditLog", recordId: "corr-1" };

    await writeAudit({ auditLog: { create } }, { ...base, id: "row-1" });
    await writeAudit({ auditLog: { create } }, base);

    expect(create.mock.calls[0]?.[0].data.id).toBe("row-1");
    expect("id" in create.mock.calls[1]![0].data).toBe(false);
  });

  it("writes tenantId: null for a platform-scope action", async () => {
    const create = vi.fn();
    const tx = { auditLog: { create } };

    await writeAudit(tx, {
      tenantId: null,
      actorUserId: "platform-admin-1",
      action: "device.register",
      recordType: "Device",
      recordId: "device-1",
    });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: null }),
    });
  });

  it("leaves diff undefined when no diff is given, rather than writing an empty object", async () => {
    const create = vi.fn();
    const tx = { auditLog: { create } };

    await writeAudit(tx, {
      tenantId: "tenant-a",
      actorUserId: "user-1",
      action: "leave.approve",
      recordType: "LeaveRequest",
      recordId: "leave-1",
    });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ diff: undefined }),
    });
  });

  it("throws instead of writing when handed the global client instead of a tx", async () => {
    const tx = { auditLog: { create: vi.fn() }, $connect: vi.fn(), $disconnect: vi.fn() };

    await expect(
      writeAudit(tx, {
        tenantId: "tenant-a",
        actorUserId: "user-1",
        action: "employee.update",
        recordType: "Employee",
        recordId: "emp-1",
      }),
    ).rejects.toThrow(/transaction client/i);

    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("stores no plaintext for a protected field — [protected] and a changed flag instead (spec 27)", async () => {
    const create = vi.fn();
    const tx = { auditLog: { create } };

    await writeAudit(tx, {
      tenantId: "tenant-a",
      actorUserId: "user-1",
      action: "fixture.update",
      recordType: "SensitiveFixtureRecord",
      recordId: "fixture-1",
      diff: {
        name: { from: "Old Name", to: "New Name" },
        salaryMonthly: { from: "80000", to: "85000" },
        bankAccountNumber: { from: "111", to: "111" },
      },
    });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        diff: {
          name: { from: "Old Name", to: "New Name" },
          salaryMonthly: { from: "[protected]", to: "[protected]", changed: true },
          bankAccountNumber: { from: "[protected]", to: "[protected]", changed: false },
        },
      }),
    });
    expect(JSON.stringify(create.mock.calls)).not.toContain("80000");
    expect(JSON.stringify(create.mock.calls)).not.toContain("85000");
  });
});

describe("buildAuditLogWhere", () => {
  it("adds the record, source and IP filters (spec 28) and leaves everything else out", () => {
    expect(buildAuditLogWhere({ recordType: "Employee", recordId: "emp-1", source: "job", ip: "203.0.113.7" })).toEqual({
      recordType: "Employee",
      recordId: "emp-1",
      source: "job",
      ip: "203.0.113.7",
    });
    expect(buildAuditLogWhere({})).toEqual({});
  });
});

describe("listPlatformAuditLogs", () => {
  it("hardcodes tenantId: null and never accepts one as a filter", async () => {
    platformAuditLogMock.findMany.mockResolvedValue([]);
    platformAuditLogMock.count.mockResolvedValue(0);

    await listPlatformAuditLogs({});

    expect(platformAuditLogMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: null }) }),
    );
    expect(platformAuditLogMock.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: null }) }),
    );
  });

  it("applies date range, actor, action and record filters", async () => {
    platformAuditLogMock.findMany.mockResolvedValue([]);
    platformAuditLogMock.count.mockResolvedValue(0);

    const from = new Date("2026-01-01");
    const to = new Date("2026-01-31");

    await listPlatformAuditLogs({
      from,
      to,
      actorUserId: "platform-admin-1",
      action: "device.register",
      recordType: "Device",
      recordId: "device-1",
    });

    expect(platformAuditLogMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: null,
          createdAt: { gte: from, lte: to },
          actorUserId: "platform-admin-1",
          action: "device.register",
          recordType: "Device",
          recordId: "device-1",
        },
      }),
    );
  });

  it("defaults to page 1 of 25, and caps an oversized pageSize at 100", async () => {
    platformAuditLogMock.findMany.mockResolvedValue([]);
    platformAuditLogMock.count.mockResolvedValue(0);

    const defaultResult = await listPlatformAuditLogs({});
    expect(defaultResult.page).toBe(1);
    expect(defaultResult.pageSize).toBe(25);
    expect(platformAuditLogMock.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 0, take: 25 }));

    const cappedResult = await listPlatformAuditLogs({ page: 3, pageSize: 500 });
    expect(cappedResult.page).toBe(3);
    expect(cappedResult.pageSize).toBe(100);
    expect(platformAuditLogMock.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ skip: 200, take: 100 }),
    );
  });
});

describe("listTenantAuditLogs", () => {
  it("queries through tenantPrisma without setting tenantId itself — the scoping extension does that", async () => {
    tenantAuditLogMock.findMany.mockResolvedValue([]);
    tenantAuditLogMock.count.mockResolvedValue(0);

    await listTenantAuditLogs({ action: "leave.approve" });

    expect(tenantAuditLogMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { action: "leave.approve" } }),
    );
    expect(platformAuditLogMock.findMany).not.toHaveBeenCalled();
  });
});
