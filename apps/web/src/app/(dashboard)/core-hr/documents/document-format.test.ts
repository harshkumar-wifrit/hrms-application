import { describe, expect, it } from "vitest";
import { daysLeftLabel, daysLeftTone, formatFileSize, leadDaysLabel, parseLeadDays } from "./document-format";

describe("formatFileSize", () => {
  it("uses binary units with one decimal for small values", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(10 * 1024 * 1024)).toBe("10 MB");
    expect(formatFileSize(250 * 1024)).toBe("250 KB");
  });
});

describe("daysLeftLabel / daysLeftTone", () => {
  it("reads as a person would say it", () => {
    expect(daysLeftLabel(0)).toBe("Today");
    expect(daysLeftLabel(1)).toBe("In 1 day");
    expect(daysLeftLabel(60)).toBe("In 60 days");
    expect(daysLeftLabel(-3)).toBe("Expired 3 days ago");
  });

  it("is red once expired, amber within a fortnight, blue further out", () => {
    expect(daysLeftTone(-1)).toBe("expired");
    expect(daysLeftTone(15)).toBe("expiring");
    expect(daysLeftTone(16)).toBe("queued");
  });
});

describe("lead days", () => {
  it("parses a typed list and refuses anything that is not whole numbers", () => {
    expect(parseLeadDays("60, 15")).toEqual([60, 15]);
    expect(parseLeadDays("  ")).toEqual([]);
    expect(parseLeadDays("60 15")).toEqual([60, 15]);
    expect(parseLeadDays("sixty")).toBeNull();
    expect(parseLeadDays("-5")).toBeNull();
  });

  it("describes the reminders largest first", () => {
    expect(leadDaysLabel([])).toBe("None");
    expect(leadDaysLabel([15, 60])).toBe("60 and 15 days before");
    expect(leadDaysLabel([90, 30, 7])).toBe("90, 30 and 7 days before");
    expect(leadDaysLabel([1])).toBe("1 day before");
  });
});
