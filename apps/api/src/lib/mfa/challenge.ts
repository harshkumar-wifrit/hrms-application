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
