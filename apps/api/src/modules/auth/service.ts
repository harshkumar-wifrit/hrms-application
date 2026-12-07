import bcrypt from "bcrypt";
import {
  deriveModuleStatus,
  isModuleUsable,
  type AcceptInviteInput,
  type AuthSession,
  type ChangePasswordInput,
  type ResetPasswordInput,
  type SessionJoining,
  type SessionMfa,
  type SignInResponse,
  type SubStatus,
} from "@hrms/shared";
import { platformPrisma } from "../../lib/prisma.js";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { loadAccess } from "../../lib/access/access.js";
import { permissionsOf } from "../../lib/access/rbac.js";
import { hashLinkToken } from "../../lib/auth/auth-links.js";
import { inAuthTransaction } from "../../lib/auth/auth-transaction.js";
import { notifyHrOfReset, personName, sendAccountNotice, sendAuthLink } from "../../lib/auth/auth-notices.js";
import { assertPasswordAllowed } from "../../lib/auth/password-check.js";
import { describeUserAgent } from "../../lib/auth/user-agent.js";
import { isEnrollmentBlocking, platformMfaState, tenantMfaState, type MfaState } from "../../lib/mfa/enforcement.js";
import { joiningAccessFor } from "../../lib/onboarding/joining-access.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { runWithTenantContext, tenantTransaction } from "../../lib/tenant-scope.js";
import { hashRefreshToken, signAccessToken, type AccessTokenPayload } from "../../lib/tokens.js";
import { startMfaChallenge } from "./mfa-service.js";
import {
  LOGIN_USER_INCLUDE,
  MINUTE_MS,
  POLICY_SELECT,
  auditFailedLogin,
  completeSignIn,
  issueRefreshToken,
  policyOf,
  registerBadPassword,
  toAccessPayload,
  type RequestMeta,
} from "./sign-in.js";

const INVALID_CREDENTIALS = "Invalid email or password";
const INVALID_LINK = "This link is invalid or has expired. Request a new one";
const PASSWORD_SALT_ROUNDS = 12;
/** Reset or invite links one account can be sent per hour, however many times recovery is asked for. */
const MAX_LINKS_PER_HOUR = 5;

// Compared against on every failed lookup so a missing account takes the same time as a wrong password.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("no-such-account", 12);

const unauthorized = (message = "Invalid session"): AppError => new AppError(401, "UNAUTHORIZED", message);
const invalidLink = (): AppError => new AppError(400, "VALIDATION_ERROR", INVALID_LINK, "token");

const revokeFamily = (familyId: string, now = new Date()) =>
  platformPrisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: now } });

// ─── Sign in ─────────────────────────────────────────────────────────────────────────────────

const findLoginUser = (email: string) =>
  platformPrisma.user.findFirst({
    // `User.email` is unique ignoring case across every tenant (spec 31), so there is at most one.
    where: { email: { equals: email, mode: "insensitive" } },
    include: LOGIN_USER_INCLUDE,
  });

/** What the password step decided: a session, or a second step still to take (spec 32). */
export type LoginResult =
  | { kind: "session"; accessToken: string; refreshToken: string; auth: AccessTokenPayload }
  | { kind: "mfa_required"; challengeToken: string };

export const login = async (email: string, password: string, meta: RequestMeta): Promise<LoginResult> => {
  const user = await findLoginUser(email);

  if (!user) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw new AppError(401, "UNAUTHORIZED", INVALID_CREDENTIALS);
  }

  // Always compared, even for a disabled or locked account, so none of them answers faster than a wrong password.
  const passwordMatches = await bcrypt.compare(password, user.password);
  const now = new Date();

  if (user.status === "disabled") {
    await auditFailedLogin(user, "disabled");
    throw new AppError(401, "UNAUTHORIZED", INVALID_CREDENTIALS);
  }
  // Locked: the right password is refused with the same words as a wrong one, and does not extend the lock.
  if (user.lockedUntil && user.lockedUntil > now) {
    await auditFailedLogin(user, "locked");
    throw new AppError(401, "UNAUTHORIZED", INVALID_CREDENTIALS);
  }
  if (!passwordMatches) {
    await registerBadPassword(user, now);
    throw new AppError(401, "UNAUTHORIZED", INVALID_CREDENTIALS);
  }

  // A confirmed factor: the password alone starts no session. The failure count is left as it is — only the second step
  // resets it — so a script that has the password cannot clear its own wrong guesses by passing this step again.
  const challenge = await startMfaChallenge(user, now);
  if (challenge) return { kind: "mfa_required", challengeToken: challenge };

  return { kind: "session", ...(await completeSignIn(user, now, meta, "password")) };
};

// ─── Sessions ────────────────────────────────────────────────────────────────────────────────

/**
 * A refresh token was presented after it could no longer rotate: the family is revoked and `auth.refresh_reuse` written
 * in ONE committed transaction, and only then does the caller refuse the request. The audit row therefore survives the
 * 401 (it is not inside a transaction that throws), and the revocation and its record cannot happen apart.
 * `reason` says what was seen, so a stale cookie after sign-out is not recorded as a rotation attack.
 */
export type RefreshReuseReason = "rotated_token_reused" | "concurrent_use" | "session_ended";

const revokeAfterReuse = (
  existing: { familyId: string; user: { id: string; tenantId: string | null } },
  now: Date,
  reason: RefreshReuseReason,
) =>
  inAuthTransaction(existing.user.tenantId, async ({ db }) => {
    await db.refreshToken.updateMany({ where: { familyId: existing.familyId, revokedAt: null }, data: { revokedAt: now } });
    await writeAudit(db, {
      tenantId: existing.user.tenantId,
      actorUserId: existing.user.id,
      action: "auth.refresh_reuse",
      recordType: "User",
      recordId: existing.user.id,
      diff: { reason: { from: null, to: reason }, session: { from: null, to: existing.familyId } },
    });
  });

export const refresh = async (rawToken: string | undefined, meta: RequestMeta) => {
  if (!rawToken) throw unauthorized();

  const existing = await platformPrisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(rawToken) },
    include: { user: { include: { tenant: { select: POLICY_SELECT } } } },
  });
  if (!existing) throw unauthorized();

  const now = new Date();

  if (existing.revokedAt) {
    // A rotated token has a successor in its family; a token whose session was ended (sign-out, revoke) does not.
    const successor = await platformPrisma.refreshToken.findFirst({
      where: { familyId: existing.familyId, createdAt: { gt: existing.createdAt } },
      select: { id: true },
    });
    await revokeAfterReuse(existing, now, successor ? "rotated_token_reused" : "session_ended");
    throw unauthorized();
  }

  if (existing.expiresAt < now || existing.user.status === "disabled") {
    await revokeFamily(existing.familyId, now);
    throw unauthorized();
  }

  // Idle timeout (PLT-003). `lastUsedAt` is when this token was issued, and a token is issued on every refresh, so
  // it is the last time the browser was seen — to within the access token's ~15 minutes. Past the tenant's window
  // the session is over, however long the refresh token itself has left.
  const idleMs = policyOf(existing.user.tenant).idleTimeoutMinutes * MINUTE_MS;
  if (now.getTime() - existing.lastUsedAt.getTime() > idleMs) {
    await revokeFamily(existing.familyId, now);
    throw unauthorized("Session expired");
  }

  const rotated = await platformPrisma.$transaction(async (tx) => {
    // Conditional: of two requests presenting the same token at once, exactly one rotates it.
    const claimed = await tx.refreshToken.updateMany({ where: { id: existing.id, revokedAt: null }, data: { revokedAt: now } });
    if (claimed.count !== 1) return null;
    return issueRefreshToken(tx, existing.user.id, existing.familyId, meta, now);
  });
  if (!rotated) {
    // Two requests presented the same token at once: this one lost the race, and is the reuse event.
    await revokeAfterReuse(existing, now, "concurrent_use");
    throw unauthorized();
  }

  return { accessToken: signAccessToken(toAccessPayload(existing.user)), refreshToken: rotated };
};

export const logout = async (rawToken: string | undefined) => {
  if (!rawToken) return;

  const existing = await platformPrisma.refreshToken.findUnique({ where: { tokenHash: hashRefreshToken(rawToken) } });
  if (!existing) return;

  await revokeFamily(existing.familyId);
};

/** The session (token family) the request's refresh cookie belongs to, if it belongs to `userId`. */
const currentFamilyOf = async (userId: string, rawToken: string | undefined): Promise<string | null> => {
  if (!rawToken) return null;
  const token = await platformPrisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(rawToken) },
    select: { userId: true, familyId: true, revokedAt: true },
  });
  return token && token.userId === userId && !token.revokedAt ? token.familyId : null;
};

/**
 * The signed-in devices (PLT-003): one entry per live chain of refresh tokens, newest activity first. A chain that has
 * sat idle past the tenant's window is already over (its next refresh is refused), so it is not listed.
 */
export const listSessions = async (auth: AccessTokenPayload, rawToken: string | undefined): Promise<AuthSession[]> => {
  const now = new Date();
  const user = await platformPrisma.user.findUnique({ where: { id: auth.userId }, select: { tenant: { select: POLICY_SELECT } } });
  if (!user) throw unauthorized("Session expired");
  const idleSince = new Date(now.getTime() - policyOf(user.tenant).idleTimeoutMinutes * MINUTE_MS);

  const heads = await platformPrisma.refreshToken.findMany({
    where: { userId: auth.userId, revokedAt: null, expiresAt: { gt: now }, lastUsedAt: { gt: idleSince } },
    orderBy: { lastUsedAt: "desc" },
  });
  const families = [...new Set(heads.map((head) => head.familyId))];
  const started = await platformPrisma.refreshToken.groupBy({
    by: ["familyId"],
    where: { userId: auth.userId, familyId: { in: families } },
    _min: { createdAt: true },
  });
  const signedInAt = new Map(started.map((row) => [row.familyId, row._min.createdAt]));
  const current = await currentFamilyOf(auth.userId, rawToken);

  const seen = new Set<string>();
  const sessions: AuthSession[] = [];
  for (const head of heads) {
    if (seen.has(head.familyId)) continue;
    seen.add(head.familyId);
    sessions.push({
      id: head.familyId,
      device: describeUserAgent(head.userAgent),
      ip: head.ip,
      signedInAt: (signedInAt.get(head.familyId) ?? head.createdAt).toISOString(),
      lastUsedAt: head.lastUsedAt.toISOString(),
      current: head.familyId === current,
    });
  }
  return sessions;
};

/** Signs one of the user's own devices out. Returns whether it was the device making the request (so its cookies go too). */
export const revokeSession = async (auth: AccessTokenPayload, familyId: string, rawToken: string | undefined): Promise<{ wasCurrent: boolean }> => {
  const now = new Date();
  const wasCurrent = (await currentFamilyOf(auth.userId, rawToken)) === familyId;

  await inAuthTransaction(auth.tenantId, async ({ db }) => {
    const revoked = await db.refreshToken.updateMany({ where: { userId: auth.userId, familyId, revokedAt: null }, data: { revokedAt: now } });
    // Another person's session id is "not found", exactly like one that does not exist.
    if (revoked.count === 0) throw new AppError(404, "NOT_FOUND", "Session not found");
    await writeAudit(db, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: "session.revoke",
      recordType: "User",
      recordId: auth.userId,
      diff: { scope: { from: null, to: "one" }, sessions: { from: null, to: 1 } },
    });
  });
  return { wasCurrent };
};

/** "Sign out everywhere": every session, this one included. */
export const revokeAllSessions = async (auth: AccessTokenPayload): Promise<void> => {
  const now = new Date();
  await inAuthTransaction(auth.tenantId, async ({ db }) => {
    const revoked = await db.refreshToken.updateMany({ where: { userId: auth.userId, revokedAt: null }, data: { revokedAt: now } });
    await writeAudit(db, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: "session.revoke",
      recordType: "User",
      recordId: auth.userId,
      diff: { scope: { from: null, to: "all" }, sessions: { from: null, to: revoked.count } },
    });
  });
};

// ─── Passwords ───────────────────────────────────────────────────────────────────────────────

export const changePassword = async (auth: AccessTokenPayload, input: ChangePasswordInput, rawToken: string | undefined): Promise<void> => {
  const user = await platformPrisma.user.findUnique({
    where: { id: auth.userId },
    include: { employee: { select: { name: true } } },
  });
  if (!user || user.status === "disabled") throw unauthorized("Session expired");

  // A 400 on the field, not a 401: a 401 would send the browser to refresh and then to /login.
  if (!(await bcrypt.compare(input.currentPassword, user.password))) {
    throw new AppError(400, "VALIDATION_ERROR", "Your current password is not correct", "currentPassword");
  }
  if (input.newPassword === input.currentPassword) {
    throw new AppError(400, "VALIDATION_ERROR", "Choose a password different from your current one", "newPassword");
  }
  await assertPasswordAllowed(input.newPassword, { email: user.email, name: personName(user) }, "newPassword");

  const hash = await bcrypt.hash(input.newPassword, PASSWORD_SALT_ROUNDS);
  const keep = await currentFamilyOf(user.id, rawToken);
  const now = new Date();

  await inAuthTransaction(user.tenantId, async (scope) => {
    await scope.db.user.update({ where: { id: user.id }, data: { password: hash, failedLogins: 0, lockedUntil: null } });
    // Every other device is signed out; this one stays, because the person just proved they are at it.
    await scope.db.refreshToken.updateMany({
      where: { userId: user.id, revokedAt: null, ...(keep ? { NOT: { familyId: keep } } : {}) },
      data: { revokedAt: now },
    });
    await writeAudit(scope.db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "auth.password_change",
      recordType: "User",
      recordId: user.id,
    });
    await sendAccountNotice(scope, user, "Your password was changed");
  });
};

type LinkedUser = Prisma.PasswordResetTokenGetPayload<{ include: { user: { include: { employee: { select: { name: true } } } } } }>;

/** The link row for a token from an email, or a "link invalid" field error — one message for unknown, spent, expired and wrong-kind. */
const findUsableLink = async (token: string, purpose: "reset" | "invite"): Promise<LinkedUser> => {
  const link = await platformPrisma.passwordResetToken.findUnique({
    where: { tokenHash: hashLinkToken(token) },
    include: { user: { include: { employee: { select: { name: true } } } } },
  });
  if (!link || link.purpose !== purpose || link.usedAt || link.expiresAt <= new Date() || link.user.status === "disabled") throw invalidLink();
  return link;
};

/** Spends the link. The conditional update is the single-use guarantee: of two requests with the same link, one wins. */
const spendLink = async (db: Prisma.TransactionClient, link: LinkedUser, now: Date): Promise<void> => {
  const spent = await db.passwordResetToken.updateMany({
    where: { id: link.id, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (spent.count !== 1) throw invalidLink();
  // Any other open link for this person (the other kind, or an older one) ends with it.
  await db.passwordResetToken.updateMany({ where: { userId: link.userId, usedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now } });
};

/**
 * Sets a new password from a reset link (PLT-008): single use, ends every session, clears any lock, and tells the person
 * and HR. A weak or breached password is refused WITHOUT spending the link, so the person can try again.
 */
export const resetPassword = async (input: ResetPasswordInput): Promise<void> => {
  const link = await findUsableLink(input.token, "reset");
  const { user } = link;
  await assertPasswordAllowed(input.password, { email: user.email, name: personName(user) });

  const hash = await bcrypt.hash(input.password, PASSWORD_SALT_ROUNDS);
  const now = new Date();

  await inAuthTransaction(user.tenantId, async (scope) => {
    await spendLink(scope.db, link, now);
    await scope.db.user.update({ where: { id: user.id }, data: { password: hash, failedLogins: 0, lockedUntil: null } });
    await scope.db.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } });
    await writeAudit(scope.db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "auth.password_reset",
      recordType: "User",
      recordId: user.id,
    });
    await sendAccountNotice(scope, user, "Your password was reset");
    await notifyHrOfReset(scope, user);
  });
};

/** Sets the first password from an invite link and activates the account (`invited` → `active`). */
export const acceptInvite = async (input: AcceptInviteInput): Promise<void> => {
  const link = await findUsableLink(input.token, "invite");
  const { user } = link;
  await assertPasswordAllowed(input.password, { email: user.email, name: personName(user) });

  const hash = await bcrypt.hash(input.password, PASSWORD_SALT_ROUNDS);
  const now = new Date();

  await inAuthTransaction(user.tenantId, async (scope) => {
    await spendLink(scope.db, link, now);
    await scope.db.user.update({
      where: { id: user.id },
      data: { password: hash, status: "active", failedLogins: 0, lockedUntil: null },
    });
    await writeAudit(scope.db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "auth.invite_accept",
      recordType: "User",
      recordId: user.id,
      diff: { status: { from: user.status, to: "active" } },
    });
  });
};

/**
 * Starts recovery for an email. Answers nothing about whether the account exists (the route always says the same
 * thing). An active account gets a reset link; an invited one, which has no password to forget, gets a fresh invite
 * link instead — this is also how a first Tenant Admin whose invite was lost gets back in. A disabled account, an
 * unknown email and a platform admin (no tenant, so no way to send an email yet) get nothing.
 */
export const requestPasswordReset = async (email: string): Promise<void> => {
  const user = await findLoginUser(email);
  if (!user || user.status === "disabled" || !user.tenantId) return;

  await inAuthTransaction(user.tenantId, async (scope) => {
    const purpose = user.status === "invited" ? "invite" : "reset";
    // A cap per account, counted in the database so it holds across instances. Silent, like everything else here.
    const recent = await scope.db.passwordResetToken.count({
      where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 60 * MINUTE_MS) } },
    });
    if (recent >= MAX_LINKS_PER_HOUR) return;
    await sendAuthLink(scope, user, purpose);
    await writeAudit(scope.db, {
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: purpose === "invite" ? "auth.invite_resend" : "auth.password_reset_request",
      recordType: "User",
      recordId: user.id,
    });
  });
};

/** What the web app needs to know about the second factor: has one, needs one, and is stuck until it has one. */
const sessionMfaOf = (state: MfaState): SessionMfa => ({
  enrolled: state.enrolled,
  required: state.required,
  enrollmentRequired: isEnrollmentBlocking(state),
});

// ─── Who am I ────────────────────────────────────────────────────────────────────────────────

export const getSession = async (auth: AccessTokenPayload) => {
  const user = await platformPrisma.user.findUnique({
    where: { id: auth.userId },
    include: { tenant: true, employee: true },
  });

  if (!user || user.status === "disabled") {
    throw new AppError(401, "UNAUTHORIZED", "Session expired");
  }

  const tenantModules = user.tenantId
    ? await platformPrisma.tenantModule.findMany({ where: { tenantId: user.tenantId } })
    : [];
  // Effective status (same helper as withTenant), so the sidebar and the API never disagree.
  const now = new Date();
  const enabledModules = tenantModules
    .filter((tenantModule) =>
      isModuleUsable(
        deriveModuleStatus(
          { status: tenantModule.status as SubStatus, endsAt: tenantModule.endsAt, graceDays: tenantModule.graceDays },
          now,
        ),
      ),
    )
    .map((tenantModule) => tenantModule.moduleCode);

  // Resolved inside the tenant context, not through `platformPrisma`, so row-level security applies to
  // the role reads like every other tenant read (spec 26a). A platform admin has no tenant, hence no roles — but they
  // always need a second factor (spec 32), so their state comes from the platform client.
  let permissions: ReturnType<typeof permissionsOf> = {};
  let mfaState: MfaState;
  let joining: SessionJoining | undefined;
  // Decision OWN-1: the organization owner is not an employee — the session carries no employee record, code or joining
  // state for them, so no self-service screen is offered (the API refuses those routes as well: `access.employeeId` is
  // null for the owner). Read from the tenant row, never from the role.
  const owner = user.tenant?.ownerUserId === user.id;
  const employeeId = owner ? null : user.employeeId;
  if (user.tenantId) {
    const resolved = await runWithTenantContext(user.tenantId, () =>
      tenantTransaction(async (tx) => ({
        access: await loadAccess(tx, { id: user.id, employeeId: user.employeeId }),
        mfa: await tenantMfaState(tx, user.id),
        // Spec 46: the web mirrors the API's pre-joining restriction from this.
        joining: employeeId ? await joiningAccessFor(tx, user.tenantId!, employeeId) : undefined,
      })),
    );
    permissions = permissionsOf(resolved.access);
    mfaState = resolved.mfa;
    joining = resolved.joining;
  } else {
    mfaState = await platformMfaState(user.id);
  }

  return {
    user: {
      id: user.id,
      name: owner ? (user.name ?? personName(user)) : personName(user),
      email: user.email,
      role: user.role,
      status: user.status,
      tenantId: user.tenantId,
      owner,
      employeeId,
      employeeName: owner ? null : (user.employee?.name ?? null),
      employeeCode: owner ? null : (user.employee?.code ?? null),
      permissions,
      mfa: sessionMfaOf(mfaState),
      // Only a restricted joiner carries it; everyone else's session is exactly as before (absent means "full").
      ...(joining && joining.state !== "full" ? { joining } : {}),
    },
    tenant: user.tenant
      ? {
          id: user.tenant.id,
          name: user.tenant.name,
          slug: user.tenant.slug,
          timezone: user.tenant.timezone,
        }
      : null,
    enabledModules,
  };
};

/**
 * The body of a successful sign-in: who signed in and into which tenant, from the same read as `/me` so the two never
 * disagree. `permissions` and `enabledModules` stay in `/me`, which is re-read on every page load. A restricted session
 * (two-factor required, not set up) is visible here as `user.mfa.enrollmentRequired`.
 */
export const signInSummary = async (auth: AccessTokenPayload): Promise<SignInResponse> => {
  const { user, tenant } = await getSession(auth);
  const { permissions: _permissions, ...identity } = user;
  return { ok: true, mfaRequired: false, user: identity, tenant };
};
