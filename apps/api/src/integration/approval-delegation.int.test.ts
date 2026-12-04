// Spec 38 — approval delegation, SLA timers and escalation (APR-003, APR-004, AU-04, NT-02, NT-03, AC-04; PRD §6.2,
// §7 rule 4), against a real Postgres: a delegate acting "on behalf of", the refusals (non-delegable permissions, the
// maximum length, loops), the 50/90/100 % timers run through the real scan with a controlled clock, escalation to the
// next approver or HR, HR's reassignment, and the database's refusal to alter or delete a delegation.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { Role, type ApprovalInboxResponse, type ApprovalRequestDetail, type DelegationItem, type DelegationListResponse } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { addDaysToIso, dateOfIso, todayInTimeZone } from "../lib/dates.js";
import { runDelegationEnd, runSlaScan } from "../modules/approvals/sla-scan.js";
import { GENERIC_SOURCE, publishChain, registerGenericApprovalSource, submitGeneric } from "../test-support/approvals.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const APPROVALS = "/api/approvals";
const LONG_TEST_MS = 120_000;
const HOUR = 60 * 60 * 1000;

type Detail = { item: ApprovalRequestDetail };
type Created = { item: DelegationItem };

/** One transaction as `hrms_app` with the tenant set, rolled back at the end — for raw SQL the API never runs. */
const asApp = async <T>(tenantId: string, fn: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
};

const failureOf = async (client: pg.Client, sql: string, params: unknown[]): Promise<{ code?: string; message: string } | null> => {
  await client.query("SAVEPOINT attempt");
  try {
    await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT attempt");
    return null;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT attempt");
    return err as { code?: string; message: string };
  }
};

describe("APR-003 / APR-004 / AU-04 delegation, time limits and escalation", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;

  // top ← boss ← staff, boss ← sub; peer, lead (a Team Lead, no approval:act), finance, hr and the admin sit outside it.
  let top: Prisma.EmployeeModel;
  let boss: Prisma.EmployeeModel;
  let staff: Prisma.EmployeeModel;
  let topUser: TestUser;
  let bossUser: TestUser;
  let staffUser: TestUser;
  let subUser: TestUser;
  let peerUser: TestUser;
  let leadUser: TestUser;
  let financeUser: TestUser;
  let hrUser: TestUser;
  let adminUser: TestUser;
  let outsiderUser: TestUser;

  let asBoss: ApiClient;
  let asStaff: ApiClient;
  let asPeer: ApiClient;
  let asLead: ApiClient;
  let asHr: ApiClient;
  // HR Executive holds no approval:configure, so it is the "anyone else" user in the checks below (PRD §6.2).
  let hrExecUser: TestUser;
  let asHrExec: ApiClient;
  let asAdmin: ApiClient;
  let asOutsider: ApiClient;
  let asTop: ApiClient;

  const client = (user: TestUser): ApiClient => createClient(server.baseUrl, tokenFor(user));
  const detail = async (id: string, as: ApiClient = asHr): Promise<ApprovalRequestDetail> => {
    const response = await as.get<Detail>(`${APPROVALS}/${id}`);
    expect(response.status, response.text).toBe(200);
    return response.body.item;
  };
  const pendingStep = (item: ApprovalRequestDetail) => item.steps.find((step) => step.round === item.round && step.status === "pending");
  const notices = (userId: string, type: string, requestId: string) =>
    ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, userId, type, link: `/requests/${requestId}` } });
  const auditRows = (action: string, recordId: string) => ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, action, recordId } });

  /** A delegation from `from` to `to`, through the API; `days` long and starting `startOffset` days from today. */
  const delegate = (as: ApiClient, to: TestUser, options: { startOffset?: number; days?: number; reason?: string } = {}) =>
    as.post<Created & ErrorBody>(`${APPROVALS}/delegations`, {
      delegateUserId: to.id,
      fromDate: addDaysToIso(today, options.startOffset ?? 0),
      toDate: addDaysToIso(today, (options.startOffset ?? 0) + (options.days ?? 5) - 1),
      reason: options.reason ?? "On leave this week",
    });

  /** Moves a delegation's dates (as the owner, bypassing the guard) to simulate the days passing. */
  const moveDelegation = (id: string, fromOffset: number, toOffset: number) =>
    ownerPrisma.delegation.update({ where: { id }, data: { fromDate: dateOfIso(addDaysToIso(today, fromOffset)), toDate: dateOfIso(addDaysToIso(today, toOffset)) } });

  /** The pending step of a request, straight from the database. */
  const stepOf = (requestId: string) => ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId, status: "pending" } });

  const scanAt = (now: Date) => inTenant(tenant.id, () => runSlaScan(now));

  beforeAll(async () => {
    registerGenericApprovalSource();
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    other = await createTenant();
    today = todayInTimeZone("Asia/Kolkata");

    top = await createEmployee(tenant, { name: "Tara Top" });
    boss = await createEmployee(tenant, { name: "Bala Boss", managerId: top.id });
    staff = await createEmployee(tenant, { name: "Sita Staff", managerId: boss.id });
    const sub = await createEmployee(tenant, { name: "Suresh Sub", managerId: boss.id });
    const peer = await createEmployee(tenant, { name: "Pia Peer", managerId: top.id });
    const lead = await createEmployee(tenant, { name: "Leela Lead", managerId: boss.id });

    ({ user: topUser } = await createUser(tenant, Role.Manager, { employee: top }));
    ({ user: bossUser } = await createUser(tenant, Role.Manager, { employee: boss }));
    ({ user: staffUser } = await createUser(tenant, Role.Employee, { employee: staff }));
    ({ user: subUser } = await createUser(tenant, Role.Employee, { employee: sub }));
    ({ user: peerUser } = await createUser(tenant, Role.Manager, { employee: peer }));
    ({ user: leadUser } = await createUser(tenant, Role.Employee, { employee: lead, templates: ["employee", "team_lead"] }));
    ({ user: financeUser } = await createUser(tenant, Role.Employee, { templates: ["employee", "finance_executive"] }));
    ({ user: hrUser } = await createUser(tenant, Role.Hr));
    ({ user: hrExecUser } = await createUser(tenant, Role.Employee, { templates: ["employee", "hr_executive"] }));
    ({ user: adminUser } = await createUser(tenant, Role.TenantAdmin));
    ({ user: outsiderUser } = await createUser(tenant, Role.Manager));

    asTop = client(topUser);
    asBoss = client(bossUser);
    asStaff = client(staffUser);
    asPeer = client(peerUser);
    asLead = client(leadUser);
    asHr = client(hrUser);
    asHrExec = client(hrExecUser);
    asAdmin = client(adminUser);
    asOutsider = client(outsiderUser);

    await publishChain(tenant, GENERIC_SOURCE, [{ kind: "reporting_manager", slaHours: 24 }]);
  });

  afterEach(async () => {
    // No delegation and no open request outlives its test: the SLA scan looks at every pending step of the tenant.
    await ownerPrisma.delegation.deleteMany({ where: { tenantId: tenant.id } });
    await ownerPrisma.approvalStep.updateMany({ where: { tenantId: tenant.id, status: { in: ["pending", "waiting"] } }, data: { status: "cancelled" } });
    await ownerPrisma.approvalRequest.updateMany({ where: { tenantId: tenant.id, closedAt: null }, data: { status: "withdrawn", closedAt: new Date() } });
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── 1. A delegate acts on the delegator's steps, on behalf of ─────────────────────────────────────
  describe("1 — a delegation covers a date range", () => {
    it("the delegate sees the delegator's inbox items, acts, and the history says 'on behalf of'; once the days pass they cannot", async () => {
      const created = await delegate(asBoss, peerUser);
      expect(created.status, created.text).toBe(201);
      expect(created.body.item).toMatchObject({ status: "active", inEffect: true, delegator: { name: "Bala Boss" }, delegate: { name: "Pia Peer" } });

      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 1 } });
      const inbox = await asPeer.get<ApprovalInboxResponse>(`${APPROVALS}/inbox?type=${GENERIC_SOURCE}`);
      expect(inbox.status, inbox.text).toBe(200);
      expect(inbox.body.items.find((item) => item.requestId === requestId)).toMatchObject({ onBehalfOf: { userId: bossUser.id, name: "Bala Boss" } });
      // The delegator keeps the item too, unmarked.
      const bossInbox = await asBoss.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`);
      expect(bossInbox.body.items.find((item) => item.requestId === requestId)?.onBehalfOf).toBeNull();

      const asDelegate = await detail(requestId, asPeer);
      expect(asDelegate.actingFor).toMatchObject({ userId: bossUser.id });
      expect(asDelegate.can).toMatchObject({ approve: true, reject: true, sendBack: true, withdraw: false });

      const approved = await asPeer.post<Detail>(`${APPROVALS}/${requestId}/approve`, { comment: "Covering for Bala" });
      expect(approved.status, approved.text).toBe(200);
      expect(approved.body.item.status).toBe("approved");
      expect(approved.body.item.steps[0]).toMatchObject({
        status: "approved",
        approver: { name: "Bala Boss" },
        actedBy: { name: "Pia Peer" },
        delegatedFrom: { name: "Bala Boss" },
        delegatedFromUserId: bossUser.id,
      });
      // The audit row says who acted for whom; the requester is told too.
      const [row] = await auditRows("approval.approve", requestId);
      expect(row!.actorUserId).toBe(peerUser.id);
      expect(row!.diff).toMatchObject({ onBehalfOf: { to: bossUser.id } });
      const [told] = await notices(staffUser.id, "NT-04", requestId);
      expect(told!.body).toContain("Pia Peer (on behalf of Bala Boss)");

      // "Saturday": the delegation's days have passed (it is still `active` — the daily job has not run).
      const second = await submitGeneric(tenant, staffUser, { payload: { amount: 2 } });
      await moveDelegation(created.body.item.id, -6, -2);
      const after = await asPeer.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`);
      expect(after.body.items.map((item) => item.requestId)).not.toContain(second.requestId);
      // Outside the days it covers the request does not exist for them: a 404, like any request they may not see.
      const blocked = await asPeer.post<ErrorBody>(`${APPROVALS}/${second.requestId}/approve`, {});
      expect(blocked.status).toBe(404);
      expect((await asPeer.get(`${APPROVALS}/${second.requestId}`)).status).toBe(404);
      // And one that starts tomorrow does not cover today.
      await moveDelegation(created.body.item.id, 1, 5);
      expect((await asPeer.post<ErrorBody>(`${APPROVALS}/${second.requestId}/approve`, {})).status).toBe(404);
    });

    it("a delegate needs no approval permission of their own: a Team Lead covers for a manager", async () => {
      const created = await delegate(asBoss, leadUser);
      expect(created.status, created.text).toBe(201);
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 3 } });
      expect((await asLead.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`)).body.items.map((item) => item.requestId)).toContain(requestId);
      const approved = await asLead.post<Detail>(`${APPROVALS}/${requestId}/reject`, { comment: "Not this time" });
      expect(approved.status, approved.text).toBe(200);
      expect(approved.body.item.steps[0]).toMatchObject({ status: "rejected", delegatedFrom: { name: "Bala Boss" } });
    });

    it("a delegate who cannot be the approver is refused: the requester, and anyone with conflicting duties", async () => {
      // Staff is boss's own report: boss may lend approvals to them, but not for their own request.
      expect((await delegate(asBoss, staffUser)).status).toBe(201);
      const own = await submitGeneric(tenant, staffUser, { payload: { amount: 4 } });
      const inbox = await asStaff.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`);
      expect(inbox.body.items.map((item) => item.requestId)).not.toContain(own.requestId);
      const refused = await asStaff.post<ErrorBody>(`${APPROVALS}/${own.requestId}/approve`, {});
      expect(refused.status).toBe(403);
      expect(refused.body.error.message).toMatch(/Sita Staff is the requester/);
      expect((await detail(own.requestId, asStaff)).actingFor).toBeNull();
      expect((await ownerPrisma.approvalRequest.findUniqueOrThrow({ where: { id: own.requestId } })).status).toBe("pending");

      // Prepare + approve payroll in one person's roles: their own segregation-of-duties rule forbids it.
      await ownerPrisma.delegation.deleteMany({ where: { tenantId: tenant.id } });
      const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `sod_${Date.now()}`, name: "Conflicted", status: "active" } });
      await ownerPrisma.roleGrant.createMany({
        data: [
          { tenantId: tenant.id, roleId: role.id, permission: "payroll:prepare", scope: "all" },
          { tenantId: tenant.id, roleId: role.id, permission: "payroll:approve", scope: "all" },
        ],
      });
      const { user: conflicted } = await createUser(tenant, Role.Employee, { templates: ["employee"] });
      await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: conflicted.id, roleId: role.id, grantedBy: adminUser.id } });
      expect((await delegate(asBoss, conflicted)).status).toBe(201);
      const other1 = await submitGeneric(tenant, subUser, { payload: { amount: 5 } });
      const sod = await client(conflicted).post<ErrorBody>(`${APPROVALS}/${other1.requestId}/approve`, {});
      expect(sod.status).toBe(403);
      expect(sod.body.error.message).toMatch(/conflicting duties/);
    });

    it("delegation does not chain: a delegate who is themselves away cannot act, and neither can their own delegate", async () => {
      expect((await delegate(asBoss, peerUser)).status).toBe(201);
      expect((await delegate(asPeer, leadUser)).status).toBe(201);
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 6 } });
      const away = await asPeer.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {});
      expect(away.status).toBe(403);
      expect(away.body.error.message).toMatch(/away and has delegated/);
      expect((await asLead.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(404);
    });

    it("someone with no delegation, and an unrelated manager, still get a 409 / 404 as before", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 7 } });
      expect((await asPeer.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(404);
      expect((await asOutsider.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(404);
      // The requester can see their own request but it is not waiting on them.
      expect((await asStaff.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
      expect((await asStaff.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`)).body.items.map((item) => item.requestId)).not.toContain(requestId);
    });

    it("the delegator and the delegate are told (NT-06), and the delegate is told of each request that reaches the delegator", async () => {
      const created = await delegate(asBoss, peerUser);
      const toDelegate = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, userId: peerUser.id, type: "NT-06" } });
      expect(toDelegate.map((row) => row.body).join("\n")).toMatch(/Bala Boss has delegated their approvals to you/);
      const toDelegator = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, userId: bossUser.id, type: "NT-06" } });
      expect(toDelegator.map((row) => row.body).join("\n")).toMatch(/You delegated your approvals to Pia Peer/);

      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 8 } });
      expect(await notices(bossUser.id, "NT-01", requestId)).toHaveLength(1);
      expect(await notices(peerUser.id, "NT-01", requestId)).toHaveLength(1);
      // Neither notice carries more than the requester's name and the type.
      const [forPeer] = await notices(peerUser.id, "NT-01", requestId);
      expect(`${forPeer!.title} ${forPeer!.body} ${JSON.stringify(forPeer!.data)}`).not.toMatch(/amount/i);

      const revoked = await asBoss.post<Created>(`${APPROVALS}/delegations/${created.body.item.id}/revoke`, { reason: "Back early" });
      expect(revoked.status, revoked.text).toBe(200);
      const toDelegateAfter = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, userId: peerUser.id, type: "NT-06" } });
      expect(toDelegateAfter.map((row) => row.body).join("\n")).toMatch(/has been withdrawn/);
    });
  });

  // ── 2. What may not be delegated, and for how long ─────────────────────────────────────────────────
  describe("2 — refusals when a delegation is made", () => {
    const body = (extra: Record<string, unknown> = {}) => ({
      delegateUserId: peerUser.id,
      fromDate: today,
      toDate: addDaysToIso(today, 2),
      reason: "Away",
      ...extra,
    });

    it("role administration, payroll approval and audit access can never be delegated", async () => {
      for (const permission of ["role:manage", "role:assign", "payroll:approve", "audit:read", "audit:export"]) {
        const response = await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ kind: "permission", permission }));
        expect(response.status, permission).toBe(400);
        expect(response.body.error.field).toBe("permission");
        expect(response.body.error.message).toMatch(/can never be delegated/);
      }
      expect(await ownerPrisma.delegation.count({ where: { tenantId: tenant.id } })).toBe(0);
    });

    it("any other permission delegation is not supported yet; an unknown permission is not a permission", async () => {
      const leave = await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ kind: "permission", permission: "leave:approve" }));
      expect(leave.status).toBe(400);
      expect(leave.body.error).toMatchObject({ field: "kind", message: "Only approvals can be delegated for now" });
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ kind: "permission", permission: "made:up" }))).body.error.field).toBe("permission");
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ kind: "permission" }))).body.error.field).toBe("permission");
    });

    it("a reason is required", async () => {
      const response = await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ reason: "" }));
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("reason");
      const missing = await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, { delegateUserId: peerUser.id, fromDate: today, toDate: today });
      expect(missing.status).toBe(400);
    });

    it("over the company's maximum is a 400; the maximum is a setting (default 30 days)", async () => {
      const tooLong = await delegate(asBoss, peerUser, { days: 31 });
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.error).toMatchObject({ field: "toDate", message: expect.stringContaining("at most 30 days") });
      expect((await delegate(asBoss, peerUser, { days: 30 })).status).toBe(201);
      await ownerPrisma.delegation.deleteMany({ where: { tenantId: tenant.id } });

      const policy = await asAdmin.request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 15, idleTimeoutMinutes: 30, maxDelegationDays: 3 } });
      expect(policy.status, policy.text).toBe(200);
      try {
        expect((await delegate(asBoss, peerUser, { days: 4 })).status).toBe(400);
        expect((await delegate(asBoss, peerUser, { days: 3 })).status).toBe(201);
      } finally {
        await asAdmin.request("PUT", "/api/settings/security-policy", { body: { lockoutMinutes: 15, idleTimeoutMinutes: 30, maxDelegationDays: 30 } });
      }
    });

    it("dates must make sense: not in the past, not backwards, real days", async () => {
      const past = await delegate(asBoss, peerUser, { startOffset: -1, days: 2 });
      expect(past.status).toBe(400);
      expect(past.body.error.field).toBe("fromDate");
      const backwards = await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ fromDate: addDaysToIso(today, 3), toDate: today }));
      expect(backwards.status).toBe(400);
      expect(backwards.body.error.field).toBe("toDate");
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ toDate: "2026-02-31" }))).status).toBe(400);
    });

    it("the delegate must be someone else, active, and of this company", async () => {
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ delegateUserId: bossUser.id }))).body.error.field).toBe("delegateUserId");
      const { user: foreign } = await createUser(other, Role.Manager);
      const response = await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ delegateUserId: foreign.id }));
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("delegateUserId");
      const { user: disabled } = await createUser(tenant, Role.Employee, { status: "disabled" });
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/delegations`, body({ delegateUserId: disabled.id }))).status).toBe(400);
    });

    it("only an approver has approvals to lend: a plain employee is refused (403)", async () => {
      const response = await asStaff.post<ErrorBody>(`${APPROVALS}/delegations`, body());
      expect(response.status).toBe(403);
    });

    it("a loop is refused when it is made, naming it; a reverse delegation on other days is fine", async () => {
      expect((await delegate(asBoss, peerUser, { days: 5 })).status).toBe(201);
      const loop = await delegate(asPeer, bossUser, { startOffset: 2, days: 5 });
      expect(loop.status).toBe(409);
      expect(loop.body.error.message).toBe("This would make a delegation loop: Pia Peer → Bala Boss → Pia Peer");
      // Longer cycles count too: boss→peer, peer→top, then top→boss.
      expect((await delegate(asPeer, topUser, { days: 5 })).status).toBe(201);
      const longer = await delegate(asTop, bossUser, { days: 5 });
      expect(longer.status).toBe(409);
      expect(longer.body.error.message).toBe("This would make a delegation loop: Tara Top → Bala Boss → Pia Peer → Tara Top");
      // Other days: no common day, no loop.
      expect((await delegate(asPeer, bossUser, { startOffset: 6, days: 3 })).status).toBe(201);
      // The same pair twice on overlapping days is a duplicate.
      const duplicate = await delegate(asBoss, peerUser, { startOffset: 1, days: 2 });
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.message).toMatch(/already delegate to Pia Peer/);
    });
  });

  // ── 3. Revoking and ending ─────────────────────────────────────────────────────────────────────────
  describe("3 — revoking and ending a delegation", () => {
    it("revoking needs a reason, takes effect at once, is audited, and belongs to the delegator or HR", async () => {
      const created = (await delegate(asBoss, peerUser)).body.item;
      const url = `${APPROVALS}/delegations/${created.id}/revoke`;
      expect((await asBoss.post<ErrorBody>(url, { reason: "" })).status).toBe(400);
      // Not the delegate's, nor an outsider's, to take back — it does not exist for them.
      expect((await asPeer.post<ErrorBody>(url, { reason: "Changed my mind" })).status).toBe(404);
      expect((await asOutsider.post<ErrorBody>(url, { reason: "Changed my mind" })).status).toBe(404);

      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 9 } });
      expect((await asPeer.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`)).body.items.map((item) => item.requestId)).toContain(requestId);

      const revoked = await asBoss.post<Created>(url, { reason: "Back early" });
      expect(revoked.status, revoked.text).toBe(200);
      expect(revoked.body.item).toMatchObject({ status: "revoked", inEffect: false, endReason: "Back early" });
      expect((await asPeer.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`)).body.items.map((item) => item.requestId)).not.toContain(requestId);
      expect((await asPeer.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(404);

      const [row] = await auditRows("delegation.revoke", created.id);
      expect(row).toMatchObject({ actorUserId: bossUser.id, reason: "Back early", diff: { status: { from: "active", to: "revoked" } } });
      expect((await auditRows("delegation.create", created.id))[0]).toMatchObject({ actorUserId: bossUser.id, reason: "On leave this week" });
      expect((await asBoss.post<ErrorBody>(url, { reason: "Again" })).status).toBe(409);

      // Whoever holds approval:configure (Super Admin, Organization Admin) may take back anyone's.
      const second = (await delegate(asBoss, peerUser)).body.item;
      expect((await asHrExec.post<ErrorBody>(`${APPROVALS}/delegations/${second.id}/revoke`, { reason: "Policy" })).status).toBe(404);
      const byAdmin = await asAdmin.post<Created>(`${APPROVALS}/delegations/${second.id}/revoke`, { reason: "Policy" });
      expect(byAdmin.status, byAdmin.text).toBe(200);
      const [adminRow] = await auditRows("delegation.revoke", second.id);
      expect(adminRow!.actorUserId).toBe(adminUser.id);
    });

    it("the lists: mine shows what I gave or got; all needs approval:configure (403 for anyone else); another tenant's is never listed", async () => {
      const created = (await delegate(asBoss, peerUser)).body.item;
      const { user: otherBoss } = await createUser(other, Role.Manager);
      const { user: otherPeer } = await createUser(other, Role.Manager);
      const foreign = await ownerPrisma.delegation.create({
        data: {
          tenantId: other.id,
          delegatorUserId: otherBoss.id,
          delegateUserId: otherPeer.id,
          fromDate: dateOfIso(today),
          toDate: dateOfIso(addDaysToIso(today, 2)),
          reason: "Other tenant",
          createdBy: otherBoss.id,
        },
      });

      for (const as of [asBoss, asPeer]) {
        const mine = await as.get<DelegationListResponse>(`${APPROVALS}/delegations`);
        expect(mine.status, mine.text).toBe(200);
        expect(mine.body.items.map((item) => item.id)).toEqual([created.id]);
      }
      expect((await asOutsider.get<DelegationListResponse>(`${APPROVALS}/delegations`)).body.items).toEqual([]);
      expect((await asBoss.get<ErrorBody>(`${APPROVALS}/delegations?scope=all`)).status).toBe(403);
      expect((await asHrExec.get<ErrorBody>(`${APPROVALS}/delegations?scope=all`)).status).toBe(403);
      const all = await asAdmin.get<DelegationListResponse>(`${APPROVALS}/delegations?scope=all`);
      expect(all.status, all.text).toBe(200);
      expect(all.body.items.map((item) => item.id)).toEqual([created.id]);
      expect((await asAdmin.post<ErrorBody>(`${APPROVALS}/delegations/${foreign.id}/revoke`, { reason: "Not mine" })).status).toBe(404);
      expect((await ownerPrisma.delegation.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe("active");
    });

    it("the daily job ends a delegation after its last day, once, with an audit row; a missed run never extends one", async () => {
      const created = (await delegate(asBoss, peerUser)).body.item;
      await moveDelegation(created.id, -6, -2);
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 10 } });
      // Before the job runs the delegation is still `active`, but nothing is covered.
      expect((await asPeer.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(404);
      expect((await asBoss.get<DelegationListResponse>(`${APPROVALS}/delegations`)).body.items[0]).toMatchObject({ status: "active", inEffect: false });

      expect(await inTenant(tenant.id, () => runDelegationEnd())).toBe(1);
      expect(await inTenant(tenant.id, () => runDelegationEnd())).toBe(0);
      expect((await ownerPrisma.delegation.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("ended");
      const rows = await auditRows("delegation.end", created.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actorUserId).toBe("system");

      // One still inside its dates is left alone.
      const live = (await delegate(asBoss, leadUser)).body.item;
      expect(await inTenant(tenant.id, () => runDelegationEnd())).toBe(0);
      expect((await ownerPrisma.delegation.findUniqueOrThrow({ where: { id: live.id } })).status).toBe("active");
    });

    it("the database refuses to edit a delegation's parties or dates, or to reopen an ended one, and nobody may delete it", async () => {
      const created = (await delegate(asBoss, peerUser)).body.item;
      await asApp(tenant.id, async (pgClient) => {
        expect((await failureOf(pgClient, 'UPDATE "Delegation" SET "toDate" = "toDate" + 10 WHERE id = $1', [created.id]))?.code).toBe("23514");
        expect((await failureOf(pgClient, 'UPDATE "Delegation" SET "delegateUserId" = $2 WHERE id = $1', [created.id, leadUser.id]))?.code).toBe("23514");
        expect((await failureOf(pgClient, 'UPDATE "Delegation" SET "reason" = $2 WHERE id = $1', [created.id, "rewritten"]))?.code).toBe("23514");
        expect((await failureOf(pgClient, 'DELETE FROM "Delegation" WHERE id = $1', [created.id]))?.code).toBe("42501");
        // Ending is the one change allowed — and only from active.
        expect(await failureOf(pgClient, `UPDATE "Delegation" SET "status" = 'revoked', "endedAt" = now() WHERE id = $1`, [created.id])).toBeNull();
        expect((await failureOf(pgClient, `UPDATE "Delegation" SET "status" = 'revoked' WHERE id = $1`, [created.id]))?.code).toBe("23514");
      });
      expect((await ownerPrisma.delegation.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("active");
    });
  });

  // ── 4. Time limits ─────────────────────────────────────────────────────────────────────────────────
  describe("4 — SLA reminders and escalation (APR-004, NT-02, NT-03, AU-04)", () => {
    it("a 24 h step is reminded at 12 h and at 21.6 h, never twice, and the step is untouched", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 11 } });
      const step = await stepOf(requestId);
      expect(step.dueAt!.getTime() - step.activatedAt!.getTime()).toBe(24 * HOUR);
      const at = (hours: number) => new Date(step.activatedAt!.getTime() + Math.round(hours * HOUR));

      await scanAt(at(11.9));
      expect(await notices(bossUser.id, "NT-02", requestId)).toHaveLength(0);

      await scanAt(at(12));
      await scanAt(at(12));
      await scanAt(at(13));
      const first = await notices(bossUser.id, "NT-02", requestId);
      expect(first).toHaveLength(1);
      expect(first[0]!.body).toContain("50 percent");

      await scanAt(at(21.5));
      expect(await notices(bossUser.id, "NT-02", requestId)).toHaveLength(1);
      await scanAt(at(21.6));
      await scanAt(at(21.6));
      await scanAt(at(23));
      const both = await notices(bossUser.id, "NT-02", requestId);
      expect(both).toHaveLength(2);
      expect(both.map((row) => row.body).join("\n")).toContain("90 percent");
      expect((await stepOf(requestId)).id).toBe(step.id);
      expect((await detail(requestId)).status).toBe("pending");
    });

    it("a scan that ran late sends one reminder for the latest threshold, not two", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 12 } });
      const step = await stepOf(requestId);
      await scanAt(new Date(step.activatedAt!.getTime() + 22 * HOUR));
      await scanAt(new Date(step.activatedAt!.getTime() + 23 * HOUR));
      const sent = await notices(bossUser.id, "NT-02", requestId);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toContain("90 percent");
    });

    it("at 24 h it escalates to the manager's manager: NT-03 once to them and HR, the history shows it, nothing is approved", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 13 } });
      const step = await stepOf(requestId);
      const due = step.dueAt!;

      await scanAt(new Date(due.getTime() - 1000));
      expect((await stepOf(requestId)).id).toBe(step.id);
      await scanAt(due);
      await scanAt(due);

      const item = await detail(requestId);
      expect(item.status).toBe("pending");
      expect(item.closedAt).toBeNull();
      const old = item.steps.find((candidate) => candidate.id === step.id)!;
      expect(old).toMatchObject({ status: "escalated" });
      expect(old.note).toBe("Not decided in time. Moved to Tara Top.");
      const now = pendingStep(item)!;
      expect(now).toMatchObject({ index: 0, kind: "reporting_manager", approver: { userId: topUser.id }, escalatedFromStepId: step.id });
      // The new step has its own full time limit.
      expect(new Date(now.dueAt!).getTime() - new Date(now.activatedAt!).getTime()).toBe(24 * HOUR);

      const toTop = await notices(topUser.id, "NT-03", requestId);
      const toHr = await notices(hrUser.id, "NT-03", requestId);
      expect(toTop).toHaveLength(1);
      expect(toHr).toHaveLength(1);
      expect(toTop[0]!.body).toBe("Bala Boss did not decide on Sita Staff's generic request in time. It has moved to you.");
      expect(await notices(bossUser.id, "NT-03", requestId)).toHaveLength(0);

      // AU-04: the automatic reroute is on the audit log.
      const rows = await auditRows("approval.escalate", requestId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorUserId: "system", diff: { approver: { from: bossUser.id, to: topUser.id }, reason: { to: "sla_breach" } } });

      // Top can now decide; the old approver can no longer.
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
      expect((await asTop.post<Detail>(`${APPROVALS}/${requestId}/approve`, {})).body.item.status).toBe("approved");
    });

    it("acting before the deadline stops reminders and escalation", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 14 } });
      const step = await stepOf(requestId);
      expect((await asBoss.post(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(200);
      await scanAt(new Date(step.activatedAt!.getTime() + 13 * HOUR));
      await scanAt(new Date(step.activatedAt!.getTime() + 30 * HOUR));
      expect(await notices(bossUser.id, "NT-02", requestId)).toHaveLength(0);
      expect(await notices(topUser.id, "NT-03", requestId)).toHaveLength(0);
      expect(await auditRows("approval.escalate", requestId)).toHaveLength(0);
      expect((await detail(requestId)).status).toBe("approved");
    });

    it("with nobody above the approver the step goes to HR, with an alert and an audit row; HR's step is not escalated again", async () => {
      // Boss asks, and boss's manager (top) has no manager of their own.
      const { requestId, pendingApproverUserId } = await submitGeneric(tenant, bossUser, { payload: { amount: 15 } });
      expect(pendingApproverUserId).toBe(topUser.id);
      const step = await stepOf(requestId);
      await scanAt(step.dueAt!);

      const item = await detail(requestId);
      const hrStep = pendingStep(item)!;
      expect(hrStep).toMatchObject({ kind: "hr_escalation", approver: { userId: hrUser.id }, escalatedFromStepId: step.id });
      expect(await notices(hrUser.id, "NT-03", requestId)).toHaveLength(1);
      const alerts = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, userId: hrUser.id, type: "NT-24", link: `/requests/${requestId}` } });
      expect(alerts.length).toBeGreaterThanOrEqual(1);
      expect(await auditRows("approval.escalate", requestId)).toHaveLength(1);

      // HR's step runs out too: it stays with HR.
      await scanAt(new Date(hrStep.dueAt!));
      await scanAt(new Date(new Date(hrStep.dueAt!).getTime() + 100 * HOUR));
      expect(pendingStep(await detail(requestId))!.id).toBe(hrStep.id);
      expect(await auditRows("approval.escalate", requestId)).toHaveLength(1);
      expect((await detail(requestId)).status).toBe("pending");
    });

    it("an escalated step reaches the next approver's delegate too, and reminders reach the delegate beside the approver", async () => {
      expect((await delegate(asBoss, peerUser)).status).toBe(201);
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 16 } });
      const step = await stepOf(requestId);
      await scanAt(new Date(step.activatedAt!.getTime() + 12 * HOUR));
      expect(await notices(bossUser.id, "NT-02", requestId)).toHaveLength(1);
      expect(await notices(peerUser.id, "NT-02", requestId)).toHaveLength(1);

      // Top is covered by lead while the step is escalated to them.
      expect((await delegate(asTop, leadUser)).status).toBe(201);
      await scanAt(step.dueAt!);
      expect(await notices(topUser.id, "NT-03", requestId)).toHaveLength(1);
      expect(await notices(leadUser.id, "NT-03", requestId)).toHaveLength(1);
      expect((await asLead.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`)).body.items.find((item) => item.requestId === requestId)).toMatchObject({
        onBehalfOf: { userId: topUser.id },
      });
    });

    it("the scan only touches this tenant's steps", async () => {
      await publishChain(other, GENERIC_SOURCE, [{ kind: "reporting_manager", slaHours: 1 }]);
      const otherManager = await createEmployee(other, { name: "Other Manager" });
      const { user: otherBoss } = await createUser(other, Role.Manager, { employee: otherManager });
      const otherStaff = await createEmployee(other, { name: "Other Staff", managerId: otherManager.id });
      const { user: otherStaffUser } = await createUser(other, Role.Employee, { employee: otherStaff });
      const foreign = await submitGeneric(other, otherStaffUser, { payload: { amount: 1 } });
      expect(foreign.pendingApproverUserId).toBe(otherBoss.id);

      await scanAt(new Date(Date.now() + 1000 * HOUR));
      const untouched = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId: foreign.requestId } });
      expect(untouched.status).toBe("pending");
      expect(untouched.reminded50At).toBeNull();
    });
  });

  // ── 5. HR reassignment ─────────────────────────────────────────────────────────────────────────────
  // approval:configure is held by Super Admin and Organization Admin by default (spec 25), so the admin reassigns.
  describe("5 — a configurer reassigns a stuck step", () => {
    it("moves the step with a required reason; the old step is kept, the new approver is told, and it is audited", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 17 } });
      const old = await stepOf(requestId);
      const url = `${APPROVALS}/${requestId}/reassign`;

      expect((await asAdmin.post<ErrorBody>(url, { toUserId: financeUser.id, reason: "" })).status).toBe(400);
      expect((await asAdmin.post<ErrorBody>(url, { reason: "Boss is away" })).status).toBe(400);
      // Not for an approver (403), nor the requester, nor the person it already waits on.
      expect((await asBoss.post<ErrorBody>(url, { toUserId: financeUser.id, reason: "Self-serve" })).status).toBe(403);
      const toRequester = await asAdmin.post<ErrorBody>(url, { toUserId: staffUser.id, reason: "Boss is away" });
      expect(toRequester.status).toBe(400);
      expect(toRequester.body.error).toMatchObject({ field: "toUserId", message: expect.stringContaining("is the requester") });
      expect((await asAdmin.post<ErrorBody>(url, { toUserId: bossUser.id, reason: "Boss is away" })).status).toBe(400);
      expect((await asAdmin.post<ErrorBody>(url, { toUserId: subUser.id, reason: "Boss is away" })).status).toBe(400);

      const moved = await asAdmin.post<Detail>(url, { toUserId: financeUser.id, reason: "Boss is on long leave" });
      expect(moved.status, moved.text).toBe(200);
      const now = pendingStep(moved.body.item)!;
      expect(now).toMatchObject({ index: 0, approver: { userId: financeUser.id }, escalatedFromStepId: old.id });
      expect(now.note).toMatch(/^Reassigned from Bala Boss by /);
      const kept = moved.body.item.steps.find((step) => step.id === old.id)!;
      expect(kept.status).toBe("escalated");
      expect(kept.note).toContain("Boss is on long leave");
      expect(await notices(financeUser.id, "NT-01", requestId)).toHaveLength(1);

      const [row] = await auditRows("approval.reassign", requestId);
      expect(row).toMatchObject({ actorUserId: adminUser.id, reason: "Boss is on long leave", diff: { approver: { from: bossUser.id, to: financeUser.id } } });
      // The new approver decides; the old one cannot.
      expect((await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
      expect((await client(financeUser).post<Detail>(`${APPROVALS}/${requestId}/approve`, {})).body.item.status).toBe("approved");
      // A closed request cannot be reassigned.
      expect((await asAdmin.post<ErrorBody>(url, { toUserId: peerUser.id, reason: "Too late" })).status).toBe(409);
    });

    it("the detail says whether the caller may reassign; another tenant's request is a 404", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 18 } });
      expect((await detail(requestId, asAdmin)).can.reassign).toBe(true);
      // HR Executive holds no approval access, so the request is not even visible to it (a 404, never a 403).
      expect((await asHrExec.get<ErrorBody>(`${APPROVALS}/${requestId}`)).status).toBe(404);
      expect((await detail(requestId, asBoss)).can.reassign).toBe(false);
      expect((await detail(requestId, asStaff)).can.reassign).toBe(false);

      await publishChain(other, "single", [{ kind: "reporting_manager" }]);
      const otherManager = await createEmployee(other, { name: "Other Manager" });
      await createUser(other, Role.Manager, { employee: otherManager });
      const otherStaff = await createEmployee(other, { name: "Other Staff", managerId: otherManager.id });
      const { user: otherStaffUser } = await createUser(other, Role.Employee, { employee: otherStaff });
      const foreign = await submitGeneric(other, otherStaffUser, { requestType: "single" });
      const response = await asAdmin.post<ErrorBody>(`${APPROVALS}/${foreign.requestId}/reassign`, { toUserId: financeUser.id, reason: "Not mine" });
      expect(response.status).toBe(404);
      expect((await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId: foreign.requestId } })).status).toBe("pending");
    });
  });
});
