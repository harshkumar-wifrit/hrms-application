import { describe, expect, it } from "vitest";
import { mfaChallengeBypassed } from "./policy.js";

describe("mfaChallengeBypassed (local development only)", () => {
  it("skips the second step only when NODE_ENV=development and MFA_ENFORCEMENT=off", () => {
    expect(mfaChallengeBypassed({ NODE_ENV: "development", MFA_ENFORCEMENT: "off" })).toBe(true);
  });

  it("keeps the second step when MFA is enforced in development", () => {
    expect(mfaChallengeBypassed({ NODE_ENV: "development", MFA_ENFORCEMENT: "on" })).toBe(false);
  });

  it("never bypasses in production, with or without the flag", () => {
    expect(mfaChallengeBypassed({ NODE_ENV: "production", MFA_ENFORCEMENT: "off" })).toBe(false);
    expect(mfaChallengeBypassed({ NODE_ENV: "production", MFA_ENFORCEMENT: "on" })).toBe(false);
  });

  it("never bypasses in staging-like or test environments", () => {
    expect(mfaChallengeBypassed({ NODE_ENV: "test", MFA_ENFORCEMENT: "off" })).toBe(false);
    expect(mfaChallengeBypassed({ NODE_ENV: "staging", MFA_ENFORCEMENT: "off" })).toBe(false);
  });
});
