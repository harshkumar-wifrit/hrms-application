import { describe, expect, it } from "vitest";
import { EmployeeStatus } from "@hrms/shared";
import { formatCalendarDate, formatDateTime, initialsOf, tenureLabel, todayIn } from "./employee-format";

describe("initialsOf", () => {
  it("uses the first and last word", () => {
    expect(initialsOf("Arjun Mehta")).toBe("AM");
    expect(initialsOf("Mary Ann van der Berg")).toBe("MB");
  });

  it("handles a single word, extra whitespace and an empty name", () => {
    expect(initialsOf("Madonna")).toBe("M");
    expect(initialsOf("  asha   rao ")).toBe("AR");
    expect(initialsOf("   ")).toBe("?");
  });
});

describe("tenureLabel", () => {
  const active = EmployeeStatus.Active;

  it("counts whole years and months", () => {
    expect(tenureLabel("2021-06-14", "2026-10-09", active)).toBe("5 yrs 3 mos");
    expect(tenureLabel("2024-10-09", "2026-10-09", active)).toBe("2 yrs");
    expect(tenureLabel("2025-09-09", "2026-10-09", active)).toBe("1 yr 1 mo");
  });

  it("does not count a month until its day of the month has arrived", () => {
    expect(tenureLabel("2026-08-15", "2026-10-09", active)).toBe("1 mo");
    expect(tenureLabel("2026-08-09", "2026-10-09", active)).toBe("2 mos");
  });

  it("falls back to days inside the first month", () => {
    expect(tenureLabel("2026-10-01", "2026-10-09", active)).toBe("8 days");
    expect(tenureLabel("2026-10-08", "2026-10-09", active)).toBe("1 day");
    expect(tenureLabel("2026-10-09", "2026-10-09", active)).toBe("Joined today");
  });

  it("handles a join date in the future and a leaver", () => {
    expect(tenureLabel("2026-11-01", "2026-10-09", active)).toBe("Not joined yet");
    expect(tenureLabel("2021-06-14", "2026-10-09", EmployeeStatus.Exited)).toBe("—");
  });
});

describe("dates", () => {
  it("formats a calendar date without shifting it", () => {
    expect(formatCalendarDate("2021-06-14")).toBe("14 Jun 2021");
  });

  it("formats an instant in the given timezone, not the machine's", () => {
    // 20:00 UTC is 01:30 the next day in Kolkata.
    expect(formatDateTime("2026-04-01T20:00:00.000Z", "Asia/Kolkata")).toContain("02 Apr 2026");
    expect(formatDateTime("2026-04-01T20:00:00.000Z", "UTC")).toContain("01 Apr 2026");
  });

  it("finds today's date in the tenant's timezone", () => {
    const instant = new Date("2026-04-01T20:00:00.000Z");
    expect(todayIn("Asia/Kolkata", instant)).toBe("2026-04-02");
    expect(todayIn("UTC", instant)).toBe("2026-04-01");
  });
});
