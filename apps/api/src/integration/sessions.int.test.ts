import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { isTargetedScope, widerScope, type Scope } from "../lib/access/rbac.js";
import { getRoleTemplate, ROLE_TEMPLATES } from "../lib/access/role-templates.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createPlatformAdmin,
  createTenant,
  createUser,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { createClient, setCookieValues, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

type MeResponse = { user: { permissions: Record<string, string> } };

const PASSWORD = "Correct-Horse-9";

// Login is rate limited in memory (5 per email, 20 per IP per 15 minutes). This file signs in a handful of
// times; everything else mints tokens directly.
describe("PLT-002 / PLT-003 session gates", () => {
  let server: TestServer;
  let anonymous: ApiClient;
  let tenant: TestTenant;
  let admin: TestUser;
  let adminClient: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    anonymous = createClient(server.baseUrl);
    tenant = await createTenant();
    admin = (await createUser(tenant, Role.TenantAdmin)).user;
    adminClient = createClient(server.baseUrl, tokenFor(admin));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const signIn = async (email: string) => {
    const response = await anonymous.post("/api/auth/login", { email, password: PASSWORD });
    expect(response.status, response.text).toBe(200);
    const cookies = setCookieValues(response.headers);
    expect(cookies.access_token).toBeTruthy();
    expect(cookies.refresh_token).toBeTruthy();
    return { access: `access_token=${cookies.access_token}`, refresh: `refresh_token=${cookies.refresh_token}`, refreshRaw: cookies.refresh_token! };
  };

  describe("refresh-token rotation", () => {
    it("rotates on every use, and presenting an already-used token revokes the whole family", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const first = await signIn(user.email);

      expect((await anonymous.get("/api/auth/me", { cookie: first.access })).status).toBe(200);

      // Use #1: a new pair is issued.
      const rotated = await anonymous.post("/api/auth/refresh", undefined, { cookie: first.refresh });
      expect(rotated.status, rotated.text).toBe(200);
      const second = setCookieValues(rotated.headers);
      expect(second.refresh_token).toBeTruthy();
      expect(second.refresh_token).not.toBe(first.refreshRaw);

      // Reuse of the old token is refused…
      const reuse = await anonymous.post("/api/auth/refresh", undefined, { cookie: first.refresh });
      expect(reuse.status).toBe(401);

      // …and took the family with it: the token it had been rotated into no longer works either.
      const descendant = await anonymous.post("/api/auth/refresh", undefined, { cookie: `refresh_token=${second.refresh_token}` });
      expect(descendant.status).toBe(401);

      const family = await ownerPrisma.refreshToken.findMany({ where: { userId: user.id } });
      expect(family.length).toBe(2);
      expect(family.every((token) => token.revokedAt !== null)).toBe(true);
    });

    it("stores only a hash of the refresh token, never the raw value", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const session = await signIn(user.email);

      const rows = await ownerPrisma.refreshToken.findMany({ where: { userId: user.id } });
      expect(rows.map((row) => row.tokenHash)).toEqual([createHash("sha256").update(session.refreshRaw).digest("hex")]);
      expect(rows.some((row) => row.tokenHash === session.refreshRaw)).toBe(false);
    });
  });

  // Spec 42 technical closure — refresh-token reuse is a security event (owner decision 2, threat model). Each refused
  // presentation writes one `auth.refresh_reuse` row in the same committed transaction that revokes the family, so the
  // row survives the 401 it precedes. No raw token and no token hash is ever in the row.
  describe("refresh-token reuse audit (auth.refresh_reuse)", () => {
    const reuseRows = (userId: string) =>
      ownerPrisma.auditLog.findMany({ where: { action: "auth.refresh_reuse", recordId: userId }, orderBy: { createdAt: "asc" } });

    it("a spent token presented again writes one row (reason rotated_token_reused) that survives the 401 and names no secret", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const first = await signIn(user.email);
      const rotated = await anonymous.post("/api/auth/refresh", undefined, { cookie: first.refresh });
      expect(rotated.status).toBe(200);
      const second = setCookieValues(rotated.headers);

      const reuse = await anonymous.post("/api/auth/refresh", undefined, {
        cookie: first.refresh,
        headers: { "user-agent": "reuse-probe/1.0" },
      });
      expect(reuse.status).toBe(401);

      const rows = await reuseRows(user.id);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({ action: "auth.refresh_reuse", tenantId: tenant.id, actorUserId: user.id, recordType: "User", recordId: user.id });
      const familyId = (await ownerPrisma.refreshToken.findFirst({ where: { userId: user.id, tokenHash: createHash("sha256").update(first.refreshRaw).digest("hex") } }))!.familyId;
      expect(row!.diff).toEqual({ reason: { from: null, to: "rotated_token_reused" }, session: { from: null, to: familyId } });

      const serialised = JSON.stringify(row);
      expect(serialised).not.toContain(first.refreshRaw);
      expect(serialised).not.toContain(second.refresh_token!);
      expect(serialised).not.toContain(createHash("sha256").update(first.refreshRaw).digest("hex"));

      // The revocation the audit row describes really happened.
      const live = await ownerPrisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } });
      expect(live).toBe(0);
    });

    it("a token whose session already ended (sign-out) is recorded as session_ended, not as a rotation attack", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const session = await signIn(user.email);
      expect((await anonymous.post("/api/auth/logout", undefined, { cookie: session.refresh })).status).toBe(200);

      expect((await anonymous.post("/api/auth/refresh", undefined, { cookie: session.refresh })).status).toBe(401);

      const rows = await reuseRows(user.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.diff).toMatchObject({ reason: { from: null, to: "session_ended" } });
    });

    it("two presentations of one token at once: exactly one wins, the loser writes exactly one row", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const session = await signIn(user.email);

      const [a, b] = await Promise.all([
        anonymous.post("/api/auth/refresh", undefined, { cookie: session.refresh }),
        anonymous.post("/api/auth/refresh", undefined, { cookie: session.refresh }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 401]);

      const rows = await reuseRows(user.id);
      expect(rows).toHaveLength(1);
      expect(["rotated_token_reused", "concurrent_use"]).toContain((rows[0]!.diff as { reason: { to: string } }).reason.to);
    });

    it("an ordinary rotation writes no reuse row", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const first = await signIn(user.email);
      const rotated = await anonymous.post("/api/auth/refresh", undefined, { cookie: first.refresh });
      expect(rotated.status).toBe(200);
      const next = setCookieValues(rotated.headers);
      expect((await anonymous.post("/api/auth/refresh", undefined, { cookie: `refresh_token=${next.refresh_token}` })).status).toBe(200);

      expect(await reuseRows(user.id)).toHaveLength(0);
    });
  });

  describe("a disabled user", () => {
    it("is refused on their very next request, can't refresh, and can't sign in again", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });
      const session = await signIn(user.email);
      const hr = (cookie: string) => createClient(server.baseUrl).get<ErrorBody>("/api/core-hr/departments", { cookie });

      expect((await hr(session.access)).status).toBe(200);

      const disable = await adminClient.post(`/api/settings/users/${user.id}/disable`);
      expect(disable.status, disable.text).toBe(200);

      // The access token is still cryptographically valid (≈15 min) — the database row is what refuses it.
      expect((await hr(session.access)).status).toBe(401);
      expect((await anonymous.get("/api/auth/me", { cookie: session.access })).status).toBe(401);
      expect((await anonymous.post("/api/auth/refresh", undefined, { cookie: session.refresh })).status).toBe(401);

      const again = await anonymous.post<ErrorBody>("/api/auth/login", { email: user.email, password: PASSWORD });
      expect(again.status).toBe(401);
      expect(again.body.error.message).toBe("Invalid email or password");

      const live = await ownerPrisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } });
      expect(live).toBe(0);
    });

    it("gets the same answer at login as a wrong password does", async () => {
      const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD, status: "disabled" });
      const disabled = await anonymous.post<ErrorBody>("/api/auth/login", { email: user.email, password: PASSWORD });
      const wrong = await anonymous.post<ErrorBody>("/api/auth/login", { email: user.email, password: "not-the-password" });
      expect(disabled.status).toBe(401);
      // Everything but the per-request correlation id (spec 28) — that differs on purpose, and says nothing about the account.
      const withoutCorrelationId = ({ error: { correlationId: _ignored, ...error } }: ErrorBody & { error: { correlationId?: string } }) => ({ error });
      expect(withoutCorrelationId(disabled.body)).toEqual(withoutCorrelationId(wrong.body));
    });
  });

  describe("a role change", () => {
    it("applies on the next request with the old token, in both directions", async () => {
      const { user } = await createUser(tenant, Role.Hr);
      const oldToken = tokenFor(user); // minted while the user was hr
      const asUser = createClient(server.baseUrl, oldToken);

      expect((await asUser.get("/api/core-hr/departments")).status).toBe(200);

      const demote = await adminClient.patch(`/api/settings/users/${user.id}/role`, { role: "employee", reason: "Integration test" });
      expect(demote.status, demote.text).toBe(200);
      const denied = await asUser.get<ErrorBody>("/api/core-hr/departments");
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe("FORBIDDEN");

      const promote = await adminClient.patch(`/api/settings/users/${user.id}/role`, { role: "hr", reason: "Integration test" });
      expect(promote.status, promote.text).toBe(200);
      expect((await asUser.get("/api/core-hr/departments")).status).toBe(200);
    });
  });

  describe("GET /api/auth/me permissions (spec 26a)", () => {
    it("returns exactly what resolveAccess gives, for each of the 13 templates", async () => {
      for (const template of ROLE_TEMPLATES) {
        const { user } = await createUser(tenant, Role.Employee, { templates: [template.code] });
        const response = await createClient(server.baseUrl, tokenFor(user)).get<MeResponse>("/api/auth/me");
        expect(response.status, template.code).toBe(200);

        // A targeted grant (entity/branch/department) with no target fails closed, same as every other
        // assignment (buildAccess) — `createUser`'s `templates` option assigns no target, so these are
        // expected to be absent here, not a bug in either the template or the resolver.
        const expected = Object.fromEntries(
          template.grants.filter((grant) => !isTargetedScope(grant.scope as Scope)).map((grant) => [grant.permission, grant.scope]),
        );
        expect(response.body.user.permissions, template.code).toEqual(expected);
      }
    });

    it("is the union for two roles, {} for no roles, and {} for a platform admin", async () => {
      const { user: both } = await createUser(tenant, Role.Employee, { templates: ["manager", "auditor"] });
      const unionResponse = await createClient(server.baseUrl, tokenFor(both)).get<MeResponse>("/api/auth/me");
      expect(unionResponse.status, unionResponse.text).toBe(200);

      const expectedUnion: Record<string, Scope> = {};
      for (const grant of [...getRoleTemplate("manager").grants, ...getRoleTemplate("auditor").grants]) {
        expectedUnion[grant.permission] = expectedUnion[grant.permission]
          ? widerScope(expectedUnion[grant.permission]!, grant.scope)
          : grant.scope;
      }
      expect(unionResponse.body.user.permissions).toEqual(expectedUnion);

      const { user: noRoles } = await createUser(tenant, Role.Employee, { templates: [] });
      const noneResponse = await createClient(server.baseUrl, tokenFor(noRoles)).get<MeResponse>("/api/auth/me");
      expect(noneResponse.status, noneResponse.text).toBe(200);
      expect(noneResponse.body.user.permissions).toEqual({});

      const platformResponse = await createClient(server.baseUrl, tokenFor(await createPlatformAdmin())).get<MeResponse>("/api/auth/me");
      expect(platformResponse.status, platformResponse.text).toBe(200);
      expect(platformResponse.body.user.permissions).toEqual({});
    });

    it("is never cached: no-store on every answer, and a revalidation is answered in full, not 304", async () => {
      const tenantUser = createClient(server.baseUrl, tokenFor(admin));
      const first = await tenantUser.get("/api/auth/me");
      expect(first.status, first.text).toBe(200);
      expect(first.headers.get("cache-control")).toBe("no-store");

      // A browser that still held another account's copy would revalidate with its ETag; it must get a full answer.
      const platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
      const etag = first.headers.get("etag");
      const revalidated = await platform.get("/api/auth/me", etag ? { headers: { "if-none-match": etag } } : {});
      expect(revalidated.status).toBe(200);
      expect(revalidated.headers.get("cache-control")).toBe("no-store");

      // The refusal and the session-changing answers carry it too.
      const refused = await anonymous.get("/api/auth/me");
      expect(refused.status).toBe(401);
      expect(refused.headers.get("cache-control")).toBe("no-store");
      const signedOut = await anonymous.post("/api/auth/logout");
      expect(signedOut.headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("tokens", () => {
    it("a token for a user in another tenant's id space does not authenticate: tenant comes from the user row", async () => {
      const other = await createTenant();
      const { user } = await createUser(tenant, Role.Hr);
      // Same user id, but the token claims a different tenant — the row says otherwise, so it is refused.
      const forged = tokenFor({ id: user.id, tenantId: other.id, role: Role.Hr });
      const response = await createClient(server.baseUrl, forged).get("/api/core-hr/departments");
      expect(response.status).toBe(401);
    });

    it("garbage and missing tokens are 401", async () => {
      expect((await anonymous.get("/api/core-hr/departments", { cookie: "access_token=not-a-jwt" })).status).toBe(401);
      expect((await anonymous.get("/api/core-hr/departments")).status).toBe(401);
    });
  });
});
