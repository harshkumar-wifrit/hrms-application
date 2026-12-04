import { z } from "zod";
import { optionalText } from "./common.ts";

// ─────────── Platform devices (spec 15) ───────────

// Mirrors the Prisma DeviceStatus enum — whether the registry entry is in use, not whether the
// machine is reachable (that is `DeviceHealth`, derived from `lastSeenAt`).
export const DeviceStatus = {
  Active: "active",
  Inactive: "inactive",
} as const;

export type DeviceStatus = (typeof DeviceStatus)[keyof typeof DeviceStatus];

export const DeviceHealth = {
  Online: "online",
  Stale: "stale",
  Offline: "offline",
} as const;

export type DeviceHealth = (typeof DeviceHealth)[keyof typeof DeviceHealth];

export const DEVICE_ONLINE_WINDOW_MINUTES = 15;
export const DEVICE_STALE_WINDOW_HOURS = 24;

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

/**
 * The single place device health rules live. Health is never stored: it is derived from the last
 * time the device contacted us — online under 15 minutes, stale under 24 hours, else offline. A
 * device that has never been seen is offline.
 */
export const deriveDeviceHealth = (lastSeenAt: Date | null, now: Date): DeviceHealth => {
  if (!lastSeenAt) return DeviceHealth.Offline;
  const ageMs = now.getTime() - lastSeenAt.getTime();
  if (ageMs < DEVICE_ONLINE_WINDOW_MINUTES * MS_PER_MINUTE) return DeviceHealth.Online;
  if (ageMs < DEVICE_STALE_WINDOW_HOURS * MS_PER_HOUR) return DeviceHealth.Stale;
  return DeviceHealth.Offline;
};

/** The `lastSeenAt` cut-offs matching `deriveDeviceHealth`, for filtering in the database. */
export const deviceHealthCutoffs = (now: Date): { online: Date; stale: Date } => ({
  online: new Date(now.getTime() - DEVICE_ONLINE_WINDOW_MINUTES * MS_PER_MINUTE),
  stale: new Date(now.getTime() - DEVICE_STALE_WINDOW_HOURS * MS_PER_HOUR),
});

/**
 * A serial number is stored trimmed and upper-cased, so a lookup can never miss on whitespace or
 * case. Anything that compares a serial to the registry must go through this first.
 */
export const normalizeSerialNumber = (value: string): string => value.trim().toUpperCase();

const DEVICE_HEALTHS = Object.values(DeviceHealth) as [DeviceHealth, ...DeviceHealth[]];

export const deviceListQuerySchema = z.object({
  search: z.string().trim().max(200).optional().catch(undefined),
  tenantId: z.string().trim().min(1).optional().catch(undefined),
  status: z.enum(DEVICE_HEALTHS).optional().catch(undefined),
});

export type DeviceListQuery = z.infer<typeof deviceListQuerySchema>;

const deviceTenantId = z.string().trim().min(1, "Choose a tenant");

export const registerDeviceSchema = z.object({
  serialNumber: z
    .string()
    .trim()
    .min(1, "Enter the serial number")
    .max(50, "Serial number must be 50 characters or fewer")
    .regex(/^\S+$/, "A serial number cannot contain spaces")
    .transform(normalizeSerialNumber),
  label: optionalText(100, "Label must be 100 characters or fewer"),
  model: optionalText(100, "Model must be 100 characters or fewer"),
  tenantId: deviceTenantId,
});

export type RegisterDeviceInput = z.infer<typeof registerDeviceSchema>;
/** What the register form holds before parsing. */
export type RegisterDeviceFormInput = z.input<typeof registerDeviceSchema>;

// The serial number is the device's identity and is never edited; only where it reports to and
// how it is described can change.
export const updateDeviceSchema = z.object({
  label: optionalText(100, "Label must be 100 characters or fewer"),
  model: optionalText(100, "Model must be 100 characters or fewer"),
  tenantId: deviceTenantId,
});

export type UpdateDeviceInput = z.infer<typeof updateDeviceSchema>;
export type UpdateDeviceFormInput = z.input<typeof updateDeviceSchema>;

export type DeviceListItem = {
  id: string;
  serialNumber: string;
  label: string | null;
  model: string | null;
  tenant: { id: string; name: string } | null;
  /** ISO timestamp, or null if the device has never contacted us. */
  lastSeenAt: string | null;
  health: DeviceHealth;
  status: DeviceStatus;
};

/** `total` counts every registered device, ignoring the filters — it feeds the tab badge. */
export type DeviceListResponse = { items: DeviceListItem[]; total: number };
export type DeviceResponse = { item: DeviceListItem };

export type UnknownSnItem = {
  serialNumber: string;
  lastIp: string | null;
  hitCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type UnknownSnResponse = { items: UnknownSnItem[] };
