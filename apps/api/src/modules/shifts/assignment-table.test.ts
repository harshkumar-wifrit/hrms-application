import { describe, expect, it } from "vitest";
import { assignmentStatus, pickAssignment, shownShift, timingOn, type VersionWindow } from "./assignment-table.js";

const TODAY = "2027-03-10";
const shift = { id: "s-general", code: "GENERAL", name: "General Shift" };
const night = { id: "s-night", code: "NIGHT", name: "Night Shift" };

const row = (effectiveFrom: string, effectiveTo: string | null, extra: Partial<{ shift: typeof shift | null; rotation: { id: string; name: string } | null; shiftId: string | null; rotationPatternId: string | null; id: string }> = {}) => ({
  id: extra.id ?? `a-${effectiveFrom}`,
  effectiveFrom,
  effectiveTo,
  shift: extra.shift === undefined ? shift : extra.shift,
  rotation: extra.rotation ?? null,
  shiftId: extra.shiftId === undefined ? shift.id : extra.shiftId,
  rotationPatternId: extra.rotationPatternId ?? null,
});

const versions: VersionWindow[] = [
  { shiftId: shift.id, effectiveFrom: "2026-01-01", effectiveTo: "2027-03-09", startTime: "09:00", endTime: "18:00", crossesMidnight: false },
  { shiftId: shift.id, effectiveFrom: "2027-03-10", effectiveTo: null, startTime: "09:30", endTime: "18:30", crossesMidnight: false },
  { shiftId: night.id, effectiveFrom: "2026-01-01", effectiveTo: null, startTime: "22:00", endTime: "06:00", crossesMidnight: true },
];

describe("assignmentStatus", () => {
  it("is upcoming when it starts after today, active when it covers today (open or later end), ended when it finished before today", () => {
    expect(assignmentStatus({ effectiveFrom: "2027-03-11", effectiveTo: null }, TODAY)).toBe("upcoming");
    expect(assignmentStatus({ effectiveFrom: "2027-03-10", effectiveTo: "2027-03-10" }, TODAY)).toBe("active");
    expect(assignmentStatus({ effectiveFrom: "2026-01-01", effectiveTo: null }, TODAY)).toBe("active");
    expect(assignmentStatus({ effectiveFrom: "2026-01-01", effectiveTo: "2027-03-09" }, TODAY)).toBe("ended");
  });
});

describe("pickAssignment", () => {
  it("prefers the active one, then the soonest upcoming, then the latest ended", () => {
    const ended = row("2025-01-01", "2025-06-30");
    const later = row("2025-07-01", "2026-12-31");
    const active = row("2027-01-01", null);
    const upcoming = row("2027-04-01", null);
    expect(pickAssignment([ended, later, active, upcoming], TODAY)?.row.id).toBe(active.id);
    expect(pickAssignment([ended, later, upcoming], TODAY)).toMatchObject({ status: "upcoming" });
    expect(pickAssignment([ended, later], TODAY)).toMatchObject({ status: "ended", row: { id: later.id } });
  });

  it("returns nothing when there is no assignment", () => {
    expect(pickAssignment([], TODAY)).toBeNull();
  });
});

describe("timingOn", () => {
  it("reads the version in force on the date, so a later change never rewrites an earlier date", () => {
    expect(timingOn(versions, shift.id, "2027-03-09")).toEqual({ startTime: "09:00", endTime: "18:00", crossesMidnight: false });
    expect(timingOn(versions, shift.id, "2027-03-10")).toEqual({ startTime: "09:30", endTime: "18:30", crossesMidnight: false });
    expect(timingOn(versions, "unknown", "2027-03-10")).toBeNull();
  });
});

describe("shownShift", () => {
  it("shows the assignment's shift while it is active or upcoming, even when a default applies", () => {
    const picked = pickAssignment([row("2027-01-01", null)], TODAY);
    expect(shownShift(picked, night, versions, TODAY)).toEqual({ kind: "shift", id: shift.id, code: "GENERAL", name: "General Shift", timing: { startTime: "09:30", endTime: "18:30", crossesMidnight: false } });
  });

  it("shows the default, identified as a default, when nothing is assigned", () => {
    expect(shownShift(null, night, versions, TODAY)).toEqual({ kind: "default", id: night.id, code: "NIGHT", name: "Night Shift", timing: { startTime: "22:00", endTime: "06:00", crossesMidnight: true } });
  });

  it("shows nothing when there is neither an assignment nor a default", () => {
    expect(shownShift(null, null, versions, TODAY)).toBeNull();
  });

  it("shows an ended assignment's shift (timing on its last day) when no default applies, and the default once one does", () => {
    const ended = pickAssignment([row("2026-01-01", "2027-03-09")], TODAY);
    expect(shownShift(ended, null, versions, TODAY)).toEqual({ kind: "shift", id: shift.id, code: "GENERAL", name: "General Shift", timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false } });
    expect(shownShift(ended, night, versions, TODAY)).toMatchObject({ kind: "default", id: night.id });
  });

  it("shows a rotation by its name, with no timing of its own", () => {
    const rotation = { id: "r1", name: "Two-week rotation" };
    const picked = pickAssignment([row("2027-01-01", null, { shift: null, shiftId: null, rotation, rotationPatternId: rotation.id })], TODAY);
    expect(shownShift(picked, night, versions, TODAY)).toEqual({ kind: "rotation", id: null, code: null, name: "Two-week rotation", timing: null });
  });
});
