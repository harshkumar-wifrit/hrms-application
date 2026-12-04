import { describe, expect, it } from "vitest";
import { CronError, cronMatches, parseCron, validateSchedule } from "./cron.js";

const utc = (iso: string): Date => new Date(`${iso}:00.000Z`);
const matches = (cron: string, iso: string, timeZone = "UTC"): boolean => cronMatches(parseCron(cron), utc(iso), timeZone);

describe("AU-04 parseCron", () => {
  it("expands lists, ranges and steps", () => {
    const schedule = parseCron("0,30 9-11 */10 1-3 1-5");
    expect([...schedule.minutes]).toEqual([0, 30]);
    expect([...schedule.hours]).toEqual([9, 10, 11]);
    expect([...schedule.daysOfMonth]).toEqual([1, 11, 21, 31]);
    expect([...schedule.months]).toEqual([1, 2, 3]);
    expect([...schedule.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
  });

  it("treats `from/step` as every step from there to the field's maximum", () => {
    expect([...parseCron("5/20 * * * *").minutes]).toEqual([5, 25, 45]);
    expect([...parseCron("0-30/15 * * * *").minutes]).toEqual([0, 15, 30]);
  });

  it("reads day-of-week 7 as Sunday", () => {
    expect([...parseCron("0 0 * * 7").daysOfWeek]).toEqual([0]);
    expect([...parseCron("0 0 * * 0,7").daysOfWeek]).toEqual([0]);
  });

  it.each([
    ["", /five fields/],
    ["* * * *", /five fields/],
    ["* * * * * *", /five fields/],
    ["60 * * * *", /minute: '60' is outside 0-59/],
    ["* 24 * * *", /hour: '24' is outside 0-23/],
    ["* * 0 * *", /day-of-month: '0' is outside 1-31/],
    ["* * * 13 *", /month: '13' is outside 1-12/],
    ["* * * * 8", /day-of-week: '8' is outside 0-7/],
    ["5-1 * * * *", /outside/],
    ["*/0 * * * *", /step must be at least 1/],
    ["a * * * *", /not a number/],
    ["1,,2 * * * *", /empty list item/],
    ["1/2/3 * * * *", /more than one step/],
    ["* * * JAN *", /not a number/],
  ])("rejects %j", (expression, message) => {
    expect(() => parseCron(expression)).toThrow(CronError);
    expect(() => parseCron(expression)).toThrow(message);
  });
});

describe("AU-04 cronMatches", () => {
  it("matches exactly the minutes the expression names", () => {
    expect(matches("30 9 * * *", "2026-03-01T09:30")).toBe(true);
    expect(matches("30 9 * * *", "2026-03-01T09:31")).toBe(false);
    expect(matches("30 9 * * *", "2026-03-01T10:30")).toBe(false);
    expect(matches("* * * * *", "2026-03-01T04:17")).toBe(true);
  });

  it("reads the time in the schedule's zone", () => {
    // 09:00 in Kolkata (UTC+5:30) is 03:30 UTC.
    expect(matches("0 9 * * *", "2026-03-01T03:30", "Asia/Kolkata")).toBe(true);
    expect(matches("0 9 * * *", "2026-03-01T09:00", "Asia/Kolkata")).toBe(false);
  });

  it("follows daylight saving: 09:00 in New York is 14:00 UTC in winter and 13:00 UTC in summer", () => {
    expect(matches("0 9 * * *", "2026-01-15T14:00", "America/New_York")).toBe(true);
    expect(matches("0 9 * * *", "2026-07-15T13:00", "America/New_York")).toBe(true);
    expect(matches("0 9 * * *", "2026-07-15T14:00", "America/New_York")).toBe(false);
  });

  it("uses the zone's date, not UTC's, for day and weekday", () => {
    // 2026-03-01 is a Sunday. 20:00 UTC on Sunday is already 01:30 on Monday 2 March in Kolkata.
    expect(matches("30 1 2 * *", "2026-03-01T20:00", "Asia/Kolkata")).toBe(true);
    expect(matches("30 1 * * 1", "2026-03-01T20:00", "Asia/Kolkata")).toBe(true);
    expect(matches("30 1 * * 0", "2026-03-01T20:00", "Asia/Kolkata")).toBe(false);
  });

  it("filters by month", () => {
    expect(matches("0 0 1 1,4,7,10 *", "2026-04-01T00:00")).toBe(true);
    expect(matches("0 0 1 1,4,7,10 *", "2026-05-01T00:00")).toBe(false);
  });

  it("with both day fields restricted, either may match (cron's rule); with one, only that one", () => {
    // The 13th, or any Friday. 2026-03-13 is a Friday; 2026-03-06 is a Friday; 2026-03-13 is also the 13th.
    expect(matches("0 0 13 * 5", "2026-03-06T00:00")).toBe(true); // Friday, not the 13th
    expect(matches("0 0 13 * 5", "2026-04-13T00:00")).toBe(true); // the 13th, a Monday
    expect(matches("0 0 13 * 5", "2026-03-10T00:00")).toBe(false);
    // Only the weekday restricted: day-of-month `*` does not widen it.
    expect(matches("0 0 * * 5", "2026-03-06T00:00")).toBe(true);
    expect(matches("0 0 * * 5", "2026-03-07T00:00")).toBe(false);
    // `*/2` starts with a star, so it does not count as restricting day-of-month.
    expect(matches("0 0 */2 * 5", "2026-03-06T00:00")).toBe(false);
  });
});

describe("AU-04 validateSchedule", () => {
  it("accepts a good expression in a real zone", () => {
    expect(() => validateSchedule("0 3 1 */3 *", "Asia/Kolkata")).not.toThrow();
  });

  it("names a bad zone", () => {
    expect(() => validateSchedule("0 3 * * *", "Mars/Olympus")).toThrow("'Mars/Olympus' is not a time zone");
  });

  it("names a bad expression", () => {
    expect(() => validateSchedule("0 3 * *", "UTC")).toThrow(CronError);
  });
});
