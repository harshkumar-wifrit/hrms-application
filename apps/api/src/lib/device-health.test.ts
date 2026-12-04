import { describe, expect, it } from "vitest";
import {
  deriveDeviceHealth,
  deviceHealthCutoffs,
  normalizeSerialNumber,
  registerDeviceSchema,
} from "@hrms/shared";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2026-10-12T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("deriveDeviceHealth", () => {
  it("is offline for a device that has never been seen", () => {
    expect(deriveDeviceHealth(null, NOW)).toBe("offline");
  });

  it("is online five minutes after the last contact", () => {
    expect(deriveDeviceHealth(ago(5 * MINUTE), NOW)).toBe("online");
  });

  it("is online just under 15 minutes and stale at exactly 15", () => {
    expect(deriveDeviceHealth(ago(15 * MINUTE - 1), NOW)).toBe("online");
    expect(deriveDeviceHealth(ago(15 * MINUTE), NOW)).toBe("stale");
  });

  it("is stale two hours after the last contact", () => {
    expect(deriveDeviceHealth(ago(2 * HOUR), NOW)).toBe("stale");
  });

  it("is stale just under 24 hours and offline at exactly 24", () => {
    expect(deriveDeviceHealth(ago(24 * HOUR - 1), NOW)).toBe("stale");
    expect(deriveDeviceHealth(ago(24 * HOUR), NOW)).toBe("offline");
  });

  it("is offline three days after the last contact", () => {
    expect(deriveDeviceHealth(ago(72 * HOUR), NOW)).toBe("offline");
  });

  it("treats a last-seen time slightly in the future (clock skew) as online", () => {
    expect(deriveDeviceHealth(new Date(NOW.getTime() + MINUTE), NOW)).toBe("online");
  });
});

describe("deviceHealthCutoffs", () => {
  it("returns the instants health flips at, matching deriveDeviceHealth", () => {
    const cutoffs = deviceHealthCutoffs(NOW);
    expect(cutoffs.online.getTime()).toBe(NOW.getTime() - 15 * MINUTE);
    expect(cutoffs.stale.getTime()).toBe(NOW.getTime() - 24 * HOUR);
    expect(deriveDeviceHealth(cutoffs.online, NOW)).toBe("stale");
    expect(deriveDeviceHealth(cutoffs.stale, NOW)).toBe("offline");
  });
});

describe("normalizeSerialNumber", () => {
  it("trims and upper-cases", () => {
    expect(normalizeSerialNumber("  cqz7224560123 \n")).toBe("CQZ7224560123");
  });
});

describe("registerDeviceSchema", () => {
  const valid = { serialNumber: "cqz7224560123", label: "Gate-1", model: "", tenantId: "t1" };

  it("normalises the serial number and empties blank optionals to null", () => {
    const parsed = registerDeviceSchema.parse({ ...valid, serialNumber: "  cqz7224560123  " });
    expect(parsed.serialNumber).toBe("CQZ7224560123");
    expect(parsed.model).toBeNull();
    expect(parsed.label).toBe("Gate-1");
  });

  it("rejects an empty serial, a serial with inner spaces, and a missing tenant", () => {
    expect(registerDeviceSchema.safeParse({ ...valid, serialNumber: "   " }).success).toBe(false);
    expect(registerDeviceSchema.safeParse({ ...valid, serialNumber: "CQZ 123" }).success).toBe(false);
    expect(registerDeviceSchema.safeParse({ ...valid, tenantId: "" }).success).toBe(false);
  });
});
