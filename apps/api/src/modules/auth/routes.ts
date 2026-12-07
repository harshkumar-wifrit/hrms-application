import { Router } from "express";
import type { ZodType } from "zod";
import { AppError } from "../../lib/errors.js";
import {
  clearAuthCookies,
  clearMfaChallengeCookie,
  setAuthCookies,
  setMfaChallengeCookie,
  MFA_CHALLENGE_COOKIE,
  REFRESH_TOKEN_COOKIE,
} from "../../lib/cookies.js";
import { requireAuth } from "../../middleware/require-auth.js";
import {
  changePasswordRateLimit,
  forgotPasswordEmailRateLimit,
  forgotPasswordIpRateLimit,
  linkTokenIpRateLimit,
  loginEmailRateLimit,
  loginIpRateLimit,
  mfaProofRateLimit,
  mfaVerifyIpRateLimit,
  mfaVerifyUserRateLimit,
} from "../../middleware/rate-limit.js";
import { passwordRequests } from "../../lib/auth/password-check.js";
import { forgotPasswordSchema, loginSchema, mfaConfirmSchema, mfaProofSchema, mfaSetupSchema, mfaVerifySchema } from "./schema.js";
import * as mfaService from "./mfa-service.js";
import * as authService from "./service.js";

export const authRouter = Router();

// Every answer here is about one browser's own session (who is signed in, their permissions, their devices), so no
// browser or proxy may keep a copy: without this, `/me` was answered from the HTTP cache by ETag revalidation (304).
authRouter.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

const requestMeta = (req: import("express").Request) => ({
  userAgent: req.get("user-agent") ?? null,
  ip: req.ip ?? null,
});

const refreshCookie = (req: import("express").Request) => req.cookies?.[REFRESH_TOKEN_COOKIE] as string | undefined;

const parseBody = <T>(schema: ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

// Express 5's router forwards a rejected promise from an async handler to next(err) on its own,
// so these don't need a try/catch or wrapper — throwing/rejecting reaches errorHandler directly.

authRouter.post("/login", loginIpRateLimit, loginEmailRateLimit, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new AppError(400, "VALIDATION_ERROR", "Enter a valid email and password");
  }

  const result = await authService.login(parsed.data.email, parsed.data.password, requestMeta(req));

  // A correct password for an account with a second factor starts no session: only a short-lived challenge (spec 32).
  if (result.kind === "mfa_required") {
    setMfaChallengeCookie(res, result.challengeToken);
    res.status(200).json({ mfaRequired: true });
    return;
  }

  // The summary is built before any cookie is written: if it fails, the response is an error and the browser holds no
  // session. Writing the cookies first would leave a live session behind a failed response.
  const summary = await authService.signInSummary(result.auth);
  setAuthCookies(res, result.accessToken, result.refreshToken);
  res.status(200).json(summary);
});

authRouter.post("/refresh", async (req, res) => {
  const { accessToken, refreshToken } = await authService.refresh(refreshCookie(req), requestMeta(req));

  setAuthCookies(res, accessToken, refreshToken);
  res.status(200).json({ ok: true });
});

authRouter.post("/logout", async (req, res) => {
  await authService.logout(refreshCookie(req));

  clearAuthCookies(res);
  res.status(200).json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const session = await authService.getSession(req.auth!);
  res.status(200).json(session);
});

// Account recovery (spec 31). Public, and the first one never says whether the email has an account.

authRouter.post("/forgot-password", forgotPasswordIpRateLimit, forgotPasswordEmailRateLimit, async (req, res) => {
  const { email } = parseBody(forgotPasswordSchema, req.body);
  await authService.requestPasswordReset(email);
  res.status(200).json({ ok: true });
});

authRouter.post("/reset-password", linkTokenIpRateLimit, async (req, res) => {
  await authService.resetPassword(parseBody(passwordRequests.resetPassword, req.body));
  // Every session of the account was just revoked; any cookies this browser holds are dead.
  clearAuthCookies(res);
  res.status(200).json({ ok: true });
});

authRouter.post("/accept-invite", linkTokenIpRateLimit, async (req, res) => {
  await authService.acceptInvite(parseBody(passwordRequests.acceptInvite, req.body));
  res.status(200).json({ ok: true });
});

// The signed-in user's own security (spec 31).

authRouter.post("/change-password", requireAuth, changePasswordRateLimit, async (req, res) => {
  await authService.changePassword(req.auth!, parseBody(passwordRequests.changePassword, req.body), refreshCookie(req));
  res.status(200).json({ ok: true });
});

authRouter.get("/sessions", requireAuth, async (req, res) => {
  res.status(200).json({ items: await authService.listSessions(req.auth!, refreshCookie(req)) });
});

// "Sign out everywhere". Registered before `/sessions/:id` so it is never read as an id.
authRouter.delete("/sessions", requireAuth, async (req, res) => {
  await authService.revokeAllSessions(req.auth!);
  clearAuthCookies(res);
  res.status(200).json({ ok: true });
});

authRouter.delete("/sessions/:id", requireAuth, async (req, res) => {
  const { wasCurrent } = await authService.revokeSession(req.auth!, String(req.params.id), refreshCookie(req));
  if (wasCurrent) clearAuthCookies(res);
  res.status(200).json({ ok: true, signedOut: wasCurrent });
});

// Two-factor authentication (spec 32, PLT-002). Behind `requireAuth`, not a tenant gate, on purpose: a user who must
// enrol and has not yet has a restricted session, and these are the only routes it can reach.

authRouter.post("/mfa/verify", mfaVerifyIpRateLimit, mfaVerifyUserRateLimit, async (req, res) => {
  const { accessToken, refreshToken, auth } = await mfaService.verifyMfaLogin(
    req.cookies?.[MFA_CHALLENGE_COOKIE] as string | undefined,
    parseBody(mfaVerifySchema, req.body),
    requestMeta(req),
  );
  // Same ordering as /login: the summary first, so a failure never leaves cookies behind an error response.
  const summary = await authService.signInSummary(auth);
  clearMfaChallengeCookie(res);
  setAuthCookies(res, accessToken, refreshToken);
  res.status(200).json(summary);
});

authRouter.get("/mfa", requireAuth, async (req, res) => {
  res.status(200).json(await mfaService.getMfaStatus(req.auth!));
});

authRouter.post("/mfa/setup", requireAuth, mfaProofRateLimit, async (req, res) => {
  // An empty body is a first set-up; a password and a code replace the authenticator that is on.
  res.status(200).json(await mfaService.beginSetup(req.auth!, parseBody(mfaSetupSchema, req.body ?? {})));
});

authRouter.post("/mfa/confirm", requireAuth, mfaProofRateLimit, async (req, res) => {
  res.status(200).json(await mfaService.confirmSetup(req.auth!, parseBody(mfaConfirmSchema, req.body)));
});

authRouter.post("/mfa/disable", requireAuth, mfaProofRateLimit, async (req, res) => {
  await mfaService.disableMfa(req.auth!, parseBody(mfaProofSchema, req.body));
  res.status(200).json({ ok: true });
});

authRouter.post("/mfa/recovery-codes", requireAuth, mfaProofRateLimit, async (req, res) => {
  res.status(200).json(await mfaService.regenerateRecoveryCodes(req.auth!, parseBody(mfaProofSchema, req.body)));
});
