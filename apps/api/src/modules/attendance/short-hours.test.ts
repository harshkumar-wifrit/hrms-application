// Short hours (ATT-007, Spec 53 NT-07, Spec 55 exceptions) is `half_day` without leave, minus the half days the policy
// assigns for another reason (late-arrival cutoff, incomplete compensation). The predicate and its database filter must agree.
import { describe, expect, it } from "vitest";
import { isShortHoursDay, shortHoursWhere } from "./short-hours.js";

const day = (overrides: Partial<{ status: string; leaveFraction: number; flags: string[] }>) =>
  ({ status: "half_day", leaveFraction: 0, flags: [], ...overrides });

describe("short hours", () => {
  it("a half day worked short of the full-day minimum is short hours, also when it is also an early exit", () => {
    expect(isShortHoursDay(day({ flags: ["early_exit"] }))).toBe(true);
    expect(isShortHoursDay(day({ flags: ["late"] }))).toBe(true);
  });

  it("a half day with approved half-day leave is not short hours (the other half is leave)", () => {
    expect(isShortHoursDay(day({ leaveFraction: 0.5, flags: ["partial_leave"] }))).toBe(false);
  });

  it("a half day from a late arrival past the cutoff is a late arrival, not short hours", () => {
    expect(isShortHoursDay(day({ flags: ["late", "late_cutoff"] }))).toBe(false);
  });

  it("a half day from incomplete flexible-arrival compensation is not short hours", () => {
    expect(isShortHoursDay(day({ flags: ["flex_compensation_incomplete", "incomplete_compensation_action"] }))).toBe(false);
  });

  it("only half_day can be short hours", () => {
    expect(isShortHoursDay(day({ status: "absent" }))).toBe(false);
    expect(isShortHoursDay(day({ status: "missing_punch", leaveFraction: 0.5 }))).toBe(false);
  });

  it("the database filter names the same days as the predicate", () => {
    expect(shortHoursWhere).toEqual({
      status: "half_day",
      leaveFraction: 0,
      NOT: { flags: { hasSome: ["late_cutoff", "incomplete_compensation_action"] } },
    });
  });
});
