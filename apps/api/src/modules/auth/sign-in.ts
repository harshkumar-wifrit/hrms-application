// What both steps of signing in share (spec 31, spec 32): the account row sign-in works from, counting a failure and
// locking, and finishing a sign-in. `service.ts` (the password step) and `mfa-service.ts` (the second-factor step) both
// build on this, which is why it is not in either.
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  DEFAULT_LOCKOUT_MINUTES,
  MAX_FAILED_LOGINS,
  type Role,
} from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { writeAudit } from "../../lib/audit.js";
import { inAuthTransaction, type AuthTransaction } from "../../lib/auth/auth-transaction.js";
import { sendAccountNotice } from "../../lib/auth/auth-notices.js";
import {
  generateFamilyId,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  REFRESH_TOKEN_TTL_MS,
  type AccessTokenPayload,
} from "../../lib/tokens.js";

export const MINUTE_MS = 60_000;

export type RequestMeta = { userAgent: string | null; ip: string | null };

type SessionUser = { id: string; tenantId: string | null; role: Role };

export const toAccessPayload = (user: SessionUser): AccessTokenPayload => ({
  userId: user.id,
  tenantId: user.tenantId,
  role: user.role,
});

export type TenantPolicy = { lockoutMinutes: number; idleTimeoutMinutes: number };
export const POLICY_SELECT = { lockoutMinutes: true, idleTimeoutMinutes: true } as const;

/** A platform admin belongs to no tenant, so the defaults apply to them. */
export const policyOf = (tenant: TenantPolicy | null): TenantPolicy => ({
  lockoutMinutes: tenant?.lockoutMinutes ?? DEFAULT_LOCKOUT_MINUTES,
  idleTimeoutMinutes: tenant?.idleTimeoutMinutes ?? DEFAULT_IDLE_TIMEOUT_MINUTES,
});

/** The account row sign-in reads: the user, their tenant's lock/idle policy and the name to greet them by. */
export const LOGIN_USER_INCLUDE = { tenant: { select: POLICY_SELECT }, employee: { select: { name: true } } } as const;
export type LoginUser = Prisma.UserGetPayload<{ include: typeof LOGIN_USER_INCLUDE }>;

export const issueRefreshToken = async (
  db: Pick<Prisma.TransactionClient, "refreshToken">,
  userId: string,
  familyId: string,
  meta: RequestMeta,
  now: Date,
) => {
  const rawToken = generateRefreshToken();
  await db.refreshToken.create({
    data: {
      userId,
      tokenHash: hashRefreshToken(rawToken),
      familyId,
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      lastUsedAt: now,
      userAgent: meta.userAgent,
      ip: meta.ip,
    },
  });
  return rawToken;
};

/** One `auth.login_failed` row. Only for an account that exists — an unknown email has nobody to name (decisions-made, spec 31). */
export const auditFailedLogin = (user: LoginUser, reason: "bad_password" | "disabled" | "locked") =>
  inAuthTransaction(user.tenantId, ({ db }) =>
    writeAudit(db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "auth.login_failed",
      recordType: "User",
      recordId: user.id,
      diff: { reason: { from: null, to: reason } },
    }),
  );

export type FailedAttempt = { action: "auth.login_failed" | "auth.mfa_failed"; reason: string };

/**
 * A wrong credential — the password, or the second factor's code: count it, and on the fifth consecutive one lock the
 * account (PLT-002), audit the lock and tell the person. The count is incremented in the database, not
 * read-modify-written, and the lock is a conditional update, so concurrent failures cannot lock twice or send two
 * emails. A wrong code counts toward the same five as a wrong password, so guessing codes cannot be done by signing in
 * again and again. `inSameTransaction` runs after the audit row, for whatever else must commit with it (voiding the
 * challenge).
 */
export const registerFailedAttempt = (
  user: LoginUser,
  now: Date,
  attempt: FailedAttempt,
  inSameTransaction?: (scope: AuthTransaction) => Promise<void>,
) =>
  inAuthTransaction(user.tenantId, async (scope) => {
    const { db } = scope;
    const counted = await db.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } }, select: { failedLogins: true } });
    await writeAudit(db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: attempt.action,
      recordType: "User",
      recordId: user.id,
      diff: { reason: { from: null, to: attempt.reason } },
    });
    await inSameTransaction?.(scope);
    if (counted.failedLogins < MAX_FAILED_LOGINS) return;

    const minutes = policyOf(user.tenant).lockoutMinutes;
    const lockedUntil = new Date(now.getTime() + minutes * MINUTE_MS);
    const locked = await db.user.updateMany({
      where: { id: user.id, failedLogins: { gte: MAX_FAILED_LOGINS }, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
      data: { failedLogins: 0, lockedUntil },
    });
    if (locked.count !== 1) return;

    await writeAudit(db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "auth.lockout",
      recordType: "User",
      recordId: user.id,
      diff: { failedAttempts: { from: null, to: MAX_FAILED_LOGINS }, lockedUntil: { from: null, to: lockedUntil.toISOString() } },
    });
    await sendAccountNotice(
      scope,
      user,
      `Your account was locked after ${MAX_FAILED_LOGINS} failed sign-in attempts. You can try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, or reset your password from the sign-in page`,
    );
  });

export const registerBadPassword = (user: LoginUser, now: Date) =>
  registerFailedAttempt(user, now, { action: "auth.login_failed", reason: "bad_password" });

/**
 * Every check passed (the password, and the second factor when the account has one): start the session. Marks an
 * invited account active, clears the failure count and any lock, issues the first refresh token of a new family and
 * writes `auth.login`. `inSameTransaction` is for what must commit with the sign-in — closing the challenge, the
 * `auth.mfa_verified` row, a recovery-code notice — so none of it can happen without the session or the reverse.
 */
export const completeSignIn = async (
  user: LoginUser,
  now: Date,
  meta: RequestMeta,
  method: "password" | "password+mfa",
  inSameTransaction?: (scope: AuthTransaction) => Promise<void>,
) => {
  const refreshToken = await inAuthTransaction(user.tenantId, async (scope) => {
    const { db } = scope;
    await inSameTransaction?.(scope);
    await db.user.update({
      where: { id: user.id },
      data: {
        status: user.status === "invited" ? "active" : user.status,
        lastSignIn: now,
        failedLogins: 0,
        lockedUntil: null,
      },
    });
    const token = await issueRefreshToken(db, user.id, generateFamilyId(), meta, now);
    await writeAudit(db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "auth.login",
      recordType: "User",
      recordId: user.id,
      diff: { method: { from: null, to: method } },
    });
    return token;
  });

  const auth = toAccessPayload(user);
  return { accessToken: signAccessToken(auth), refreshToken, auth };
};
