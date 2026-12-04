// Spec 31 — password policy, lockout, idle timeout, sessions, recovery and invites, against a real Postgres and the
// whole Express stack (PLT-002 password part, PLT-003, PLT-008, NT-05).
//
// Every request here comes from one address, far more often than a person would, so the per-IP limits are raised for this
// file (and one test lowers them to prove they trip). The per-EMAIL sign-in limit is left alone: it must stay above the five
// failures that lock an account. Most tests start from a session row written straight to the database (`startSession`).
import { createHash, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "@hrms/shared";
import { setBreachedPasswordChecker } from "../lib/auth/password-check.js";
import { rateLimits } from "../middleware/rate-limit.js";
import { generateFamilyId, generateRefreshToken, hashRefreshToken } from "../lib/tokens.js";
import { deliverEmail } from "../modules/notifications/email-job.js";
import type { EmailMessage, EmailProvider } from "../lib/notify/email-provider.js";
import { cleanupCreated, createPlatformAdmin, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, setCookieValues, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const PASSWORD = "Correct-Horse-9";
const NEW_PASSWORD = "a-brand-new-passphrase-7";
const rand = (): string => randomBytes(4).toString("hex");

const captureProvider = (): EmailProvider & { sent: EmailMessage[] } => {
  const sent: EmailMessage[] = [];
  return {
    name: "capture",
    sent,
    send: async (message) => {
      sent.push(message);
      return { providerMessageId: `capture-${sent.length}` };
    },
  };
};

/** The `?token=` value in an email — 64 hex characters. */
const tokenIn = (text: string): string => {
  const match = /token=([0-9a-f]{64})/.exec(text);
  expect(match, `no link in:\n${text}`).not.toBeNull();
  return match![1]!;
};

const withoutCorrelationId = ({ error: { correlationId: _ignored, ...error } }: ErrorBody & { error: { correlationId?: string } }) => ({ error });

describe("spec 31 auth hardening", () => {
  let server: TestServer;
  let anonymous: ApiClient;
  let tenant: TestTenant;
  let admin: TestUser;
  let hr: TestUser;
  let adminClient: ApiClient;

  const defaultLimits = { ...rateLimits };

  beforeAll(async () => {
    Object.assign(rateLimits, { loginIp: 10_000, forgotIp: 10_000, forgotEmail: 10_000, linkIp: 10_000 });
    server = await startTestServer();
    anonymous = createClient(server.baseUrl);
    tenant = await createTenant();
    ({ user: admin } = await createUser(tenant, Role.TenantAdmin));
    ({ user: hr } = await createUser(tenant, Role.Hr));
    adminClient = createClient(server.baseUrl, tokenFor(admin));
  });

  afterEach(() => {
    setBreachedPasswordChecker(null);
  });

  afterAll(async () => {
    Object.assign(rateLimits, defaultLimits);
    await server?.close();
    await cleanupCreated();
  });

  /** A live session for `user`, written directly: no sign-in, so no rate limit. */
  const startSession = async (
    user: { id: string; tenantId: string | null; role: Role },
    options: { userAgent?: string; ip?: string; lastUsedAt?: Date; familyId?: string } = {},
  ) => {
    const raw = generateRefreshToken();
    const familyId = options.familyId ?? generateFamilyId();
    const lastUsedAt = options.lastUsedAt ?? new Date();
    await ownerPrisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashRefreshToken(raw),
        familyId,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        createdAt: lastUsedAt,
        lastUsedAt,
        userAgent: options.userAgent ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        ip: options.ip ?? "203.0.113.7",
      },
    });
    const access = tokenFor({ id: user.id, tenantId: user.tenantId, role: user.role }).cookie;
    return { raw, familyId, refresh: `refresh_token=${raw}`, cookie: `${access}; refresh_token=${raw}`, access };
  };

  /** Sends every queued NT-05 email for `userId` through a capturing provider and returns what was sent. */
  const sendEmails = async (user: { id: string; tenantId: string | null }) => {
    const provider = captureProvider();
    const deliveries = await ownerPrisma.notificationDelivery.findMany({
      where: { status: { in: ["queued", "failed"] }, notification: { userId: user.id } },
      orderBy: { createdAt: "asc" },
    });
    for (const delivery of deliveries) {
      await inTenant(user.tenantId!, () => deliverEmail(delivery.id, { attempt: 1, maxAttempts: 5 }, provider));
    }
    return provider.sent;
  };

  const forgot = (email: string) => anonymous.post<{ ok: boolean }>("/api/auth/forgot-password", { email });

  const newUser = async (options: { password?: string; status?: "active" | "invited" | "disabled"; role?: Role } = {}) =>
    (await createUser(tenant, options.role ?? Role.Employee, { password: options.password ?? PASSWORD, status: options.status })).user;

  // ── 1 ── PLT-002 passwords ───────────────────────────────────────────────────────────────────
  describe("PLT-002 password policy at reset, change and accept-invite", () => {
    const requestResetLink = async (user: TestUser): Promise<string> => {
      expect((await forgot(user.email)).status).toBe(200);
      const [email] = await sendEmails(user);
      return tokenIn(email!.text);
    };

    it("rejects 11 characters, accepts 12, and the rejected try does not spend the link", async () => {
      const user = await newUser();
      const token = await requestResetLink(user);

      const short = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token, password: "a1b2c3d4e5f" });
      expect(short.status).toBe(400);
      expect(short.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "password", message: "Use at least 12 characters" });

      const ok = await anonymous.post("/api/auth/reset-password", { token, password: "a1b2c3d4e5f6" });
      expect(ok.status, ok.text).toBe(200);
    });

    it("rejects a breached password with the reason, leaves the link usable, and asks the checker only about a password that passed the cheap checks", async () => {
      const user = await newUser();
      const token = await requestResetLink(user);
      const isBreached = vi.fn(async (password: string) => password === "known-breached-pass");
      setBreachedPasswordChecker({ isBreached });

      const breached = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token, password: "known-breached-pass" });
      expect(breached.status).toBe(400);
      expect(breached.body.error).toMatchObject({ field: "password", message: expect.stringMatching(/data breach/) });
      expect(isBreached).toHaveBeenCalledWith("known-breached-pass");

      expect((await anonymous.post("/api/auth/reset-password", { token, password: NEW_PASSWORD })).status).toBe(200);
    });

    it("with the breach service down, fails open by default: the password is accepted and a warning is logged without the password", async () => {
      const user = await newUser();
      const token = await requestResetLink(user);
      setBreachedPasswordChecker({
        isBreached: async () => {
          throw new Error("getaddrinfo ENOTFOUND api.pwnedpasswords.com");
        },
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const response = await anonymous.post("/api/auth/reset-password", { token, password: NEW_PASSWORD });
        expect(response.status, response.text).toBe(200);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]?.[0])).toMatch(/breached-password check unavailable/);
        expect(String(warn.mock.calls[0]?.[0])).not.toContain(NEW_PASSWORD);
      } finally {
        warn.mockRestore();
      }
    });

    it("rejects the person's own email as a password", async () => {
      const user = await newUser();
      const token = await requestResetLink(user);
      const response = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token, password: user.email });
      expect(response.status).toBe(400);
      expect(response.body.error.message).toMatch(/email address or name/);
    });

    it("change-password applies the same rules, on the newPassword field, and a wrong current password is a 400 (not a 401 that would log the browser out)", async () => {
      const user = await newUser();
      const session = await startSession(user);
      const client = createClient(server.baseUrl);

      const weak = await client.post<ErrorBody>("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "short" }, { cookie: session.cookie });
      expect(weak.status).toBe(400);
      expect(weak.body.error).toMatchObject({ field: "newPassword" });

      const wrong = await client.post<ErrorBody>("/api/auth/change-password", { currentPassword: "not-my-password", newPassword: NEW_PASSWORD }, { cookie: session.cookie });
      expect(wrong.status).toBe(400);
      expect(wrong.body.error).toMatchObject({ field: "currentPassword" });

      const same = await client.post<ErrorBody>("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: PASSWORD }, { cookie: session.cookie });
      expect(same.status).toBe(400);
      expect(same.body.error).toMatchObject({ field: "newPassword" });
    });
  });

  // ── 2 ── lockout ─────────────────────────────────────────────────────────────────────────────
  describe("PLT-002 lockout", () => {
    const login = (email: string, password: string) => anonymous.post<ErrorBody>("/api/auth/login", { email, password });
    const GENERIC = "Invalid email or password";

    it("five bad sign-ins lock the account; the sixth, with the RIGHT password, still fails with the generic message; the user is emailed; the lock and failures are audited", async () => {
      const user = await newUser();

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const response = await login(user.email, "wrong-password-here");
        expect(response.status).toBe(401);
        expect(response.body.error.message).toBe(GENERIC);
      }

      const locked = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(locked.lockedUntil).not.toBeNull();
      expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
      expect(locked.lockedUntil!.getTime()).toBeLessThan(Date.now() + 16 * 60_000);
      expect(locked.failedLogins).toBe(0);

      const sixth = await login(user.email, PASSWORD);
      expect(sixth.status).toBe(401);
      expect(sixth.body.error.message).toBe(GENERIC);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);

      // Same answer as a wrong password: nothing says "locked".
      const wrong = await login(user.email, "wrong-password-here");
      expect(withoutCorrelationId(sixth.body)).toEqual(withoutCorrelationId(wrong.body));

      const rows = await ownerPrisma.auditLog.findMany({ where: { recordType: "User", recordId: user.id, action: { startsWith: "auth." } }, orderBy: { createdAt: "asc" } });
      const actions = rows.map((row) => row.action);
      expect(actions.filter((action) => action === "auth.login_failed")).toHaveLength(7);
      expect(actions.filter((action) => action === "auth.lockout")).toHaveLength(1);
      expect(rows.filter((row) => row.action === "auth.login_failed").map((row) => (row.diff as { reason: { to: string } }).reason.to)).toEqual([
        "bad_password",
        "bad_password",
        "bad_password",
        "bad_password",
        "bad_password",
        "locked",
        "locked",
      ]);
      const lockout = rows.find((row) => row.action === "auth.lockout")!;
      expect(lockout.diff).toMatchObject({ failedAttempts: { to: 5 } });
      expect(lockout.actorUserId).toBe(user.id);
      expect(lockout.ip).toBeTruthy();

      // NT-05: exactly one email about the lock, mandatory, with no link in it.
      const emails = await sendEmails(user);
      expect(emails).toHaveLength(1);
      expect(emails[0]!.to).toBe(user.email);
      expect(emails[0]!.text).toMatch(/locked after 5 failed sign-in attempts/);
      expect(emails[0]!.text).toMatch(/15 minutes/);
      expect(emails[0]!.text).not.toMatch(/token=/);
    });

    it("after the lock period the right password works, and a successful sign-in resets the counter", async () => {
      const user = await newUser();
      await ownerPrisma.user.update({ where: { id: user.id }, data: { failedLogins: 3, lockedUntil: new Date(Date.now() - 1000) } });

      const response = await login(user.email, PASSWORD);
      expect(response.status, response.text).toBe(200);
      expect(setCookieValues(response.headers).refresh_token).toBeTruthy();

      const after = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after).toMatchObject({ failedLogins: 0, lockedUntil: null });
      expect(after.lastSignIn).not.toBeNull();
      const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: user.id, action: "auth.login" } });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.diff).toEqual({ method: { from: null, to: "password" } });
    });

    it("failures that are not consecutive do not add up: a success in between starts the count again", async () => {
      const user = await newUser();
      for (let i = 0; i < 4; i += 1) expect((await login(user.email, "wrong-password-here")).status).toBe(401);
      expect((await login(user.email, PASSWORD)).status).toBe(200);
      for (let i = 0; i < 4; i += 1) expect((await login(user.email, "wrong-password-here")).status).toBe(401);

      const row = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.lockedUntil).toBeNull();
      expect(row.failedLogins).toBe(4);
    });

    it("the lock period is the tenant's setting", async () => {
      const own = await createTenant();
      const { user: ownAdmin } = await createUser(own, Role.TenantAdmin);
      const { user } = await createUser(own, Role.Employee, { password: PASSWORD });

      const set = await createClient(server.baseUrl, tokenFor(ownAdmin)).request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 2, idleTimeoutMinutes: 30, maxDelegationDays: 30 } });
      expect(set.status, set.text).toBe(200);

      for (let attempt = 0; attempt < 5; attempt += 1) await login(user.email, "wrong-password-here");

      const row = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 60_000);
      expect(row.lockedUntil!.getTime()).toBeLessThan(Date.now() + 3 * 60_000);
    });

    it("a locked user can still recover: the reset link works, clears the lock and the counter", async () => {
      const user = await newUser();
      await ownerPrisma.user.update({ where: { id: user.id }, data: { failedLogins: 2, lockedUntil: new Date(Date.now() + 10 * 60_000) } });

      expect((await forgot(user.email)).status).toBe(200);
      const [email] = await sendEmails(user);
      const reset = await anonymous.post("/api/auth/reset-password", { token: tokenIn(email!.text), password: NEW_PASSWORD });
      expect(reset.status, reset.text).toBe(200);

      expect(await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ failedLogins: 0, lockedUntil: null });
    });

    it("an unknown email gets the same answer and writes no audit row (there is nobody to name)", async () => {
      const before = await ownerPrisma.auditLog.count({ where: { action: "auth.login_failed" } });
      const unknown = await login(`nobody-${rand()}@nowhere.test.example`, "whatever-password");
      expect(unknown.status).toBe(401);
      expect(unknown.body.error.message).toBe(GENERIC);
      expect(await ownerPrisma.auditLog.count({ where: { action: "auth.login_failed" } })).toBe(before);
    });
  });

  // ── 3 ── idle timeout ────────────────────────────────────────────────────────────────────────
  describe("PLT-003 idle timeout", () => {
    it("a refresh after the idle window is refused and the whole session is revoked; within the window it rotates and stamps lastUsedAt", async () => {
      const user = await newUser();
      // Default window: 30 minutes.
      const stale = await startSession(user, { lastUsedAt: new Date(Date.now() - 45 * 60_000) });
      const fresh = await startSession(user, { lastUsedAt: new Date(Date.now() - 10 * 60_000) });

      const refused = await anonymous.post<ErrorBody>("/api/auth/refresh", undefined, { cookie: stale.refresh });
      expect(refused.status).toBe(401);
      expect(await ownerPrisma.refreshToken.count({ where: { familyId: stale.familyId, revokedAt: null } })).toBe(0);

      const before = Date.now();
      const rotated = await anonymous.post("/api/auth/refresh", undefined, { cookie: fresh.refresh });
      expect(rotated.status, rotated.text).toBe(200);
      const next = await ownerPrisma.refreshToken.findFirstOrThrow({ where: { familyId: fresh.familyId, revokedAt: null } });
      expect(next.lastUsedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    });

    it("the window is the tenant's setting", async () => {
      const own = await createTenant();
      const { user: ownAdmin } = await createUser(own, Role.TenantAdmin);
      const { user } = await createUser(own, Role.Employee);
      const set = await createClient(server.baseUrl, tokenFor(ownAdmin)).request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 15, idleTimeoutMinutes: 5, maxDelegationDays: 30 } });
      expect(set.status, set.text).toBe(200);

      const eightMinutes = await startSession(user, { lastUsedAt: new Date(Date.now() - 8 * 60_000) });
      expect((await anonymous.post("/api/auth/refresh", undefined, { cookie: eightMinutes.refresh })).status).toBe(401);

      const twoMinutes = await startSession(user, { lastUsedAt: new Date(Date.now() - 2 * 60_000) });
      expect((await anonymous.post("/api/auth/refresh", undefined, { cookie: twoMinutes.refresh })).status).toBe(200);
    });

    it("rejects an out-of-range policy and audits only a real change", async () => {
      const own = await createTenant();
      const { user: ownAdmin } = await createUser(own, Role.TenantAdmin);
      const client = createClient(server.baseUrl, tokenFor(ownAdmin));

      expect((await client.request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 0, idleTimeoutMinutes: 30, maxDelegationDays: 30 } })).status).toBe(400);
      expect((await client.request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 15, idleTimeoutMinutes: 2, maxDelegationDays: 30 } })).status).toBe(400);

      expect((await client.request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 15, idleTimeoutMinutes: 30, maxDelegationDays: 30 } })).status).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: own.id, action: "company.security_policy_update" } })).toBe(0);

      expect((await client.request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 20, idleTimeoutMinutes: 45, maxDelegationDays: 30 } })).status).toBe(200);
      const rows = await ownerPrisma.auditLog.findMany({ where: { tenantId: own.id, action: "company.security_policy_update" } });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.diff).toEqual({ lockoutMinutes: { from: 15, to: 20 }, idleTimeoutMinutes: { from: 30, to: 45 } });
    });
  });

  // ── 4 ── sessions ────────────────────────────────────────────────────────────────────────────
  describe("PLT-003 session list and revoke", () => {
    type SessionsBody = { items: { id: string; device: string; ip: string | null; lastUsedAt: string; current: boolean }[] };

    it("lists the user's live sessions with this device flagged and a readable device name, and never anyone else's", async () => {
      const user = await newUser();
      const other = await newUser();
      const laptop = await startSession(user, { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", ip: "198.51.100.4" });
      const phone = await startSession(user, { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", lastUsedAt: new Date(Date.now() - 5 * 60_000) });
      await startSession(other);
      const idle = await startSession(user, { lastUsedAt: new Date(Date.now() - 3 * 60 * 60_000) });

      const response = await createClient(server.baseUrl).get<SessionsBody>("/api/auth/sessions", { cookie: laptop.cookie });
      expect(response.status, response.text).toBe(200);
      expect(response.body.items.map((item) => item.id)).toEqual([laptop.familyId, phone.familyId]);
      expect(response.body.items.map((item) => item.current)).toEqual([true, false]);
      expect(response.body.items[0]).toMatchObject({ device: "Safari on macOS", ip: "198.51.100.4" });
      expect(response.body.items[1]!.device).toBe("Safari on iOS");
      // Idle past the window = already over, so not listed.
      expect(response.body.items.some((item) => item.id === idle.familyId)).toBe(false);
      expect(JSON.stringify(response.body)).not.toContain("Mozilla");
    });

    it("revoking another device kills it; revoking someone else's session is a 404; revoking this device clears the cookies", async () => {
      const user = await newUser();
      const other = await newUser();
      const here = await startSession(user);
      const there = await startSession(user);
      const theirs = await startSession(other);
      const client = createClient(server.baseUrl);

      const foreign = await client.delete<ErrorBody>(`/api/auth/sessions/${theirs.familyId}`, { cookie: here.cookie });
      expect(foreign.status).toBe(404);
      expect(await ownerPrisma.refreshToken.count({ where: { familyId: theirs.familyId, revokedAt: null } })).toBe(1);

      const revoked = await client.delete<{ ok: boolean; signedOut: boolean }>(`/api/auth/sessions/${there.familyId}`, { cookie: here.cookie });
      expect(revoked.status, revoked.text).toBe(200);
      expect(revoked.body.signedOut).toBe(false);
      expect((await client.post("/api/auth/refresh", undefined, { cookie: there.refresh })).status).toBe(401);
      expect((await client.post("/api/auth/refresh", undefined, { cookie: here.refresh })).status).toBe(200);

      const self = await startSession(user);
      const out = await client.delete<{ signedOut: boolean }>(`/api/auth/sessions/${self.familyId}`, { cookie: self.cookie });
      expect(out.status).toBe(200);
      expect(out.body.signedOut).toBe(true);
      expect(out.headers.getSetCookie().join("\n")).toMatch(/refresh_token=;/);

      const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: user.id, action: "session.revoke" } });
      expect(audit.length).toBe(2);
      expect(audit[0]!.diff).toEqual({ scope: { from: null, to: "one" }, sessions: { from: null, to: 1 } });
    });

    it("'sign out everywhere' ends every session including this one", async () => {
      const user = await newUser();
      const a = await startSession(user);
      const b = await startSession(user);
      const c = await startSession(user);

      const response = await createClient(server.baseUrl).delete("/api/auth/sessions", { cookie: a.cookie });
      expect(response.status, response.text).toBe(200);

      for (const session of [a, b, c]) {
        expect((await createClient(server.baseUrl).post("/api/auth/refresh", undefined, { cookie: session.refresh })).status).toBe(401);
      }
      expect(await ownerPrisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
      const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: user.id, action: "session.revoke" } });
      expect(audit.diff).toEqual({ scope: { from: null, to: "all" }, sessions: { from: null, to: 3 } });
    });

    it("an admin with settings:manage can sign another user out of everything (audited with the admin as actor); a user in another tenant is a 404", async () => {
      const user = await newUser();
      await startSession(user);
      await startSession(user);
      const foreignTenant = await createTenant();
      const { user: foreigner } = await createUser(foreignTenant, Role.Employee);
      const foreignSession = await startSession(foreigner);

      const response = await adminClient.delete<{ revoked: number }>(`/api/settings/users/${user.id}/sessions`);
      expect(response.status, response.text).toBe(200);
      expect(response.body.revoked).toBe(2);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
      // Not disabled: signing out is not a lock-out.
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe("active");
      const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: user.id, action: "session.revoke" } });
      expect(audit.actorUserId).toBe(admin.id);

      expect((await adminClient.delete(`/api/settings/users/${foreigner.id}/sessions`)).status).toBe(404);
      expect(await ownerPrisma.refreshToken.count({ where: { familyId: foreignSession.familyId, revokedAt: null } })).toBe(1);

      // Not for everyone: an ordinary employee may not.
      const plain = await newUser();
      expect((await createClient(server.baseUrl, tokenFor(plain)).delete(`/api/settings/users/${user.id}/sessions`)).status).toBe(403);
    });

    it("works for a platform admin too (no tenant)", async () => {
      const platform = await createPlatformAdmin();
      const session = await startSession(platform);
      const client = createClient(server.baseUrl);

      const list = await client.get<SessionsBody>("/api/auth/sessions", { cookie: session.cookie });
      expect(list.status, list.text).toBe(200);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0]!.current).toBe(true);
      expect((await client.delete("/api/auth/sessions", { cookie: session.cookie })).status).toBe(200);
    });

    it("sign-out now actually revokes the session: the refresh cookie reaches /logout", async () => {
      const user = await newUser();
      const session = await startSession(user);

      const response = await createClient(server.baseUrl).post("/api/auth/logout", undefined, { cookie: session.cookie });
      expect(response.status).toBe(200);
      expect(await ownerPrisma.refreshToken.count({ where: { familyId: session.familyId, revokedAt: null } })).toBe(0);
    });

    it("the refresh cookie is scoped to /api/auth (so sign-out and the list can see it) and the old narrow cookie is cleared", async () => {
      const user = await newUser({ password: PASSWORD });
      const response = await anonymous.post("/api/auth/login", { email: user.email, password: PASSWORD });
      expect(response.status, response.text).toBe(200);
      const lines = response.headers.getSetCookie();
      expect(lines.some((line) => /^refresh_token=[0-9a-f]{20,};.*Path=\/api\/auth(;|$)/.test(line))).toBe(true);
      expect(lines.some((line) => /^refresh_token=;.*Path=\/api\/auth\/refresh(;|$)/.test(line))).toBe(true);
    });
  });

  // ── 5 + 6 ── recovery ────────────────────────────────────────────────────────────────────────
  describe("PLT-008 account recovery", () => {
    it("forgot-password answers identically for a real and a fake email", async () => {
      const user = await newUser();
      const real = await forgot(user.email);
      const fake = await forgot(`nobody-${rand()}@nowhere.test.example`);
      const disabled = await forgot((await newUser({ status: "disabled" })).email);

      expect(real.status).toBe(200);
      expect(fake.status).toBe(200);
      expect(disabled.status).toBe(200);
      expect(real.body).toEqual(fake.body);
      expect(real.text).toBe(fake.text);
      expect(disabled.text).toBe(fake.text);
      // …and only the real, active account was emailed.
      expect(await ownerPrisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
    });

    it("rejects a malformed email as a 400 (it says nothing about accounts)", async () => {
      expect((await anonymous.post("/api/auth/forgot-password", { email: "not-an-email" })).status).toBe(400);
    });

    it("the emailed link works once; a stored row never holds the token; a second request invalidates the first link", async () => {
      const user = await newUser();

      await forgot(user.email);
      const [first] = await sendEmails(user);
      const firstToken = tokenIn(first!.text);
      expect(first!.subject).toMatch(/Your account/);
      expect(first!.text).toMatch(/expires in 1 hour/);
      expect(first!.text).toContain(`/reset-password?token=${firstToken}`);

      // The link is in the email only: not in the stored notice, its data, the delivery log or the job payload.
      const row = await ownerPrisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
      expect(row.tokenHash).toBe(createHash("sha256").update(firstToken).digest("hex"));
      expect(row.tokenHash).not.toBe(firstToken);
      const notices = await ownerPrisma.notification.findMany({ where: { userId: user.id } });
      const jobs = await ownerPrisma.job.findMany({ where: { tenantId: tenant.id, type: "notification.email" } });
      const deliveries = await ownerPrisma.notificationDelivery.findMany({ where: { notification: { userId: user.id } } });
      expect(JSON.stringify([notices, jobs.filter((job) => JSON.stringify(job.payload).includes(deliveries[0]!.id)), deliveries])).not.toContain(firstToken);

      // A second request ends the first link.
      await forgot(user.email);
      const [second] = await sendEmails(user);
      const secondToken = tokenIn(second!.text);
      expect(secondToken).not.toBe(firstToken);
      const stale = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token: firstToken, password: NEW_PASSWORD });
      expect(stale.status).toBe(400);
      expect(stale.body.error).toMatchObject({ field: "token", message: expect.stringMatching(/invalid or has expired/) });

      // The newer one works once.
      expect((await anonymous.post("/api/auth/reset-password", { token: secondToken, password: NEW_PASSWORD })).status).toBe(200);
      expect((await anonymous.post("/api/auth/reset-password", { token: secondToken, password: "another-new-passphrase-8" })).status).toBe(400);
    });

    it("an email that was never sent because its link was replaced in the meantime is not sent at all", async () => {
      const user = await newUser();
      await forgot(user.email);
      await forgot(user.email);

      const emails = await sendEmails(user);
      expect(emails).toHaveLength(1);
      const dead = await ownerPrisma.notificationDelivery.count({ where: { status: "dead", notification: { userId: user.id } } });
      expect(dead).toBe(1);
    });

    it("an expired link is refused", async () => {
      const user = await newUser();
      await forgot(user.email);
      const [email] = await sendEmails(user);
      await ownerPrisma.passwordResetToken.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const response = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token: tokenIn(email!.text), password: NEW_PASSWORD });
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("token");
    });

    it("a made-up token, and an invite link used as a reset link, are refused the same way", async () => {
      const made = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token: "0".repeat(64), password: NEW_PASSWORD });
      expect(made.status).toBe(400);
      expect(made.body.error.message).toMatch(/invalid or has expired/);

      const invited = await newUser({ status: "invited" });
      await forgot(invited.email); // an invited account gets an INVITE link
      const [email] = await sendEmails(invited);
      expect(email!.text).toContain("/accept-invite?token=");
      const wrongKind = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token: tokenIn(email!.text), password: NEW_PASSWORD });
      expect(wrongKind.status).toBe(400);
    });

    it("no more than five links an hour are issued to one account, and the 6th request still answers 200", async () => {
      const user = await newUser();
      for (let i = 0; i < 7; i += 1) expect((await forgot(user.email)).status).toBe(200);
      expect(await ownerPrisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(5);
    });

    it("the reset revokes every session, notifies the user AND HR, audits it, and the new password works", async () => {
      const user = await newUser({ password: PASSWORD });
      const one = await startSession(user);
      const two = await startSession(user);
      await forgot(user.email);
      const [email] = await sendEmails(user);

      const response = await anonymous.post("/api/auth/reset-password", { token: tokenIn(email!.text), password: NEW_PASSWORD });
      expect(response.status, response.text).toBe(200);

      for (const session of [one, two]) {
        expect((await anonymous.post("/api/auth/refresh", undefined, { cookie: session.refresh })).status).toBe(401);
      }

      // Told: the person, and HR (the HR Admin of this tenant), but not an unrelated employee.
      const confirmation = await sendEmails(user);
      expect(confirmation).toHaveLength(1);
      expect(confirmation[0]!.text).toMatch(/Your password was reset/);
      const hrEmails = await sendEmails(hr);
      expect(hrEmails.length).toBeGreaterThanOrEqual(1);
      expect(hrEmails.at(-1)!.text).toContain(`${user.email}) was reset`);
      expect(hrEmails.at(-1)!.text).not.toMatch(/token=/);
      const bystander = await newUser();
      expect(await ownerPrisma.notification.count({ where: { userId: bystander.id } })).toBe(0);

      const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: user.id, action: { in: ["auth.password_reset_request", "auth.password_reset"] } }, orderBy: { createdAt: "asc" } });
      expect(audit.map((row) => row.action)).toEqual(["auth.password_reset_request", "auth.password_reset"]);

      // And it actually changed: the old password fails, the new one signs in. (Two sign-ins of this file's budget.)
      const old = await anonymous.post<ErrorBody>("/api/auth/login", { email: user.email, password: PASSWORD });
      expect(old.status).toBe(401);
      const fresh = await anonymous.post("/api/auth/login", { email: user.email, password: NEW_PASSWORD });
      expect(fresh.status, fresh.text).toBe(200);
    });

    it("rate limits asking: per email, and the 429 is the same for an address with no account", async () => {
      const user = await newUser();
      const ghost = `ghost-${rand()}@nowhere.test.example`;
      Object.assign(rateLimits, { forgotEmail: 2 });
      try {
        for (const email of [user.email, ghost]) {
          expect((await forgot(email)).status).toBe(200);
          expect((await forgot(email)).status).toBe(200);
          const third = await anonymous.post<ErrorBody>("/api/auth/forgot-password", { email });
          expect(third.status).toBe(429);
          expect(third.body.error.code).toBe("TOO_MANY_REQUESTS");
        }
      } finally {
        Object.assign(rateLimits, { forgotEmail: 10_000 });
      }
    });

    it("a platform admin asking for a reset gets the same 200 and nothing is stored (no tenant to send the email from yet)", async () => {
      const platform = await createPlatformAdmin({ password: PASSWORD });
      const response = await forgot(platform.email);
      expect(response.status).toBe(200);
      expect(await ownerPrisma.passwordResetToken.count({ where: { userId: platform.id } })).toBe(0);
    });

    it("change-password signs out every OTHER device and keeps this one", async () => {
      const user = await newUser();
      const here = await startSession(user);
      const there = await startSession(user);

      const response = await createClient(server.baseUrl).post("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie: here.cookie });
      expect(response.status, response.text).toBe(200);

      expect(await ownerPrisma.refreshToken.count({ where: { familyId: here.familyId, revokedAt: null } })).toBe(1);
      expect(await ownerPrisma.refreshToken.count({ where: { familyId: there.familyId, revokedAt: null } })).toBe(0);
      const emails = await sendEmails(user);
      expect(emails.map((message) => message.text).join("\n")).toMatch(/Your password was changed/);
      expect((await ownerPrisma.auditLog.findMany({ where: { recordId: user.id, action: "auth.password_change" } })).length).toBe(1);
    });
  });

  // ── 7 ── invites ─────────────────────────────────────────────────────────────────────────────
  describe("PLT-008 invites", () => {
    const invite = async (email: string) => adminClient.post<{ item: { id: string; status: string } }>("/api/settings/users", { name: "Invited Person", email, role: "employee" });

    it("an invited user opens the link, sets a password, becomes active and can sign in", async () => {
      const email = `invitee-${rand()}@invite.test.example`;
      const created = await invite(email);
      expect(created.status, created.text).toBe(201);
      expect(created.body.item.status).toBe("invited");
      const invitee = { id: created.body.item.id, tenantId: tenant.id };

      // Until then the account cannot be signed in to: the stored password is an unusable placeholder.
      expect((await anonymous.post("/api/auth/login", { email, password: NEW_PASSWORD })).status).toBe(401);

      const [mail] = await sendEmails(invitee);
      expect(mail!.to).toBe(email);
      expect(mail!.text).toMatch(/An account was created for you/);
      expect(mail!.text).toMatch(/expires in 7 days/);
      const token = tokenIn(mail!.text);
      expect(mail!.text).toContain(`/accept-invite?token=${token}`);

      const accepted = await anonymous.post("/api/auth/accept-invite", { token, password: NEW_PASSWORD });
      expect(accepted.status, accepted.text).toBe(200);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: invitee.id } })).status).toBe("active");

      const signedIn = await anonymous.post("/api/auth/login", { email, password: NEW_PASSWORD });
      expect(signedIn.status, signedIn.text).toBe(200);

      // Single use.
      expect((await anonymous.post("/api/auth/accept-invite", { token, password: "another-new-passphrase-8" })).status).toBe(400);
      const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: invitee.id, action: { in: ["user.invite", "auth.invite_accept"] } }, orderBy: { createdAt: "asc" } });
      expect(audit.map((row) => row.action)).toEqual(["user.invite", "auth.invite_accept"]);
      expect(audit[1]!.diff).toEqual({ status: { from: "invited", to: "active" } });
    });

    it("an expired invite link is refused", async () => {
      const email = `invitee-${rand()}@invite.test.example`;
      const created = await invite(email);
      const [mail] = await sendEmails({ id: created.body.item.id, tenantId: tenant.id });
      await ownerPrisma.passwordResetToken.updateMany({ where: { userId: created.body.item.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const response = await anonymous.post<ErrorBody>("/api/auth/accept-invite", { token: tokenIn(mail!.text), password: NEW_PASSWORD });
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("token");
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: created.body.item.id } })).status).toBe("invited");
    });

    it("resending invalidates the old link, is audited, and is refused for someone who already accepted", async () => {
      const email = `invitee-${rand()}@invite.test.example`;
      const created = await invite(email);
      const invitee = { id: created.body.item.id, tenantId: tenant.id };
      const [original] = await sendEmails(invitee);

      const resend = await adminClient.post(`/api/settings/users/${invitee.id}/resend-invite`);
      expect(resend.status, resend.text).toBe(200);
      const [again] = await sendEmails(invitee);
      expect(tokenIn(again!.text)).not.toBe(tokenIn(original!.text));

      expect((await anonymous.post("/api/auth/accept-invite", { token: tokenIn(original!.text), password: NEW_PASSWORD })).status).toBe(400);
      expect((await anonymous.post("/api/auth/accept-invite", { token: tokenIn(again!.text), password: NEW_PASSWORD })).status).toBe(200);

      const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: invitee.id, action: "auth.invite_resend" } });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.actorUserId).toBe(admin.id);

      const afterwards = await adminClient.post<ErrorBody>(`/api/settings/users/${invitee.id}/resend-invite`);
      expect(afterwards.status).toBe(409);
    });

    it("resend is rate limited per person (5 an hour)", async () => {
      const created = await invite(`invitee-${rand()}@invite.test.example`);
      const id = created.body.item.id;

      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) statuses.push((await adminClient.post(`/api/settings/users/${id}/resend-invite`)).status);
      // The invite itself was the first of the five.
      expect(statuses).toEqual([200, 200, 200, 200, 429, 429]);
    });

    it("'forgot password' on an invited account sends a fresh invite instead (how a lost first-admin invite is recovered)", async () => {
      const invited = await newUser({ status: "invited" });
      expect((await forgot(invited.email)).status).toBe(200);
      const [mail] = await sendEmails(invited);
      const accepted = await anonymous.post("/api/auth/accept-invite", { token: tokenIn(mail!.text), password: NEW_PASSWORD });
      expect(accepted.status, accepted.text).toBe(200);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: invited.id } })).status).toBe("active");
    });

    it("a disabled user's link stops working", async () => {
      const email = `invitee-${rand()}@invite.test.example`;
      const created = await invite(email);
      const [mail] = await sendEmails({ id: created.body.item.id, tenantId: tenant.id });
      expect((await adminClient.post(`/api/settings/users/${created.body.item.id}/disable`)).status).toBe(200);

      expect((await anonymous.post("/api/auth/accept-invite", { token: tokenIn(mail!.text), password: NEW_PASSWORD })).status).toBe(400);
    });
  });

  // ── 8 ── one email, one login ───────────────────────────────────────────────────────────────
  describe("login email is unique across every tenant, ignoring case", () => {
    it("rejects inviting an email that another tenant already uses, in any case", async () => {
      const other = await createTenant();
      const { user: elsewhere } = await createUser(other, Role.Employee);

      const exact = await adminClient.post<ErrorBody>("/api/settings/users", { name: "Dup", email: elsewhere.email, role: "employee" });
      expect(exact.status).toBe(400);
      expect(exact.body.error).toMatchObject({ field: "email" });

      const shouted = await adminClient.post<ErrorBody>("/api/settings/users", { name: "Dup", email: elsewhere.email.toUpperCase(), role: "employee" });
      expect(shouted.status).toBe(400);
      expect(shouted.body.error.field).toBe("email");
      // The message says nothing about whose it is.
      expect(exact.body.error.message).toBe("A login with this email already exists");
    });

    it("rejects creating a tenant whose first admin's email is already a login, and creates nothing", async () => {
      const platform = await createPlatformAdmin();
      const client = createClient(server.baseUrl, tokenFor(platform));
      const { user: existing } = await createUser(tenant, Role.Employee);
      const slug = `dup-${rand()}`;

      const response = await client.post<ErrorBody>("/api/tenants", {
        name: "Duplicate Admin Co",
        slug,
        timezone: "Asia/Kolkata",
        adminName: "Dup Admin",
        adminEmail: existing.email.toUpperCase(),
        modules: [{ moduleCode: "core_hr", startsAt: "2026-10-01", endsAt: "2027-10-01", graceDays: 0 }],
      });

      expect(response.status, response.text).toBe(400);
      expect(response.body.error).toMatchObject({ field: "adminEmail" });
      expect(await ownerPrisma.tenant.count({ where: { slug } })).toBe(0);
    });

    it("a new tenant's first admin is emailed an invite, and can use it", async () => {
      const platform = await createPlatformAdmin();
      const client = createClient(server.baseUrl, tokenFor(platform));
      const slug = `first-${rand()}`;
      const adminEmail = `first-admin-${rand()}@onboard.test.example`;

      const response = await client.post<{ tenant: { id: string } }>("/api/tenants", {
        name: "Onboarding Co",
        slug,
        timezone: "Asia/Kolkata",
        adminName: "First Admin",
        adminEmail,
        modules: [{ moduleCode: "core_hr", startsAt: "2026-10-01", endsAt: "2027-10-01", graceDays: 0 }],
      });
      expect(response.status, response.text).toBe(201);

      const firstAdmin = await ownerPrisma.user.findFirstOrThrow({ where: { email: adminEmail } });
      expect(firstAdmin.status).toBe("invited");
      const [mail] = await sendEmails({ id: firstAdmin.id, tenantId: firstAdmin.tenantId });
      expect(mail).toBeDefined();
      const accepted = await anonymous.post("/api/auth/accept-invite", { token: tokenIn(mail!.text), password: NEW_PASSWORD });
      expect(accepted.status, accepted.text).toBe(200);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: firstAdmin.id } })).status).toBe("active");
    });

    it("the database refuses two logins whose emails differ only in case", async () => {
      const email = `Case-${rand()}@Mixed.test.example`;
      const other = await createTenant();
      await ownerPrisma.user.create({ data: { tenantId: tenant.id, email, password: "x", role: "employee", status: "active" } });
      await expect(
        ownerPrisma.user.create({ data: { tenantId: other.id, email: email.toLowerCase(), password: "x", role: "employee", status: "active" } }),
      ).rejects.toMatchObject({ code: "P2002" });
    });

    it("the migration stops, and lists the clashes, if emails already collide", async () => {
      const { readFile } = await import("node:fs/promises");
      const { fileURLToPath } = await import("node:url");
      const sql = await readFile(fileURLToPath(new URL("../../../../prisma/migrations/20261024100000_auth_hardening/migration.sql", import.meta.url)), "utf8");
      const check = /DO \$\$([\s\S]*?)\$\$;/.exec(sql)?.[0];
      expect(check, "the duplicate check is the first DO block of the migration").toBeTruthy();

      const other = await createTenant();
      const email = `clash-${rand()}@Migrate.test.example`;
      class Rollback extends Error {}
      await expect(
        ownerPrisma.$transaction(async (tx) => {
          // Put the database back to how it was before the migration, with two logins that collide.
          await tx.$executeRawUnsafe(`DROP INDEX "User_email_lower_key"`);
          await tx.user.create({ data: { tenantId: tenant.id, email, password: "x", role: "employee", status: "active" } });
          await tx.user.create({ data: { tenantId: other.id, email: email.toUpperCase(), password: "x", role: "employee", status: "active" } });
          await tx.$executeRawUnsafe(check!);
          throw new Rollback("the check did not stop the migration");
        }),
      ).rejects.toThrow(new RegExp(`cannot make User.email unique.*${email.toLowerCase().replace(/[.]/g, "\\.")} \\(2 logins`, "s"));
      // The rollback restored the index.
      expect(await ownerPrisma.user.count({ where: { email: { in: [email, email.toUpperCase()] } } })).toBe(0);
    });
  });

  // ── 9 ── nothing secret is recorded ──────────────────────────────────────────────────────────
  describe("no token or password is recorded anywhere", () => {
    it("audit rows, notices, deliveries and job payloads never contain a password, a hash or a link token", async () => {
      const user = await newUser({ password: PASSWORD });
      await forgot(user.email);
      const [mail] = await sendEmails(user);
      const token = tokenIn(mail!.text);
      expect((await anonymous.post("/api/auth/reset-password", { token, password: NEW_PASSWORD })).status).toBe(200);
      await startSession(user);
      await createClient(server.baseUrl).post("/api/auth/change-password", { currentPassword: NEW_PASSWORD, newPassword: "yet-another-passphrase-9" }, { cookie: (await startSession(user)).cookie });

      const everything = JSON.stringify({
        audit: await ownerPrisma.auditLog.findMany({ where: { OR: [{ recordId: user.id }, { actorUserId: user.id }] } }),
        notices: await ownerPrisma.notification.findMany({ where: { userId: user.id } }),
        deliveries: await ownerPrisma.notificationDelivery.findMany({ where: { notification: { userId: user.id } } }),
        jobs: await ownerPrisma.job.findMany({ where: { tenantId: tenant.id } }),
      });
      for (const secret of [token, PASSWORD, NEW_PASSWORD, "yet-another-passphrase-9", createHash("sha256").update(token).digest("hex")]) {
        expect(everything, `found a secret in the recorded data`).not.toContain(secret);
      }
      const stored = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(stored.password).toMatch(/^\$2[aby]\$/);
    });
  });
});
