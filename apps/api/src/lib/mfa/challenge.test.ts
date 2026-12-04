// The mfa_challenge cookie (spec 32): signed with its own secret, five minutes, and nothing but a challenge is accepted.
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
  delete process.env.MFA_CHALLENGE_SECRET;
});

import { signAccessToken } from "../tokens.js";
import { MFA_CHALLENGE_TTL_SECONDS, signMfaChallenge, verifyMfaChallenge } from "./challenge.js";

describe("the MFA challenge token", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-10-26T12:00:00Z") }));
  afterEach(() => vi.useRealTimers());

  it("round-trips the challenge and the user it names", () => {
    const token = signMfaChallenge({ cid: "c1", userId: "u1" });
    expect(verifyMfaChallenge(token)).toEqual({ cid: "c1", userId: "u1", purpose: "mfa" });
  });

  it("lasts five minutes", () => {
    expect(MFA_CHALLENGE_TTL_SECONDS).toBe(300);
    const token = signMfaChallenge({ cid: "c1", userId: "u1" });
    vi.advanceTimersByTime(299_000);
    expect(verifyMfaChallenge(token)).not.toBeNull();
    vi.advanceTimersByTime(2_000);
    expect(verifyMfaChallenge(token)).toBeNull();
  });

  it("refuses an access token, which is signed with another secret and has no purpose", () => {
    expect(verifyMfaChallenge(signAccessToken({ userId: "u1", tenantId: "t1", role: "employee" }))).toBeNull();
  });

  it("refuses a token signed with the right shape but a different secret", () => {
    const forged = jwt.sign({ cid: "c1", userId: "u1", purpose: "mfa" }, "some-other-secret", { expiresIn: 300 });
    expect(verifyMfaChallenge(forged)).toBeNull();
  });

  it("refuses garbage and an empty value", () => {
    expect(verifyMfaChallenge("not-a-token")).toBeNull();
    expect(verifyMfaChallenge("")).toBeNull();
  });
});
