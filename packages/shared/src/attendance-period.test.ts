import { describe, expect, it } from "vitest";
import { attendancePeriodForDate, attendancePeriodOnTimeline, previewAttendancePeriods } from "./attendance-period.js";

describe("attendance period boundaries", () => {
  it("uses the first through month end for a cycle starting on day 1", () => {
    expect(attendancePeriodForDate("2024-02-29", { cycleStartDay: 1, lockAfterDays: 5 })).toEqual({
      start: "2024-02-01", end: "2024-02-29", plannedLockDate: "2024-03-05", transition: false,
    });
  });

  it("uses the prior month for dates before a 21st cycle start", () => {
    expect(attendancePeriodForDate("2024-02-20", { cycleStartDay: 21, lockAfterDays: 5 })).toEqual({
      start: "2024-01-21", end: "2024-02-20", plannedLockDate: "2024-02-25", transition: false,
    });
    expect(attendancePeriodForDate("2024-02-21", { cycleStartDay: 21, lockAfterDays: 0 })).toEqual({
      start: "2024-02-21", end: "2024-03-20", plannedLockDate: "2024-03-20", transition: false,
    });
  });

  it("handles a 26th cycle start at month end and over a leap day", () => {
    expect(attendancePeriodForDate("2024-02-25", { cycleStartDay: 26, lockAfterDays: 2 })).toEqual({
      start: "2024-01-26", end: "2024-02-25", plannedLockDate: "2024-02-27", transition: false,
    });
    expect(attendancePeriodForDate("2024-02-26", { cycleStartDay: 26, lockAfterDays: 2 })).toEqual({
      start: "2024-02-26", end: "2024-03-25", plannedLockDate: "2024-03-27", transition: false,
    });
  });

  it("previews consecutive cycles from the input date", () => {
    expect(previewAttendancePeriods("2026-12-31", { cycleStartDay: 21, lockAfterDays: 5 }, 3)).toEqual([
      { start: "2026-12-21", end: "2027-01-20", plannedLockDate: "2027-01-25", transition: false },
      { start: "2027-01-21", end: "2027-02-20", plannedLockDate: "2027-02-25", transition: false },
      { start: "2027-02-21", end: "2027-03-20", plannedLockDate: "2027-03-25", transition: false },
    ]);
  });

  it("starts the first period of a policy on its effective date when its cycle start falls earlier (transition)", () => {
    const timeline = [{ cycleStartDay: 1, lockAfterDays: 5, effectiveFrom: "2024-02-10", effectiveTo: null }];
    expect(attendancePeriodOnTimeline("2024-02-15", timeline)).toEqual({
      start: "2024-02-10", end: "2024-02-29", plannedLockDate: "2024-03-05", transition: true,
    });
  });

  it("hands a cycle change over with no overlap and no gap, from day 1 to day 26 and from day 26 to day 1", () => {
    const oneToTwentySix = [
      { cycleStartDay: 1, lockAfterDays: 5, effectiveFrom: "1970-01-01", effectiveTo: "2024-03-14" },
      { cycleStartDay: 26, lockAfterDays: 2, effectiveFrom: "2024-03-15", effectiveTo: null },
    ];
    expect(attendancePeriodOnTimeline("2024-03-10", oneToTwentySix)).toEqual({
      start: "2024-03-01", end: "2024-03-14", plannedLockDate: "2024-03-19", transition: false,
    });
    expect(attendancePeriodOnTimeline("2024-03-15", oneToTwentySix)).toEqual({
      start: "2024-03-15", end: "2024-03-25", plannedLockDate: "2024-03-27", transition: true,
    });
    expect(attendancePeriodOnTimeline("2024-03-26", oneToTwentySix)).toEqual({
      start: "2024-03-26", end: "2024-04-25", plannedLockDate: "2024-04-27", transition: false,
    });

    const twentySixToOne = [
      { cycleStartDay: 26, lockAfterDays: 2, effectiveFrom: "1970-01-01", effectiveTo: "2024-05-31" },
      { cycleStartDay: 1, lockAfterDays: 5, effectiveFrom: "2024-06-01", effectiveTo: null },
    ];
    expect(attendancePeriodOnTimeline("2024-05-31", twentySixToOne)).toEqual({
      start: "2024-05-26", end: "2024-05-31", plannedLockDate: "2024-06-02", transition: false,
    });
    expect(attendancePeriodOnTimeline("2024-06-01", twentySixToOne)).toEqual({
      start: "2024-06-01", end: "2024-06-30", plannedLockDate: "2024-07-05", transition: false,
    });
  });

  it("rejects ambiguous start days, lock days and invalid date input", () => {
    expect(() => attendancePeriodForDate("2026-01-01", { cycleStartDay: 29, lockAfterDays: 5 })).toThrow(/between 1 and 28/);
    expect(() => attendancePeriodForDate("2026-01-01", { cycleStartDay: 1, lockAfterDays: 91 })).toThrow(/between 0 and 90/);
    expect(() => attendancePeriodForDate("2026-02-30", { cycleStartDay: 1, lockAfterDays: 5 })).toThrow(/real calendar date/);
  });
});
