import { describe, expect, it } from "vitest";
import { dateLabel, dayFlagLabel, exceptionStateLabel, exceptionTypeLabels, firstOfMonthIn, initials, instantDateLabel, shiftDate, statusLabel,
  statusShortLabel, statusTone, timeLabel, todayIn } from "./attendance-ui";

describe("attendance presentation", () => {
  it("formats a calendar date without shifting it by the browser's timezone", () => {
    expect(dateLabel("2026-12-09")).toBe("09 Dec 2026");
    expect(dateLabel("2026-01-01")).toBe("01 Jan 2026");
  });

  it("shows instants as tenant-zone times, not browser-local ones", () => {
    // 11:30 UTC is 17:00 in Kolkata (UTC+5:30) and 06:30 in New York in December.
    expect(timeLabel("2026-12-09T11:30:00Z", "Asia/Kolkata")).toBe("05:00 PM");
    expect(timeLabel("2026-12-09T11:30:00Z", "America/New_York")).toBe("06:30 AM");
    expect(instantDateLabel("2026-12-09T20:00:00Z", "Asia/Kolkata")).toBe("10 Dec 2026");
  });

  it("derives today and the month start in the tenant zone", () => {
    // 20:00 UTC on 9 Dec is already 10 Dec in Kolkata.
    const now = new Date("2026-12-09T20:00:00Z");
    expect(todayIn("Asia/Kolkata", now)).toBe("2026-12-10");
    expect(todayIn("UTC", now)).toBe("2026-12-09");
    expect(firstOfMonthIn("Asia/Kolkata", now)).toBe("2026-12-01");
  });

  it("moves a calendar date by whole days across month boundaries", () => {
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDate("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDate("2026-12-09", 0)).toBe("2026-12-09");
  });

  it("keeps unprocessed-looking statuses distinct from absence wording", () => {
    expect(statusLabel("absent")).toBe("Absent");
    expect(statusLabel("missing_punch")).toBe("Missing punch");
    expect(statusShortLabel("half_day")).toBe("Half");
    expect(statusTone("absent")).toBe("danger");
    expect(statusTone("present")).toBe("success");
    expect(statusTone("unknown_future_status")).toBe("neutral");
  });

  it("labels day flags and exception types for people, leaving stored values alone", () => {
    expect(dayFlagLabel("missing_check_out")).toBe("Missing clock out");
    expect(dayFlagLabel("some_new_flag")).toBe("Some new flag");
    expect(exceptionTypeLabels("missing_punch")).toEqual(["Missing punch"]);
    expect(exceptionTypeLabels("out_of_fence, location_imprecise")).toEqual(["Outside Office Boundary", "Low Location Accuracy"]);
    expect(exceptionTypeLabels("employee_reported_error")).toEqual(["Reported error"]);
  });

  it("maps unreviewed exceptions to Pending review", () => {
    expect(exceptionStateLabel("unreviewed")).toBe("Pending review");
    expect(exceptionStateLabel("open")).toBe("Open");
  });

  it("builds initials from the first and last name parts", () => {
    expect(initials("Asha Rao")).toBe("AR");
    expect(initials("  madonna  ")).toBe("M");
    expect(initials("Mary Ann Smith")).toBe("MS");
    expect(initials("")).toBe("?");
  });
});
