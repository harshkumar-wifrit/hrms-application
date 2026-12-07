import { describe, expect, it } from "vitest";
import { planAssignment, type ExistingAssignment } from "./assignment-plan.js";

const row = (overrides: Partial<ExistingAssignment> & Pick<ExistingAssignment, "id">): ExistingAssignment => ({
  shiftId: "sh-a",
  rotationPatternId: null,
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  ...overrides,
});

describe("planAssignment (spec 49 §9): an open assignment is closed the day before, nothing is overwritten", () => {
  it("no existing assignment: nothing to close, nothing in the way", () => {
    expect(planAssignment([], "2026-12-01", null)).toEqual({ ok: true, closes: [], conflicts: [], current: null });
  });

  it("an open assignment that began earlier is closed the day before the new start, and is the current one", () => {
    const plan = planAssignment([row({ id: "a-old" })], "2026-12-01", null);
    expect(plan.ok).toBe(true);
    expect(plan.closes).toEqual([{ id: "a-old", effectiveTo: "2026-11-30" }]);
    expect(plan.current?.id).toBe("a-old");
  });

  it("an assignment that starts on or after the new start date is a conflict, not an overwrite", () => {
    const plan = planAssignment([row({ id: "a-future", effectiveFrom: "2026-12-15" })], "2026-12-01", null);
    expect(plan.ok).toBe(false);
    expect(plan.closes).toEqual([]);
    expect(plan.conflicts.map((conflict) => conflict.id)).toEqual(["a-future"]);
  });

  it("an ended assignment that runs past the new start date is a conflict", () => {
    const plan = planAssignment([row({ id: "a-bounded", effectiveFrom: "2026-06-01", effectiveTo: "2026-12-31" })], "2026-12-01", null);
    expect(plan.ok).toBe(false);
    expect(plan.conflicts[0]?.reason).toMatch(/until 2026-12-31/);
  });

  it("an ended assignment that finished before the new start date is left alone", () => {
    const plan = planAssignment([row({ id: "a-done", effectiveFrom: "2026-01-01", effectiveTo: "2026-11-30" })], "2026-12-01", null);
    expect(plan).toEqual({ ok: true, closes: [], conflicts: [], current: null });
  });

  it("a bounded new period does not touch an assignment that starts after it ends", () => {
    const plan = planAssignment([row({ id: "a-later", effectiveFrom: "2027-03-01" })], "2026-12-01", "2026-12-31");
    expect(plan.ok).toBe(true);
  });
});
