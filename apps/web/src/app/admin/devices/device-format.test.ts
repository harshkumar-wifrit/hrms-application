import { describe, expect, it } from "vitest";
import { formatLastSeen } from "./device-format";

const NOW = new Date("2026-10-12T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe("formatLastSeen", () => {
  it("says Never for a device that has not been seen", () => {
    expect(formatLastSeen(null, NOW)).toBe("Never");
  });

  it("uses minutes, hours and days as the age grows", () => {
    expect(formatLastSeen(ago(20 * 1000), NOW)).toBe("Just now");
    expect(formatLastSeen(ago(5 * MINUTE), NOW)).toBe("5 min ago");
    expect(formatLastSeen(ago(2 * HOUR), NOW)).toBe("2 h ago");
    expect(formatLastSeen(ago(72 * HOUR), NOW)).toBe("3 d ago");
  });

  it("falls back to a date after a month", () => {
    expect(formatLastSeen(ago(90 * 24 * HOUR), NOW)).toMatch(/2026/);
  });
});
