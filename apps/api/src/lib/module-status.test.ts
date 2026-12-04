import { describe, expect, it } from "vitest";
import { deriveModuleStatus, graceDaysLeft, isModuleUsable, type SubStatus } from "@hrms/shared";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-10-03T00:00:00.000Z");
const at = (offsetDays: number) => new Date(NOW.getTime() + offsetDays * DAY);

const mod = (endsAtOffsetDays: number, graceDays = 0, status: SubStatus = "active") => ({
  status,
  endsAt: at(endsAtOffsetDays),
  graceDays,
});

describe("deriveModuleStatus", () => {
  it("is active when endsAt is comfortably in the future", () => {
    expect(deriveModuleStatus(mod(90), NOW)).toBe("active");
  });

  it("suspended wins over every date, even a future endsAt", () => {
    expect(deriveModuleStatus(mod(90, 0, "suspended"), NOW)).toBe("suspended");
    expect(deriveModuleStatus(mod(-30, 5, "suspended"), NOW)).toBe("suspended");
  });

  it("14-day boundary: exactly 14 days out is expiring, just beyond is active", () => {
    expect(deriveModuleStatus(mod(14), NOW)).toBe("expiring");
    expect(deriveModuleStatus({ ...mod(14), endsAt: new Date(at(14).getTime() + 1) }, NOW)).toBe("active");
  });

  it("exactly at endsAt it is still expiring, not yet expired or in grace", () => {
    expect(deriveModuleStatus(mod(0), NOW)).toBe("expiring");
    expect(deriveModuleStatus(mod(0, 5), NOW)).toBe("expiring");
  });

  it("graceDays = 0: expired the instant endsAt passes", () => {
    expect(deriveModuleStatus({ ...mod(0), endsAt: new Date(NOW.getTime() - 1) }, NOW)).toBe("expired");
    expect(deriveModuleStatus(mod(-1), NOW)).toBe("expired");
  });

  it("inside the grace window it is grace", () => {
    expect(deriveModuleStatus(mod(-2, 5), NOW)).toBe("grace");
  });

  it("exactly at the end of grace it is still grace; one ms later it is expired", () => {
    expect(deriveModuleStatus(mod(-5, 5), NOW)).toBe("grace");
    expect(deriveModuleStatus({ ...mod(-5, 5), endsAt: new Date(at(-5).getTime() - 1) }, NOW)).toBe("expired");
  });

  it("shrinking graceDays can flip grace to expired", () => {
    expect(deriveModuleStatus(mod(-2, 5), NOW)).toBe("grace");
    expect(deriveModuleStatus(mod(-2, 1), NOW)).toBe("expired");
  });

  it("ignores a stored 'expiring' or 'expired' value — dates decide", () => {
    expect(deriveModuleStatus(mod(90, 0, "expired"), NOW)).toBe("active");
    expect(deriveModuleStatus(mod(-1, 0, "expiring"), NOW)).toBe("expired");
  });
});

describe("graceDaysLeft", () => {
  it("rounds up the days remaining while in grace", () => {
    expect(graceDaysLeft(mod(-2, 5), NOW)).toBe(3);
    expect(graceDaysLeft(mod(-4, 5), NOW)).toBe(1);
  });

  it("is 0 outside grace", () => {
    expect(graceDaysLeft(mod(90), NOW)).toBe(0);
    expect(graceDaysLeft(mod(-10, 5), NOW)).toBe(0);
  });
});

describe("isModuleUsable", () => {
  it.each(["active", "expiring", "grace"] as const)("%s keeps the module usable", (status) => {
    expect(isModuleUsable(status)).toBe(true);
  });

  it.each(["expired", "suspended"] as const)("%s locks the module", (status) => {
    expect(isModuleUsable(status)).toBe(false);
  });
});
