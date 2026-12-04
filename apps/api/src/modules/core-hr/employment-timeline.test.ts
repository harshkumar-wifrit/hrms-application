import { describe, expect, it } from "vitest";
import { EmployeeStatus } from "@hrms/shared";
import { parseChanges, primaryLineSegments, projectionAsOf, type Projection, type TimelineEvent } from "./employment-timeline.js";

const record: Projection = {
  legalEntityId: "le-1",
  branchId: "br-1",
  departmentId: "dep-1",
  designationId: "des-new",
  managerId: "mgr-2",
  status: EmployeeStatus.Active,
};

let sequence = 0;
const event = (type: TimelineEvent["type"], effectiveDate: string, changes: TimelineEvent["changes"]): TimelineEvent => {
  sequence += 1;
  return { id: `ev-${sequence}`, type, effectiveDate, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)), changes };
};

const join = event("join", "2025-06-01", {
  legalEntityId: { from: null, to: "le-1" },
  branchId: { from: null, to: "br-1" },
  departmentId: { from: null, to: "dep-1" },
  designationId: { from: null, to: "des-old" },
  managerId: { from: null, to: "mgr-1" },
  status: { from: null, to: "active" },
});

describe("projectionAsOf", () => {
  it("EMP-002 / §6.5 — a promotion effective 1 April: 31 March shows the old designation, 1 April the new", () => {
    const promotion = event("promotion", "2026-04-01", { designationId: { from: "des-old", to: "des-new" } });
    expect(projectionAsOf([join, promotion], "2026-03-31", record).designationId).toBe("des-old");
    expect(projectionAsOf([join, promotion], "2026-04-01", record).designationId).toBe("des-new");
  });

  it("a back-dated change recorded after a later one does not override it after its own date", () => {
    const later = event("manager_change", "2026-05-01", { managerId: { from: "mgr-1", to: "mgr-3" } });
    const backDated = event("manager_change", "2026-03-01", { managerId: { from: "mgr-1", to: "mgr-2" } });
    const events = [join, later, backDated];
    expect(projectionAsOf(events, "2026-02-28", record).managerId).toBe("mgr-1");
    expect(projectionAsOf(events, "2026-04-15", record).managerId).toBe("mgr-2");
    expect(projectionAsOf(events, "2026-06-01", record).managerId).toBe("mgr-3");
  });

  it("two events on one day: the one recorded last wins", () => {
    const first = event("manager_change", "2026-03-01", { managerId: { from: "mgr-1", to: "mgr-2" } });
    const correction = event("manager_change", "2026-03-01", { managerId: { from: "mgr-2", to: "mgr-4" } });
    expect(projectionAsOf([correction, first, join], "2026-03-01", record).managerId).toBe("mgr-4");
  });

  it("before the first change of a field, it reads the value that change replaced", () => {
    // No join event (history began later): the first change's `from` is what was there before it.
    const transfer = event("transfer", "2026-02-01", { departmentId: { from: "dep-0", to: "dep-1" } });
    expect(projectionAsOf([transfer], "2026-01-15", record).departmentId).toBe("dep-0");
    // Fields no event touches keep the record's value.
    expect(projectionAsOf([transfer], "2026-01-15", record).branchId).toBe("br-1");
  });

  it("exit and rejoin move the status", () => {
    const exit = event("exit", "2026-03-31", { status: { from: "active", to: "exited" } });
    const rejoin = event("rejoin", "2026-09-01", { status: { from: "exited", to: "active" } });
    const events = [join, exit, rejoin];
    expect(projectionAsOf(events, "2026-03-30", record).status).toBe("active");
    expect(projectionAsOf(events, "2026-04-01", { ...record, status: EmployeeStatus.Active }).status).toBe("exited");
    expect(projectionAsOf(events, "2026-09-01", record).status).toBe("active");
  });

  it("an exit from before history began (no exit event) stays exited on every date — no date is invented", () => {
    expect(projectionAsOf([join], "2025-07-01", { ...record, status: EmployeeStatus.Exited }).status).toBe("exited");
  });
});

describe("primaryLineSegments", () => {
  it("one open line from the join", () => {
    expect(primaryLineSegments([join])).toEqual([{ managerId: "mgr-1", effectiveFrom: "2025-06-01", effectiveTo: null }]);
  });

  it("each manager runs to the day before the next change; the last is open", () => {
    const change = event("manager_change", "2026-03-01", { managerId: { from: "mgr-1", to: "mgr-2" } });
    expect(primaryLineSegments([join, change])).toEqual([
      { managerId: "mgr-1", effectiveFrom: "2025-06-01", effectiveTo: "2026-02-28" },
      { managerId: "mgr-2", effectiveFrom: "2026-03-01", effectiveTo: null },
    ]);
  });

  it("a change to no manager leaves a gap; the same manager again is a new line", () => {
    const none = event("manager_change", "2026-01-01", { managerId: { from: "mgr-1", to: null } });
    const back = event("manager_change", "2026-02-01", { managerId: { from: null, to: "mgr-1" } });
    expect(primaryLineSegments([join, none, back])).toEqual([
      { managerId: "mgr-1", effectiveFrom: "2025-06-01", effectiveTo: "2025-12-31" },
      { managerId: "mgr-1", effectiveFrom: "2026-02-01", effectiveTo: null },
    ]);
  });

  it("a change to the manager already in force merges into one line", () => {
    const same = event("manager_change", "2026-01-01", { managerId: { from: "mgr-1", to: "mgr-1" } });
    expect(primaryLineSegments([join, same])).toEqual([{ managerId: "mgr-1", effectiveFrom: "2025-06-01", effectiveTo: null }]);
  });
});

describe("parseChanges", () => {
  it("keeps only the projected fields, with string or null sides", () => {
    expect(
      parseChanges({ managerId: { from: null, to: "m" }, salary: { from: 1, to: 2 }, departmentId: { from: 3, to: "d" } }),
    ).toEqual({ managerId: { from: null, to: "m" } });
    expect(parseChanges(null)).toEqual({});
    expect(parseChanges([1])).toEqual({});
  });
});
