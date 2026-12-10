import { afterEach, describe, expect, it, vi } from "vitest";

// The same patterns organization-owner.int.test.ts holds every owner notice to: an account number or a PAN.
const ACCOUNT_OR_PAN = /\b\d{9,18}\b|\b[A-Z]{5}\d{4}[A-Z]\b/;

describe("fixtureId", () => {
  afterEach(() => {
    vi.doUnmock("node:crypto");
    vi.resetModules();
  });

  it("is ten lowercase hex characters with a hex letter at index 4", async () => {
    const { fixtureId } = await import("./fixture-id.js");
    for (let i = 0; i < 2_000; i += 1) expect(fixtureId()).toMatch(/^[0-9a-f]{4}[a-f][0-9a-f]{5}$/);
  });

  it("stays hex in its first eight characters, which the seed parses for account and passport numbers", async () => {
    const { fixtureId } = await import("./fixture-id.js");
    for (let i = 0; i < 500; i += 1) expect(Number.isNaN(parseInt(fixtureId().slice(0, 8), 16))).toBe(false);
  });

  it("never looks like an account number or PAN, even when every random byte is a digit pair (the old 0.9 % case)", async () => {
    // 0x26 0x50 0x29 0x46 0x39 → "2650294639", the all-digit suffix that failed CI as "Person 2650294639 …".
    vi.doMock("node:crypto", async (original) => ({
      ...(await original<typeof import("node:crypto")>()),
      randomBytes: (size: number) => Buffer.from([0x26, 0x50, 0x29, 0x46, 0x39, 0x00].slice(0, size)),
    }));
    const { fixtureId } = await import("./fixture-id.js");
    const id = fixtureId();
    expect(id).toBe("2650a94639");
    expect(`Person ${id} ${id}`).not.toMatch(ACCOUNT_OR_PAN);
    expect(id.toUpperCase()).not.toMatch(ACCOUNT_OR_PAN);
  });

  it("does not repeat across a large sample", async () => {
    const { fixtureId } = await import("./fixture-id.js");
    // ~38.6 bits of randomness: a 1,000-id sample collides about once in a million runs.
    const sample = Array.from({ length: 1_000 }, () => fixtureId());
    expect(new Set(sample).size).toBe(sample.length);
  });
});
