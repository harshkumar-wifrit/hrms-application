import { describe, expect, it } from "vitest";
import { formatHolidayDate, formatHolidayRange, holidayWeekday, holidayYearOptions } from "./holiday-format";

describe("holiday formatting (spec 48)", () => {
  it("formats a calendar day without shifting it by a time zone", () => {
    expect(formatHolidayDate("2027-01-26")).toBe("26 Jan 2027");
    expect(formatHolidayDate("2028-02-29")).toBe("29 Feb 2028");
    expect(formatHolidayDate("2027-12-31")).toBe("31 Dec 2027");
    expect(holidayWeekday("2027-01-26")).toBe("Tue");
  });

  it("formats a range, collapsing a single day", () => {
    expect(formatHolidayRange("2027-01-01", "2027-08-14")).toBe("1 Jan 2027 – 14 Aug 2027");
    expect(formatHolidayRange("2027-08-15", "2027-08-15")).toBe("15 Aug 2027");
  });

  it("offers last year to two years ahead", () => {
    expect(holidayYearOptions("2026-12-04")).toEqual([2025, 2026, 2027, 2028]);
  });
});
