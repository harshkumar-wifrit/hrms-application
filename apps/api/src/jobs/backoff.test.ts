import { describe, expect, it } from "vitest";
import { retryDelayMs } from "./backoff.js";

const MINUTE = 60_000;

describe("AU-14 retryDelayMs", () => {
  it("is 1, 5, 25 then 125 minutes at the middle of the jitter range", () => {
    expect([1, 2, 3, 4].map((attempt) => retryDelayMs(attempt, () => 0.5))).toEqual([1 * MINUTE, 5 * MINUTE, 25 * MINUTE, 125 * MINUTE]);
  });

  it("stays at 125 minutes for every later attempt", () => {
    expect(retryDelayMs(5, () => 0.5)).toBe(125 * MINUTE);
    expect(retryDelayMs(40, () => 0.5)).toBe(125 * MINUTE);
  });

  it("jitters by at most 20% either way", () => {
    expect(retryDelayMs(3, () => 0)).toBe(0.8 * 25 * MINUTE);
    expect(retryDelayMs(3, () => 1)).toBe(1.2 * 25 * MINUTE);
  });

  it("grows with every attempt even at the worst jitter", () => {
    // The slowest retry n and the fastest retry n+1 still do not overlap, so "growing delay" is not just on average.
    for (const attempt of [1, 2, 3]) {
      expect(retryDelayMs(attempt, () => 1)).toBeLessThan(retryDelayMs(attempt + 1, () => 0));
    }
  });

  it("treats a nonsensical attempt count as the first", () => {
    expect(retryDelayMs(0, () => 0.5)).toBe(1 * MINUTE);
    expect(retryDelayMs(-3, () => 0.5)).toBe(1 * MINUTE);
  });
});
