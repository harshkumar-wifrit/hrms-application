// Spec 48 (LVE-007): the pure rules of holiday calendars — dates, which calendar applies, optional-holiday eligibility,
// and the shape of the policy type and the event payload. The database-backed behaviour is in
// `integration/holidays.int.test.ts`.
import { describe, expect, it } from "vitest";
import { holidayAssignmentSchema, holidayCalendarCreateSchema, holidayCreateSchema } from "@hrms/shared";
import {
  OPTIONAL_HOLIDAY_ELIGIBILITY_DEFAULTS,
  isEligibleForOptionalHolidays,
  optionalHolidayEligibilitySchema,
} from "../../lib/policy/types/optional-holiday-eligibility.js";
import { getPolicyType } from "../../lib/policy/registry.js";
import { eachDay, isIsoDate, normalizeImportDate, rangesOverlap, yearEnd, yearOf, yearStart } from "./holiday-dates.js";
import { holidayChangedPayloadSchema } from "./holiday-events.js";
import { calendarOn, type ActiveAssignment } from "./holiday-resolution.js";

describe("holiday dates are calendar days, never instants", () => {
  it("accepts real days and refuses impossible ones (leap years included)", () => {
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2027-02-29")).toBe(false);
    expect(isIsoDate("2100-02-29")).toBe(false);
    expect(isIsoDate("2026-04-31")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("26-01-01")).toBe(false);
  });

  it("an import date is YYYY-MM-DD, DD-MM-YYYY or DD/MM/YYYY, normalised day first and never guessed", () => {
    expect(normalizeImportDate("2027-01-26")).toBe("2027-01-26");
    expect(normalizeImportDate("26-01-2027")).toBe("2027-01-26");
    expect(normalizeImportDate("26/01/2027")).toBe("2027-01-26");
    // Shape only: an impossible day is still caught afterwards by isIsoDate.
    expect(normalizeImportDate("30-02-2027")).toBe("2027-02-30");
    expect(isIsoDate(normalizeImportDate("30-02-2027") ?? "")).toBe(false);
    for (const refused of ["1/26/2027", "26-01/2027", "26.01.2027", "2027/01/26", "26-1-2027", "Jan 26 2027", ""]) {
      expect(normalizeImportDate(refused), refused).toBeNull();
    }
  });

  it("walks ranges across month, year and leap-day boundaries without shifting a day", () => {
    expect(eachDay("2027-12-30", "2028-01-02")).toEqual(["2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02"]);
    expect(eachDay("2028-02-28", "2028-03-01")).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(eachDay("2027-02-28", "2027-03-01")).toEqual(["2027-02-28", "2027-03-01"]);
    expect(eachDay("2027-01-01", "2027-12-31")).toHaveLength(365);
    expect(eachDay("2028-01-01", "2028-12-31")).toHaveLength(366);
    expect(yearOf("2027-08-15")).toBe(2027);
    expect([yearStart(2027), yearEnd(2027)]).toEqual(["2027-01-01", "2027-12-31"]);
  });

  it("treats ranges as inclusive", () => {
    expect(rangesOverlap({ from: "2027-01-01", to: "2027-06-30" }, { from: "2027-06-30", to: "2027-12-31" })).toBe(true);
    expect(rangesOverlap({ from: "2027-01-01", to: "2027-06-30" }, { from: "2027-07-01", to: "2027-12-31" })).toBe(false);
  });
});

describe("which calendar applies (branch first, company default as a fallback, never both)", () => {
  const assignments: ActiveAssignment[] = [
    { calendarId: "blr-a", branchId: "blr", from: "2027-01-01", to: "2027-06-30" },
    { calendarId: "blr-b", branchId: "blr", from: "2027-07-01", to: "2027-12-31" },
    { calendarId: "pune", branchId: "pune", from: "2027-01-01", to: "2027-12-31" },
    { calendarId: "default", branchId: null, from: "2027-01-01", to: "2027-12-31" },
  ];

  it("uses the branch's own calendar on the date, switching on the assignment's first day", () => {
    expect(calendarOn(assignments, "blr", "2027-06-30")).toEqual({ calendarId: "blr-a", source: "branch" });
    expect(calendarOn(assignments, "blr", "2027-07-01")).toEqual({ calendarId: "blr-b", source: "branch" });
    expect(calendarOn(assignments, "pune", "2027-08-15")).toEqual({ calendarId: "pune", source: "branch" });
  });

  it("falls back to the company default for a branch with none, and for an employee with no branch", () => {
    expect(calendarOn(assignments, "noida", "2027-03-01")).toEqual({ calendarId: "default", source: "default" });
    expect(calendarOn(assignments, null, "2027-03-01")).toEqual({ calendarId: "default", source: "default" });
  });

  it("answers none when nothing covers the date (missing configuration, not a working day)", () => {
    expect(calendarOn(assignments, "noida", "2028-01-01")).toBeNull();
    expect(calendarOn([], "blr", "2027-03-01")).toBeNull();
  });
});

describe("optional_holiday_eligibility policy type", () => {
  it("is registered with company, entity and branch scopes and defaults to every employee", () => {
    const type = getPolicyType("optional_holiday_eligibility");
    expect(type?.scopes).toEqual(["none", "entity", "branch"]);
    expect(type?.defaults).toEqual(OPTIONAL_HOLIDAY_ELIGIBILITY_DEFAULTS);
    expect(OPTIONAL_HOLIDAY_ELIGIBILITY_DEFAULTS.eligible).toBe("all");
    expect(typeof type?.checkReferences).toBe("function");
  });

  it("matches the employee's department OR designation on the date when restricted", () => {
    const config = { schemaVersion: 1 as const, eligible: "selected" as const, departmentIds: ["d-prod"], designationIds: ["g-sup"] };
    expect(isEligibleForOptionalHolidays(config, { departmentId: "d-prod", designationId: null })).toBe(true);
    expect(isEligibleForOptionalHolidays(config, { departmentId: "d-ops", designationId: "g-sup" })).toBe(true);
    expect(isEligibleForOptionalHolidays(config, { departmentId: "d-ops", designationId: "g-eng" })).toBe(false);
    expect(isEligibleForOptionalHolidays(config, { departmentId: null, designationId: null })).toBe(false);
    expect(isEligibleForOptionalHolidays(OPTIONAL_HOLIDAY_ELIGIBILITY_DEFAULTS, { departmentId: null, designationId: null })).toBe(true);
  });

  it("refuses ambiguous configurations", () => {
    const parse = (config: unknown) => optionalHolidayEligibilitySchema.safeParse(config).success;
    expect(parse({ schemaVersion: 1, eligible: "selected", departmentIds: [], designationIds: [] })).toBe(false);
    expect(parse({ schemaVersion: 1, eligible: "all", departmentIds: ["d"], designationIds: [] })).toBe(false);
    expect(parse({ schemaVersion: 1, eligible: "selected", departmentIds: ["d", "d"], designationIds: [] })).toBe(false);
    expect(parse({ schemaVersion: 1, eligible: "selected", departmentIds: ["d"], designationIds: [], grades: [] })).toBe(false);
    expect(parse({ schemaVersion: 1, eligible: "selected", departmentIds: ["d"], designationIds: [] })).toBe(true);
  });
});

describe("input schemas", () => {
  it("allows a zero allowance and refuses a negative or fractional one", () => {
    expect(holidayCalendarCreateSchema.safeParse({ name: "Head office", year: 2027, optionalAllowance: 0 }).success).toBe(true);
    expect(holidayCalendarCreateSchema.safeParse({ name: "Head office", year: 2027, optionalAllowance: -1 }).success).toBe(false);
    expect(holidayCalendarCreateSchema.safeParse({ name: "Head office", year: 2027, optionalAllowance: 1.5 }).success).toBe(false);
    expect(holidayCalendarCreateSchema.parse({ name: " Head office ", year: 2027 })).toEqual({ name: "Head office", year: 2027, optionalAllowance: 0 });
  });

  it("refuses an impossible date, a blank name and an unknown kind", () => {
    expect(holidayCreateSchema.safeParse({ date: "2027-02-29", name: "X", kind: "mandatory" }).success).toBe(false);
    expect(holidayCreateSchema.safeParse({ date: "2027-01-26", name: "  ", kind: "mandatory" }).success).toBe(false);
    expect(holidayCreateSchema.safeParse({ date: "2027-01-26", name: "X", kind: "floating" }).success).toBe(false);
    expect(holidayAssignmentSchema.safeParse({ branchId: null }).success).toBe(true);
  });
});

describe("holiday.changed payload", () => {
  it("carries ids and dates only, and no tenant (the job's tenant is authoritative)", () => {
    const payload = {
      calendarId: "c1", changeType: "holiday_added", dates: ["2027-01-26"], from: "2027-01-26", to: "2027-01-26",
      branchIds: ["b1"], employeeIds: [], truncated: false, occurredAt: new Date().toISOString(),
    };
    expect(holidayChangedPayloadSchema.safeParse(payload).success).toBe(true);
    expect(holidayChangedPayloadSchema.safeParse({ ...payload, tenantId: "t" }).success).toBe(false);
    expect(holidayChangedPayloadSchema.safeParse({ ...payload, employeeName: "x" }).success).toBe(false);
  });
});
