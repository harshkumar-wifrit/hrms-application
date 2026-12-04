import { describe, expect, it } from "vitest";
import {
  addDaysToIso,
  dateOfIso,
  daysBetweenIso,
  endOfDayInTimeZone,
  isoDateOf,
  isValidTimeZone,
  startOfDayInTimeZone,
  todayInTimeZone,
  wallClockInTimeZone,
} from "./dates.js";

describe("startOfDayInTimeZone", () => {
  it("is midnight UTC for UTC", () => {
    expect(startOfDayInTimeZone("2026-10-10", "UTC").toISOString()).toBe("2026-10-10T00:00:00.000Z");
  });

  it("starts the day 5h30 earlier in UTC for Asia/Kolkata", () => {
    expect(startOfDayInTimeZone("2026-10-10", "Asia/Kolkata").toISOString()).toBe("2026-10-09T18:30:00.000Z");
  });

  it("starts the day later in UTC for a zone west of Greenwich", () => {
    expect(startOfDayInTimeZone("2026-01-15", "America/New_York").toISOString()).toBe("2026-01-15T05:00:00.000Z");
  });

  it("uses the offset in force on that date, not today's", () => {
    // New York is UTC-5 in winter and UTC-4 in summer.
    expect(startOfDayInTimeZone("2026-07-01", "America/New_York").toISOString()).toBe("2026-07-01T04:00:00.000Z");
  });

  it("resolves the day a daylight-saving change happens", () => {
    // 8 Mar 2026: New York springs forward at 02:00, so midnight is still UTC-5.
    expect(startOfDayInTimeZone("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfDayInTimeZone("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });
});

describe("endOfDayInTimeZone", () => {
  it("is the last millisecond before the next local midnight", () => {
    expect(endOfDayInTimeZone("2026-10-10", "Asia/Kolkata").toISOString()).toBe("2026-10-10T18:29:59.999Z");
  });

  it("runs 23 hours on a spring-forward day and abuts the next day's start", () => {
    const end = endOfDayInTimeZone("2026-03-08", "America/New_York");
    const nextStart = startOfDayInTimeZone("2026-03-09", "America/New_York");
    expect(end.getTime() + 1).toBe(nextStart.getTime());
    expect(end.getTime() - startOfDayInTimeZone("2026-03-08", "America/New_York").getTime() + 1).toBe(23 * 3_600_000);
  });

  it("rolls over a month end", () => {
    expect(endOfDayInTimeZone("2026-01-31", "UTC").toISOString()).toBe("2026-01-31T23:59:59.999Z");
  });
});

describe("wallClockInTimeZone (spec 29)", () => {
  it("reads the wall clock of the zone at an instant", () => {
    expect(wallClockInTimeZone(new Date("2026-03-01T20:00:00.000Z"), "Asia/Kolkata")).toEqual({
      year: 2026,
      month: 3,
      day: 2,
      hour: 1,
      minute: 30,
      weekday: 1,
    });
    expect(wallClockInTimeZone(new Date("2026-03-01T20:00:00.000Z"), "UTC")).toMatchObject({ day: 1, hour: 20, minute: 0, weekday: 0 });
  });

  it("reads midnight as hour 0, not 24", () => {
    expect(wallClockInTimeZone(new Date("2026-03-01T00:00:00.000Z"), "UTC").hour).toBe(0);
  });

  it("follows daylight saving", () => {
    expect(wallClockInTimeZone(new Date("2026-01-15T14:00:00.000Z"), "America/New_York").hour).toBe(9);
    expect(wallClockInTimeZone(new Date("2026-07-15T14:00:00.000Z"), "America/New_York").hour).toBe(10);
  });
});

describe("isValidTimeZone", () => {
  it("accepts IANA zones and rejects anything else", () => {
    expect(isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("calendar days", () => {
  it("round-trips a date through the value a @db.Date column holds", () => {
    expect(dateOfIso("2026-11-01").toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(isoDateOf(dateOfIso("2026-11-01"))).toBe("2026-11-01");
  });

  it("adds days across month and year ends", () => {
    expect(addDaysToIso("2026-11-01", -1)).toBe("2026-10-31");
    expect(addDaysToIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToIso("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("counts whole days between two dates", () => {
    expect(daysBetweenIso("2026-10-27", "2026-11-01")).toBe(5);
    expect(daysBetweenIso("2026-11-01", "2026-10-27")).toBe(-5);
    expect(daysBetweenIso("2026-11-01", "2026-11-01")).toBe(0);
  });

  it("reads today on the tenant's wall clock, not UTC's", () => {
    const instant = new Date("2026-10-31T20:00:00.000Z");
    expect(todayInTimeZone("UTC", instant)).toBe("2026-10-31");
    // 01:30 on 1 November in Kolkata.
    expect(todayInTimeZone("Asia/Kolkata", instant)).toBe("2026-11-01");
  });
});
