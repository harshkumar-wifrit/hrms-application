// Recovery codes (spec 32): ten single-use codes that stand in for the authenticator when the phone is lost. Shown once,
// stored only as a keyed hash — 50 bits of entropy is plenty against guessing but not against someone holding a copy of
// the table, so the hash is keyed with a server secret rather than a bare digest.
import { randomInt } from "node:crypto";
import { MFA_RECOVERY_CODE_COUNT, normalizeRecoveryCode } from "@hrms/shared";

// No 0/o, 1/l/i: a code read off a printout must not be ambiguous.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const HALF = 5;

const randomHalf = (): string => Array.from({ length: HALF }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** `abcde-fghij`. */
export const newRecoveryCode = (): string => `${randomHalf()}-${randomHalf()}`;

export const newRecoveryCodes = (count = MFA_RECOVERY_CODE_COUNT): string[] => {
  const codes = new Set<string>();
  while (codes.size < count) codes.add(newRecoveryCode());
  return [...codes];
};

/** The text that is hashed for a typed code — case, spaces and the dash do not matter. Prefixed so it can never collide with another keyed hash. */
export const recoveryCodeHashInput = (code: string): string => `mfa-recovery:${normalizeRecoveryCode(code)}`;
