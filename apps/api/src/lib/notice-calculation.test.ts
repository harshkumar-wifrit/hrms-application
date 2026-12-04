import { describe, expect, it } from "vitest";
import { calculateNotice, noticeLastWorkingDay, submissionDayInTenant } from "./notice-calculation.js";
import type { ResolvedPolicy } from "./policy/resolve.js";
import type { NoticePeriod } from "./policy/types/notice-period.js";

const policy: ResolvedPolicy<NoticePeriod> = {
  type: "notice_period", source: "version", versionId: "policy-v2", version: 2,
  scopeType: "branch", scopeId: "branch-1", effectiveFrom: "2026-01-01", effectiveTo: null,
  config: { schemaVersion: 1, probation: { length: 15, unit: "days" }, confirmed: { length: 2, unit: "months" } },
};

describe("notice calculation", () => {
  it("counts calendar days after submission", () => {
    expect(noticeLastWorkingDay("2026-03-01", { length: 60, unit: "days" })).toBe("2026-04-30");
    expect(noticeLastWorkingDay("2024-02-28", { length: 1, unit: "days" })).toBe("2024-02-29");
  });

  it("uses calendar months and clamps month ends", () => {
    expect(noticeLastWorkingDay("2026-03-01", { length: 2, unit: "months" })).toBe("2026-04-30");
    expect(noticeLastWorkingDay("2024-01-31", { length: 1, unit: "months" })).toBe("2024-02-28");
    expect(noticeLastWorkingDay("2023-01-31", { length: 1, unit: "months" })).toBe("2023-02-27");
  });

  it("uses the probation rule and records the published version", () => {
    expect(calculateNotice({ submittedOn: "2026-03-01", policy, probation: true })?.proposedLastWorkingDay).toBe("2026-03-16");
    expect(calculateNotice({ submittedOn: "2026-03-01", policy, probation: false })?.source).toEqual({ kind: "policy", policyVersionId: "policy-v2", policyVersion: 2 });
  });

  it("gives an employee override precedence and measures shortfall", () => {
    expect(calculateNotice({ submittedOn: "2026-03-01", policy, probation: false,
      contractOverride: { length: 90, unit: "days" }, preferredLastWorkingDay: "2026-04-30" })).toMatchObject({
      proposedLastWorkingDay: "2026-05-30", shortfallDays: 30,
      source: { kind: "contract", policyVersionId: null },
    });
  });

  it("returns missing configuration explicitly", () => {
    expect(calculateNotice({ submittedOn: "2026-03-01", policy: { ...policy, source: "defaults", versionId: null, version: null,
      config: { schemaVersion: 1, probation: null, confirmed: null } }, probation: false })).toBeNull();
  });

  it("uses the tenant calendar day at time-zone boundaries", () => {
    const instant = new Date("2026-03-01T20:00:00.000Z");
    expect(submissionDayInTenant("Asia/Kolkata", instant)).toBe("2026-03-02");
    expect(submissionDayInTenant("America/Los_Angeles", instant)).toBe("2026-03-01");
  });
});
