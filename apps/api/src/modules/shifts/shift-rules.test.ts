import { describe, expect, it } from "vitest";
import { clockSpan, formatMinutes, rotationIssues, rotationPatternSchema, shiftCreateSchema, shiftHours, shiftVersionIssues, type ShiftVersionFields } from "@hrms/shared";

const base: ShiftVersionFields = { startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, breakPaid: false };
const fields = (overrides: Partial<ShiftVersionFields>): ShiftVersionFields => ({ ...base, ...overrides });
const fieldsOf = (issues: { field: string }[]) => issues.map((issue) => issue.field);

describe("shiftHours — calculated, never typed in (spec 49 §3 example)", () => {
  it("09:00–18:00 with a 60-minute unpaid break: 9 h scheduled, 8 h net, 8 h paid", () => {
    expect(shiftHours(base, "fixed")).toEqual({
      crossesMidnight: false,
      scheduledMinutes: 540,
      breakMinutes: 60,
      netWorkingMinutes: 480,
      paidScheduledMinutes: 480,
    });
  });

  it("a paid break is working time for pay: net stays 8 h, paid becomes 9 h", () => {
    const paid = shiftHours(fields({ breakPaid: true }), "fixed");
    expect(paid.netWorkingMinutes).toBe(480);
    expect(paid.paidScheduledMinutes).toBe(540);
  });

  it("an overnight shift is derived from its times, and its span crosses midnight", () => {
    const night = shiftHours(fields({ startTime: "22:00", endTime: "06:00", scheduledBreakMinutes: 30 }), "fixed");
    expect(night.crossesMidnight).toBe(true);
    expect(night.scheduledMinutes).toBe(480);
    expect(night.netWorkingMinutes).toBe(450);
  });

  it("a flexible shift's net working hours are its required hours, not the window", () => {
    const flex = shiftHours(fields({ startTime: "08:00", endTime: "20:00", scheduledBreakMinutes: 0, requiredMinutes: 480 }), "flexible");
    expect(flex.scheduledMinutes).toBe(720);
    expect(flex.netWorkingMinutes).toBe(480);
  });

  it("formats minutes for people", () => {
    expect(formatMinutes(480)).toBe("8 h");
    expect(formatMinutes(510)).toBe("8 h 30 min");
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(null)).toBe("—");
    expect(clockSpan("22:00", "06:00")).toBe(480);
  });
});

describe("shiftVersionIssues — invalid timings, breaks and thresholds are refused", () => {
  it("a valid fixed shift has no issues", () => {
    expect(shiftVersionIssues(base, "fixed")).toEqual([]);
  });

  it("refuses a start equal to the end (never a silent 24-hour shift)", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ endTime: "09:00" }), "fixed"))).toEqual(["endTime"]);
  });

  it("refuses a malformed clock time", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ startTime: "9am" }), "fixed"))).toEqual(["startTime"]);
    expect(fieldsOf(shiftVersionIssues(fields({ endTime: "24:00" }), "fixed"))).toEqual(["endTime"]);
  });

  it("refuses a break as long as the shift, or a negative break", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ scheduledBreakMinutes: 540 }), "fixed"))).toContain("scheduledBreakMinutes");
    expect(fieldsOf(shiftVersionIssues(fields({ scheduledBreakMinutes: -5 }), "fixed"))).toContain("scheduledBreakMinutes");
  });

  it("a break window must have both ends, sit inside the shift, and be long enough for the break", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ breakStart: "13:00" }), "fixed"))).toEqual(["breakEnd"]);
    expect(fieldsOf(shiftVersionIssues(fields({ breakStart: "08:00", breakEnd: "09:30" }), "fixed"))).toContain("breakStart");
    expect(fieldsOf(shiftVersionIssues(fields({ breakStart: "13:00", breakEnd: "13:20" }), "fixed"))).toContain("breakEnd");
    expect(shiftVersionIssues(fields({ breakStart: "13:00", breakEnd: "14:00" }), "fixed")).toEqual([]);
  });

  it("grace and half/full-day thresholds are bounded and ordered", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ graceInMinutes: -1 }), "fixed"))).toEqual(["graceInMinutes"]);
    expect(fieldsOf(shiftVersionIssues(fields({ graceOutMinutes: 300 }), "fixed"))).toEqual(["graceOutMinutes"]);
    expect(fieldsOf(shiftVersionIssues(fields({ halfDayMinutes: 500, fullDayMinutes: 480 }), "fixed"))).toEqual(["halfDayMinutes"]);
    expect(shiftVersionIssues(fields({ graceInMinutes: 10, halfDayMinutes: 240, fullDayMinutes: 420 }), "fixed")).toEqual([]);
  });
});

describe("shiftVersionIssues — flexible shifts (spec 49 §6)", () => {
  const flex = fields({ startTime: "08:00", endTime: "20:00", scheduledBreakMinutes: 0, requiredMinutes: 480 });

  it("a flexible window with required hours is valid, with or without a core block", () => {
    expect(shiftVersionIssues(flex, "flexible")).toEqual([]);
    expect(shiftVersionIssues(fields({ ...flex, coreStart: "11:00", coreEnd: "15:00" }), "flexible")).toEqual([]);
  });

  it("requires required hours, and refuses hours that cannot fit the window", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ ...flex, requiredMinutes: null }), "flexible"))).toEqual(["requiredMinutes"]);
    expect(fieldsOf(shiftVersionIssues(fields({ startTime: "08:00", endTime: "12:00", requiredMinutes: 300, scheduledBreakMinutes: 60 }), "flexible"))).toEqual(["requiredMinutes"]);
  });

  it("a core block needs both ends and must sit inside the window", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ ...flex, coreStart: "11:00" }), "flexible"))).toEqual(["coreEnd"]);
    expect(fieldsOf(shiftVersionIssues(fields({ ...flex, coreStart: "07:00", coreEnd: "09:00" }), "flexible"))).toContain("coreStart");
  });

  it("refuses required or core hours on a fixed shift", () => {
    expect(fieldsOf(shiftVersionIssues(fields({ requiredMinutes: 480 }), "fixed"))).toContain("requiredMinutes");
    expect(fieldsOf(shiftVersionIssues(fields({ coreStart: "11:00", coreEnd: "15:00" }), "fixed"))).toContain("coreStart");
  });
});

describe("shiftCreateSchema and rotationPatternSchema (request bodies)", () => {
  const body = {
    code: "morning",
    name: "Morning",
    kind: "fixed",
    effectiveFrom: "2026-12-01",
    startTime: "06:00",
    endTime: "14:00",
    scheduledBreakMinutes: 30,
    breakPaid: false,
  };

  it("normalises the code to upper case and applies the timing rules across the form", () => {
    const parsed = shiftCreateSchema.parse(body);
    expect(parsed.code).toBe("MORNING");
    expect(shiftCreateSchema.safeParse({ ...body, endTime: "06:00" }).success).toBe(false);
  });

  // Like every request schema in the API (holidays, core HR), unknown fields are dropped, never stored: a client cannot
  // set what the server derives (`crossesMidnight` comes from the times) or smuggle a `tenantId`.
  it("drops unknown fields, so a derived or foreign field is never taken from the request", () => {
    const parsed = shiftCreateSchema.safeParse({ ...body, crossesMidnight: true, tenantId: "other" });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("crossesMidnight");
    expect(parsed.data).not.toHaveProperty("tenantId");
  });

  it("a rotation needs at least one step, whole days per step, and a sane cycle", () => {
    expect(rotationPatternSchema.safeParse({ name: "A/B", anchorDate: "2026-12-01", steps: [] }).success).toBe(true);
    expect(rotationIssues([])).toEqual([{ field: "steps", message: "Add at least one step to the rotation" }]);
    expect(rotationIssues([{ shiftId: "s", days: 0 }]).map((issue) => issue.field)).toEqual(["steps.0.days"]);
    expect(rotationIssues([{ shiftId: "s", days: 366 }, { shiftId: null, days: 366 }, { shiftId: "s", days: 366 }]).map((issue) => issue.field)).toEqual(["steps"]);
    expect(rotationIssues([{ shiftId: "a", days: 5 }, { shiftId: "b", days: 5 }, { shiftId: null, days: 2 }])).toEqual([]);
  });
});
