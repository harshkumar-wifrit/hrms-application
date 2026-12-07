import { describe, expect, it } from "vitest";
import type { MyRosterDay } from "@hrms/shared";
import { addDays, dayBadges, formatBreak, formatDayMonth, formatTiming, formatWeekday, formatWorkingHours, kindLabel, rosterPath, stepAnchor } from "./my-roster-format";

const day = (overrides: Partial<MyRosterDay> = {}): MyRosterDay => ({
  date: "2026-12-07",
  status: "scheduled",
  shift: { name: "Day shift", kind: "fixed" },
  timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false },
  rotationName: null,
  adjusted: false,
  holiday: null,
  ...overrides,
});

describe("My Shift & Roster: dates", () => {
  it("formats calendar days in UTC, whatever the clock", () => {
    expect(formatDayMonth("2026-12-07")).toBe("7 Dec");
    expect(formatWeekday("2026-12-07")).toBe("Monday");
  });

  it("adds whole days across month and year ends", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("steps a week by seven days and a month from its edges", () => {
    expect(stepAnchor("week", "2026-12-07", "2026-12-13", 1)).toBe("2026-12-14");
    expect(stepAnchor("week", "2026-12-07", "2026-12-13", -1)).toBe("2026-11-30");
    expect(stepAnchor("month", "2026-12-01", "2026-12-31", -1)).toBe("2026-11-30");
    expect(stepAnchor("month", "2026-12-01", "2026-12-31", 1)).toBe("2027-01-01");
  });

  it("asks for today when there is no anchor", () => {
    expect(rosterPath("week", null)).toBe("/api/roster/me?view=week");
    expect(rosterPath("month", "2027-02-10")).toBe("/api/roster/me?view=month&date=2027-02-10");
  });
});

describe("My Shift & Roster: timings and hours", () => {
  it("shows an overnight shift as ending the next day", () => {
    expect(formatTiming({ startTime: "22:00", endTime: "06:00", crossesMidnight: true })).toBe("22:00 – 06:00 (ends next day)");
    expect(formatTiming(null)).toBeNull();
  });

  it("shows no break as such, and an unknown figure as a dash", () => {
    expect(formatBreak(0)).toBe("No break");
    expect(formatBreak(null)).toBe("—");
    expect(formatWorkingHours(null)).toBe("—");
  });

  it("names each shift kind", () => {
    expect(kindLabel("fixed")).toBe("Fixed shift");
    expect(kindLabel("flexible")).toBe("Flexible shift");
    expect(kindLabel("rotation")).toBe("Rotation");
  });
});

describe("My Shift & Roster: day badges", () => {
  it("marks a working day as scheduled", () => {
    expect(dayBadges(day())).toEqual([{ label: "Scheduled", tone: "scheduled" }]);
  });

  it("marks a day off, and never assumes an unscheduled day is off", () => {
    expect(dayBadges(day({ status: "off", shift: null, timing: null }))).toEqual([{ label: "Day off", tone: "off" }]);
    expect(dayBadges(day({ status: "missing", shift: null, timing: null }))).toEqual([{ label: "Not scheduled", tone: "missing" }]);
  });

  it("keeps the shift on a holiday and adds the holiday and a one-day change", () => {
    const badges = dayBadges(day({ holiday: { kind: "holiday", name: "Diwali" }, adjusted: true }));
    expect(badges.map((b) => b.label)).toEqual(["Scheduled", "Holiday: Diwali", "Changed"]);
  });
});
