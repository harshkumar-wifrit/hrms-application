import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "../../generated/prisma/client.js";

const { tx, prismaMock, writeAuditMock } = vi.hoisted(() => {
  const tx = {
    device: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    tenant: { findUnique: vi.fn() },
    unknownSnHandshake: { deleteMany: vi.fn() },
  };
  return {
    tx,
    prismaMock: {
      device: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
      tenant: { findUnique: vi.fn() },
      unknownSnHandshake: { findMany: vi.fn() },
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
  };
});

vi.mock("../../lib/prisma.js", () => ({ platformPrisma: prismaMock }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));

import {
  buildDeviceListWhere,
  listDevices,
  listUnknownSns,
  registerDevice,
  toDeviceListItem,
  updateDevice,
} from "./service.js";

const NOW = new Date("2026-10-12T10:00:00.000Z");
const MINUTE = 60 * 1000;

const ACME = { id: "t1", name: "Acme Textiles" };
const SHREE = { id: "t2", name: "Shree Packaging" };

const deviceRow = (overrides: Record<string, unknown> = {}) => ({
  id: "d1",
  serialNumber: "CQZ7224560123",
  label: "Gate-1",
  model: null,
  tenantId: ACME.id,
  tenant: ACME,
  lastSeenAt: null,
  status: "active",
  ...overrides,
});

const registerInput = (overrides: Record<string, unknown> = {}) => ({
  serialNumber: "CQZ7224560123",
  label: "Gate-1" as string | null,
  model: null as string | null,
  tenantId: ACME.id,
  ...overrides,
});

const updateInput = (overrides: Record<string, unknown> = {}) => ({
  label: "Gate-1" as string | null,
  model: null as string | null,
  tenantId: ACME.id,
  ...overrides,
});

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });

beforeEach(() => {
  vi.clearAllMocks();
  writeAuditMock.mockReset();
  prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
});

describe("toDeviceListItem", () => {
  it("derives health from lastSeenAt and shows no last-seen as offline", () => {
    expect(toDeviceListItem(deviceRow(), NOW)).toMatchObject({ lastSeenAt: null, health: "offline", status: "active" });
    expect(toDeviceListItem(deviceRow({ lastSeenAt: new Date(NOW.getTime() - 5 * MINUTE) }), NOW)).toMatchObject({
      health: "online",
    });
    expect(toDeviceListItem(deviceRow({ lastSeenAt: new Date(NOW.getTime() - 120 * MINUTE) }), NOW).health).toBe("stale");
  });
});

describe("buildDeviceListWhere", () => {
  it("is empty without filters", () => {
    expect(buildDeviceListWhere({}, NOW)).toEqual({});
  });

  it("combines search, tenant and status", () => {
    const where = buildDeviceListWhere({ search: "gate", tenantId: "t1", status: "online" }, NOW);
    expect(where).toEqual({
      AND: [
        {
          OR: [
            { serialNumber: { contains: "gate", mode: "insensitive" } },
            { label: { contains: "gate", mode: "insensitive" } },
          ],
        },
        { tenantId: "t1" },
        { lastSeenAt: { gt: new Date(NOW.getTime() - 15 * MINUTE) } },
      ],
    });
  });

  it("filters stale as the band between the two cut-offs and offline as never-seen or older", () => {
    const stale = buildDeviceListWhere({ status: "stale" }, NOW);
    expect(stale).toEqual({
      AND: [
        {
          lastSeenAt: {
            gt: new Date(NOW.getTime() - 24 * 60 * MINUTE),
            lte: new Date(NOW.getTime() - 15 * MINUTE),
          },
        },
      ],
    });

    const offline = buildDeviceListWhere({ status: "offline" }, NOW);
    expect(offline).toEqual({
      AND: [{ OR: [{ lastSeenAt: null }, { lastSeenAt: { lte: new Date(NOW.getTime() - 24 * 60 * MINUTE) } }] }],
    });
  });
});

describe("listDevices", () => {
  it("returns the filtered items and the unfiltered registry total", async () => {
    prismaMock.device.findMany.mockResolvedValue([deviceRow()]);
    prismaMock.device.count.mockResolvedValue(8);

    const result = await listDevices({ tenantId: "t1" });

    expect(result.total).toBe(8);
    expect(result.items).toHaveLength(1);
    expect(prismaMock.device.count).toHaveBeenCalledWith();
  });
});

describe("listUnknownSns", () => {
  const unknownRow = (serialNumber: string) => ({
    serialNumber,
    lastIp: "103.21.58.14",
    hitCount: 37,
    firstSeenAt: new Date("2026-10-12T02:32:00.000Z"),
    lastSeenAt: new Date("2026-10-12T09:00:00.000Z"),
  });

  it("returns handshakes with their hit count and ip", async () => {
    prismaMock.unknownSnHandshake.findMany.mockResolvedValue([unknownRow("CQZ7224560201")]);
    prismaMock.device.findMany.mockResolvedValue([]);

    expect(await listUnknownSns()).toEqual([
      {
        serialNumber: "CQZ7224560201",
        lastIp: "103.21.58.14",
        hitCount: 37,
        firstSeenAt: "2026-10-12T02:32:00.000Z",
        lastSeenAt: "2026-10-12T09:00:00.000Z",
      },
    ]);
  });

  it("leaves out a serial that has since been registered, whatever its case", async () => {
    prismaMock.unknownSnHandshake.findMany.mockResolvedValue([unknownRow("cqz7224560123"), unknownRow("CQZ7224560201")]);
    prismaMock.device.findMany.mockResolvedValue([{ serialNumber: "CQZ7224560123" }]);

    const items = await listUnknownSns();

    expect(items.map((item) => item.serialNumber)).toEqual(["CQZ7224560201"]);
    expect(prismaMock.device.findMany).toHaveBeenCalledWith({
      where: { serialNumber: { in: ["CQZ7224560123", "CQZ7224560201"] } },
      select: { serialNumber: true },
    });
  });

  it("does not query the registry when there is nothing unknown", async () => {
    prismaMock.unknownSnHandshake.findMany.mockResolvedValue([]);
    expect(await listUnknownSns()).toEqual([]);
    expect(prismaMock.device.findMany).not.toHaveBeenCalled();
  });
});

describe("registerDevice", () => {
  beforeEach(() => {
    prismaMock.device.findUnique.mockResolvedValue(null);
    prismaMock.tenant.findUnique.mockResolvedValue(ACME);
    tx.device.create.mockResolvedValue(deviceRow());
  });

  it("creates the device, clears its unknown-SN row and writes one platform-scope audit row", async () => {
    const item = await registerDevice(registerInput(), "u-admin");

    expect(item).toMatchObject({ serialNumber: "CQZ7224560123", status: "active", lastSeenAt: null, tenant: ACME });
    expect(tx.device.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { serialNumber: "CQZ7224560123", label: "Gate-1", model: null, tenantId: "t1" },
      }),
    );
    expect(tx.unknownSnHandshake.deleteMany).toHaveBeenCalledWith({
      where: { serialNumber: { equals: "CQZ7224560123", mode: "insensitive" } },
    });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: null,
        actorUserId: "u-admin",
        action: "device.register",
        recordType: "Device",
        recordId: "d1",
        diff: expect.objectContaining({ tenant: { from: null, to: "Acme Textiles" } }),
      }),
    );
  });

  it("looks the serial up normalised, so whitespace and case cannot dodge the duplicate check", async () => {
    prismaMock.device.findUnique.mockResolvedValue(deviceRow());

    await expect(registerDevice(registerInput({ serialNumber: "  cqz7224560123 " }), "u-admin")).rejects.toMatchObject({
      status: 400,
      field: "serialNumber",
    });
    expect(prismaMock.device.findUnique).toHaveBeenCalledWith({ where: { serialNumber: "CQZ7224560123" } });
    expect(tx.device.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown tenant with a field error", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue(null);

    await expect(registerDevice(registerInput({ tenantId: "nope" }), "u-admin")).rejects.toMatchObject({
      status: 400,
      field: "tenantId",
    });
    expect(tx.device.create).not.toHaveBeenCalled();
  });

  it("turns a unique-constraint race into the same serial field error", async () => {
    tx.device.create.mockRejectedValue(uniqueViolation());

    await expect(registerDevice(registerInput(), "u-admin")).rejects.toMatchObject({
      status: 400,
      field: "serialNumber",
    });
  });

  it("rethrows any other database error", async () => {
    tx.device.create.mockRejectedValue(new Error("connection lost"));
    await expect(registerDevice(registerInput(), "u-admin")).rejects.toThrow("connection lost");
  });

  it("rejects when the audit insert fails, so the transaction rolls the device back", async () => {
    writeAuditMock.mockRejectedValue(new Error("audit failed"));
    await expect(registerDevice(registerInput(), "u-admin")).rejects.toThrow("audit failed");
  });
});

describe("updateDevice", () => {
  beforeEach(() => {
    tx.device.findUnique.mockResolvedValue(deviceRow());
    tx.tenant.findUnique.mockResolvedValue(SHREE);
    tx.device.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...deviceRow(),
      ...data,
      tenant: data.tenantId === SHREE.id ? SHREE : ACME,
    }));
  });

  it("404s for a device that does not exist", async () => {
    tx.device.findUnique.mockResolvedValue(null);
    await expect(updateDevice("nope", updateInput(), "u-admin")).rejects.toMatchObject({ status: 404 });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("writes nothing for an unchanged save", async () => {
    await updateDevice("d1", updateInput(), "u-admin");

    expect(tx.device.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(tx.tenant.findUnique).not.toHaveBeenCalled();
  });

  it("audits a label change as device.update with only the changed field", async () => {
    await updateDevice("d1", updateInput({ label: "Gate-2" }), "u-admin");

    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: null,
      actorUserId: "u-admin",
      action: "device.update",
      recordType: "Device",
      recordId: "d1",
      diff: { label: { from: "Gate-1", to: "Gate-2" } },
    });
  });

  it("audits a tenant change as device.reassign with the old and new tenant by id and name", async () => {
    const item = await updateDevice("d1", updateInput({ tenantId: SHREE.id }), "u-admin");

    expect(item.tenant).toEqual(SHREE);
    expect(tx.device.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { label: "Gate-1", model: null, tenantId: "t2" } }),
    );
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: null,
        action: "device.reassign",
        diff: {
          tenantId: { from: "t1", to: "t2" },
          tenant: { from: "Acme Textiles", to: "Shree Packaging" },
        },
      }),
    );
  });

  it("rejects reassigning to a tenant that does not exist", async () => {
    tx.tenant.findUnique.mockResolvedValue(null);

    await expect(updateDevice("d1", updateInput({ tenantId: "nope" }), "u-admin")).rejects.toMatchObject({
      status: 400,
      field: "tenantId",
    });
    expect(tx.device.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});
