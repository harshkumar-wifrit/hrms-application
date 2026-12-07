// The `mfa_challenge` cookie (spec 32): proof that a correct password was entered a few minutes ago, nothing more. It is
// signed with its own secret, names a `MfaChallenge` row, and carries no tenant authority — `withTenant` never reads it,
// and it is not a session. The row holds the wrong-code count and whether the challenge is spent.
import { createHmac } from "node:crypto";
import jwt from "jsonwebtoken";
import { MFA_CHALLENGE_TTL_MINUTES } from "@hrms/shared";
import { env } from "../env.js";

export type MfaChallengePayload = { cid: string; userId: string; purpose: "mfa" };

export const MFA_CHALLENGE_TTL_SECONDS = MFA_CHALLENGE_TTL_MINUTES * 60;

const signingSecret = (): string =>
  env.MFA_CHALLENGE_SECRET ?? createHmac("sha256", env.JWT_ACCESS_SECRET).update("mfa-challenge:v1").digest("hex");

export const signMfaChallenge = (payload: Omit<MfaChallengePayload, "purpose">): string =>
  jwt.sign({ ...payload, purpose: "mfa" }, signingSecret(), { algorithm: "HS256", expiresIn: MFA_CHALLENGE_TTL_SECONDS });

/** The payload, or null for anything that is not a live challenge of ours (expired, forged, or an access token). */
export const verifyMfaChallenge = (token: string): MfaChallengePayload | null => {
  try {
    const payload = jwt.verify(token, signingSecret(), { algorithms: ["HS256"] }) as Partial<MfaChallengePayload>;
    if (payload.purpose !== "mfa" || typeof payload.cid !== "string" || typeof payload.userId !== "string") return null;
    return { cid: payload.cid, userId: payload.userId, purpose: "mfa" };
  } catch {
    return null;
  }
};

// ─── Replacing an authenticator ───────────────────────────────────────────────────────────────
//
// Replacing a confirmed factor must never pass through "no factor": the new secret waits here, sealed (spec 27 envelope
// encryption, so the token's holder cannot read it) and signed, while the old factor stays the one that counts. The
// token names the factor it replaces and that factor's `confirmedAt`; confirming swaps the secret with a conditional
// update on both, so the token is single-use and dies if the factor changed meanwhile. It is not a session and carries
// no authority: `confirm` also needs the same user's live session.

export const MFA_REPLACEMENT_TTL_SECONDS = 10 * 60;

export type MfaReplacementPayload = { userId: string; factorId: string; confirmedAt: number; sealed: unknown; purpose: "mfa-replace" };

export const signMfaReplacement = (payload: Omit<MfaReplacementPayload, "purpose">): string =>
  jwt.sign({ ...payload, purpose: "mfa-replace" }, signingSecret(), { algorithm: "HS256", expiresIn: MFA_REPLACEMENT_TTL_SECONDS });

/** The payload, or null for anything that is not a live replacement token of ours (expired, forged, or another kind). */
export const verifyMfaReplacement = (token: string): MfaReplacementPayload | null => {
  try {
    const payload = jwt.verify(token, signingSecret(), { algorithms: ["HS256"] }) as Partial<MfaReplacementPayload>;
    if (
      payload.purpose !== "mfa-replace" ||
      typeof payload.userId !== "string" ||
      typeof payload.factorId !== "string" ||
      typeof payload.confirmedAt !== "number" ||
      typeof payload.sealed !== "object" ||
      payload.sealed === null
    ) {
      return null;
    }
    return { userId: payload.userId, factorId: payload.factorId, confirmedAt: payload.confirmedAt, sealed: payload.sealed, purpose: "mfa-replace" };
  } catch {
    return null;
  }
};
