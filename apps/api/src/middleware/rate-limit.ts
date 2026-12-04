import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { MFA_CHALLENGE_COOKIE } from "../lib/cookies.js";
import { verifyMfaChallenge } from "../lib/mfa/challenge.js";

const tooManyRequestsHandler = (req: import("express").Request, res: import("express").Response) => {
  res.status(429).json({
    error: {
      code: "TOO_MANY_REQUESTS",
      message: "Too many attempts. Try again later.",
      ...(req.correlationId ? { correlationId: req.correlationId } : {}),
    },
  });
};

/**
 * How many requests each window allows. Read on every request, so the integration suite — which signs in and asks for
 * resets far more often than any person would from one address — can raise them for itself and lower them to prove a
 * limit trips. Nothing outside tests changes these.
 */
export const rateLimits = {
  loginIp: 20,
  // Above the five failures that lock an account (spec 31) on purpose: if this tripped first, the sixth try would be a
  // "too many attempts" 429 instead of the lock's generic "invalid email or password", and the lock would never be the
  // thing a person (or a test) sees. It still stops a script cycling through guesses on accounts that don't lock.
  loginEmail: 10,
  // Account recovery (spec 31). These count every request, whether or not the email belongs to an account, so a 429
  // says nothing about who has one. The per-account cap on how many links get issued is in the service, from the
  // database, and is silent.
  forgotIp: 10,
  forgotEmail: 5,
  // Reset and invite links carry 256 bits of token, so guessing one is hopeless; this only stops a script from
  // hammering the endpoint.
  linkIp: 20,
  // Changing a password asks for the current one, so a stolen session could be used to guess it: five tries per user.
  changePassword: 5,
  // Second factor (spec 32). A code is six digits, so these are what stand between a guess and a session beyond the five
  // attempts one challenge allows: per person (whoever the challenge cookie names) and per address.
  mfaVerifyIp: 30,
  mfaVerifyUser: 10,
  // Set-up, turning it off and replacing recovery codes ask for a code from a signed-in session: ten tries per user.
  mfaProof: 10,
};

export const loginIpRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.loginIp,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooManyRequestsHandler,
});

export const loginEmailRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.loginEmail,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.body?.email ?? ipKeyGenerator(req.ip ?? "unknown")).toLowerCase(),
  handler: tooManyRequestsHandler,
});

export const forgotPasswordIpRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.forgotIp,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooManyRequestsHandler,
});

export const forgotPasswordEmailRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: () => rateLimits.forgotEmail,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.body?.email ?? ipKeyGenerator(req.ip ?? "unknown")).trim().toLowerCase(),
  handler: tooManyRequestsHandler,
});

export const linkTokenIpRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.linkIp,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooManyRequestsHandler,
});

export const changePasswordRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.changePassword,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.auth?.userId ?? ipKeyGenerator(req.ip ?? "unknown"),
  handler: tooManyRequestsHandler,
});

export const mfaVerifyIpRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.mfaVerifyIp,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooManyRequestsHandler,
});

/** Keyed by the person the challenge cookie names, so a script cannot spread guesses across addresses. */
export const mfaVerifyUserRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.mfaVerifyUser,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const cookie = req.cookies?.[MFA_CHALLENGE_COOKIE] as string | undefined;
    const userId = cookie ? verifyMfaChallenge(cookie)?.userId : undefined;
    return userId ?? ipKeyGenerator(req.ip ?? "unknown");
  },
  handler: tooManyRequestsHandler,
});

export const mfaProofRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => rateLimits.mfaProof,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.auth?.userId ?? ipKeyGenerator(req.ip ?? "unknown"),
  handler: tooManyRequestsHandler,
});
