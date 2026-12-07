import { describe, expect, it } from "vitest";
import { addIsoDays, isValidIanaZone, offsetMinutesAt, parseZoneHistory, zoneOnDate, zonedInstant } from "./zoned-time.js";

const iso = (date: Date) => date.toISOString();

describe("zonedInstant (spec 49 §15 examples)", () => {
  it("Asia/Kolkata 22:00–06:00 on 3 Nov: starts 16:30 UTC on 3 Nov and ends 00:30 UTC on 4 Nov", () => {
    expect(iso(zonedInstant("2026-11-03", "22:00", "Asia/Kolkata"))).toBe("2026-11-03T16:30:00.000Z");
    expect(iso(zonedInstant("2026-11-04", "06:00", "Asia/Kolkata"))).toBe("2026-11-04T00:30:00.000Z");
  });

  it("Asia/Dubai 09:00 is 05:00 UTC, whatever the tenant's zone is", () => {
    expect(iso(zonedInstant("2026-12-07", "09:00", "Asia/Dubai"))).toBe("2026-12-07T05:00:00.000Z");
  });

  it("Europe/London: 09:00 on 28 March 2026 (GMT) is 09:00 UTC; on 30 March (BST, after the change) it is 08:00 UTC", () => {
    expect(iso(zonedInstant("2026-03-28", "09:00", "Europe/London"))).toBe("2026-03-28T09:00:00.000Z");
    expect(iso(zonedInstant("2026-03-30", "09:00", "Europe/London"))).toBe("2026-03-30T08:00:00.000Z");
  });

  it("a nonexistent local time (the spring-forward gap, 01:30 London on 29 March 2026) moves forward by the gap: 02:30 BST", () => {
    expect(iso(zonedInstant("2026-03-29", "01:30", "Europe/London"))).toBe("2026-03-29T01:30:00.000Z");
  });

  it("an ambiguous local time (01:30 London on 25 October 2026, which happens twice) resolves to the earlier instant", () => {
    expect(iso(zonedInstant("2026-10-25", "01:30", "Europe/London"))).toBe("2026-10-25T00:30:00.000Z");
  });

  it("UTC zone and a plain zone give the wall clock unchanged", () => {
    expect(iso(zonedInstant("2026-06-01", "12:00", "UTC"))).toBe("2026-06-01T12:00:00.000Z");
  });
});

describe("offsets and zone validity", () => {
  it("reads the offset at an instant, east of Greenwich positive", () => {
    expect(offsetMinutesAt("Asia/Kolkata", Date.UTC(2026, 10, 3))).toBe(330);
    expect(offsetMinutesAt("Europe/London", Date.UTC(2026, 2, 28, 12))).toBe(0);
    expect(offsetMinutesAt("Europe/London", Date.UTC(2026, 2, 30, 12))).toBe(60);
  });

  it("accepts IANA zones and refuses anything else", () => {
    expect(isValidIanaZone("Asia/Kolkata")).toBe(true);
    expect(isValidIanaZone("Europe/London")).toBe(true);
    expect(isValidIanaZone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidIanaZone("")).toBe(false);
    expect(isValidIanaZone(" Asia/Kolkata")).toBe(false);
  });

  it("adds whole days to a date", () => {
    expect(addIsoDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addIsoDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("zoneOnDate: a branch's zone is effective-dated and history is not rewritten", () => {
  const branch = {
    timezone: "Asia/Dubai",
    timezoneFrom: "2026-12-01",
    history: [{ timezone: "Asia/Kolkata", from: "2020-01-01", to: "2026-11-30" }],
  };

  it("uses the previous zone for dates before the change, and the new one from its date", () => {
    expect(zoneOnDate("2026-11-30", branch)).toBe("Asia/Kolkata");
    expect(zoneOnDate("2026-12-01", branch)).toBe("Asia/Dubai");
  });

  it("a branch with no zone (null) inherits the tenant's zone", () => {
    expect(zoneOnDate("2026-12-01", { timezone: null, timezoneFrom: null, history: [] })).toBeNull();
    expect(zoneOnDate("2026-12-01", null)).toBeNull();
  });

  it("parses stored history and ignores malformed entries", () => {
    expect(
      parseZoneHistory([
        { timezone: "Asia/Kolkata", from: "2020-01-01", to: "2026-11-30" },
        { timezone: 42, from: "2020-01-01", to: "2020-02-01" },
        { timezone: "Asia/Dubai", from: "2026-12-05", to: "2026-12-01" },
        "junk",
      ]),
    ).toEqual([{ timezone: "Asia/Kolkata", from: "2020-01-01", to: "2026-11-30" }]);
  });
});
