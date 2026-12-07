// Multi-factor authentication (spec 32, PLT-002): set-up, the second step of sign-in, turning it off, recovery codes.
//
// The secret is generated here, sealed with spec 27's envelope encryption, and shown once at set-up; it is never
// written to a log, an audit row or a response after that. A factor counts only once its first code has been entered
// (`confirmedAt`), so a half-finished set-up locks nobody out and protects nothing.
import bcrypt from "bcrypt";
import QRCode from "qrcode";
import {
  MFA_CHALLENGE_TTL_MINUTES,
  MFA_MAX_CHALLENGE_ATTEMPTS,
  MFA_RECOVERY_CODE_COUNT,
  type MfaConfirmInput,
  type MfaProofInput,
  type MfaRecoveryCodesResponse,
  type MfaSetupInput,
  type MfaSetupResponse,
  type MfaStatus,
  type MfaVerifyInput,
} from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { env } from "../../lib/env.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { hashField } from "../../lib/field-protection/field-encryption-provider.js";
import { inAuthTransaction, type AuthTransaction } from "../../lib/auth/auth-transaction.js";
import { signMfaChallenge, signMfaReplacement, verifyMfaChallenge, verifyMfaReplacement } from "../../lib/mfa/challenge.js";
import { mfaChallengeBypassed } from "../../lib/mfa/policy.js";
import { hasConfirmedFactor, platformMfaState, tenantMfaState, type MfaState } from "../../lib/mfa/enforcement.js";
import { MFA_NOTICES, sendMfaNotice } from "../../lib/mfa/mfa-notices.js";
import { newRecoveryCodes, recoveryCodeHashInput } from "../../lib/mfa/recovery-codes.js";
import { openTotpSecret, sealTotpSecret } from "../../lib/mfa/secret-store.js";
import { matchTotpStep, newTotpSecret, totpUri } from "../../lib/mfa/totp.js";
import { platformPrisma } from "../../lib/prisma.js";
import { LOGIN_USER_INCLUDE, MINUTE_MS, completeSignIn, registerFailedAttempt, type LoginUser, type RequestMeta } from "./sign-in.js";

const SESSION_EXPIRED = "Your sign-in expired. Enter your password again";

const unauthorized = (message = "Session expired"): AppError => new AppError(401, "UNAUTHORIZED", message);
const hashRecoveryCode = (code: string): string => hashField(recoveryCodeHashInput(code));

/** The signed-in account, or a 401 — a disabled account loses MFA set-up along with everything else. */
const liveUser = async (userId: string): Promise<LoginUser> => {
  const user = await platformPrisma.user.findUnique({ where: { id: userId }, include: LOGIN_USER_INCLUDE });
  if (!user || user.status === "disabled") throw unauthorized();
  return user;
};

/** Decision OWN-1: is this login its company's owner? (A platform admin has no tenant and owns nothing.) */
const isTenantOwner = async (user: LoginUser): Promise<boolean> =>
  user.tenantId !== null && (await platformPrisma.tenant.count({ where: { id: user.tenantId, ownerUserId: user.id } })) > 0;

const stateOf = (scope: AuthTransaction, user: LoginUser): Promise<MfaState> =>
  scope.tenantTx ? tenantMfaState(scope.tenantTx, user.id) : platformMfaState(user.id);

const writeRecoveryCodes = async (scope: AuthTransaction, userId: string): Promise<string[]> => {
  const codes = newRecoveryCodes(MFA_RECOVERY_CODE_COUNT);
  await scope.db.mfaRecoveryCode.deleteMany({ where: { userId } });
  await scope.db.mfaRecoveryCode.createMany({ data: codes.map((code) => ({ userId, codeHash: hashRecoveryCode(code) })) });
  return codes;
};

const mfaAudit = (scope: AuthTransaction, user: LoginUser, action: string, diff: AuditDiff) =>
  writeAudit(scope.db, { tenantId: user.tenantId, actorUserId: user.id, action, recordType: "User", recordId: user.id, diff });

// ─── The signed-in user's own factor ─────────────────────────────────────────────────────────

export const getMfaStatus = async (auth: { userId: string }): Promise<MfaStatus> => {
  const user = await liveUser(auth.userId);
  return inAuthTransaction(user.tenantId, async (scope) => {
    const factor = await scope.db.mfaFactor.findFirst({ where: { userId: user.id, confirmedAt: { not: null } }, select: { confirmedAt: true } });
    const state = await stateOf(scope, user);
    const remaining = factor ? await scope.db.mfaRecoveryCode.count({ where: { userId: user.id, usedAt: null } }) : 0;
    const canTurnOff = !(await isTenantOwner(user));
    return { enrolled: factor !== null, confirmedAt: factor?.confirmedAt?.toISOString() ?? null, required: state.required, recoveryCodesRemaining: remaining, canTurnOff };
  });
};

/**
 * Starts set-up: a new secret, replacing any earlier unconfirmed one, returned as a QR code and as the key to type in.
 * Nothing is active yet. While a factor is on, this is a REPLACEMENT and needs the password and a code (or recovery code):
 * the new secret is not stored but handed back sealed in `replacementToken`, and the old factor keeps counting until
 * `confirmSetup` swaps them — so the account is never without a factor, and a lost phone never locks anyone out.
 */
export const beginSetup = async (auth: { userId: string }, input: MfaSetupInput = {}, now = new Date()): Promise<MfaSetupResponse> => {
  const user = await liveUser(auth.userId);
  const secret = newTotpSecret();
  const sealed = sealTotpSecret(secret, user.tenantId);
  let replacementToken: string | undefined;

  if (input.password !== undefined) {
    const factor = await platformPrisma.mfaFactor.findFirst({ where: { userId: user.id, confirmedAt: { not: null } }, select: { id: true, confirmedAt: true } });
    if (!factor?.confirmedAt) throw new AppError(409, "CONFLICT", "Two-factor authentication is not on");
    await requireProof(user, { password: input.password, code: input.code, recoveryCode: input.recoveryCode }, now);
    replacementToken = signMfaReplacement({ userId: user.id, factorId: factor.id, confirmedAt: factor.confirmedAt.getTime(), sealed });
  } else {
    await inAuthTransaction(user.tenantId, async ({ db }) => {
      if (await hasConfirmedFactor(db, user.id)) {
        throw new AppError(409, "CONFLICT", "Two-factor authentication is already on. Enter your password and a code to replace your authenticator");
      }
      await db.mfaFactor.upsert({
        where: { userId: user.id },
        create: { userId: user.id, secret: sealed },
        update: { secret: sealed, lastUsedStep: null, createdAt: new Date() },
      });
    });
  }

  const otpauthUri = totpUri({ issuer: env.MFA_ISSUER, label: user.email, secret });
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, { margin: 1, width: 240, errorCorrectionLevel: "M" });
  return replacementToken ? { secret, otpauthUri, qrDataUrl, replacementToken } : { secret, otpauthUri, qrDataUrl };
};

/**
 * The second half of a replacement: the first code from the NEW app swaps it in for the old one, in one conditional
 * update (single use; refused if the factor changed since the replacement began), and issues new recovery codes — the
 * old ones belonged to the old factor. Audited `mfa.replace`; the person is notified.
 */
const confirmReplacement = async (user: LoginUser, token: string, code: string, now: Date): Promise<string[]> => {
  const payload = verifyMfaReplacement(token);
  if (!payload || payload.userId !== user.id) throw new AppError(409, "CONFLICT", "This replacement has expired. Start again");
  const step = matchTotpStep(openTotpSecret(payload.sealed, user.tenantId), code, now.getTime());
  if (step === null) throw new AppError(400, "VALIDATION_ERROR", "That code is not correct. Check the code and try again", "code");

  return inAuthTransaction(user.tenantId, async (scope) => {
    const swapped = await scope.db.mfaFactor.updateMany({
      where: { id: payload.factorId, userId: user.id, confirmedAt: new Date(payload.confirmedAt) },
      data: { secret: payload.sealed as object, confirmedAt: now, lastUsedStep: BigInt(step) },
    });
    if (swapped.count !== 1) throw new AppError(409, "CONFLICT", "This replacement has expired. Start again");
    const codes = await writeRecoveryCodes(scope, user.id);
    await mfaAudit(scope, user, "mfa.replace", { authenticator: { from: "previous", to: "replaced" } });
    await sendMfaNotice(scope, user.id, MFA_NOTICES.replaced);
    return codes;
  });
};

/** The first valid code turns the factor on and returns the recovery codes — the only time they are ever shown. */
export const confirmSetup = async (auth: { userId: string }, input: MfaConfirmInput, now = new Date()): Promise<MfaRecoveryCodesResponse> => {
  const user = await liveUser(auth.userId);
  if (input.replacementToken !== undefined) return { recoveryCodes: await confirmReplacement(user, input.replacementToken, input.code, now) };

  const recoveryCodes = await inAuthTransaction(user.tenantId, async (scope) => {
    const factor = await scope.db.mfaFactor.findUnique({ where: { userId: user.id } });
    if (!factor) throw new AppError(409, "CONFLICT", "Start the set-up first, then enter the code from your app");
    if (factor.confirmedAt) throw new AppError(409, "CONFLICT", "Two-factor authentication is already on");

    const step = matchTotpStep(openTotpSecret(factor.secret, user.tenantId), input.code, now.getTime());
    if (step === null) throw new AppError(400, "VALIDATION_ERROR", "That code is not correct. Check the code and try again", "code");

    // Conditional: of two requests confirming the same set-up at once, exactly one turns it on.
    const confirmed = await scope.db.mfaFactor.updateMany({
      where: { id: factor.id, confirmedAt: null },
      data: { confirmedAt: now, lastUsedStep: BigInt(step) },
    });
    if (confirmed.count !== 1) throw new AppError(409, "CONFLICT", "Two-factor authentication is already on");

    const codes = await writeRecoveryCodes(scope, user.id);
    await mfaAudit(scope, user, "mfa.enable", { method: { from: null, to: "totp" } });
    await sendMfaNotice(scope, user.id, MFA_NOTICES.enabled);
    return codes;
  });
  return { recoveryCodes };
};

type SecondFactorResult = { ok: true; method: "totp" | "recovery_code" } | { ok: false; reason: "bad_code" | "bad_recovery_code" };

/**
 * Checks a code or a recovery code against the user's CONFIRMED factor and, if it is good, spends it. A TOTP step is usable
 * once (`lastUsedStep` only ever moves forward, by a conditional update, so two requests with the same code cannot both
 * pass); a recovery code is spent by a conditional update on `usedAt`. A failure says nothing about why, to the caller.
 */
export const checkSecondFactor = async (user: LoginUser, proof: { code?: string; recoveryCode?: string }, now: Date): Promise<SecondFactorResult> => {
  if (proof.recoveryCode !== undefined) {
    const spent = await platformPrisma.mfaRecoveryCode.updateMany({
      where: { userId: user.id, codeHash: hashRecoveryCode(proof.recoveryCode), usedAt: null },
      data: { usedAt: now },
    });
    return spent.count === 1 ? { ok: true, method: "recovery_code" } : { ok: false, reason: "bad_recovery_code" };
  }

  const factor = await platformPrisma.mfaFactor.findFirst({ where: { userId: user.id, confirmedAt: { not: null } } });
  if (!factor || proof.code === undefined) return { ok: false, reason: "bad_code" };

  const step = matchTotpStep(openTotpSecret(factor.secret, user.tenantId), proof.code, now.getTime());
  if (step === null) return { ok: false, reason: "bad_code" };

  const claimed = await platformPrisma.mfaFactor.updateMany({
    where: { id: factor.id, confirmedAt: { not: null }, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: BigInt(step) } }] },
    data: { lastUsedStep: BigInt(step) },
  });
  return claimed.count === 1 ? { ok: true, method: "totp" } : { ok: false, reason: "bad_code" };
};

/** A password plus a second-factor proof, for the changes that must not be possible from a stolen session alone. */
const requireProof = async (user: LoginUser, input: MfaProofInput, now: Date): Promise<"totp" | "recovery_code"> => {
  // A 400 on the field, not a 401: a 401 would send the browser to refresh and then to /login.
  if (!(await bcrypt.compare(input.password, user.password))) {
    throw new AppError(400, "VALIDATION_ERROR", "Your password is not correct", "password");
  }
  const result = await checkSecondFactor(user, input, now);
  if (!result.ok) {
    await inAuthTransaction(user.tenantId, (scope) => mfaAudit(scope, user, "auth.mfa_failed", { reason: { from: null, to: result.reason } }));
    throw new AppError(400, "VALIDATION_ERROR", "That code is not correct", input.recoveryCode === undefined ? "code" : "recoveryCode");
  }
  return result.method;
};

const requireEnrolled = async (scope: AuthTransaction, userId: string): Promise<void> => {
  if (!(await hasConfirmedFactor(scope.db, userId))) throw new AppError(409, "CONFLICT", "Two-factor authentication is not on");
};

export const OWNER_KEEPS_MFA_MESSAGE =
  "As the organization owner, you must keep two-factor authentication on. To move it to a new device, replace your authenticator instead";

/**
 * Turns the factor off. Needs the password and a valid code (or recovery code). Refused for the organization owner
 * (decision OWN-16): their factor is mandatory, and turning it off would leave a window in which the password alone
 * could enrol someone else's authenticator. The owner replaces it instead (`beginSetup` with proof), which never
 * leaves the account without one. Checked before the proof, so no code is spent on a refusal.
 */
export const disableMfa = async (auth: { userId: string }, input: MfaProofInput, now = new Date()): Promise<void> => {
  const user = await liveUser(auth.userId);
  if (!(await platformHasFactor(user.id))) throw new AppError(409, "CONFLICT", "Two-factor authentication is not on");
  if (await isTenantOwner(user)) throw new AppError(409, "CONFLICT", OWNER_KEEPS_MFA_MESSAGE);
  await requireProof(user, input, now);

  await inAuthTransaction(user.tenantId, async (scope) => {
    await requireEnrolled(scope, user.id);
    await scope.db.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
    await scope.db.mfaFactor.deleteMany({ where: { userId: user.id } });
    await mfaAudit(scope, user, "mfa.disable", { method: { from: "totp", to: null } });
    await sendMfaNotice(scope, user.id, MFA_NOTICES.disabled);
  });
};

/** Replaces the recovery codes: the old set stops working at once. Needs the password and a valid code. */
export const regenerateRecoveryCodes = async (auth: { userId: string }, input: MfaProofInput, now = new Date()): Promise<MfaRecoveryCodesResponse> => {
  const user = await liveUser(auth.userId);
  if (!(await platformHasFactor(user.id))) throw new AppError(409, "CONFLICT", "Two-factor authentication is not on");
  await requireProof(user, input, now);

  const recoveryCodes = await inAuthTransaction(user.tenantId, async (scope) => {
    await requireEnrolled(scope, user.id);
    const codes = await writeRecoveryCodes(scope, user.id);
    await mfaAudit(scope, user, "mfa.recovery_regenerate", { codes: { from: null, to: codes.length } });
    await sendMfaNotice(scope, user.id, MFA_NOTICES.recoveryCodesReplaced);
    return codes;
  });
  return { recoveryCodes };
};

const platformHasFactor = (userId: string): Promise<boolean> => hasConfirmedFactor(platformPrisma, userId);

// ─── Sign-in: the second step ────────────────────────────────────────────────────────────────

/**
 * After a correct password: if the account has a confirmed factor, opens a challenge and returns its cookie value; null
 * when it has none (the caller signs in as usual). The challenge lives five minutes.
 */
export const startMfaChallenge = async (user: LoginUser, now: Date): Promise<string | null> => {
  // Local development with MFA_ENFORCEMENT=off: password-only sign-in, even for enrolled accounts (see mfaChallengeBypassed).
  if (mfaChallengeBypassed(env)) return null;
  if (!(await platformHasFactor(user.id))) return null;
  const challenge = await inAuthTransaction(user.tenantId, ({ db }) =>
    db.mfaChallenge.create({ data: { userId: user.id, expiresAt: new Date(now.getTime() + MFA_CHALLENGE_TTL_MINUTES * MINUTE_MS) }, select: { id: true } }),
  );
  return signMfaChallenge({ cid: challenge.id, userId: user.id });
};

/**
 * The second step of sign-in: a code (or recovery code) for the challenge in the cookie. Every attempt is counted in the
 * database BEFORE it is checked, so a script firing guesses in parallel cannot get more than five. The fifth wrong one
 * voids the challenge; a wrong code also counts toward the account's lock (see `registerFailedAttempt`).
 */
export const verifyMfaLogin = async (challengeCookie: string | undefined, input: MfaVerifyInput, meta: RequestMeta, now = new Date()) => {
  const payload = challengeCookie ? verifyMfaChallenge(challengeCookie) : null;
  if (!payload) throw unauthorized(SESSION_EXPIRED);

  const user = await platformPrisma.user.findUnique({ where: { id: payload.userId }, include: LOGIN_USER_INCLUDE });
  const open = { id: payload.cid, userId: payload.userId, closedAt: null, expiresAt: { gt: now } };
  const liveAccount = user && user.status !== "disabled" && !(user.lockedUntil && user.lockedUntil > now);
  if (!user || !liveAccount) throw unauthorized(SESSION_EXPIRED);

  const attempt = await platformPrisma.mfaChallenge.updateMany({
    where: { ...open, attempts: { lt: MFA_MAX_CHALLENGE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (attempt.count !== 1) throw unauthorized(SESSION_EXPIRED);

  const result = await checkSecondFactor(user, input, now);

  if (!result.ok) {
    await registerFailedAttempt(user, now, { action: "auth.mfa_failed", reason: result.reason }, async ({ db }) => {
      // The fifth wrong code ends the challenge: the person has to enter their password again.
      const spentAll = await db.mfaChallenge.updateMany({
        where: { id: payload.cid, closedAt: null, attempts: { gte: MFA_MAX_CHALLENGE_ATTEMPTS } },
        data: { closedAt: now },
      });
      if (spentAll.count === 1) {
        await writeAudit(db, {
          tenantId: user.tenantId,
          actorUserId: user.id,
          action: "auth.mfa_failed",
          recordType: "User",
          recordId: user.id,
          diff: { reason: { from: null, to: "challenge_voided" } },
        });
      }
    });
    throw new AppError(401, "UNAUTHORIZED", "That code is not correct");
  }

  return completeSignIn(user, now, meta, "password+mfa", async (scope) => {
    // Single use: of two requests presenting the same challenge, exactly one signs in.
    const closed = await scope.db.mfaChallenge.updateMany({ where: open, data: { closedAt: now } });
    if (closed.count !== 1) throw unauthorized(SESSION_EXPIRED);
    await mfaAudit(scope, user, "auth.mfa_verified", { method: { from: null, to: result.method } });
    if (result.method === "recovery_code") {
      const remaining = await scope.db.mfaRecoveryCode.count({ where: { userId: user.id, usedAt: null } });
      await sendMfaNotice(scope, user.id, MFA_NOTICES.recoveryCodeUsed(remaining));
    }
  });
};
