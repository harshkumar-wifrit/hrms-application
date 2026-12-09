// Spec 32 — multi-factor authentication (PLT-002 MFA part, PRD §13, NT-06) against a real Postgres and the whole Express stack.
//
// Enforcement is off for every other suite (they sign in as Super Admin hundreds of times); this file turns it on. Most
// scenarios start from a factor written straight to the database (`withFactor`) so each gets a fresh user with a known
// secret and no `lastUsedStep`; the enrolment tests use the real set-up routes.
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MFA_MAX_CHALLENGE_ATTEMPTS,
  MFA_RECOVERY_CODE_COUNT,
  MFA_STEP_SECONDS,
  Role,
  type MfaRecoveryCodesResponse,
  type MfaSetupResponse,
  type MfaStatus,
  type Session,
} from "@hrms/shared";
import { hashField } from "../lib/field-protection/field-encryption-provider.js";
import { mfaPolicy } from "../lib/mfa/policy.js";
import { newRecoveryCodes, recoveryCodeHashInput } from "../lib/mfa/recovery-codes.js";
import { openTotpSecret, sealTotpSecret } from "../lib/mfa/secret-store.js";
import { codeForStep, newTotpSecret, stepAt } from "../lib/mfa/totp.js";
import { tenantPrisma } from "../lib/tenant-scope.js";
import { rateLimits } from "../middleware/rate-limit.js";
import { cleanupCreated, createPlatformAdmin, createTenant, createUser, grantRole, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, setCookieValues, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const PASSWORD = "Correct-Horse-9";
const rand = (): string => randomBytes(4).toString("hex");

/**
 * The middle of the TOTP step containing `nowMs`. The suite pins its clock here: the test's codes and the in-process
 * server then read the same step, so a 30-second boundary cannot move a "two steps away" code inside the window.
 */
const midStep = (nowMs: number): number => (stepAt(nowMs) * MFA_STEP_SECONDS + MFA_STEP_SECONDS / 2) * 1000;

/** The code an authenticator would show `delta` steps from now (the pinned clock, see `midStep`). */
const codeAt = (secret: string, delta = 0): string => codeForStep(secret, stepAt(Date.now()) + delta);
const WRONG_CODE = "000000";

describe("spec 32 multi-factor authentication", () => {
  let server: TestServer;
  let anonymous: ApiClient;
  let tenant: TestTenant;
  let other: TestTenant;

  const defaultLimits = { ...rateLimits };
  const defaultEnforcement = mfaPolicy.enforceRequired;

  beforeAll(async () => {
    // Fake only Date (the project's approved clock control): the server and these tests read one fixed TOTP step.
    vi.useFakeTimers({ toFake: ["Date"], now: midStep(Date.now()) });
    Object.assign(rateLimits, { loginIp: 10_000, mfaVerifyIp: 10_000, mfaVerifyUser: 10_000, mfaProof: 10_000, linkIp: 10_000 });
    server = await startTestServer();
    // After createApp() has read MFA_ENFORCEMENT (off for the suite): this file is about enforcement.
    mfaPolicy.enforceRequired = true;
    anonymous = createClient(server.baseUrl);
    tenant = await createTenant();
    other = await createTenant();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(rateLimits, { mfaVerifyUser: 10_000, mfaProof: 10_000 });
  });

  afterAll(async () => {
    Object.assign(rateLimits, defaultLimits);
    mfaPolicy.enforceRequired = defaultEnforcement;
    await server?.close();
    await cleanupCreated();
    vi.useRealTimers();
  });

  // ── helpers ──────────────────────────────────────────────────────────────────────────────────

  const newUser = async (role: Role = Role.Employee, where: TestTenant = tenant): Promise<TestUser> =>
    (await createUser(where, role, { password: PASSWORD })).user;

  const sessionOf = (user: TestUser): ApiClient => createClient(server.baseUrl, tokenFor(user));

  /** A confirmed factor written directly: known secret, ten recovery codes, no `lastUsedStep`. */
  const withFactor = async (user: { id: string; tenantId: string | null }) => {
    const secret = newTotpSecret();
    await ownerPrisma.mfaFactor.create({ data: { userId: user.id, secret: sealTotpSecret(secret, user.tenantId), confirmedAt: new Date() } });
    const recoveryCodes = newRecoveryCodes();
    await ownerPrisma.mfaRecoveryCode.createMany({
      data: recoveryCodes.map((code) => ({ userId: user.id, codeHash: hashField(recoveryCodeHashInput(code)) })),
    });
    return { secret, recoveryCodes };
  };

  /** Enrols through the real routes (set-up, then the first code). */
  const enrol = async (user: TestUser) => {
    const client = sessionOf(user);
    const setup = await client.post<MfaSetupResponse>("/api/auth/mfa/setup");
    expect(setup.status, setup.text).toBe(200);
    const confirm = await client.post<MfaRecoveryCodesResponse>("/api/auth/mfa/confirm", { code: codeAt(setup.body.secret) });
    expect(confirm.status, confirm.text).toBe(200);
    return { secret: setup.body.secret, recoveryCodes: confirm.body.recoveryCodes };
  };

  const logIn = (email: string) => anonymous.post<{ ok?: boolean; mfaRequired?: boolean }>("/api/auth/login", { email, password: PASSWORD });

  /** The password step for a user with a factor: returns the `mfa_challenge` cookie header value. */
  const startChallenge = async (user: { email: string }): Promise<string> => {
    const response = await logIn(user.email);
    expect(response.status, response.text).toBe(200);
    expect(response.body).toEqual({ mfaRequired: true });
    const challenge = setCookieValues(response.headers).mfa_challenge;
    expect(challenge, "no mfa_challenge cookie").toBeTruthy();
    return `mfa_challenge=${challenge}`;
  };

  const verify = (cookie: string, body: Record<string, string>) => anonymous.post<ErrorBody & { ok?: boolean }>("/api/auth/mfa/verify", body, { cookie });

  const auditRows = (where: Record<string, unknown>) => ownerPrisma.auditLog.findMany({ where, orderBy: { createdAt: "asc" } });
  const noticesFor = (userId: string) => ownerPrisma.notification.findMany({ where: { userId, type: "NT-06" }, orderBy: { createdAt: "asc" } });

  // ── 1 ── enrolment ───────────────────────────────────────────────────────────────────────────
  describe("enrolment", () => {
    it("a wrong code leaves the factor unconfirmed; the right one confirms it and returns ten recovery codes once", async () => {
      const user = await newUser();
      const client = sessionOf(user);

      const setup = await client.post<MfaSetupResponse>("/api/auth/mfa/setup");
      expect(setup.status, setup.text).toBe(200);
      expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(setup.body.otpauthUri).toContain(`secret=${setup.body.secret}`);
      expect(setup.body.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);

      const wrong = await client.post<ErrorBody>("/api/auth/mfa/confirm", { code: WRONG_CODE });
      expect(wrong.status).toBe(400);
      expect(wrong.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "code" });
      expect((await ownerPrisma.mfaFactor.findUnique({ where: { userId: user.id } }))?.confirmedAt).toBeNull();
      expect((await client.get<MfaStatus>("/api/auth/mfa")).body).toMatchObject({ enrolled: false, recoveryCodesRemaining: 0 });

      const confirmed = await client.post<MfaRecoveryCodesResponse>("/api/auth/mfa/confirm", { code: codeAt(setup.body.secret) });
      expect(confirmed.status, confirmed.text).toBe(200);
      expect(confirmed.body.recoveryCodes).toHaveLength(MFA_RECOVERY_CODE_COUNT);
      expect(new Set(confirmed.body.recoveryCodes).size).toBe(MFA_RECOVERY_CODE_COUNT);
      for (const code of confirmed.body.recoveryCodes) expect(code).toMatch(/^[a-z0-9]{5}-[a-z0-9]{5}$/);

      const factor = await ownerPrisma.mfaFactor.findUnique({ where: { userId: user.id } });
      expect(factor?.confirmedAt).not.toBeNull();
      expect(factor?.lastUsedStep).not.toBeNull();
      const status = await client.get<MfaStatus>("/api/auth/mfa");
      expect(status.body).toMatchObject({ enrolled: true, recoveryCodesRemaining: MFA_RECOVERY_CODE_COUNT });
    });

    it("stores the secret encrypted and the recovery codes hashed — never the plain values", async () => {
      const user = await newUser();
      const { secret, recoveryCodes } = await enrol(user);

      const factor = await ownerPrisma.mfaFactor.findUnique({ where: { userId: user.id } });
      expect(JSON.stringify(factor?.secret)).not.toContain(secret);
      expect(openTotpSecret(factor?.secret, user.tenantId)).toBe(secret);

      const rows = await ownerPrisma.mfaRecoveryCode.findMany({ where: { userId: user.id } });
      expect(rows).toHaveLength(MFA_RECOVERY_CODE_COUNT);
      const stored = rows.map((row) => row.codeHash).join(" ");
      for (const code of recoveryCodes) expect(stored).not.toContain(code.replace("-", ""));
      expect(rows.every((row) => row.usedAt === null)).toBe(true);
    });

    it("audits mfa.enable and tells the person, without the secret or a code in either", async () => {
      const user = await newUser();
      const { secret, recoveryCodes } = await enrol(user);

      const rows = await auditRows({ actorUserId: user.id });
      expect(rows.map((row) => row.action)).toContain("mfa.enable");
      const everything = JSON.stringify(rows) + JSON.stringify(await noticesFor(user.id)) + JSON.stringify(await ownerPrisma.notificationDelivery.findMany({ where: { tenantId: tenant.id } }));
      expect(everything).not.toContain(secret);
      for (const code of recoveryCodes) expect(everything).not.toContain(code);

      const notices = await noticesFor(user.id);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ category: "security", inApp: true });
      expect(notices[0]!.body).toMatch(/turned on/);
    });

    it("never writes the secret to a log", async () => {
      const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
      const user = await newUser();
      const { secret } = await enrol(user);
      for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);
    });

    it("starting again before confirming replaces the secret, and the first one's codes stop working", async () => {
      const user = await newUser();
      const client = sessionOf(user);
      const first = (await client.post<MfaSetupResponse>("/api/auth/mfa/setup")).body;
      const second = (await client.post<MfaSetupResponse>("/api/auth/mfa/setup")).body;
      expect(second.secret).not.toBe(first.secret);

      expect((await client.post("/api/auth/mfa/confirm", { code: codeAt(first.secret) })).status).toBe(400);
      expect((await client.post("/api/auth/mfa/confirm", { code: codeAt(second.secret) })).status).toBe(200);
    });

    it("refuses set-up while a factor is on, and confirming with nothing started", async () => {
      const user = await newUser();
      await withFactor(user);
      expect((await sessionOf(user).post<ErrorBody>("/api/auth/mfa/setup")).status).toBe(409);

      const fresh = await newUser();
      expect((await sessionOf(fresh).post<ErrorBody>("/api/auth/mfa/confirm", { code: "123456" })).status).toBe(409);
    });

    it("needs a signed-in session", async () => {
      expect((await anonymous.post("/api/auth/mfa/setup")).status).toBe(401);
      expect((await anonymous.get("/api/auth/mfa")).status).toBe(401);
    });
  });

  // ── 2 ── sign-in with a factor ───────────────────────────────────────────────────────────────
  describe("sign-in", () => {
    it("the password alone gives no session; the right code gives one", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);

      const response = await logIn(user.email);
      expect(response.body).toEqual({ mfaRequired: true });
      const cookies = setCookieValues(response.headers);
      expect(cookies.access_token).toBeUndefined();
      expect(cookies.refresh_token).toBeUndefined();
      expect(await ownerPrisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);

      const challengeLine = response.headers.getSetCookie().find((line) => line.startsWith("mfa_challenge="))!;
      expect(challengeLine).toMatch(/HttpOnly/i);
      expect(challengeLine).toMatch(/SameSite=Lax/i);
      expect(challengeLine).toMatch(/Max-Age=300/);
      expect(challengeLine).toMatch(/Path=\/api\/auth\/mfa/);

      // The challenge is not a session.
      const challenge = `mfa_challenge=${cookies.mfa_challenge}`;
      expect((await anonymous.get("/api/auth/me", { cookie: challenge })).status).toBe(401);
      expect((await anonymous.get("/api/core-hr/employees", { cookie: challenge })).status).toBe(401);

      const verified = await verify(challenge, { code: codeAt(secret, 1) });
      expect(verified.status, verified.text).toBe(200);
      const session = setCookieValues(verified.headers);
      expect(session.access_token).toBeTruthy();
      expect(session.refresh_token).toBeTruthy();
      // The body names who signed in (enrolled factor), and carries neither token.
      expect(verified.body).toMatchObject({ ok: true, mfaRequired: false, user: { id: user.id, mfa: { enrolled: true } } });
      expect(verified.text).not.toContain(session.access_token!);
      expect(verified.text).not.toContain(session.refresh_token!);

      const me = await anonymous.get<Session>("/api/auth/me", { cookie: `access_token=${session.access_token}` });
      expect(me.status).toBe(200);
      expect(me.body.user.mfa).toMatchObject({ enrolled: true });
      expect((await ownerPrisma.user.findUnique({ where: { id: user.id } }))?.lastSignIn).not.toBeNull();

      const actions = (await auditRows({ actorUserId: user.id })).map((row) => row.action);
      expect(actions).toEqual(expect.arrayContaining(["auth.mfa_verified", "auth.login"]));
      const login = (await auditRows({ actorUserId: user.id, action: "auth.login" }))[0]!;
      expect(login.diff).toEqual({ method: { from: null, to: "password+mfa" } });
    });

    it("a challenge is single use", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const challenge = await startChallenge(user);

      expect((await verify(challenge, { code: codeAt(secret, 1) })).status).toBe(200);
      const again = await verify(challenge, { code: codeAt(secret, 1) });
      expect(again.status).toBe(401);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);
    });

    it("a code cannot be used twice in the same step, but the next step's code works", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const used = codeAt(secret, 1);

      expect((await verify(await startChallenge(user), { code: used })).status).toBe(200);
      const replay = await verify(await startChallenge(user), { code: used });
      expect(replay.status).toBe(401);
      expect(replay.body.error.message).toBe("That code is not correct");
      expect((await ownerPrisma.mfaFactor.findUnique({ where: { userId: user.id } }))?.lastUsedStep).toBe(BigInt(stepAt(Date.now()) + 1));
    });

    it.each([
      [-1, true],
      [1, true],
      [-2, false],
      [2, false],
    ])("a code from %i steps away is %s", async (delta, accepted) => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const response = await verify(await startChallenge(user), { code: codeAt(secret, delta) });
      expect(response.status, response.text).toBe(accepted ? 200 : 401);
    });

    it("reads a code typed as '123 456'", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const code = codeAt(secret, 1);
      expect((await verify(await startChallenge(user), { code: `${code.slice(0, 3)} ${code.slice(3)}` })).status).toBe(200);
    });

    it("refuses a body with neither a code nor a recovery code, or both", async () => {
      const user = await newUser();
      await withFactor(user);
      const challenge = await startChallenge(user);
      expect((await verify(challenge, {})).status).toBe(400);
      expect((await verify(challenge, { code: "123456", recoveryCode: "abcde-fghij" })).status).toBe(400);
      expect((await verify(challenge, { code: "12ab56" })).status).toBe(400);
    });

    it("no challenge cookie, a forged one, and an access token as a challenge are all refused", async () => {
      expect((await anonymous.post("/api/auth/mfa/verify", { code: "123456" })).status).toBe(401);
      expect((await verify("mfa_challenge=not.a.token", { code: "123456" })).status).toBe(401);
      const user = await newUser();
      expect((await verify(`mfa_challenge=${tokenFor(user).cookie.split("=")[1]}`, { code: "123456" })).status).toBe(401);
    });

    it("a user without a factor signs in as before", async () => {
      const user = await newUser();
      const response = await logIn(user.email);
      expect(response.body).toMatchObject({ ok: true, mfaRequired: false, user: { id: user.id, email: user.email } });
      expect(setCookieValues(response.headers).access_token).toBeTruthy();
    });

    it("a platform admin signs in with a factor the same way", async () => {
      const admin = await createPlatformAdmin({ password: PASSWORD });
      const { secret } = await withFactor(admin);
      const verified = await verify(await startChallenge(admin), { code: codeAt(secret, 1) });
      expect(verified.status, verified.text).toBe(200);
      expect(setCookieValues(verified.headers).access_token).toBeTruthy();
    });
  });

  // ── 3 ── wrong codes ─────────────────────────────────────────────────────────────────────────
  describe("wrong codes", () => {
    it("five wrong codes void the challenge: the sixth, correct one is refused too", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const challenge = await startChallenge(user);

      for (let attempt = 1; attempt <= MFA_MAX_CHALLENGE_ATTEMPTS; attempt += 1) {
        const wrong = await verify(challenge, { code: WRONG_CODE });
        expect(wrong.status).toBe(401);
        expect(wrong.body.error.message).toBe("That code is not correct");
      }
      const correct = await verify(challenge, { code: codeAt(secret, 1) });
      expect(correct.status).toBe(401);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);

      const row = await ownerPrisma.mfaChallenge.findFirst({ where: { userId: user.id } });
      expect(row).toMatchObject({ attempts: MFA_MAX_CHALLENGE_ATTEMPTS });
      expect(row?.closedAt).not.toBeNull();
      const failures = await auditRows({ actorUserId: user.id, action: "auth.mfa_failed" });
      expect(failures).toHaveLength(MFA_MAX_CHALLENGE_ATTEMPTS + 1);
      expect(failures.map((row) => (row.diff as { reason: { to: string } }).reason.to)).toContain("challenge_voided");
    });

    it("counts toward the account lock, so guessing cannot be restarted by signing in again", async () => {
      const user = await newUser();
      await withFactor(user);
      const challenge = await startChallenge(user);
      for (let i = 0; i < MFA_MAX_CHALLENGE_ATTEMPTS; i += 1) await verify(challenge, { code: WRONG_CODE });

      const locked = await ownerPrisma.user.findUnique({ where: { id: user.id } });
      expect(locked?.lockedUntil).not.toBeNull();
      expect((await ownerPrisma.auditLog.count({ where: { actorUserId: user.id, action: "auth.lockout" } }))).toBe(1);
      // Even the right password is now refused, with the same words as a wrong one.
      expect((await logIn(user.email)).status).toBe(401);
    });

    it("parallel guesses cannot get more than five tries", async () => {
      const user = await newUser();
      await withFactor(user);
      const challenge = await startChallenge(user);

      const results = await Promise.all(Array.from({ length: 10 }, () => verify(challenge, { code: WRONG_CODE })));
      expect(results.every((result) => result.status === 401)).toBe(true);
      expect(results.filter((result) => result.body.error.message === "That code is not correct").length).toBeLessThanOrEqual(MFA_MAX_CHALLENGE_ATTEMPTS);
      expect((await ownerPrisma.mfaChallenge.findFirst({ where: { userId: user.id } }))?.attempts).toBe(MFA_MAX_CHALLENGE_ATTEMPTS);
    });

    it("an expired challenge is refused even with the right code", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const challenge = await startChallenge(user);
      await ownerPrisma.mfaChallenge.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const response = await verify(challenge, { code: codeAt(secret, 1) });
      expect(response.status).toBe(401);
      expect(response.body.error.message).toMatch(/sign-in expired/);
    });

    it("is rate limited per person", async () => {
      Object.assign(rateLimits, { mfaVerifyUser: 2 });
      const user = await newUser();
      await withFactor(user);
      const challenge = await startChallenge(user);

      expect((await verify(challenge, { code: WRONG_CODE })).status).toBe(401);
      expect((await verify(challenge, { code: WRONG_CODE })).status).toBe(401);
      const limited = await verify(challenge, { code: WRONG_CODE });
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe("TOO_MANY_REQUESTS");
    });

    it("a disabled account cannot finish a challenge it already holds", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const challenge = await startChallenge(user);
      await ownerPrisma.user.update({ where: { id: user.id }, data: { status: "disabled" } });
      expect((await verify(challenge, { code: codeAt(secret, 1) })).status).toBe(401);
    });
  });

  // ── 4 ── recovery codes ──────────────────────────────────────────────────────────────────────
  describe("recovery codes", () => {
    it("work once, then fail; using one notifies the person", async () => {
      const user = await newUser();
      const { recoveryCodes } = await withFactor(user);
      const [first, second] = recoveryCodes as [string, string];

      const ok = await verify(await startChallenge(user), { recoveryCode: first });
      expect(ok.status, ok.text).toBe(200);
      expect(setCookieValues(ok.headers).access_token).toBeTruthy();

      const reused = await verify(await startChallenge(user), { recoveryCode: first });
      expect(reused.status).toBe(401);

      // Typed in capitals with the dash dropped, a different code is still read.
      const typed = await verify(await startChallenge(user), { recoveryCode: second.replace("-", "").toUpperCase() });
      expect(typed.status, typed.text).toBe(200);

      const notices = await noticesFor(user.id);
      expect(notices.some((notice) => /recovery code was used/.test(notice.body))).toBe(true);
      expect(notices.find((notice) => /recovery code was used/.test(notice.body))!.body).toMatch(/9 codes are left/);
      const verified = await auditRows({ actorUserId: user.id, action: "auth.mfa_verified" });
      expect(verified[0]!.diff).toEqual({ method: { from: null, to: "recovery_code" } });
      expect(JSON.stringify(await auditRows({ actorUserId: user.id }))).not.toContain(first);
    });

    it("a wrong one is refused and audited as a bad recovery code", async () => {
      const user = await newUser();
      await withFactor(user);
      const response = await verify(await startChallenge(user), { recoveryCode: "zzzzz-zzzzz" });
      expect(response.status).toBe(401);
      const failures = await auditRows({ actorUserId: user.id, action: "auth.mfa_failed" });
      expect((failures[0]!.diff as { reason: { to: string } }).reason.to).toBe("bad_recovery_code");
    });

    it("another person's recovery code does not work for you", async () => {
      const mine = await newUser();
      const theirs = await newUser();
      await withFactor(mine);
      const { recoveryCodes } = await withFactor(theirs);
      expect((await verify(await startChallenge(mine), { recoveryCode: recoveryCodes[0]! })).status).toBe(401);
    });

    it("regenerating needs the password and a code, replaces the set at once and audits it", async () => {
      const user = await newUser();
      const { secret, recoveryCodes } = await withFactor(user);
      const client = sessionOf(user);

      expect((await client.post<ErrorBody>("/api/auth/mfa/recovery-codes", { password: "wrong-password-1", code: codeAt(secret, 1) })).body.error).toMatchObject({ field: "password" });
      expect((await client.post<ErrorBody>("/api/auth/mfa/recovery-codes", { password: PASSWORD, code: WRONG_CODE })).body.error).toMatchObject({ field: "code" });
      expect((await client.post("/api/auth/mfa/recovery-codes", { password: PASSWORD })).status).toBe(400);

      const fresh = await client.post<MfaRecoveryCodesResponse>("/api/auth/mfa/recovery-codes", { password: PASSWORD, code: codeAt(secret, 1) });
      expect(fresh.status, fresh.text).toBe(200);
      expect(fresh.body.recoveryCodes).toHaveLength(MFA_RECOVERY_CODE_COUNT);
      expect(fresh.body.recoveryCodes.some((code) => recoveryCodes.includes(code))).toBe(false);

      // The old set is gone; a new code works.
      expect((await verify(await startChallenge(user), { recoveryCode: recoveryCodes[0]! })).status).toBe(401);
      expect((await verify(await startChallenge(user), { recoveryCode: fresh.body.recoveryCodes[0]! })).status).toBe(200);
      expect((await auditRows({ actorUserId: user.id })).map((row) => row.action)).toContain("mfa.recovery_regenerate");
      expect((await noticesFor(user.id)).some((notice) => /replaced/.test(notice.body))).toBe(true);
    });
  });

  // ── 5 ── mandatory roles ─────────────────────────────────────────────────────────────────────
  describe("mandatory roles (PLT-002)", () => {
    it("a Super Admin without a factor reaches only set-up; after enrolling, everything", async () => {
      const admin = await newUser(Role.TenantAdmin);
      const client = sessionOf(admin);

      for (const path of ["/api/core-hr/employees", "/api/settings/company", "/api/notifications", "/api/settings/users"]) {
        const blocked = await client.get<ErrorBody>(path);
        expect(blocked.status, path).toBe(403);
        expect(blocked.body.error.code, path).toBe("MFA_ENROLLMENT_REQUIRED");
      }

      // What a restricted session may still do.
      const me = await client.get<Session>("/api/auth/me");
      expect(me.status).toBe(200);
      expect(me.body.user.mfa).toEqual({ enrolled: false, required: true, enrollmentRequired: true });
      expect((await client.get<MfaStatus>("/api/auth/mfa")).body).toMatchObject({ enrolled: false, required: true });
      expect((await client.get("/api/auth/sessions")).status).toBe(200);

      await enrol(admin);
      expect((await client.get("/api/settings/company")).status).toBe(200);
      expect((await client.get<Session>("/api/auth/me")).body.user.mfa).toEqual({ enrolled: true, required: true, enrollmentRequired: false });
    });

    it("an unconfirmed set-up does not lift the restriction", async () => {
      const admin = await newUser(Role.TenantAdmin);
      const client = sessionOf(admin);
      await client.post("/api/auth/mfa/setup");
      expect((await client.get<ErrorBody>("/api/settings/company")).body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
    });

    it("granting payroll_admin to an existing user enforces it on their very next request, and revoking lifts it", async () => {
      const user = await newUser(Role.Employee);
      const client = sessionOf(user);
      expect((await client.get("/api/notifications")).status).toBe(200);

      const assignment = await grantRole(tenant, user.id, "payroll_admin");
      const blocked = await client.get<ErrorBody>("/api/notifications");
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");

      await ownerPrisma.userRole.delete({ where: { id: assignment.id } });
      expect((await client.get("/api/notifications")).status).toBe(200);
    });

    it("a platform admin without a factor reaches only set-up", async () => {
      const admin = await createPlatformAdmin({ password: PASSWORD });
      const client = sessionOf(admin);
      const blocked = await client.get<ErrorBody>("/api/tenants");
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
      expect((await client.get<Session>("/api/auth/me")).body.user.mfa).toEqual({ enrolled: false, required: true, enrollmentRequired: true });

      await enrol(admin);
      expect((await client.get("/api/tenants")).status).toBe(200);
    });

    it("a role that does not require it never blocks", async () => {
      for (const role of [Role.Hr, Role.Manager, Role.Employee]) {
        const user = await newUser(role);
        expect((await sessionOf(user).get("/api/notifications")).status, role).toBe(200);
      }
    });

    it("a deactivated payroll_admin role does not require it (it grants nothing either)", async () => {
      const lonely = await createTenant();
      const user = (await createUser(lonely, Role.Employee, { password: PASSWORD })).user;
      await ownerPrisma.userRole.create({ data: { tenantId: lonely.id, userId: user.id, roleId: lonely.roleIds.payroll_admin, grantedBy: "system" } });
      await ownerPrisma.roleDefinition.update({ where: { id: lonely.roleIds.payroll_admin }, data: { status: "inactive" } });
      expect((await sessionOf(user).get("/api/notifications")).status).toBe(200);
    });

    it("with enforcement switched off, nobody is held to it", async () => {
      mfaPolicy.enforceRequired = false;
      try {
        const admin = await newUser(Role.TenantAdmin);
        expect((await sessionOf(admin).get("/api/settings/company")).status).toBe(200);
        expect((await sessionOf(admin).get<Session>("/api/auth/me")).body.user.mfa).toMatchObject({ required: true, enrollmentRequired: false });
      } finally {
        mfaPolicy.enforceRequired = true;
      }
    });
  });

  // ── 5b ── roles a tenant adds ────────────────────────────────────────────────────────────────
  describe("roles a tenant marks as requiring it", () => {
    it("requiring it of a role holds its members to set-up on their next request; the roles PLT-002 names cannot be switched off", async () => {
      const isolated = await createTenant();
      const admin = (await createUser(isolated, Role.TenantAdmin, { password: PASSWORD })).user;
      await withFactor(admin);
      const adminClient = sessionOf(admin);
      const hr = (await createUser(isolated, Role.Hr, { password: PASSWORD })).user;
      const hrClient = sessionOf(hr);
      expect((await hrClient.get("/api/notifications")).status).toBe(200);

      const roleId = isolated.roleIds.hr_admin;
      const required = await adminClient.patch<{ item: { requiresMfa: boolean; mfaMandatory: boolean } }>(`/api/settings/roles/${roleId}/mfa`, {
        requiresMfa: true,
        reason: "Auditors asked for it",
      });
      expect(required.status, required.text).toBe(200);
      expect(required.body.item).toMatchObject({ requiresMfa: true, mfaMandatory: false });
      expect((await hrClient.get<ErrorBody>("/api/notifications")).body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");

      const audit = await auditRows({ tenantId: isolated.id, action: "role.require_mfa" });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ reason: "Auditors asked for it", recordId: roleId });
      expect((await noticesFor(hr.id)).some((notice) => /now requires two-factor/.test(notice.body))).toBe(true);

      // Saying it again changes nothing and writes nothing.
      expect((await adminClient.patch(`/api/settings/roles/${roleId}/mfa`, { requiresMfa: true, reason: "Again, to be sure" })).status).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: isolated.id, action: "role.require_mfa" } })).toBe(1);

      const off = await adminClient.patch(`/api/settings/roles/${roleId}/mfa`, { requiresMfa: false, reason: "Rolled back" });
      expect(off.status).toBe(200);
      expect((await hrClient.get("/api/notifications")).status).toBe(200);

      // Super Admin, Payroll Admin and a copy of either cannot be un-required.
      for (const mandatory of [isolated.roleIds.super_admin, isolated.roleIds.payroll_admin]) {
        const refused = await adminClient.patch<ErrorBody>(`/api/settings/roles/${mandatory}/mfa`, { requiresMfa: false, reason: "Please" });
        expect(refused.status).toBe(409);
      }
      const clone = await adminClient.post<{ item: { id: string; requiresMfa: boolean; mfaMandatory: boolean } }>(`/api/settings/roles/${isolated.roleIds.payroll_admin}/clone`, {
        name: "Payroll Lead",
        reason: "A deputy for payroll",
      });
      expect(clone.status, clone.text).toBe(201);
      expect(clone.body.item).toMatchObject({ requiresMfa: true, mfaMandatory: true });
      expect((await adminClient.patch(`/api/settings/roles/${clone.body.item.id}/mfa`, { requiresMfa: false, reason: "Please" })).status).toBe(409);
    });

    it("needs role:manage, a reason, and the role must be this tenant's", async () => {
      const isolated = await createTenant();
      const admin = (await createUser(isolated, Role.TenantAdmin, { password: PASSWORD })).user;
      await withFactor(admin);
      const adminClient = sessionOf(admin);
      const hr = (await createUser(isolated, Role.Hr, { password: PASSWORD })).user;

      const roleId = isolated.roleIds.hr_admin;
      expect((await sessionOf(hr).patch(`/api/settings/roles/${roleId}/mfa`, { requiresMfa: true, reason: "No permission" })).status).toBe(403);
      expect((await adminClient.patch<ErrorBody>(`/api/settings/roles/${roleId}/mfa`, { requiresMfa: true })).status).toBe(400);
      expect((await adminClient.patch<ErrorBody>(`/api/settings/roles/${other.roleIds.hr_admin}/mfa`, { requiresMfa: true, reason: "Not mine" })).status).toBe(404);
      expect((await ownerPrisma.roleDefinition.findUnique({ where: { id: other.roleIds.hr_admin } }))?.requiresMfa).toBe(false);
    });

    it("a new tenant's Super Admin and Payroll Admin roles start flagged", async () => {
      const rows = await ownerPrisma.roleDefinition.findMany({ where: { tenantId: tenant.id, requiresMfa: true }, select: { code: true } });
      expect(rows.map((row) => row.code).sort()).toEqual(["payroll_admin", "super_admin"]);
    });
  });

  // ── replacing the authenticator (decision OWN-16) ─────────────────────────────────────────────
  describe("replace", () => {
    it("needs the password and a valid code; a wrong proof issues nothing and the factor is unchanged", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const client = sessionOf(user);
      const before = await ownerPrisma.mfaFactor.findUniqueOrThrow({ where: { userId: user.id } });

      expect((await client.post<ErrorBody>("/api/auth/mfa/setup", { password: PASSWORD })).status).toBe(400);
      const badPassword = await client.post<ErrorBody>("/api/auth/mfa/setup", { password: "not-my-password", code: codeAt(secret, 1) });
      expect(badPassword.status).toBe(400);
      expect(badPassword.body.error).toMatchObject({ field: "password" });
      const badCode = await client.post<ErrorBody>("/api/auth/mfa/setup", { password: PASSWORD, code: WRONG_CODE });
      expect(badCode.status).toBe(400);
      // An empty body while a factor is on is still the old 409.
      expect((await client.post<ErrorBody>("/api/auth/mfa/setup")).status).toBe(409);
      expect(await ownerPrisma.mfaFactor.findUniqueOrThrow({ where: { userId: user.id } })).toEqual(before);
    });

    it("a token is bound to its user, refused when forged, and dies if the factor changed meanwhile", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const client = sessionOf(user);
      const started = await client.post<MfaSetupResponse>("/api/auth/mfa/setup", { password: PASSWORD, code: codeAt(secret, 1) });
      expect(started.status, started.text).toBe(200);
      const token = started.body.replacementToken!;

      const stranger = await newUser();
      await withFactor(stranger);
      expect((await sessionOf(stranger).post<ErrorBody>("/api/auth/mfa/confirm", { code: codeAt(started.body.secret), replacementToken: token })).status).toBe(409);
      expect((await client.post<ErrorBody>("/api/auth/mfa/confirm", { code: codeAt(started.body.secret), replacementToken: `${token}x` })).status).toBe(409);

      // The factor is turned off and on again in between: the old token no longer matches it.
      await ownerPrisma.mfaFactor.update({ where: { userId: user.id }, data: { confirmedAt: new Date(Date.now() + 1000) } });
      expect((await client.post<ErrorBody>("/api/auth/mfa/confirm", { code: codeAt(started.body.secret), replacementToken: token })).status).toBe(409);
      expect(await auditRows({ actorUserId: user.id, action: "mfa.replace" })).toHaveLength(0);
    });

    it("an ordinary user replaces their authenticator: audited, notified, new recovery codes", async () => {
      const user = await newUser();
      const { secret, recoveryCodes } = await withFactor(user);
      const client = sessionOf(user);
      expect((await client.get<MfaStatus>("/api/auth/mfa")).body).toMatchObject({ canTurnOff: true });
      const started = await client.post<MfaSetupResponse>("/api/auth/mfa/setup", { password: PASSWORD, code: codeAt(secret, 1) });
      expect(started.status, started.text).toBe(200);
      const swapped = await client.post<MfaRecoveryCodesResponse>("/api/auth/mfa/confirm", { code: codeAt(started.body.secret), replacementToken: started.body.replacementToken });
      expect(swapped.status, swapped.text).toBe(200);
      expect(swapped.body.recoveryCodes).not.toContain(recoveryCodes[0]);
      expect(await ownerPrisma.mfaRecoveryCode.count({ where: { userId: user.id, usedAt: null } })).toBe(10);
      const [row] = await auditRows({ actorUserId: user.id, action: "mfa.replace" });
      expect(row?.recordId).toBe(user.id);
      expect(JSON.stringify(row)).not.toContain(started.body.secret);
    });
  });

  // ── 6 ── turning it off ──────────────────────────────────────────────────────────────────────
  describe("disable", () => {
    it("needs the password and a valid code; then removes the factor, audits and notifies", async () => {
      const user = await newUser();
      const { secret } = await withFactor(user);
      const client = sessionOf(user);

      const noCode = await client.post<ErrorBody>("/api/auth/mfa/disable", { password: PASSWORD });
      expect(noCode.status).toBe(400);
      const wrongPassword = await client.post<ErrorBody>("/api/auth/mfa/disable", { password: "not-my-password", code: codeAt(secret, 1) });
      expect(wrongPassword.status).toBe(400);
      expect(wrongPassword.body.error).toMatchObject({ field: "password" });
      const wrongCode = await client.post<ErrorBody>("/api/auth/mfa/disable", { password: PASSWORD, code: WRONG_CODE });
      expect(wrongCode.status).toBe(400);
      expect(wrongCode.body.error).toMatchObject({ field: "code" });
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: user.id } })).toBe(1);

      const ok = await client.post("/api/auth/mfa/disable", { password: PASSWORD, code: codeAt(secret, 1) });
      expect(ok.status, ok.text).toBe(200);
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: user.id } })).toBe(0);
      expect(await ownerPrisma.mfaRecoveryCode.count({ where: { userId: user.id } })).toBe(0);
      expect((await auditRows({ actorUserId: user.id })).map((row) => row.action)).toEqual(expect.arrayContaining(["mfa.disable", "auth.mfa_failed"]));
      expect((await noticesFor(user.id)).some((notice) => /turned off/.test(notice.body))).toBe(true);

      // And the next sign-in is a plain one.
      expect((await logIn(user.email)).body).toMatchObject({ ok: true, mfaRequired: false, user: { id: user.id } });
      expect((await client.post<ErrorBody>("/api/auth/mfa/disable", { password: PASSWORD, code: codeAt(secret, 1) })).status).toBe(409);
    });

    it("accepts a recovery code in place of the code", async () => {
      const user = await newUser();
      const { recoveryCodes } = await withFactor(user);
      const ok = await sessionOf(user).post("/api/auth/mfa/disable", { password: PASSWORD, recoveryCode: recoveryCodes[0] });
      expect(ok.status, ok.text).toBe(200);
    });

    it("a Super Admin who turns it off is held to set-up again", async () => {
      const admin = await newUser(Role.TenantAdmin);
      const { secret } = await enrol(admin);
      const client = sessionOf(admin);
      expect((await client.get("/api/settings/company")).status).toBe(200);

      expect((await client.post("/api/auth/mfa/disable", { password: PASSWORD, code: codeAt(secret, 1) })).status).toBe(200);
      expect((await client.get<ErrorBody>("/api/settings/company")).body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
    });

    it("the organization owner (OWN-1) holding no role at all must enrol, cannot turn it off, and replaces it without ever being unprotected", async () => {
      // Ownership alone makes the factor mandatory: no role, no override. Decision OWN-16: the owner cannot turn it off
      // (that would open a window in which the password alone could enrol someone else's app); a lost phone is handled
      // by signing in with a recovery code and REPLACING the authenticator, the old one counting until the new one is in.
      const owner = (await createUser(other, Role.TenantAdmin, { password: PASSWORD, withEmployee: false, templates: [] })).user;
      await ownerPrisma.tenant.update({ where: { id: other.id }, data: { ownerUserId: owner.id } });
      try {
        const client = sessionOf(owner);
        expect((await client.get<ErrorBody>("/api/settings/company")).body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
        const first = await enrol(owner);
        expect((await client.get("/api/settings/company")).status).toBe(200);
        expect((await client.get<MfaStatus>("/api/auth/mfa")).body).toMatchObject({ enrolled: true, required: true, canTurnOff: false });

        // Turning it off is refused before any proof is checked: the factor, and the recovery code offered, are untouched.
        const off = await client.post<ErrorBody>("/api/auth/mfa/disable", { password: PASSWORD, recoveryCode: first.recoveryCodes[0] });
        expect(off.status).toBe(409);
        expect(off.body.error.message).toMatch(/organization owner/);
        expect(await ownerPrisma.mfaFactor.count({ where: { userId: owner.id, confirmedAt: { not: null } } })).toBe(1);
        expect(await ownerPrisma.mfaRecoveryCode.count({ where: { userId: owner.id, usedAt: null } })).toBe(10);

        // Lost phone: sign in with a recovery code.
        const cookie = await startChallenge(owner);
        const signedIn = await verify(cookie, { recoveryCode: first.recoveryCodes[0] });
        expect(signedIn.status, signedIn.text).toBe(200);

        // Start the replacement with the password and another recovery code. Nothing is unprotected meanwhile: the old
        // factor still counts, the gates still answer, and a password-only sign-in still meets the second step.
        const started = await client.post<MfaSetupResponse>("/api/auth/mfa/setup", { password: PASSWORD, recoveryCode: first.recoveryCodes[1] });
        expect(started.status, started.text).toBe(200);
        expect(started.body.replacementToken).toBeTruthy();
        expect((await client.get("/api/settings/company")).status).toBe(200);
        expect((await logIn(owner.email)).body).toEqual({ mfaRequired: true });

        // Scanning the new QR code takes real time. The swap stamps the factor with its own confirmation time, which the
        // single-use guard compares against the token; a pinned clock would stamp the old time and defeat that check.
        vi.setSystemTime(Date.now() + 60_000);
        const wrong = await client.post<ErrorBody>("/api/auth/mfa/confirm", { code: WRONG_CODE, replacementToken: started.body.replacementToken });
        expect(wrong.status).toBe(400);
        const swapped = await client.post<MfaRecoveryCodesResponse>("/api/auth/mfa/confirm", { code: codeAt(started.body.secret), replacementToken: started.body.replacementToken });
        expect(swapped.status, swapped.text).toBe(200);
        expect(swapped.body.recoveryCodes).toHaveLength(10);
        expect((await client.get("/api/settings/company")).status).toBe(200);

        // The new app signs in; the old app and the old recovery codes no longer do.
        expect((await verify(await startChallenge(owner), { code: codeAt(first.secret, 1) })).status).toBe(401);
        expect((await verify(await startChallenge(owner), { recoveryCode: first.recoveryCodes[2] })).status).toBe(401);
        expect((await verify(await startChallenge(owner), { code: codeAt(started.body.secret, 1) })).status).toBe(200);

        // Single use: the same token cannot swap again.
        const replay = await client.post<ErrorBody>("/api/auth/mfa/confirm", { code: codeAt(started.body.secret), replacementToken: started.body.replacementToken });
        expect(replay.status).toBe(409);
        expect((await auditRows({ actorUserId: owner.id, action: "mfa.replace" }))).toHaveLength(1);
        expect((await noticesFor(owner.id)).some((notice) => /authenticator app for your account was replaced/.test(notice.body))).toBe(true);
      } finally {
        await ownerPrisma.tenant.update({ where: { id: other.id }, data: { ownerUserId: null } });
      }
    });

    it("is rate limited per user", async () => {
      Object.assign(rateLimits, { mfaProof: 2 });
      const user = await newUser();
      await withFactor(user);
      const client = sessionOf(user);
      expect((await client.post("/api/auth/mfa/disable", { password: PASSWORD, code: WRONG_CODE })).status).toBe(400);
      expect((await client.post("/api/auth/mfa/disable", { password: PASSWORD, code: WRONG_CODE })).status).toBe(400);
      expect((await client.post("/api/auth/mfa/disable", { password: PASSWORD, code: WRONG_CODE })).status).toBe(429);
    });
  });

  // ── 7 ── admin reset ─────────────────────────────────────────────────────────────────────────
  describe("admin reset", () => {
    const resettingAdmin = async (inTenantOf: TestTenant = tenant) => {
      const admin = (await createUser(inTenantOf, Role.TenantAdmin, { password: PASSWORD })).user;
      await withFactor(admin);
      return { admin, client: sessionOf(admin) };
    };

    it("removes the factor, ends the sessions, audits with the reason and tells the person", async () => {
      const { admin, client } = await resettingAdmin();
      const target = await newUser(Role.Hr);
      await withFactor(target);
      const challenge = await startChallenge(target);
      await ownerPrisma.refreshToken.create({
        data: { userId: target.id, tokenHash: `reset-${rand()}`, familyId: `fam-${rand()}`, expiresAt: new Date(Date.now() + 86_400_000) },
      });

      const missingReason = await client.post<ErrorBody>(`/api/settings/users/${target.id}/mfa/reset`, {});
      expect(missingReason.status).toBe(400);
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: target.id } })).toBe(1);

      const reset = await client.post(`/api/settings/users/${target.id}/mfa/reset`, { reason: "Lost the phone and the codes" });
      expect(reset.status, reset.text).toBe(200);
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: target.id } })).toBe(0);
      expect(await ownerPrisma.mfaRecoveryCode.count({ where: { userId: target.id } })).toBe(0);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: target.id, revokedAt: null } })).toBe(0);

      const [audit] = await auditRows({ action: "mfa.reset", recordId: target.id });
      expect(audit).toMatchObject({ actorUserId: admin.id, tenantId: tenant.id, reason: "Lost the phone and the codes", recordType: "User" });
      expect((await noticesFor(target.id)).some((notice) => /administrator reset/.test(notice.body))).toBe(true);

      // A password step they had already passed does not turn into a session; a fresh sign-in is a plain one.
      expect((await verify(challenge, { code: "123456" })).status).toBe(401);
      expect((await logIn(target.email)).body).toMatchObject({ ok: true, mfaRequired: false, user: { id: target.id } });
    });

    it("refuses to reset your own, someone with nothing to reset, and another tenant's user", async () => {
      const { admin, client } = await resettingAdmin();
      const own = await client.post<ErrorBody>(`/api/settings/users/${admin.id}/mfa/reset`, { reason: "Locking myself out" });
      expect(own.status).toBe(409);
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: admin.id } })).toBe(1);

      const plain = await newUser(Role.Employee);
      expect((await client.post<ErrorBody>(`/api/settings/users/${plain.id}/mfa/reset`, { reason: "Nothing to reset" })).status).toBe(409);

      const foreign = await newUser(Role.Hr, other);
      await withFactor(foreign);
      const crossTenant = await client.post<ErrorBody>(`/api/settings/users/${foreign.id}/mfa/reset`, { reason: "Not mine to reset" });
      expect(crossTenant.status).toBe(404);
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: foreign.id } })).toBe(1);
      expect((await client.post(`/api/settings/users/no-such-user/mfa/reset`, { reason: "Nobody" })).status).toBe(404);
    });

    it("is only for people who may manage settings or roles", async () => {
      const employee = await newUser(Role.Employee);
      const target = await newUser(Role.Hr);
      await withFactor(target);
      expect((await sessionOf(employee).post(`/api/settings/users/${target.id}/mfa/reset`, { reason: "I would like to" })).status).toBe(403);
      expect(await ownerPrisma.mfaFactor.count({ where: { userId: target.id } })).toBe(1);
    });

    it("the users list says who has a factor", async () => {
      const { client } = await resettingAdmin();
      const withIt = await newUser(Role.Hr);
      await withFactor(withIt);
      const without = await newUser(Role.Hr);
      const list = await client.get<{ items: { id: string; mfaEnrolled?: boolean }[] }>("/api/settings/users");
      expect(list.status, list.text).toBe(200);
      expect(list.body.items.find((item) => item.id === withIt.id)?.mfaEnrolled).toBe(true);
      expect(list.body.items.find((item) => item.id === without.id)?.mfaEnrolled).toBe(false);
    });

    describe("platform admins", () => {
      it("another platform admin resets one; not their own, not a tenant user", async () => {
        const first = await createPlatformAdmin({ password: PASSWORD });
        const second = await createPlatformAdmin({ password: PASSWORD });
        await withFactor(first);
        await withFactor(second);
        await ownerPrisma.refreshToken.create({
          data: { userId: second.id, tokenHash: `pa-${rand()}`, familyId: `fam-${rand()}`, expiresAt: new Date(Date.now() + 86_400_000) },
        });
        const client = sessionOf(first);

        const list = await client.get<{ items: { id: string; mfaEnrolled: boolean }[] }>("/api/platform-admins");
        expect(list.status, list.text).toBe(200);
        expect(list.body.items.find((item) => item.id === second.id)?.mfaEnrolled).toBe(true);

        expect((await client.post<ErrorBody>(`/api/platform-admins/${first.id}/mfa/reset`, { reason: "Locking myself out" })).status).toBe(409);
        const tenantUser = await newUser(Role.Hr);
        await withFactor(tenantUser);
        expect((await client.post<ErrorBody>(`/api/platform-admins/${tenantUser.id}/mfa/reset`, { reason: "Wrong kind of user" })).status).toBe(404);
        expect((await client.post<ErrorBody>(`/api/platform-admins/${second.id}/mfa/reset`, {})).status).toBe(400);

        const reset = await client.post(`/api/platform-admins/${second.id}/mfa/reset`, { reason: "Lost device and codes" });
        expect(reset.status, reset.text).toBe(200);
        expect(await ownerPrisma.mfaFactor.count({ where: { userId: second.id } })).toBe(0);
        expect(await ownerPrisma.refreshToken.count({ where: { userId: second.id, revokedAt: null } })).toBe(0);
        const [audit] = await auditRows({ action: "mfa.reset", recordId: second.id });
        expect(audit).toMatchObject({ actorUserId: first.id, tenantId: null, reason: "Lost device and codes" });
        expect(await ownerPrisma.mfaFactor.count({ where: { userId: tenantUser.id } })).toBe(1);

        // They are back to a restricted session until they enrol again.
        expect((await sessionOf(second).get<ErrorBody>("/api/tenants")).body.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
        expect((await client.post<ErrorBody>(`/api/platform-admins/${second.id}/mfa/reset`, { reason: "Again" })).status).toBe(409);
      });

      it("a tenant user cannot reach the platform routes", async () => {
        const admin = await newUser(Role.TenantAdmin);
        await withFactor(admin);
        expect((await sessionOf(admin).get("/api/platform-admins")).status).toBe(403);
      });
    });
  });

  // ── 8 ── isolation ───────────────────────────────────────────────────────────────────────────
  describe("isolation", () => {
    it("row-level security hides one tenant's factors, recovery codes and challenges from another", async () => {
      const mine = await newUser(Role.Hr);
      await withFactor(mine);
      await startChallenge(mine);

      const fromOther = await inTenant(other.id, async () => ({
        factors: await tenantPrisma.mfaFactor.findMany({ where: { userId: mine.id } }),
        codes: await tenantPrisma.mfaRecoveryCode.findMany({ where: { userId: mine.id } }),
        challenges: await tenantPrisma.mfaChallenge.findMany({ where: { userId: mine.id } }),
      }));
      expect(fromOther).toEqual({ factors: [], codes: [], challenges: [] });

      const fromOwn = await inTenant(tenant.id, () => tenantPrisma.mfaFactor.findMany({ where: { userId: mine.id } }));
      expect(fromOwn).toHaveLength(1);
    });

    it("one person's code does not sign in as another", async () => {
      const first = await newUser();
      const second = await newUser();
      await withFactor(first);
      const { secret } = await withFactor(second);
      expect((await verify(await startChallenge(first), { code: codeAt(secret, 1) })).status).toBe(401);
    });
  });
});
