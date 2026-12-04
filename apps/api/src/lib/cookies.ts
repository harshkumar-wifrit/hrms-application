import type { Response } from "express";
import { env } from "./env.js";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_MS } from "./tokens.js";
import { MFA_CHALLENGE_TTL_SECONDS } from "./mfa/challenge.js";

export const ACCESS_TOKEN_COOKIE = "access_token";
export const REFRESH_TOKEN_COOKIE = "refresh_token";
// Every auth endpoint, not just /refresh (spec 31). Sign-out and the session list need to know WHICH session is
// asking — "sign this device out", "this device" in the list, "keep this one" when a password changes — and the
// refresh token is the only thing that names a session. Before this the cookie reached /refresh alone, so sign-out
// never carried it and revoked nothing. The path still keeps the token away from every other route of the API.
export const REFRESH_TOKEN_PATH = "/api/auth";
// The path the cookie had before spec 31. A browser that still holds one would send BOTH cookies to /refresh (the old
// one first), so every set and clear also removes it. Safe to delete once every pre-spec-31 session has expired
// (30 days after release).
const LEGACY_REFRESH_TOKEN_PATH = "/api/auth/refresh";

const sharedFlags = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "lax" as const,
  domain: env.COOKIE_DOMAIN || undefined,
};

export const setAuthCookies = (res: Response, accessToken: string, refreshToken: string): void => {
  res.cookie(ACCESS_TOKEN_COOKIE, accessToken, {
    ...sharedFlags,
    path: "/",
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.clearCookie(REFRESH_TOKEN_COOKIE, { ...sharedFlags, path: LEGACY_REFRESH_TOKEN_PATH });
  res.cookie(REFRESH_TOKEN_COOKIE, refreshToken, {
    ...sharedFlags,
    path: REFRESH_TOKEN_PATH,
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
};

export const clearAuthCookies = (res: Response): void => {
  res.clearCookie(ACCESS_TOKEN_COOKIE, { ...sharedFlags, path: "/" });
  res.clearCookie(REFRESH_TOKEN_COOKIE, { ...sharedFlags, path: REFRESH_TOKEN_PATH });
  res.clearCookie(REFRESH_TOKEN_COOKIE, { ...sharedFlags, path: LEGACY_REFRESH_TOKEN_PATH });
};

export const MFA_CHALLENGE_COOKIE = "mfa_challenge";
// Only the second step of sign-in ever needs it, so the browser sends it nowhere else.
export const MFA_CHALLENGE_PATH = "/api/auth/mfa";

export const setMfaChallengeCookie = (res: Response, challenge: string): void => {
  res.cookie(MFA_CHALLENGE_COOKIE, challenge, { ...sharedFlags, path: MFA_CHALLENGE_PATH, maxAge: MFA_CHALLENGE_TTL_SECONDS * 1000 });
};

export const clearMfaChallengeCookie = (res: Response): void => {
  res.clearCookie(MFA_CHALLENGE_COOKIE, { ...sharedFlags, path: MFA_CHALLENGE_PATH });
};
