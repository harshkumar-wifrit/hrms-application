import {
  deriveDeviceHealth,
  deviceHealthCutoffs,
  normalizeSerialNumber,
  type DeviceHealth,
  type DeviceListItem,
  type DeviceListQuery,
  type DeviceListResponse,
  type DeviceStatus,
  type RegisterDeviceInput,
  type UnknownSnItem,
  type UpdateDeviceInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { platformPrisma } from "../../lib/prisma.js";
import { AppError } from "../../lib/errors.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";

const SERIAL_TAKEN = "This serial number is already registered";
const TENANT_NOT_FOUND = "Choose a valid tenant";

const fieldError = (field: string, message: string) => new AppError(400, "VALIDATION_ERROR", message, field);

type DeviceRow = {
  id: string;
  serialNumber: string;
  label: string | null;
  model: string | null;
  lastSeenAt: Date | null;
  status: string;
  tenant: { id: string; name: string } | null;
};

const deviceInclude = { tenant: { select: { id: true, name: true } } } as const;

export const toDeviceListItem = (row: DeviceRow, now: Date): DeviceListItem => ({
  id: row.id,
  serialNumber: row.serialNumber,
  label: row.label,
  model: row.model,
  tenant: row.tenant,
  lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
  health: deriveDeviceHealth(row.lastSeenAt, now),
  status: row.status as DeviceStatus,
});

// Mirrors deriveDeviceHealth's boundaries exactly (online is strictly younger than the cut-off), so
// a device a filter returns always shows the badge the filter asked for.
const healthWhere = (health: DeviceHealth, now: Date): Prisma.DeviceWhereInput => {
  const cutoffs = deviceHealthCutoffs(now);
  switch (health) {
    case "online":
      return { lastSeenAt: { gt: cutoffs.online } };
    case "stale":
      return { lastSeenAt: { gt: cutoffs.stale, lte: cutoffs.online } };
    case "offline":
      return { OR: [{ lastSeenAt: null }, { lastSeenAt: { lte: cutoffs.stale } }] };
  }
};

export const buildDeviceListWhere = (query: DeviceListQuery, now: Date): Prisma.DeviceWhereInput => {
  const conditions: Prisma.DeviceWhereInput[] = [];

  if (query.search) {
    conditions.push({
      OR: [
        { serialNumber: { contains: query.search, mode: "insensitive" } },
        { label: { contains: query.search, mode: "insensitive" } },
      ],
    });
  }
  if (query.tenantId) conditions.push({ tenantId: query.tenantId });
  if (query.status) conditions.push(healthWhere(query.status, now));

  return conditions.length > 0 ? { AND: conditions } : {};
};

/** Platform-scope read — the device registry spans every tenant, so nothing here is tenant-scoped. */
export const listDevices = async (query: DeviceListQuery): Promise<DeviceListResponse> => {
  const now = new Date();
  const [rows, total] = await Promise.all([
    platformPrisma.device.findMany({
      where: buildDeviceListWhere(query, now),
      orderBy: { serialNumber: "asc" },
      include: deviceInclude,
    }),
    platformPrisma.device.count(),
  ]);

  return { items: rows.map((row) => toDeviceListItem(row, now)), total };
};

/**
 * Handshakes from serials that are not in the registry. A serial that has since been registered is
 * left out even if its row survived (registering deletes it, but this is the list ops acts on, so
 * it must never offer to register something already registered).
 */
export const listUnknownSns = async (): Promise<UnknownSnItem[]> => {
  const rows = await platformPrisma.unknownSnHandshake.findMany({ orderBy: { lastSeenAt: "desc" } });
  if (rows.length === 0) return [];

  const registered = await platformPrisma.device.findMany({
    where: { serialNumber: { in: rows.map((row) => normalizeSerialNumber(row.serialNumber)) } },
    select: { serialNumber: true },
  });
  const registeredSerials = new Set(registered.map((device) => device.serialNumber));

  return rows
    .filter((row) => !registeredSerials.has(normalizeSerialNumber(row.serialNumber)))
    .map((row) => ({
      serialNumber: row.serialNumber,
      lastIp: row.lastIp,
      hitCount: row.hitCount,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    }));
};

/**
 * Registers a serial number to a tenant — the step that lets `/iclock/*` accept that device's punches.
 * One transaction: the device, removal of its unknown-SN row, and one `device.register` audit row.
 */
export const registerDevice = async (input: RegisterDeviceInput, actorUserId: string): Promise<DeviceListItem> => {
  const serialNumber = normalizeSerialNumber(input.serialNumber);

  const [existing, tenant] = await Promise.all([
    platformPrisma.device.findUnique({ where: { serialNumber } }),
    platformPrisma.tenant.findUnique({ where: { id: input.tenantId }, select: { id: true, name: true } }),
  ]);
  if (existing) throw fieldError("serialNumber", SERIAL_TAKEN);
  if (!tenant) throw fieldError("tenantId", TENANT_NOT_FOUND);

  try {
    const device = await platformPrisma.$transaction(async (tx) => {
      const created = await tx.device.create({
        data: { serialNumber, label: input.label, model: input.model, tenantId: tenant.id },
        include: deviceInclude,
      });

      // The unknown row may have been stored as the device sent it, so match case-insensitively.
      await tx.unknownSnHandshake.deleteMany({ where: { serialNumber: { equals: serialNumber, mode: "insensitive" } } });

      await writeAudit(tx, {
        tenantId: null,
        actorUserId,
        action: "device.register",
        recordType: "Device",
        recordId: created.id,
        diff: {
          serialNumber: { from: null, to: created.serialNumber },
          label: { from: null, to: created.label },
          model: { from: null, to: created.model },
          tenantId: { from: null, to: tenant.id },
          tenant: { from: null, to: tenant.name },
        },
      });

      return created;
    });

    return toDeviceListItem(device, new Date());
  } catch (err) {
    // Closes the race between the pre-check above and this insert: two concurrent registrations of
    // the same serial both pass the check, then the unique constraint rejects the loser here.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw fieldError("serialNumber", SERIAL_TAKEN);
    }
    throw err;
  }
};

/**
 * Edits a device's label, model and tenant. Moving it to another tenant redirects a physical
 * machine's data to a different company, so that is its own action (`device.reassign`) carrying the
 * old and new tenant by id and by name — anything else is `device.update`. A no-op writes nothing.
 * Existing `PunchLog` rows are never touched: they keep the `tenantId` they were received under.
 */
export const updateDevice = async (
  deviceId: string,
  input: UpdateDeviceInput,
  actorUserId: string,
): Promise<DeviceListItem> => {
  return platformPrisma.$transaction(async (tx) => {
    const current = await tx.device.findUnique({ where: { id: deviceId }, include: deviceInclude });
    if (!current) throw new AppError(404, "NOT_FOUND", "Device not found");

    const nextTenant =
      input.tenantId === current.tenantId
        ? current.tenant
        : await tx.tenant.findUnique({ where: { id: input.tenantId }, select: { id: true, name: true } });
    if (!nextTenant) throw fieldError("tenantId", TENANT_NOT_FOUND);

    const tenantChanged = input.tenantId !== current.tenantId;
    const diff: AuditDiff = {};
    if (current.label !== input.label) diff.label = { from: current.label, to: input.label };
    if (current.model !== input.model) diff.model = { from: current.model, to: input.model };
    if (tenantChanged) {
      diff.tenantId = { from: current.tenantId, to: nextTenant.id };
      diff.tenant = { from: current.tenant?.name ?? null, to: nextTenant.name };
    }
    if (Object.keys(diff).length === 0) return toDeviceListItem(current, new Date());

    const updated = await tx.device.update({
      where: { id: current.id },
      data: { label: input.label, model: input.model, tenantId: nextTenant.id },
      include: deviceInclude,
    });
    await writeAudit(tx, {
      tenantId: null,
      actorUserId,
      action: tenantChanged ? "device.reassign" : "device.update",
      recordType: "Device",
      recordId: current.id,
      diff,
    });

    return toDeviceListItem(updated, new Date());
  });
};
