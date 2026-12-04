// Spec 42 (Phase 1 retention): the windows and the due rule for encrypted import staging. The database behaviour (tenant
// isolation, idempotency, the audit row, committed employees untouched) is in integration/import-retention.int.test.ts.
import { describe, expect, it } from "vitest";
import { COMMITTED_SKIPPED_RETENTION_DAYS, OPEN_BATCH_RETENTION_DAYS, isStagingPurgeDue, stagingPurgeCutoffs } from "./import-retention.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-01T00:20:00.000Z");
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY);

describe("import staging retention windows", () => {
  it("keeps the owner's windows: 30 days for open and failed batches, 7 days for committed skipped rows", () => {
    expect(OPEN_BATCH_RETENTION_DAYS).toBe(30);
    expect(COMMITTED_SKIPPED_RETENTION_DAYS).toBe(7);
    const cutoffs = stagingPurgeCutoffs(NOW);
    expect(cutoffs.openBefore.getTime()).toBe(NOW.getTime() - 30 * DAY);
    expect(cutoffs.committedBefore.getTime()).toBe(NOW.getTime() - 7 * DAY);
  });

  it.each(["uploaded", "validated", "failed"] as const)("purges a %s batch once its last change is 30 days old", (status) => {
    const base = { status, committedAt: null };
    expect(isStagingPurgeDue({ ...base, stateChangedAt: daysAgo(31) }, NOW)).toBe(true);
    // The boundary is inclusive: exactly 30 days is due.
    expect(isStagingPurgeDue({ ...base, stateChangedAt: daysAgo(30) }, NOW)).toBe(true);
    expect(isStagingPurgeDue({ ...base, stateChangedAt: daysAgo(29) }, NOW)).toBe(false);
  });

  it("uses the state-change clock, not the creation date, for an abandoned batch", () => {
    // Uploaded 90 days ago but validated yesterday: the last relevant transition is recent, so it is kept.
    expect(isStagingPurgeDue({ status: "validated", stateChangedAt: daysAgo(1), committedAt: null }, NOW)).toBe(false);
  });

  it("purges a committed batch's skipped rows 7 days after commit, on committedAt", () => {
    expect(isStagingPurgeDue({ status: "committed", stateChangedAt: daysAgo(40), committedAt: daysAgo(7) }, NOW)).toBe(true);
    expect(isStagingPurgeDue({ status: "committed", stateChangedAt: daysAgo(40), committedAt: daysAgo(6) }, NOW)).toBe(false);
  });

  it("never treats a committed batch without a commit time as due", () => {
    expect(isStagingPurgeDue({ status: "committed", stateChangedAt: daysAgo(400), committedAt: null }, NOW)).toBe(false);
  });

  it.each(["validating", "committing", "cancelled"])("never purges a %s batch by the clock", (status) => {
    expect(isStagingPurgeDue({ status, stateChangedAt: daysAgo(400), committedAt: daysAgo(400) }, NOW)).toBe(false);
  });
});
