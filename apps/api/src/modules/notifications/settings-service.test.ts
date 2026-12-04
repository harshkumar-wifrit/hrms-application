import { describe, expect, it, vi } from "vitest";

// settings-service imports tenant-scope, which builds a Prisma client at load; nothing here queries.
vi.mock("../../lib/prisma.js", () => ({ appPrisma: { $extends: vi.fn(() => ({})) }, platformPrisma: {} }));

import { notificationSettingsSchema, updateNotificationPreferencesSchema } from "@hrms/shared";
import { diffNotificationSettings } from "./settings-service.js";

const current = { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:30" };

describe("spec 45: company notification settings", () => {
  it("records only the fields that changed, as from/to pairs; an unchanged save is empty", () => {
    expect(diffNotificationSettings(current, current)).toEqual({});
    expect(diffNotificationSettings(current, { ...current, quietHoursEnabled: true, quietTo: "07:30" })).toEqual({
      quietHoursEnabled: { from: false, to: true },
      quietTo: { from: "08:00", to: "07:30" },
    });
  });

  it("validates times: HH:MM, start ≠ end, digest on the quarter hour", () => {
    expect(notificationSettingsSchema.safeParse(current).success).toBe(true);
    expect(notificationSettingsSchema.safeParse({ ...current, quietFrom: "9pm" }).error?.issues[0]?.message).toBe("Enter a time like 21:00");
    expect(notificationSettingsSchema.safeParse({ ...current, quietTo: "21:00" }).error?.issues[0]).toMatchObject({ path: ["quietTo"], message: "Start and end must be different times" });
    expect(notificationSettingsSchema.safeParse({ ...current, digestSendAt: "08:20" }).error?.issues[0]?.message).toMatch(/quarter hour/);
    expect(notificationSettingsSchema.safeParse({ ...current, digestSendAt: "24:00" }).success).toBe(false);
  });
});

describe("spec 45: the user's own quiet hours and digest in PATCH /preferences", () => {
  it("accepts quiet hours or the digest alone; refuses an empty body", () => {
    expect(updateNotificationPreferencesSchema.safeParse({ quietHours: { mode: "off" } }).success).toBe(true);
    expect(updateNotificationPreferencesSchema.safeParse({ digest: { enabled: null } }).success).toBe(true);
    expect(updateNotificationPreferencesSchema.safeParse({}).error?.issues[0]?.message).toBe("Nothing to save");
    expect(updateNotificationPreferencesSchema.safeParse({ changes: [] }).error?.issues[0]?.message).toBe("Nothing to save");
  });

  it("a custom window needs both times, and they must differ", () => {
    expect(updateNotificationPreferencesSchema.safeParse({ quietHours: { mode: "custom", from: "22:00", to: "07:00" } }).success).toBe(true);
    expect(updateNotificationPreferencesSchema.safeParse({ quietHours: { mode: "custom", from: "22:00" } }).error?.issues[0]?.message).toBe(
      "Enter both a start and an end time",
    );
    expect(updateNotificationPreferencesSchema.safeParse({ quietHours: { mode: "custom", from: "22:00", to: "22:00" } }).success).toBe(false);
  });
});
