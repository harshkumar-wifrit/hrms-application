// The TEMPORARY relaxed development password policy (AUTH_RELAXED_PASSWORD_POLICY=true), end to end against a real
// Postgres and the whole Express stack: every workflow that sets a password (reset, accept invite, change) takes a
// four-character password for every role, sign-in still checks the hash, and nothing else about auth changes.
//
// `setup-env.ts` pins the flag to false for every other suite; this file turns it on before the app is imported (each
// test file loads its own module graph, so `env.ts` reads it fresh here).
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AUTH_RELAXED_PASSWORD_POLICY = "true";
});

import { Role } from "@hrms/shared";
import { passwordPolicyMode } from "../lib/auth/password-check.js";
import { deliverEmail } from "../modules/notifications/email-job.js";
import type { EmailMessage, EmailProvider } from "../lib/notify/email-provider.js";
import { rateLimits } from "../middleware/rate-limit.js";
import { cleanupCreated, createPlatformAdmin, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const STRONG = "Correct-Horse-9-battery";
const rand = (): string => randomBytes(4).toString("hex");

const capture = (): EmailProvider & { sent: EmailMessage[] } => {
  const sent: EmailMessage[] = [];
  return { name: "capture", sent, send: async (message) => (sent.push(message), { providerMessageId: `c-${sent.length}` }) };
};

const tokenIn = (text: string): string => {
  const match = /token=([0-9a-f]{64})/.exec(text);
  expect(match, `no link in:\n${text}`).not.toBeNull();
  return match![1]!;
};

describe("relaxed development password policy (AUTH_RELAXED_PASSWORD_POLICY=true)", () => {
  let server: TestServer;
  let anonymous: ApiClient;
  let tenant: TestTenant;
  const defaultLimits = { ...rateLimits };

  beforeAll(async () => {
    Object.assign(rateLimits, { loginIp: 10_000, forgotIp: 10_000, forgotEmail: 10_000, linkIp: 10_000 });
    server = await startTestServer();
    anonymous = createClient(server.baseUrl);
    tenant = await createTenant();
  });

  afterAll(async () => {
    Object.assign(rateLimits, defaultLimits);
    await server?.close();
    await cleanupCreated();
  });

  const login = (email: string, password: string) => anonymous.post<ErrorBody>("/api/auth/login", { email, password });

  const emailedToken = async (user: { id: string; tenantId: string | null }): Promise<string> => {
    const provider = capture();
    const deliveries = await ownerPrisma.notificationDelivery.findMany({
      where: { status: { in: ["queued", "failed"] }, notification: { userId: user.id } },
      orderBy: { createdAt: "asc" },
    });
    for (const delivery of deliveries) await inTenant(user.tenantId!, () => deliverEmail(delivery.id, { attempt: 1, maxAttempts: 5 }, provider));
    const withLink = provider.sent.filter((mail) => /token=[0-9a-f]{64}/.test(mail.text));
    return tokenIn(withLink.at(-1)!.text);
  };

  const resetLinkFor = async (user: TestUser): Promise<string> => {
    expect((await anonymous.post("/api/auth/forgot-password", { email: user.email })).status).toBe(200);
    return emailedToken(user);
  };

  it("is active in this file only because the flag is set (and the process is not production)", () => {
    expect(passwordPolicyMode).toBe("relaxed");
  });

  describe.each([Role.TenantAdmin, Role.Hr, Role.Manager, Role.Employee])("%s", (role) => {
    it("keeps its existing strong password, resets to a four-character one, and sign-in checks the hash", async () => {
      const { user } = await createUser(tenant, role, { password: STRONG });

      // Existing credentials are untouched and still work; a wrong password is still refused.
      expect((await login(user.email, STRONG)).status).toBe(200);
      expect((await login(user.email, "nope")).status).toBe(401);

      const token = await resetLinkFor(user);
      const tooShort = await anonymous.post<ErrorBody>("/api/auth/reset-password", { token, password: "abc" });
      expect(tooShort.status).toBe(400);
      expect(tooShort.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "password", message: "Use at least 4 characters" });

      // The refused try did not spend the link.
      const ok = await anonymous.post("/api/auth/reset-password", { token, password: "test" });
      expect(ok.status, ok.text).toBe(200);

      // Still hashed with bcrypt, never stored as given.
      const stored = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { password: true } });
      expect(stored.password).not.toBe("test");
      expect(stored.password).toMatch(/^\$2[aby]\$/);

      expect((await login(user.email, "test")).status).toBe(200);
      expect((await login(user.email, "tes")).status).toBe(401);
      expect((await login(user.email, STRONG)).status).toBe(401);
    });
  });

  it("an invited user (employee onboarding / account activation) can choose a four-character password and sign in", async () => {
    const { user: admin } = await createUser(tenant, Role.TenantAdmin);
    const adminClient = createClient(server.baseUrl, tokenFor(admin));
    const email = `invitee-${rand()}@invite.test.example`;
    const created = await adminClient.post<{ item: { id: string } }>("/api/settings/users", { name: "Invited Person", email, role: "employee" });
    expect(created.status, created.text).toBe(201);
    const token = await emailedToken({ id: created.body.item.id, tenantId: tenant.id });

    expect((await anonymous.post<ErrorBody>("/api/auth/accept-invite", { token, password: "12" })).status).toBe(400);
    const accepted = await anonymous.post("/api/auth/accept-invite", { token, password: "1234" });
    expect(accepted.status, accepted.text).toBe(200);
    expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: created.body.item.id } })).status).toBe("active");
    expect((await login(email, "1234")).status).toBe(200);
  });

  it("change-password takes four characters but still needs the right current password, for a platform admin too", async () => {
    const platformAdmin = await createPlatformAdmin({ password: STRONG });
    const { user: employee } = await createUser(tenant, Role.Employee, { password: STRONG });

    for (const user of [platformAdmin, employee]) {
      const client = createClient(server.baseUrl, tokenFor(user));
      const wrongCurrent = await client.post<ErrorBody>("/api/auth/change-password", { currentPassword: "not-mine", newPassword: "abcd" });
      expect(wrongCurrent.status).toBe(400);
      expect(wrongCurrent.body.error.field).toBe("currentPassword");

      const tooShort = await client.post<ErrorBody>("/api/auth/change-password", { currentPassword: STRONG, newPassword: "abc" });
      expect(tooShort.status).toBe(400);
      expect(tooShort.body.error.field).toBe("newPassword");

      const changed = await client.post("/api/auth/change-password", { currentPassword: STRONG, newPassword: "abcd" });
      expect(changed.status, changed.text).toBe(200);
      expect((await login(user.email, "abcd")).status).toBe(200);
      expect((await login(user.email, STRONG)).status).toBe(401);
    }
  });
});
