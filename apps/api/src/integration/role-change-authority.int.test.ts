// Fix 09 — role-change authority (PLT-004; PRD §7 rules 2, 5, 8), against real Postgres. Three Settings → Users
// writes changed what a person may do while being guarded only by `settings:manage`:
//
//   PATCH /api/settings/users/:id/role     — the main-role change swaps a role template;
//   POST  /api/settings/users              — an invite gives the new login a role template;
//   POST  /api/settings/users/:id/disable  — disabling takes everything a person may do at once.
//
// They now need the same authority as assigning and revoking roles (role:assign, plus role:manage for a role that
// manages roles), read from live grants inside the role-administration lock, and disabling keeps the last active
// Super Admin. Every refusal is checked to leave the target, their roles, the audit log and their notifications
// untouched.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

const SETTINGS = "/api/settings";
const REASON = "Fix 09 regression";
const rand = (): string => randomBytes(4).toString("hex");

type UserResponse = { item: { id: string; role: string; status: string } };

describe("fix 09 — PLT-004 role-change authority on Settings → Users", () => {
  let server: TestServer;

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient =>
    createClient(server.baseUrl, tokenFor({ id: user.id, tenantId: user.tenantId, role: user.role }));

  /** A custom role written straight to the database as the owner — no checks, no audit. */
  const customRole = async (tenant: TestTenant, grants: readonly (readonly [string, string])[]) => {
    const suffix = rand();
    const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `custom_${suffix}`, name: `Custom ${suffix}` } });
    for (const [permission, scope] of grants) {
      await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: role.id, permission, scope: scope as never } });
    }
    return role;
  };

  const give = (tenant: TestTenant, userId: string, roleId: string) =>
    ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId, roleId, grantedBy: "system" } });

  /** A login holding only a custom role with these grants — an actor who is not a Super Admin. */
  const actorWith = async (tenant: TestTenant, grants: readonly (readonly [string, string])[], label: Role = Role.Hr) => {
    const user = (await createUser(tenant, label, { templates: [] })).user;
    await give(tenant, user.id, (await customRole(tenant, grants)).id);
    return user;
  };

  const SETTINGS_ONLY = [["settings:manage", "all"]] as const;
  const SETTINGS_AND_ASSIGN = [["settings:manage", "all"], ["role:assign", "all"]] as const;
  const SETTINGS_AND_ROLE_ADMIN = [["settings:manage", "all"], ["role:assign", "all"], ["role:manage", "all"]] as const;

  const changeRole = (who: ApiClient, userId: string, role: string) =>
    who.patch<UserResponse & ErrorBody>(`${SETTINGS}/users/${userId}/role`, { role, reason: REASON });
  const invite = (who: ApiClient, tenant: TestTenant, role: string) =>
    who.post<UserResponse & ErrorBody>(`${SETTINGS}/users`, { name: "Invited Person", email: `invite-${rand()}@${tenant.marker}.test.example`, role });
  const disable = (who: ApiClient, userId: string) => who.post<UserResponse & ErrorBody>(`${SETTINGS}/users/${userId}/disable`);

  /** Everything a refused write must leave as it was: the login, its roles, its audit trail and its notifications. */
  const footprint = async (userId: string) => {
    const user = await ownerPrisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, status: true } });
    const roles = await ownerPrisma.userRole.findMany({ where: { userId }, select: { roleId: true }, orderBy: { roleId: "asc" } });
    const audits = await ownerPrisma.auditLog.count({ where: { recordId: userId } });
    const notices = await ownerPrisma.notification.count({ where: { userId } });
    const liveTokens = await ownerPrisma.refreshToken.count({ where: { userId, revokedAt: null } });
    return JSON.stringify({ user, roles: roles.map((row) => row.roleId), audits, notices, liveTokens });
  };

  const expectRefusedUntouched = async (attempt: () => Promise<{ status: number; text: string }>, userId: string, status = 403) => {
    const before = await footprint(userId);
    const response = await attempt();
    expect(response.status, response.text).toBe(status);
    expect(await footprint(userId)).toBe(before);
  };

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── 1. The Super Admin keeps every legitimate workflow ─────────────────────────────────────────
  describe("legitimate Super Admin administration still works", () => {
    it("PLT-004 promote to Tenant Admin, demote, invite a Tenant Admin, and disable a second Super Admin — each audited once", async () => {
      const t = await createTenant();
      const owner = (await createUser(t, Role.TenantAdmin)).user;
      const asOwner = client(owner);
      const target = (await createUser(t, Role.Employee)).user;

      const promoted = await changeRole(asOwner, target.id, "tenant_admin");
      expect(promoted.status, promoted.text).toBe(200);
      expect(await ownerPrisma.userRole.count({ where: { userId: target.id, roleId: t.roleIds.super_admin } })).toBe(1);

      const demoted = await changeRole(asOwner, target.id, "hr");
      expect(demoted.status, demoted.text).toBe(200);
      expect(await ownerPrisma.userRole.count({ where: { userId: target.id, roleId: t.roleIds.super_admin } })).toBe(0);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: target.id, action: "user.role_change" } })).toBe(2);
      expect(await ownerPrisma.notification.count({ where: { userId: target.id, type: "NT-06" } })).toBe(2);

      const invited = await invite(asOwner, t, "tenant_admin");
      expect(invited.status, invited.text).toBe(201);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: invited.body.item.id, action: "user.invite" } })).toBe(1);

      const second = (await createUser(t, Role.TenantAdmin)).user;
      const disabled = await disable(asOwner, second.id);
      expect(disabled.status, disabled.text).toBe(200);
      expect(disabled.body.item.status).toBe("disabled");
      expect(await ownerPrisma.auditLog.count({ where: { recordId: second.id, action: "user.disable" } })).toBe(1);
    });

    it("disabling still ends every session of the person disabled", async () => {
      const t = await createTenant();
      const owner = (await createUser(t, Role.TenantAdmin)).user;
      const target = (await createUser(t, Role.Employee)).user;
      await ownerPrisma.refreshToken.create({
        data: { userId: target.id, tokenHash: `hash-${rand()}`, familyId: `fam-${rand()}`, expiresAt: new Date(Date.now() + 86_400_000) },
      });

      expect((await disable(client(owner), target.id)).status).toBe(200);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: target.id, revokedAt: null } })).toBe(0);
      expect((await client(target).get("/api/auth/me")).status).toBe(401);
    });
  });

  // ── 2. settings:manage alone no longer changes what anyone may do ──────────────────────────────
  describe("a settings manager without role:assign", () => {
    let t: TestTenant;
    let asSettings: ApiClient;

    beforeAll(async () => {
      t = await createTenant();
      await createUser(t, Role.TenantAdmin);
      asSettings = client(await actorWith(t, SETTINGS_ONLY));
    });

    it("cannot change anyone's main role, even employee → HR", async () => {
      const target = (await createUser(t, Role.Employee)).user;
      await expectRefusedUntouched(() => changeRole(asSettings, target.id, "hr"), target.id);
    });

    it("cannot invite anyone, because an invite gives a role — and no login is created", async () => {
      const email = `invite-${rand()}@${t.marker}.test.example`;
      const refused = await asSettings.post<ErrorBody>(`${SETTINGS}/users`, { name: "Nobody", email, role: "employee" });
      expect(refused.status).toBe(403);
      expect(await ownerPrisma.user.count({ where: { email } })).toBe(0);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: t.id, action: "user.invite" } })).toBe(0);
    });

    it("still disables someone who administers no roles", async () => {
      const target = (await createUser(t, Role.Employee)).user;
      expect((await disable(asSettings, target.id)).status).toBe(200);
    });

    it("cannot disable an Organization Admin or a Super Admin", async () => {
      const orgAdmin = (await createUser(t, Role.Hr, { templates: ["organization_admin"] })).user;
      const superAdmin = (await createUser(t, Role.TenantAdmin)).user;
      await expectRefusedUntouched(() => disable(asSettings, orgAdmin.id), orgAdmin.id);
      await expectRefusedUntouched(() => disable(asSettings, superAdmin.id), superAdmin.id);
    });
  });

  // ── 3. role:assign without role:manage: ordinary roles yes, roles that manage roles no ─────────
  describe("an assigner who cannot manage roles (settings:manage + role:assign)", () => {
    let t: TestTenant;
    let assigner: TestUser;
    let asAssigner: ApiClient;

    beforeAll(async () => {
      t = await createTenant();
      await createUser(t, Role.TenantAdmin);
      assigner = await actorWith(t, SETTINGS_AND_ASSIGN);
      asAssigner = client(assigner);
    });

    it("PLT-004 moves an employee to HR — the authorized change", async () => {
      const target = (await createUser(t, Role.Employee)).user;
      const moved = await changeRole(asAssigner, target.id, "hr");
      expect(moved.status, moved.text).toBe(200);
      expect(await ownerPrisma.userRole.count({ where: { userId: target.id, roleId: t.roleIds.hr_admin } })).toBe(1);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: target.id, action: "user.role_change", actorUserId: assigner.id } })).toBe(1);
    });

    it("cannot promote anyone to Tenant Admin", async () => {
      const target = (await createUser(t, Role.Employee)).user;
      await expectRefusedUntouched(() => changeRole(asAssigner, target.id, "tenant_admin"), target.id);
    });

    it("cannot demote a Tenant Admin", async () => {
      const target = (await createUser(t, Role.TenantAdmin)).user;
      await expectRefusedUntouched(() => changeRole(asAssigner, target.id, "employee"), target.id);
    });

    it("cannot invite a Tenant Admin — no extra Super Admin account to escalate through", async () => {
      const email = `escalate-${rand()}@${t.marker}.test.example`;
      const refused = await asAssigner.post<ErrorBody>(`${SETTINGS}/users`, { name: "Second Me", email, role: "tenant_admin" });
      expect(refused.status).toBe(403);
      expect(await ownerPrisma.user.count({ where: { email } })).toBe(0);
    });

    it("can invite an HR login, but cannot then lift that account to Tenant Admin", async () => {
      const invited = await invite(asAssigner, t, "hr");
      expect(invited.status, invited.text).toBe(201);
      await expectRefusedUntouched(() => changeRole(asAssigner, invited.body.item.id, "tenant_admin"), invited.body.item.id);
    });

    it("cannot disable a Super Admin, but can disable an Organization Admin", async () => {
      const superAdmin = (await createUser(t, Role.TenantAdmin)).user;
      await expectRefusedUntouched(() => disable(asAssigner, superAdmin.id), superAdmin.id);

      const orgAdmin = (await createUser(t, Role.Hr, { templates: ["organization_admin"] })).user;
      expect((await disable(asAssigner, orgAdmin.id)).status).toBe(200);
    });

    it("cannot change its own main role", async () => {
      await expectRefusedUntouched(() => changeRole(asAssigner, assigner.id, "tenant_admin"), assigner.id, 409);
    });

    it("another tenant's user is a 404 for every one of the three writes, and nothing there changes", async () => {
      const other = await createTenant();
      const foreign = (await createUser(other, Role.TenantAdmin)).user;
      await expectRefusedUntouched(() => changeRole(asAssigner, foreign.id, "hr"), foreign.id, 404);
      await expectRefusedUntouched(() => disable(asAssigner, foreign.id), foreign.id, 404);
    });
  });

  // ── 4. Authority comes from live grants, never from the token or a role's name ─────────────────
  describe("authority is read from live grants on every request", () => {
    it("a token that still says tenant_admin carries nothing once the person's grants are gone", async () => {
      const t = await createTenant();
      await createUser(t, Role.TenantAdmin);
      // A former admin whose Super Admin assignment was revoked: the label on the login and in the token is stale.
      const former = (await createUser(t, Role.TenantAdmin, { templates: [] })).user;
      const stale = client(former);
      const target = (await createUser(t, Role.Employee)).user;

      expect((await changeRole(stale, target.id, "tenant_admin")).status).toBe(403);
      expect((await invite(stale, t, "tenant_admin")).status).toBe(403);
      expect((await disable(stale, target.id)).status).toBe(403);
      expect(await footprint(target.id)).toContain('"status":"active"');
    });

    it("authority taken away between two requests is gone on the second", async () => {
      const t = await createTenant();
      await createUser(t, Role.TenantAdmin);
      const role = await customRole(t, SETTINGS_AND_ASSIGN);
      const actor = (await createUser(t, Role.Hr, { templates: [] })).user;
      const assignment = await give(t, actor.id, role.id);
      const asActor = client(actor);
      const first = (await createUser(t, Role.Employee)).user;
      const second = (await createUser(t, Role.Employee)).user;

      expect((await changeRole(asActor, first.id, "hr")).status).toBe(200);
      await ownerPrisma.userRole.delete({ where: { id: assignment.id } });
      await expectRefusedUntouched(() => changeRole(asActor, second.id, "hr"), second.id);
    });

    it("a template edited to manage roles needs role:manage to hand out, whatever its name", async () => {
      const t = await createTenant();
      await createUser(t, Role.TenantAdmin);
      await ownerPrisma.roleGrant.create({ data: { tenantId: t.id, roleId: t.roleIds.hr_admin, permission: "role:manage", scope: "all" } });
      const asAssigner = client(await actorWith(t, SETTINGS_AND_ASSIGN));
      const target = (await createUser(t, Role.Employee)).user;

      await expectRefusedUntouched(() => changeRole(asAssigner, target.id, "hr"), target.id);
    });
  });

  // ── 5. Segregation of duties still applies to the main-role change ─────────────────────────────
  it("PLT-004 a main-role change that would join both halves of a segregation-of-duties pair is refused and rolled back", async () => {
    const t = await createTenant();
    const owner = (await createUser(t, Role.TenantAdmin)).user;
    await ownerPrisma.roleGrant.create({ data: { tenantId: t.id, roleId: t.roleIds.manager, permission: "payroll:approve", scope: "all" } });
    const target = (await createUser(t, Role.Employee)).user;
    await give(t, target.id, (await customRole(t, [["payroll:prepare", "all"]])).id);

    const before = await footprint(target.id);
    const refused = await changeRole(client(owner), target.id, "manager");
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/payroll:prepare \+ payroll:approve/);
    expect(await footprint(target.id)).toBe(before);
  });

  // ── 6. The company always keeps an active Super Admin ──────────────────────────────────────────
  describe("the last active Super Admin cannot be disabled", () => {
    it("PLT-004 refused while they are the only active one — an invited Super Admin does not count; with a second active one it goes through", async () => {
      const t = await createTenant();
      const only = (await createUser(t, Role.TenantAdmin)).user;
      // The actor manages roles through a custom role, so they are not themselves a Super Admin.
      const asRoleAdmin = client(await actorWith(t, SETTINGS_AND_ROLE_ADMIN));

      const refused = await disable(asRoleAdmin, only.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/last Super Admin/);

      const pending = (await createUser(t, Role.TenantAdmin, { status: "invited" })).user;
      await expectRefusedUntouched(() => disable(asRoleAdmin, only.id), only.id, 409);

      await ownerPrisma.user.update({ where: { id: pending.id }, data: { status: "active" } });
      expect((await disable(asRoleAdmin, only.id)).status).toBe(200);
    });

    it("an invited second Super Admin no longer lets the last active one be revoked or moved either", async () => {
      const t = await createTenant();
      const only = (await createUser(t, Role.TenantAdmin)).user;
      await createUser(t, Role.TenantAdmin, { status: "invited" });
      const asRoleAdmin = client(await actorWith(t, SETTINGS_AND_ROLE_ADMIN));
      const assignment = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: only.id } });

      await expectRefusedUntouched(
        () => asRoleAdmin.post(`${SETTINGS}/users/${only.id}/roles/${assignment.id}/revoke`, { reason: REASON }),
        only.id,
        409,
      );
      await expectRefusedUntouched(() => changeRole(asRoleAdmin, only.id, "hr"), only.id, 409);
    });
  });

  // ── 7. Concurrent administrative writes ────────────────────────────────────────────────────────
  describe("concurrent administrative writes", () => {
    it("two Super Admins disabling each other at once: exactly one wins", async () => {
      const t = await createTenant();
      await createUser(t, Role.TenantAdmin); // a third, so the last-Super-Admin rule is not what decides it
      const a = (await createUser(t, Role.TenantAdmin)).user;
      const b = (await createUser(t, Role.TenantAdmin)).user;

      const results = await Promise.all([disable(client(a), b.id), disable(client(b), a.id)]);

      expect(results.filter((result) => result.status === 200)).toHaveLength(1);
      expect(results.every((result) => [200, 401, 403].includes(result.status))).toBe(true);
      const statuses = await ownerPrisma.user.findMany({ where: { id: { in: [a.id, b.id] } }, select: { status: true } });
      expect(statuses.filter((row) => row.status === "disabled")).toHaveLength(1);
      expect(await ownerPrisma.auditLog.count({ where: { recordId: { in: [a.id, b.id] }, action: "user.disable" } })).toBe(1);
    });

    it("the last two Super Admins disabling each other at once: one always remains", async () => {
      const t = await createTenant();
      const a = (await createUser(t, Role.TenantAdmin)).user;
      const b = (await createUser(t, Role.TenantAdmin)).user;

      await Promise.all([disable(client(a), b.id), disable(client(b), a.id)]);

      const active = await ownerPrisma.userRole.count({
        where: { tenantId: t.id, role: { code: "super_admin" }, user: { status: "active" } },
      });
      expect(active).toBeGreaterThanOrEqual(1);
    });

    it("a Super Admin demoted while promoting someone else: the promotion only stands if it committed first", async () => {
      const t = await createTenant();
      const a = (await createUser(t, Role.TenantAdmin)).user;
      const b = (await createUser(t, Role.TenantAdmin)).user;
      const d = (await createUser(t, Role.Employee)).user;

      const [demote, promote] = await Promise.all([changeRole(client(a), b.id, "employee"), changeRole(client(b), d.id, "tenant_admin")]);

      expect(demote.status, demote.text).toBe(200);
      const promotedRow = await ownerPrisma.auditLog.findFirst({ where: { recordId: d.id, action: "user.role_change" } });
      const demotedRow = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: b.id, action: "user.role_change" } });
      if (promote.status === 200) {
        // Serial order: b still held Super Admin when the promotion committed.
        expect(promotedRow!.createdAt.getTime()).toBeLessThanOrEqual(demotedRow.createdAt.getTime());
      } else {
        expect(promote.status).toBe(403);
        expect(promotedRow).toBeNull();
        expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: d.id } })).role).toBe("employee");
      }
    });

    it("an invite racing the revoke of its sender's role:assign never creates a login after the revoke", async () => {
      const t = await createTenant();
      const owner = (await createUser(t, Role.TenantAdmin)).user;
      const role = await customRole(t, SETTINGS_AND_ASSIGN);
      const actor = (await createUser(t, Role.Hr, { templates: [] })).user;
      const assignment = await give(t, actor.id, role.id);
      const email = `race-${rand()}@${t.marker}.test.example`;

      const [revoked, invited] = await Promise.all([
        client(owner).post(`${SETTINGS}/users/${actor.id}/roles/${assignment.id}/revoke`, { reason: REASON }),
        client(actor).post<UserResponse>(`${SETTINGS}/users`, { name: "Racer", email, role: "employee" }),
      ]);

      expect(revoked.status, revoked.text).toBe(200);
      const revokeRow = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: actor.id, action: "user_role.revoke" } });
      if (invited.status === 201) {
        const inviteRow = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: invited.body.item.id, action: "user.invite" } });
        expect(inviteRow.createdAt.getTime()).toBeLessThanOrEqual(revokeRow.createdAt.getTime());
      } else {
        expect(invited.status).toBe(403);
        expect(await ownerPrisma.user.count({ where: { email } })).toBe(0);
      }
    });
  });

  // ── 7b. Decision 09-6: role management re-reads role:manage inside the lock ────────────────────
  // Deterministic, not a race: the test holds the tenant's role-administration lock itself, sends the request, waits
  // until Postgres shows that request queued behind the lock (so it has already passed `withTenant` on its
  // request-time authority), takes the actor's Super Admin role away and commits, and only then lets the request in.
  describe("decision 09-6 — authority revoked while a role-management write waits for the lock", () => {
    const lockKey = (tenantId: string) => `role-admin:${tenantId}`;

    const waitForLockWaiter = async (tenantId: string) => {
      for (let attempt = 0; attempt < 250; attempt += 1) {
        const [row] = await ownerPrisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objid::bigint = (hashtext(${lockKey(tenantId)})::bigint & 4294967295)`;
        if ((row?.n ?? 0) > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("the request never queued behind the role-administration lock");
    };

    /** Runs `attempt` while the lock is held; `meanwhile` runs inside the lock-holding transaction once the request waits. */
    const underHeldLock = async <T>(
      tenantId: string,
      attempt: () => Promise<T>,
      meanwhile: (tx: Pick<typeof ownerPrisma, "userRole">) => Promise<unknown>,
    ): Promise<T> => {
      let pending: Promise<T> | undefined;
      await ownerPrisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(tenantId)}))`;
          pending = attempt();
          await waitForLockWaiter(tenantId);
          await meanwhile(tx);
        },
        { timeout: 15_000 },
      );
      return pending!;
    };

    const stripSuperAdmin = (actorId: string) => (tx: Pick<typeof ownerPrisma, "userRole">) => tx.userRole.deleteMany({ where: { userId: actorId } });

    /** Everything a refused role-management write must leave as it was in this tenant. */
    const roleFootprint = async (tenantId: string, actorId: string) => {
      const roles = await ownerPrisma.roleDefinition.findMany({
        where: { tenantId },
        select: { id: true, status: true, requiresMfa: true, grants: { select: { permission: true, scope: true }, orderBy: { permission: "asc" } } },
        orderBy: { id: "asc" },
      });
      // The actor's own assignments are left out: taking them away is the test's doing.
      const assignments = await ownerPrisma.userRole.findMany({ where: { tenantId, userId: { not: actorId } }, select: { id: true }, orderBy: { id: "asc" } });
      const audits = await ownerPrisma.auditLog.count({ where: { tenantId, actorUserId: actorId } });
      const notices = await ownerPrisma.notification.count({ where: { tenantId } });
      return JSON.stringify({ roles, assignments, audits, notices });
    };

    const setup = async () => {
      const t = await createTenant();
      const keeper = (await createUser(t, Role.TenantAdmin)).user;
      const actor = (await createUser(t, Role.TenantAdmin)).user;
      const plain = await customRole(t, [["report:view", "all"]]);
      return { t, keeper, actor, plain };
    };

    type Attempt = (who: ApiClient, ids: { roleId: string; userRoleId: string }) => Promise<{ status: number; text: string }>;
    const attempts: [string, Attempt][] = [
      ["clone a role", (who, { roleId }) => who.post(`${SETTINGS}/roles/${roleId}/clone`, { name: `Copy ${rand()}`, reason: REASON })],
      ["edit a role's permissions", (who, { roleId }) => who.patch(`${SETTINGS}/roles/${roleId}/grants`, { grants: [{ permission: "role:manage", scope: "all" }], reason: REASON })],
      ["change a role's second-factor rule", (who, { roleId }) => who.patch(`${SETTINGS}/roles/${roleId}/mfa`, { requiresMfa: true, reason: REASON })],
      ["deactivate a role", (who, { roleId }) => who.post(`${SETTINGS}/roles/${roleId}/deactivate`, { reason: REASON })],
      ["confirm access in the review", (who, { userRoleId }) => who.post(`${SETTINGS}/access-review/${userRoleId}/confirm`, { note: null })],
      ["revoke access in the review", (who, { userRoleId }) => who.post(`${SETTINGS}/access-review/${userRoleId}/revoke`, { reason: REASON })],
    ];

    it.each(attempts)("PLT-004 %s: refused (403) and nothing changes", async (_label, attempt) => {
      const { t, keeper, actor, plain } = await setup();
      const keeperAssignment = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: keeper.id, roleId: t.roleIds.super_admin } });
      const before = await roleFootprint(t.id, actor.id);

      const response = await underHeldLock(t.id, () => attempt(client(actor), { roleId: plain.id, userRoleId: keeperAssignment.id }), stripSuperAdmin(actor.id));

      expect(response.status, response.text).toBe(403);
      expect(await roleFootprint(t.id, actor.id)).toBe(before);
      expect(await ownerPrisma.userRole.count({ where: { userId: actor.id } })).toBe(0);
    });

    it("PLT-004 reactivate a role: refused (403) and the role stays inactive", async () => {
      const { t, actor, plain } = await setup();
      await ownerPrisma.roleDefinition.update({ where: { id: plain.id }, data: { status: "inactive" } });

      const response = await underHeldLock(t.id, () => client(actor).post(`${SETTINGS}/roles/${plain.id}/reactivate`, { reason: REASON }), stripSuperAdmin(actor.id));

      expect(response.status, response.text).toBe(403);
      expect((await ownerPrisma.roleDefinition.findUniqueOrThrow({ where: { id: plain.id } })).status).toBe("inactive");
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: t.id, actorUserId: actor.id } })).toBe(0);
    });

    it("control: with the actor's authority left alone, the same queued write goes through once the lock is free", async () => {
      const { t, actor, plain } = await setup();

      const response = await underHeldLock(
        t.id,
        () => client(actor).patch(`${SETTINGS}/roles/${plain.id}/grants`, { grants: [{ permission: "report:view", scope: "team" }], reason: REASON }),
        async () => undefined,
      );

      expect(response.status, response.text).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: t.id, actorUserId: actor.id, action: "role.update_grants" } })).toBe(1);
    });
  });

  // ── 8. The Organization Admin's own workflow is unchanged ──────────────────────────────────────
  it("PLT-004 an Organization Admin still assigns and revokes ordinary roles, still cannot hand out Super Admin, and still has no Settings → Users writes", async () => {
    const t = await createTenant();
    await createUser(t, Role.TenantAdmin);
    const orgAdmin = (await createUser(t, Role.Hr, { templates: ["organization_admin"] })).user;
    const asOrgAdmin = client(orgAdmin);
    const target = (await createUser(t, Role.Employee)).user;

    const assigned = await asOrgAdmin.post<{ item: { id: string } }>(`${SETTINGS}/users/${target.id}/roles`, {
      roleId: t.roleIds.recruiter,
      scopeEntityId: null,
      scopeBranchId: null,
      scopeDepartmentId: null,
      reason: REASON,
    });
    expect(assigned.status, assigned.text).toBe(201);
    expect((await asOrgAdmin.post(`${SETTINGS}/users/${target.id}/roles/${assigned.body.item.id}/revoke`, { reason: REASON })).status).toBe(200);

    const superAdminGrant = await asOrgAdmin.post<ErrorBody>(`${SETTINGS}/users/${target.id}/roles`, {
      roleId: t.roleIds.super_admin,
      scopeEntityId: null,
      scopeBranchId: null,
      scopeDepartmentId: null,
      reason: REASON,
    });
    expect(superAdminGrant.status).toBe(403);

    // settings:manage still gates these routes, as before the fix.
    expect((await changeRole(asOrgAdmin, target.id, "hr")).status).toBe(403);
    expect((await invite(asOrgAdmin, t, "employee")).status).toBe(403);
    expect((await disable(asOrgAdmin, target.id)).status).toBe(403);
  });
});
