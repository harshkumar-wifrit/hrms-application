import { describe, expect, it } from "vitest";
import type { PolicyField, PolicyFormValues } from "./policy-format";
import {
  hasUnsavedChanges,
  isAttendancePolicyType,
  isVisiblePolicyField,
  minutesText,
  optionLabel,
  periodPreviewInput,
  policyFieldSections,
} from "./policy-attendance-view";

const field = (name: string): PolicyField => ({ name, label: name, description: null, kind: "text", options: [], min: null, max: null, maxLength: null, nullable: false });

const ruleFields = [
  "policyName", "description", "fullDayMinutes", "halfDayMinutes", "lateGraceMinutes", "halfDayIfLateBeyondMinutes", "earlyExitGraceMinutes",
  "flexibleArrivalEnabled", "flexibleArrivalMaxMinutes", "flexibleArrivalSameDayRequired", "flexibleArrivalExtendCheckout",
  "flexibleArrivalHalfDayCutoffMinutes", "incompleteCompensationAction", "breakMode", "weeklyOffMode", "weeklyOffDays", "monthlyOffPatterns",
  "roundingMode", "roundingIntervalMinutes", "singlePunchHandling", "webPunchEnabled", "geofenceMode", "maxOfflineHours",
].map(field);

describe("attendance page types", () => {
  it("recognises the two attendance policy types only (other policy modules keep their sheet)", () => {
    expect(isAttendancePolicyType("attendance_rules")).toBe(true);
    expect(isAttendancePolicyType("attendance_period")).toBe(true);
    expect(isAttendancePolicyType("exit_rules")).toBe(false);
  });
});

describe("conditional fields (attendance rules)", () => {
  const off: PolicyFormValues = { flexibleArrivalEnabled: false, flexibleArrivalSameDayRequired: true, weeklyOffMode: "fixed_weekdays", roundingMode: "none" };

  it("hides every flexible-arrival detail while the feature is off, but keeps the switch", () => {
    expect(isVisiblePolicyField("attendance_rules", "flexibleArrivalEnabled", off)).toBe(true);
    expect(isVisiblePolicyField("attendance_rules", "flexibleArrivalMaxMinutes", off)).toBe(false);
    expect(isVisiblePolicyField("attendance_rules", "flexibleArrivalHalfDayCutoffMinutes", off)).toBe(false);
  });

  it("shows the arrival window once flexible arrival is on", () => {
    expect(isVisiblePolicyField("attendance_rules", "flexibleArrivalMaxMinutes", { ...off, flexibleArrivalEnabled: true })).toBe(true);
  });

  it("shows the incomplete-compensation action only when flexible arrival and same-day compensation are both on", () => {
    const on = { ...off, flexibleArrivalEnabled: true };
    expect(isVisiblePolicyField("attendance_rules", "incompleteCompensationAction", on)).toBe(true);
    expect(isVisiblePolicyField("attendance_rules", "incompleteCompensationAction", { ...on, flexibleArrivalSameDayRequired: false })).toBe(false);
    expect(isVisiblePolicyField("attendance_rules", "incompleteCompensationAction", off)).toBe(false);
  });

  it("shows weekday or monthly pattern pickers only for the matching weekly-off mode", () => {
    expect(isVisiblePolicyField("attendance_rules", "weeklyOffDays", { weeklyOffMode: "fixed_weekdays" })).toBe(true);
    expect(isVisiblePolicyField("attendance_rules", "weeklyOffDays", { weeklyOffMode: "monthly_pattern" })).toBe(false);
    expect(isVisiblePolicyField("attendance_rules", "monthlyOffPatterns", { weeklyOffMode: "monthly_pattern" })).toBe(true);
    expect(isVisiblePolicyField("attendance_rules", "monthlyOffPatterns", { weeklyOffMode: "fixed_weekdays" })).toBe(false);
  });

  it("shows the rounding interval only when rounding is on", () => {
    expect(isVisiblePolicyField("attendance_rules", "roundingIntervalMinutes", { roundingMode: "none" })).toBe(false);
    expect(isVisiblePolicyField("attendance_rules", "roundingIntervalMinutes", { roundingMode: "nearest" })).toBe(true);
  });
});

describe("section layout", () => {
  it("groups attendance rules into the agreed sections, in order, and drops empty ones", () => {
    const titles = policyFieldSections("attendance_rules", ruleFields).map((section) => section.title);
    expect(titles).toEqual([
      "General",
      "Working Hours",
      "Late Arrival & Early Exit",
      "Flexible Arrival",
      "Breaks",
      "Weekly Offs",
      "Rounding",
      "Punch Settings",
    ]);
    const general = policyFieldSections("attendance_rules", [field("policyName")]);
    expect(general.map((section) => section.fields.map((f) => f.name))).toEqual([["policyName"]]);
  });

  it("groups an attendance period into General and Attendance Period, without a description field", () => {
    const sections = policyFieldSections("attendance_period", ["policyName", "description", "cycleStartDay", "lockAfterDays"].map(field));
    expect(sections.map((section) => section.title)).toEqual(["General", "Attendance Period"]);
    expect(sections[0]?.fields.map((f) => f.name)).toEqual(["policyName"]);
    expect(sections[1]?.fields.map((f) => f.name)).toEqual(["cycleStartDay", "lockAfterDays"]);
  });
});

describe("plain-language labels", () => {
  it("names option values in words, never in code form", () => {
    expect(optionLabel("fixed", "breakMode")).toBe("Fixed break from shift");
    expect(optionLabel("none", "breakMode")).toBe("No break deduction");
    expect(optionLabel("standard_rules", "incompleteCompensationAction")).toBe("Use standard attendance rules");
    expect(optionLabel("first_monday")).toBe("First Monday");
  });

  it("shows minutes as hours and minutes", () => {
    expect(minutesText(480)).toBe("8 h");
    expect(minutesText(270)).toBe("4 h 30 min");
    expect(minutesText(30)).toBe("30 min");
    expect(minutesText(0)).toBe("0 min");
    expect(minutesText("")).toBe("—");
  });
});

describe("period preview input", () => {
  it("accepts a valid cycle and lock period", () => {
    expect(periodPreviewInput("2027-01-01", "1", "5")).toEqual({ from: "2027-01-01", cycleStartDay: 1, lockAfterDays: 5 });
  });

  it("refuses an out-of-range cycle, a negative lock, an empty value or a missing date, so nothing is previewed", () => {
    expect(periodPreviewInput("2027-01-01", "0", "5")).toBeNull();
    expect(periodPreviewInput("2027-01-01", "29", "5")).toBeNull();
    expect(periodPreviewInput("2027-01-01", "1", "-1")).toBeNull();
    expect(periodPreviewInput("2027-01-01", "", "5")).toBeNull();
    expect(periodPreviewInput("", "1", "5")).toBeNull();
  });
});

describe("unsaved changes", () => {
  it("is clean when the form still holds what it opened with, and dirty after any edit", () => {
    const opened = JSON.stringify({ policyName: "A" });
    expect(hasUnsavedChanges(opened, JSON.stringify({ policyName: "A" }))).toBe(false);
    expect(hasUnsavedChanges(opened, JSON.stringify({ policyName: "B" }))).toBe(true);
  });
});
