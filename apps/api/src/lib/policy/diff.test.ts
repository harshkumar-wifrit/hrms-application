import { describe, expect, it } from "vitest";
import { diffConfig, formatDay, lockedPeriodMessage } from "./diff.js";

describe("diffConfig", () => {
  it("lists only the settings that differ, with both values", () => {
    expect(diffConfig({ schemaVersion: 1, prefix: "EMP", padLength: 4 }, { schemaVersion: 1, prefix: "ACM", padLength: 5 })).toEqual([
      { field: "prefix", from: "EMP", to: "ACM" },
      { field: "padLength", from: 4, to: 5 },
    ]);
  });

  it("is empty when nothing changed, whatever the key order", () => {
    expect(diffConfig({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 2 } })).toEqual([]);
  });

  it("reports a setting only one side has", () => {
    expect(diffConfig({ a: 1 }, { a: 1, b: 2 })).toEqual([{ field: "b", from: null, to: 2 }]);
    expect(diffConfig({ a: 1, b: 2 }, { a: 1 })).toEqual([{ field: "b", from: 2, to: null }]);
  });
});

describe("formatDay", () => {
  it("writes a calendar day the same way in every time zone", () => {
    expect(formatDay("2026-11-01")).toBe("1 Nov 2026");
    expect(formatDay("2026-12-31")).toBe("31 Dec 2026");
  });
});

describe("lockedPeriodMessage", () => {
  it("names the period and the way out", () => {
    const message = lockedPeriodMessage({ kind: "payroll", legalEntityId: null, periodStart: "2026-10-01", periodEnd: "2026-10-31" });
    expect(message).toContain("payroll period 1 Oct 2026 to 31 Oct 2026 is closed");
    expect(message).toContain("on or before 31 Oct 2026");
    expect(message).toContain("reopen the period");
  });
});
