import { describe, expect, it } from "vitest";
import { MFA_RECOVERY_CODE_COUNT, normalizeRecoveryCode } from "@hrms/shared";
import { newRecoveryCode, newRecoveryCodes, recoveryCodeHashInput } from "./recovery-codes.js";

describe("recovery codes", () => {
  it("looks like abcde-fghij and avoids the characters people mistake for each other", () => {
    for (let i = 0; i < 200; i += 1) expect(newRecoveryCode()).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{5}-[abcdefghjkmnpqrstuvwxyz23456789]{5}$/);
  });

  it("makes ten distinct codes", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(MFA_RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(MFA_RECOVERY_CODE_COUNT);
  });

  it("hashes the same text however the code is typed", () => {
    const code = "abcde-fghij";
    for (const typed of ["ABCDE-FGHIJ", "abcdefghij", " abcde fghij ", "AbCdE-fGhIj"]) {
      expect(recoveryCodeHashInput(typed)).toBe(recoveryCodeHashInput(code));
    }
    expect(recoveryCodeHashInput("abcde-fghik")).not.toBe(recoveryCodeHashInput(code));
  });

  it("keeps the hash input apart from any other keyed hash", () => {
    expect(recoveryCodeHashInput("abcde-fghij")).toBe("mfa-recovery:abcdefghij");
    expect(normalizeRecoveryCode("ABCDE-FGHIJ")).toBe("abcdefghij");
  });
});
