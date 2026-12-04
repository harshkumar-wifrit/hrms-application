// TOTP (RFC 6238) for the second factor (spec 32). The HMAC and base32 work is `otplib`'s; this file only decides which
// time steps a code may come from and which step it matched, so "a step is usable once" can be enforced by the caller.
import { timingSafeEqual } from "node:crypto";
import { generateSecret, generateSync, generateURI } from "otplib";
import { MFA_DRIFT_STEPS, MFA_STEP_SECONDS, normalizeTotpCode } from "@hrms/shared";

export const stepAt = (nowMs: number): number => Math.floor(nowMs / 1000 / MFA_STEP_SECONDS);

/** A new base32 secret (160 bits — what authenticator apps expect). */
export const newTotpSecret = (): string => generateSecret();

export const totpUri = (params: { issuer: string; label: string; secret: string }): string => generateURI(params);

/** The code an authenticator shows for `step`. Exported for tests; the server never needs to produce one. */
export const codeForStep = (secret: string, step: number): string => generateSync({ secret, epoch: step * MFA_STEP_SECONDS });

const sameCode = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The time step `code` belongs to, or null if it matches none within `MFA_DRIFT_STEPS` of now (±1 step: a clock a
 * little fast or slow is fine, ±2 is not). Every candidate is compared, so how long this takes does not say how close
 * the guess was.
 */
export const matchTotpStep = (secret: string, code: string, nowMs: number): number | null => {
  const given = normalizeTotpCode(code);
  const now = stepAt(nowMs);
  let matched: number | null = null;
  for (let delta = -MFA_DRIFT_STEPS; delta <= MFA_DRIFT_STEPS; delta += 1) {
    const step = now + delta;
    if (sameCode(given, codeForStep(secret, step)) && matched === null) matched = step;
  }
  return matched;
};
