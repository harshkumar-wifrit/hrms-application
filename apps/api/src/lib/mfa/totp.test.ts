// The time-step rules of the second factor (spec 32): ±1 step of drift is accepted, ±2 is not, and the matched step is
// returned so the caller can refuse a step that was already used.
import { describe, expect, it } from "vitest";
import { MFA_STEP_SECONDS } from "@hrms/shared";
import { codeForStep, matchTotpStep, newTotpSecret, stepAt, totpUri } from "./totp.js";

// RFC 6238's test secret, "12345678901234567890" in base32.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const NOW = Date.UTC(2026, 9, 26, 12, 0, 10); // 10 seconds into a step
const here = stepAt(NOW);
const at = (step: number): number => step * MFA_STEP_SECONDS * 1000;

describe("TOTP", () => {
  it("produces the RFC 6238 code for time 59 (SHA-1, 6 digits)", () => {
    expect(codeForStep(RFC_SECRET, stepAt(59_000))).toBe("287082");
  });

  it("makes a base32 secret of 160 bits, different each time", () => {
    const first = newTotpSecret();
    expect(first).toMatch(/^[A-Z2-7]{32}$/);
    expect(newTotpSecret()).not.toBe(first);
  });

  it("builds the otpauth URI an authenticator app reads", () => {
    const uri = totpUri({ issuer: "HRMS", label: "asha@example.com", secret: RFC_SECRET });
    expect(uri.startsWith("otpauth://totp/")).toBe(true);
    expect(uri).toContain(`secret=${RFC_SECRET}`);
    expect(uri).toContain("issuer=HRMS");
  });

  it("accepts the current step and returns it", () => {
    expect(matchTotpStep(RFC_SECRET, codeForStep(RFC_SECRET, here), NOW)).toBe(here);
  });

  it.each([-1, 1])("accepts a code %i step from now (clock drift)", (delta) => {
    expect(matchTotpStep(RFC_SECRET, codeForStep(RFC_SECRET, here + delta), NOW)).toBe(here + delta);
  });

  it.each([-2, 2])("refuses a code %i steps from now", (delta) => {
    expect(matchTotpStep(RFC_SECRET, codeForStep(RFC_SECRET, here + delta), NOW)).toBeNull();
  });

  it("refuses a code for another secret and one that is not numeric", () => {
    expect(matchTotpStep(RFC_SECRET, codeForStep(newTotpSecret(), here), NOW)).toBeNull();
    expect(matchTotpStep(RFC_SECRET, "abcdef", NOW)).toBeNull();
    expect(matchTotpStep(RFC_SECRET, "", NOW)).toBeNull();
  });

  it("reads a code typed with a space or a dash, as authenticator apps display it", () => {
    const code = codeForStep(RFC_SECRET, here);
    expect(matchTotpStep(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, NOW)).toBe(here);
    expect(matchTotpStep(RFC_SECRET, `${code.slice(0, 3)}-${code.slice(3)}`, NOW)).toBe(here);
  });

  it("moves with the clock: the same code is outside the window a minute later", () => {
    const code = codeForStep(RFC_SECRET, here);
    expect(matchTotpStep(RFC_SECRET, code, NOW + 60_000)).toBeNull();
    expect(matchTotpStep(RFC_SECRET, code, at(here + 1))).toBe(here);
  });
});
