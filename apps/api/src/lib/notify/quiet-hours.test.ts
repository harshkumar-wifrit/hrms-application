// Spec 45 — quiet hours (PRD §6.3 "Quiet hours respected for non-urgent items"): window maths on the tenant's wall clock,
// including New York and London daylight-saving changes. Ported from the prep prototype (45-notifications-v2-prep.md §9).
import { describe, expect, it } from "vitest";
import { effectiveQuietWindow, instantOfWallTime, localDateAndMinute, minutesOf, quietWindowEnd, validateQuietWindow } from "./quiet-hours.js";

const NIGHT = { from: "21:00", to: "08:00" };
const iso = (d: Date | null) => d?.toISOString() ?? null;
const IST = "Asia/Kolkata";
const NY = "America/New_York";
const LDN = "Europe/London";

describe("quietWindowEnd (spec 45 test 2)", () => {
  it("22:30 IST inside 21:00–08:00 → held until 08:00 IST the next day", () => {
    expect(iso(quietWindowEnd(new Date("2026-12-03T17:00:00Z"), NIGHT, IST))).toBe("2026-12-04T02:30:00.000Z");
  });

  it("the early-morning part of an overnight window ends the same local day", () => {
    expect(iso(quietWindowEnd(new Date("2026-12-04T02:29:00Z"), NIGHT, IST))).toBe("2026-12-04T02:30:00.000Z"); // 07:59 IST
  });

  it("start is inclusive, end exclusive", () => {
    expect(quietWindowEnd(new Date("2026-12-03T15:30:00Z"), NIGHT, IST)).not.toBeNull(); // 21:00 IST
    expect(quietWindowEnd(new Date("2026-12-03T15:29:00Z"), NIGHT, IST)).toBeNull(); // 20:59 IST
    expect(quietWindowEnd(new Date("2026-12-04T02:30:00Z"), NIGHT, IST)).toBeNull(); // 08:00 IST
  });

  it("a same-day window (13:00–14:00)", () => {
    const window = { from: "13:00", to: "14:00" };
    expect(iso(quietWindowEnd(new Date("2026-12-03T08:00:00Z"), window, IST))).toBe("2026-12-03T08:30:00.000Z"); // 13:30 → 14:00
    expect(quietWindowEnd(new Date("2026-12-03T08:30:00Z"), window, IST)).toBeNull();
  });

  it("tenants in different zones: the same instant is quiet in one and not the other", () => {
    const instant = new Date("2026-12-03T17:00:00Z"); // 22:30 IST, 12:00 EST
    expect(quietWindowEnd(instant, NIGHT, IST)).not.toBeNull();
    expect(quietWindowEnd(instant, NIGHT, NY)).toBeNull();
  });
});

describe("daylight saving", () => {
  it("New York spring forward (8 Mar 2026): the window ends 08:00 EDT, not 08:00 EST", () => {
    // Sat 7 Mar 22:30 EST = 03:30Z on 8 Mar; clocks go 02:00 → 03:00 that night.
    expect(iso(quietWindowEnd(new Date("2026-03-08T03:30:00Z"), NIGHT, NY))).toBe("2026-03-08T12:00:00.000Z");
  });

  it("New York fall back (1 Nov 2026): the window ends 08:00 EST", () => {
    expect(iso(quietWindowEnd(new Date("2026-11-01T02:30:00Z"), NIGHT, NY))).toBe("2026-11-01T13:00:00.000Z");
  });

  it("a notice raised during the repeated hour is still held", () => {
    expect(iso(quietWindowEnd(new Date("2026-11-01T06:15:00Z"), NIGHT, NY))).toBe("2026-11-01T13:00:00.000Z"); // the second 01:15
  });

  it("a window end skipped by spring forward releases after the gap (02:30 → 03:30 EDT)", () => {
    expect(iso(instantOfWallTime("2026-03-08", 150, NY))).toBe("2026-03-08T07:30:00.000Z");
    expect(iso(quietWindowEnd(new Date("2026-03-08T04:00:00Z"), { from: "22:00", to: "02:30" }, NY))).toBe("2026-03-08T07:30:00.000Z");
  });

  it("a window end that happens twice (fall back) releases at the first", () => {
    expect(iso(instantOfWallTime("2026-11-01", 90, NY))).toBe("2026-11-01T05:30:00.000Z"); // 01:30 EDT
  });

  it("London spring forward (29 Mar 2026): 08:00 BST", () => {
    expect(iso(quietWindowEnd(new Date("2026-03-28T23:00:00Z"), NIGHT, LDN))).toBe("2026-03-29T07:00:00.000Z");
  });
});

describe("validation and precedence", () => {
  it("equal and malformed times are refused", () => {
    expect(validateQuietWindow(NIGHT)).toBeNull();
    expect(validateQuietWindow({ from: "08:00", to: "08:00" })).toMatch(/different/);
    expect(validateQuietWindow({ from: "8:00", to: "09:00" })).toMatch(/not a time/);
    expect(validateQuietWindow({ from: "24:00", to: "09:00" })).toMatch(/not a time/);
    expect(() => minutesOf("noon")).toThrow(/not a time/);
  });

  it("the user's own window beats the company's; 'off' clears it; company off + following it → none", () => {
    const company = { enabled: true, ...NIGHT };
    expect(effectiveQuietWindow(company, null)).toEqual(NIGHT);
    expect(effectiveQuietWindow(company, { mode: "company", from: null, to: null })).toEqual(NIGHT);
    expect(effectiveQuietWindow(company, { mode: "custom", from: "23:00", to: "06:00" })).toEqual({ from: "23:00", to: "06:00" });
    expect(effectiveQuietWindow(company, { mode: "off", from: null, to: null })).toBeNull();
    expect(effectiveQuietWindow({ ...company, enabled: false }, null)).toBeNull();
    expect(effectiveQuietWindow({ ...company, enabled: false }, { mode: "custom", from: "22:00", to: "07:00" })).toEqual({ from: "22:00", to: "07:00" });
  });

  it("a malformed custom window falls back to the company's rather than silencing everything", () => {
    expect(effectiveQuietWindow({ enabled: true, ...NIGHT }, { mode: "custom", from: "22:00", to: null })).toEqual(NIGHT);
  });

  it("localDateAndMinute reads the tenant's wall clock", () => {
    expect(localDateAndMinute(new Date("2026-12-03T19:00:00Z"), IST)).toEqual({ date: "2026-12-04", minute: 30 }); // 00:30 IST
  });
});
