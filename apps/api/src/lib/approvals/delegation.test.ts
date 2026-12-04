import { describe, expect, it } from "vitest";
import { displayDay, findDelegationLoop, type DelegationEdge } from "./delegation.js";

const edge = (delegatorUserId: string, delegateUserId: string, fromDate: string, toDate: string): DelegationEdge => ({
  delegatorUserId,
  delegateUserId,
  fromDate,
  toDate,
});

describe("PRD §6.2 — circular delegation is rejected when it is made", () => {
  it("rejects A→B when B→A is in force on an overlapping day, naming the loop", () => {
    const existing = [edge("B", "A", "2026-11-02", "2026-11-06")];
    expect(findDelegationLoop(existing, edge("A", "B", "2026-11-04", "2026-11-10"))).toEqual(["A", "B", "A"]);
  });

  it("finds a longer cycle: A→B, B→C exist, C→A would close it", () => {
    const existing = [edge("A", "B", "2026-11-02", "2026-11-06"), edge("B", "C", "2026-11-02", "2026-11-06")];
    expect(findDelegationLoop(existing, edge("C", "A", "2026-11-03", "2026-11-05"))).toEqual(["C", "A", "B", "C"]);
  });

  it("allows the reverse delegation when the dates never overlap", () => {
    const existing = [edge("B", "A", "2026-11-02", "2026-11-06")];
    expect(findDelegationLoop(existing, edge("A", "B", "2026-11-07", "2026-11-10"))).toBeNull();
  });

  it("allows a chain that is not a loop", () => {
    const existing = [edge("B", "C", "2026-11-02", "2026-11-06")];
    expect(findDelegationLoop(existing, edge("A", "B", "2026-11-02", "2026-11-06"))).toBeNull();
  });

  it("needs a day common to EVERY delegation in the loop, not just pairwise overlap", () => {
    // A→B Nov 2–4, B→C Nov 4–6, and C→A Nov 6–8: neighbours touch, but no single day has all three in force.
    const existing = [edge("A", "B", "2026-11-02", "2026-11-04"), edge("B", "C", "2026-11-04", "2026-11-06")];
    expect(findDelegationLoop(existing, edge("C", "A", "2026-11-06", "2026-11-08"))).toBeNull();
    // Move the last one back one day and all three are in force on Nov 4.
    expect(findDelegationLoop(existing, edge("C", "A", "2026-11-04", "2026-11-08"))).toEqual(["C", "A", "B", "C"]);
  });

  it("does not loop forever on delegations that already form a cycle elsewhere", () => {
    const existing = [edge("X", "Y", "2026-11-02", "2026-11-06"), edge("Y", "X", "2026-11-02", "2026-11-06")];
    expect(findDelegationLoop(existing, edge("A", "B", "2026-11-02", "2026-11-06"))).toBeNull();
  });
});

describe("displayDay", () => {
  it("formats a calendar date without shifting it by the server's zone", () => {
    expect(displayDay("2026-11-03")).toBe("3 Nov 2026");
    expect(displayDay("2026-01-01")).toBe("1 Jan 2026");
  });
});
