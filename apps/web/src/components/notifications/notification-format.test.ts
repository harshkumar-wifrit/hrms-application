import { describe, expect, it } from "vitest";
import { badgeText, CATEGORY_LABELS, destinationOf, formatRelativeTime, safeAppPath } from "./notification-format";

const now = new Date("2026-10-23T10:00:00.000Z");
const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("formatRelativeTime", () => {
  it.each([
    [0, "just now"],
    [59 * 1000, "just now"],
    [MIN, "1 min ago"],
    [59 * MIN, "59 min ago"],
    [HOUR, "1 h ago"],
    [23 * HOUR + 59 * MIN, "23 h ago"],
    [DAY, "1 d ago"],
    [6 * DAY, "6 d ago"],
  ])("%d ms ago reads %s", (elapsed, expected) => {
    expect(formatRelativeTime(ago(elapsed), "Asia/Kolkata", now)).toBe(expected);
  });

  it("a week or more ago is a date, in the tenant's timezone", () => {
    // 20:00 UTC on the 14th is 01:30 on the 15th in Kolkata (+5:30) and still the afternoon of the 14th in New York (-4).
    const instant = new Date("2026-10-14T20:00:00.000Z").toISOString();
    expect(formatRelativeTime(instant, "Asia/Kolkata", now)).toBe("15 Oct 2026");
    expect(formatRelativeTime(instant, "America/New_York", now)).toBe("14 Oct 2026");
  });

  it("an instant slightly in the future (clock skew) is just now, not a negative", () => {
    expect(formatRelativeTime(ago(-5000), "UTC", now)).toBe("just now");
  });
});

describe("badgeText", () => {
  it("shows nothing for none, the number up to 99, and 99+ beyond", () => {
    expect(badgeText(0)).toBe("");
    expect(badgeText(-1)).toBe("");
    expect(badgeText(1)).toBe("1");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(100)).toBe("99+");
  });
});

describe("safeAppPath / destinationOf", () => {
  it.each(["/core-hr/employees/abc", "/settings?tab=delivery-log", "/"])("follows %s", (link) => {
    expect(safeAppPath(link)).toBe(link);
    expect(destinationOf(link)).toBe(link);
  });

  it.each(["https://evil.example", "//evil.example", "javascript:alert(1)", "relative/path", "/a b", "", null])("refuses %s", (link) => {
    expect(safeAppPath(link)).toBeNull();
    expect(destinationOf(link)).toBe("/notifications");
  });
});

describe("categories", () => {
  it("has a label for each", () => {
    expect(Object.keys(CATEGORY_LABELS).sort()).toEqual(["approval", "general", "payroll", "policy", "security"]);
  });
});
