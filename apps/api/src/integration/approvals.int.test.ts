// Spec 37 — the approval engine's core (APR-001, APR-002, APR-005, APR-006, NT-01, NT-04, AC-04 in part; PRD §6.2, §17
// high-risk area 6), against a real Postgres: routing from the live hierarchy, conditions, the self-approval rules,
// escalation to HR, the four actions, immutable history, concurrent decisions, outcome handlers and visibility.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { Role, type ApprovalInboxResponse, type ApprovalRequestDetail, type MyApprovalsResponse } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { resubmitApproval } from "../lib/approvals/engine.js";
import { todayInTimeZone } from "../lib/dates.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import {
  GENERIC_SOURCE,
  genericCalls,
  genericOutcomes,
  publishChain,
  registerGenericApprovalSource,
  resetGenericOutcomes,
  submitGeneric,
} from "../test-support/approvals.js";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const APPROVALS = "/api/approvals";
const LONG_TEST_MS = 120_000;

type Detail = { item: ApprovalRequestDetail };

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

describe("APR-001 / APR-002 / APR-005 / APR-006 the approval engine", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;

  // The hierarchy: top ← boss ← staff, and boss ← sub. finance and hr sit outside it.
  let top: Prisma.EmployeeModel;
  let boss: Prisma.EmployeeModel;
  let staff: Prisma.EmployeeModel;
  let topUser: TestUser;
  let bossUser: TestUser;
  let staffUser: TestUser;
  let subUser: TestUser;
  let financeUser: TestUser;
  let hrUser: TestUser;
  let outsiderUser: TestUser;
  let auditorUser: TestUser;

  let asTop: ApiClient;
  let asBoss: ApiClient;
  let asStaff: ApiClient;
  let asFinance: ApiClient;
  let asHr: ApiClient;
  let asOutsider: ApiClient;
  let asAuditor: ApiClient;

  const client = (user: TestUser): ApiClient => createClient(server.baseUrl, tokenFor(user));
  const detail = async (id: string, as: ApiClient = asHr): Promise<ApprovalRequestDetail> => {
    const response = await as.get<Detail>(`${APPROVALS}/${id}`);
    expect(response.status, response.text).toBe(200);
    return response.body.item;
  };
  const pendingStep = (item: ApprovalRequestDetail) => item.steps.find((step) => step.round === item.round && step.status === "pending");
  const notices = (userId: string, type: string, requestId: string) =>
    ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, userId, type, link: `/requests/${requestId}` } });

  beforeAll(async () => {
    registerGenericApprovalSource();
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    other = await createTenant();

    top = await createEmployee(tenant, { name: "Tara Top" });
    boss = await createEmployee(tenant, { name: "Bala Boss", managerId: top.id });
    staff = await createEmployee(tenant, { name: "Sita Staff", managerId: boss.id });
    const sub = await createEmployee(tenant, { name: "Suresh Sub", managerId: boss.id });

    ({ user: topUser } = await createUser(tenant, Role.Manager, { employee: top }));
    ({ user: bossUser } = await createUser(tenant, Role.Manager, { employee: boss }));
    ({ user: staffUser } = await createUser(tenant, Role.Employee, { employee: staff }));
    ({ user: hrUser } = await createUser(tenant, Role.Hr));
    // Boss also holds Finance, assigned before anyone else — the first holder a finance step would try.
    const bossFinance = await grantRole(tenant, bossUser.id, "finance_executive");
    await ownerPrisma.userRole.update({ where: { id: bossFinance.id }, data: { grantedAt: new Date("2020-01-01T00:00:00Z") } });
    ({ user: financeUser } = await createUser(tenant, Role.Employee, { templates: ["employee", "finance_executive"] }));
    // HR Admin's reach, but reports to boss: in boss's subordinate line.
    ({ user: subUser } = await createUser(tenant, Role.Employee, { employee: sub, templates: ["employee", "hr_admin"] }));
    await ownerPrisma.userRole.updateMany({ where: { userId: subUser.id, roleId: tenant.roleIds.hr_admin }, data: { grantedAt: new Date("2030-01-01T00:00:00Z") } });
    ({ user: outsiderUser } = await createUser(tenant, Role.Manager));
    ({ user: auditorUser } = await createUser(tenant, Role.Employee, { templates: ["auditor"] }));

    asTop = client(topUser);
    asBoss = client(bossUser);
    asStaff = client(staffUser);
    asFinance = client(financeUser);
    asHr = client(hrUser);
    asOutsider = client(outsiderUser);
    asAuditor = client(auditorUser);

    // The PRD example: the reporting manager, then finance above 50,000.
    await publishChain(tenant, GENERIC_SOURCE, [
      { kind: "reporting_manager", slaHours: 24 },
      { kind: "role", roleCode: "finance_executive", condition: { field: "amount", op: "gt", value: 50000 }, slaHours: 48 },
    ]);
    await publishChain(tenant, "single", [{ kind: "reporting_manager" }]);
  });

  afterEach(() => resetGenericOutcomes());

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── 1. Conditions route the request (PRD §6.2 acceptance) ────────────────────────────────────────
  describe("1 — reporting manager, then finance above 50,000", () => {
    it("60,000: the manager's approval moves it to finance, not to final", async () => {
      const { requestId, pendingApproverUserId } = await submitGeneric(tenant, staffUser, { payload: { amount: 60000 } });
      expect(pendingApproverUserId).toBe(bossUser.id);

      const approved = await asBoss.post<Detail>(`${APPROVALS}/${requestId}/approve`, { comment: "Fine by me" });
      expect(approved.status, approved.text).toBe(200);
      expect(approved.body.item.status).toBe("pending");
      // Boss holds Finance too, and is the first holder — but already approves step 1, so the step passes him over.
      const financeStep = pendingStep(approved.body.item)!;
      expect(financeStep).toMatchObject({ index: 1, kind: "role", approver: { userId: financeUser.id } });
      expect(financeStep.note).toMatch(/Bala Boss already approves an earlier step/);
      expect(genericCalls.filter((call) => call.requestId === requestId)).toEqual([]);

      const done = await asFinance.post<Detail>(`${APPROVALS}/${requestId}/approve`, {});
      expect(done.status, done.text).toBe(200);
      expect(done.body.item.status).toBe("approved");
      expect(done.body.item.closedAt).not.toBeNull();
      expect(genericCalls.filter((call) => call.requestId === requestId).map((call) => call.outcome)).toEqual(["onApproved"]);
    });

    it("10,000: approved after the manager; the finance step is recorded as skipped", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 10000 } });
      const item = await detail(requestId);
      expect(item.steps.map((step) => [step.index, step.status])).toEqual([
        [0, "pending"],
        [1, "skipped"],
      ]);
      expect(item.steps[1]!.note).toMatch(/amount > 50000 does not match/);

      const approved = await asBoss.post<Detail>(`${APPROVALS}/${requestId}/approve`, {});
      expect(approved.status, approved.text).toBe(200);
      expect(approved.body.item.status).toBe("approved");
    });

    it("NT-01 tells each approver as the request reaches them, with a link and no figures; NT-04 tells the requester", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 75000 } });
      const [toBoss] = await notices(bossUser.id, "NT-01", requestId);
      expect(toBoss).toBeDefined();
      expect(toBoss!.title).toBe("generic request from Sita Staff");
      expect(`${toBoss!.title} ${toBoss!.body} ${JSON.stringify(toBoss!.data)}`).not.toMatch(/75000|75,000/);
      expect(await notices(financeUser.id, "NT-01", requestId)).toHaveLength(0);

      await asBoss.post(`${APPROVALS}/${requestId}/approve`, {});
      expect(await notices(financeUser.id, "NT-01", requestId)).toHaveLength(1);
      await asFinance.post(`${APPROVALS}/${requestId}/approve`, {});
      const [decided] = await notices(staffUser.id, "NT-04", requestId);
      expect(decided?.title).toBe("Your generic request was approved");
    });

    it("the inbox lists what waits on me, oldest first, with its age; my requests show who holds each", async () => {
      const first = await submitGeneric(tenant, staffUser, { payload: { amount: 1 } });
      const second = await submitGeneric(tenant, staffUser, { payload: { amount: 2 } });
      const inbox = await asBoss.get<ApprovalInboxResponse>(`${APPROVALS}/inbox?type=${GENERIC_SOURCE}`);
      expect(inbox.status, inbox.text).toBe(200);
      const ids = inbox.body.items.map((item) => item.requestId);
      expect(ids.indexOf(first.requestId)).toBeLessThan(ids.indexOf(second.requestId));
      expect(inbox.body.items.find((item) => item.requestId === first.requestId)).toMatchObject({
        requester: { name: "Sita Staff" },
        stepStatus: "pending",
        ageHours: 0,
        payload: { amount: 1 },
      });

      const mine = await asStaff.get<MyApprovalsResponse>(`${APPROVALS}/mine?status=open`);
      expect(mine.status, mine.text).toBe(200);
      expect(mine.body.items.find((item) => item.id === first.requestId)).toMatchObject({
        status: "pending",
        currentApprover: { userId: bossUser.id, name: "Bala Boss" },
      });
      // Finance has nothing waiting from these yet.
      const financeInbox = await asFinance.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`);
      expect(financeInbox.body.items.map((item) => item.requestId)).not.toContain(first.requestId);
    });
  });

  // ── 2. Nobody approves their own request (APR-002) ───────────────────────────────────────────────
  describe("2 — self-approval is impossible", () => {
    it("the requester is passed over, and cannot act on their own request", async () => {
      await publishChain(tenant, "named_self", [{ kind: "user", userId: bossUser.id }]);
      const { requestId, pendingApproverUserId } = await submitGeneric(tenant, bossUser, { requestType: "named_self" });
      expect(pendingApproverUserId).toBe(hrUser.id);
      const item = await detail(requestId);
      expect(item.steps[0]).toMatchObject({ status: "escalated", note: expect.stringMatching(/Bala Boss is the requester/) });

      const own = await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {});
      expect(own.status).toBe(409);
    });

    it("someone in the requester's subordinate line is passed over, whatever their role", async () => {
      await publishChain(tenant, "named_sub", [{ kind: "user", userId: subUser.id }]);
      const { requestId, pendingApproverUserId } = await submitGeneric(tenant, bossUser, { requestType: "named_sub" });
      expect(pendingApproverUserId).toBe(hrUser.id);
      expect((await detail(requestId)).steps[0]!.note).toMatch(/Suresh Sub reports to the requester/);
      expect((await asHr.get<Detail>(`${APPROVALS}/${requestId}`)).body.item.can.approve).toBe(true);
    });

    it("the same person never approves two steps, and cannot act on a later one", async () => {
      await publishChain(tenant, "two_hats", [{ kind: "reporting_manager" }, { kind: "user", userId: bossUser.id }]);
      const { requestId } = await submitGeneric(tenant, staffUser, { requestType: "two_hats" });
      const planned = await detail(requestId);
      expect(planned.steps.find((step) => step.index === 1 && step.status === "escalated")?.note).toMatch(/already approves an earlier step/);

      await asBoss.post(`${APPROVALS}/${requestId}/approve`, {});
      const again = await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {});
      expect(again.status).toBe(409);
      expect(pendingStep(await detail(requestId))?.approver?.userId).toBe(hrUser.id);
    });
  });

  // ── 3. No eligible approver escalates to HR, with an alert ───────────────────────────────────────
  describe("3 — no eligible approver", () => {
    it("a role nobody holds sends the step to HR and alerts HR; nothing is skipped silently", async () => {
      await publishChain(tenant, "nobody", [{ kind: "role", roleCode: "recruiter" }]);
      const { requestId, pendingApproverUserId } = await submitGeneric(tenant, staffUser, { requestType: "nobody" });
      expect(pendingApproverUserId).toBe(hrUser.id);

      const item = await detail(requestId);
      expect(item.steps.map((step) => [step.kind, step.status])).toEqual([
        ["role", "escalated"],
        ["hr_escalation", "pending"],
      ]);
      expect(item.steps[0]!.note).toMatch(/No eligible approver for the role recruiter \(nobody holds it\)\. Sent to HR\./);
      expect(item.steps[1]!.escalatedFromStepId).toBe(item.steps[0]!.id);
      expect(await notices(hrUser.id, "NT-24", requestId)).toHaveLength(1);
      expect(await notices(hrUser.id, "NT-01", requestId)).toHaveLength(1);
    });

    it("a request type with no chain is a clear configuration error, never an approval", async () => {
      await expect(submitGeneric(tenant, staffUser, { requestType: "unconfigured" })).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/No approval chain is set up for unconfigured requests/),
      });
      expect(await ownerPrisma.approvalRequest.count({ where: { tenantId: tenant.id, requestType: "unconfigured" } })).toBe(0);
    });

    it("the department head step routes to the department's head, through their department scope", async () => {
      const department = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: "Approvals Dept" } });
      const head = await createEmployee(tenant, { name: "Hema Head", departmentId: department.id });
      const { user: headUser } = await createUser(tenant, Role.Employee, { employee: head, templates: ["employee"] });
      await grantRole(tenant, headUser.id, "department_head", { scopeDepartmentId: department.id });
      await ownerPrisma.department.update({ where: { id: department.id }, data: { headEmployeeId: head.id } });
      const member = await createEmployee(tenant, { name: "Mira Member", departmentId: department.id });
      const { user: memberUser } = await createUser(tenant, Role.Employee, { employee: member });

      await publishChain(tenant, "dept", [{ kind: "department_head" }]);
      const { pendingApproverUserId } = await submitGeneric(tenant, memberUser, { requestType: "dept" });
      expect(pendingApproverUserId).toBe(headUser.id);
    });
  });

  // ── 4. Reject, send back, withdraw (APR-005) ─────────────────────────────────────────────────────
  describe("4 — the actions", () => {
    it("reject without a comment is a 400; with one, the requester is told why", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { requestType: "single" });
      const bare = await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/reject`, {});
      expect(bare.status).toBe(400);
      expect(bare.body.error.field).toBe("comment");
      const blank = await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/reject`, { comment: "   " });
      expect(blank.status).toBe(400);

      const rejected = await asBoss.post<Detail>(`${APPROVALS}/${requestId}/reject`, { comment: "Duplicate of last week's" });
      expect(rejected.status, rejected.text).toBe(200);
      expect(rejected.body.item.status).toBe("rejected");
      const [told] = await notices(staffUser.id, "NT-04", requestId);
      expect(told?.body).toBe("Bala Boss rejected your single request. Reason: Duplicate of last week's");
      expect(genericCalls.filter((call) => call.requestId === requestId).map((call) => call.outcome)).toEqual(["onRejected"]);
    });

    it("send back reopens it for the requester, who resubmits the same request in a new round", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 90000 } });
      const sent = await asBoss.post<Detail>(`${APPROVALS}/${requestId}/send-back`, { comment: "Attach the receipt" });
      expect(sent.status, sent.text).toBe(200);
      expect(sent.body.item).toMatchObject({ status: "sent_back", closedAt: null });
      expect(sent.body.item.steps.map((step) => step.status)).toEqual(["sent_back", "cancelled"]);
      expect((await notices(staffUser.id, "NT-04", requestId))[0]?.body).toMatch(/sent back your generic request\. Reason: Attach the receipt/);

      expect((await asBoss.post(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);

      const again = await inTenant(tenant.id, () =>
        tenantTransaction((tx) => resubmitApproval(tx, requestId, { userId: staffUser.id, employeeId: staff.id }, { amount: 40000 })),
      );
      expect(again.pendingApproverUserId).toBe(bossUser.id);
      const item = await detail(requestId);
      expect(item).toMatchObject({ status: "pending", round: 2, payload: { amount: 40000 } });
      expect(item.steps.map((step) => [step.round, step.status])).toEqual([
        [1, "sent_back"],
        [1, "cancelled"],
        [2, "pending"],
        [2, "skipped"],
      ]);
    });

    it("withdraw is the requester's alone and cancels every open step", async () => {
      const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 70000 } });
      const byBoss = await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/withdraw`, {});
      expect(byBoss.status).toBe(403);

      const withdrawn = await asStaff.post<Detail>(`${APPROVALS}/${requestId}/withdraw`, {});
      expect(withdrawn.status, withdrawn.text).toBe(200);
      expect(withdrawn.body.item.status).toBe("withdrawn");
      expect(withdrawn.body.item.steps.map((step) => step.status)).toEqual(["cancelled", "cancelled"]);
      expect(genericCalls.filter((call) => call.requestId === requestId).map((call) => call.outcome)).toEqual(["onWithdrawn"]);
      expect((await asBoss.post(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
      // NT-04 is never sent for a withdrawal.
      expect(await notices(staffUser.id, "NT-04", requestId)).toHaveLength(0);
    });
  });

  // ── 5. A chain change does not touch a request in flight ─────────────────────────────────────────
  it("5 — changing the chain after submission does not affect the in-flight request", async () => {
    await publishChain(tenant, "versioned", [{ kind: "reporting_manager" }]);
    const inFlight = await submitGeneric(tenant, staffUser, { requestType: "versioned" });
    await publishChain(tenant, "versioned", [{ kind: "reporting_manager" }, { kind: "user", userId: financeUser.id }]);

    const approved = await asBoss.post<Detail>(`${APPROVALS}/${inFlight.requestId}/approve`, {});
    expect(approved.body.item).toMatchObject({ status: "approved", chainVersion: 1 });

    const next = await submitGeneric(tenant, staffUser, { requestType: "versioned" });
    const item = await detail(next.requestId);
    expect(item.chainVersion).toBe(2);
    expect(item.steps).toHaveLength(2);
  });

  // ── 6. History is immutable once closed (APR-006) ────────────────────────────────────────────────
  it("6 — a closed request's rows cannot be changed or deleted, and acting on it is a 409", async () => {
    const { requestId } = await submitGeneric(tenant, staffUser, { requestType: "single" });
    await asBoss.post(`${APPROVALS}/${requestId}/approve`, {});
    const step = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId } });

    await asApp(tenant.id, async (pgClient) => {
      expect((await failureOf(pgClient, 'UPDATE "ApprovalStep" SET "comment" = $1 WHERE id = $2', ["edited", step.id]))?.code).toBe("23514");
      expect((await failureOf(pgClient, 'UPDATE "ApprovalStep" SET "status" = $1 WHERE id = $2', ["pending", step.id]))?.code).toBe("23514");
      expect((await failureOf(pgClient, 'UPDATE "ApprovalRequest" SET "status" = $1, "closedAt" = NULL WHERE id = $2', ["pending", requestId]))?.code).toBe("23514");
      expect((await failureOf(pgClient, 'DELETE FROM "ApprovalStep" WHERE id = $1', [step.id]))?.code).toBe("42501");
      expect((await failureOf(pgClient, 'DELETE FROM "ApprovalRequest" WHERE id = $1', [requestId]))?.code).toBe("42501");
    });

    expect((await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
    expect((await asBoss.post<ErrorBody>(`${APPROVALS}/${requestId}/reject`, { comment: "Too late" })).status).toBe(409);
    expect((await asStaff.post<ErrorBody>(`${APPROVALS}/${requestId}/withdraw`, {})).status).toBe(409);
    expect((await ownerPrisma.approvalStep.findUniqueOrThrow({ where: { id: step.id } })).status).toBe("approved");
  });

  it("6 — a decided step cannot be changed even while its request is still open", async () => {
    const { requestId } = await submitGeneric(tenant, staffUser, { payload: { amount: 80000 } });
    await asBoss.post(`${APPROVALS}/${requestId}/approve`, {});
    const decided = await ownerPrisma.approvalStep.findFirstOrThrow({ where: { requestId, status: "approved" } });
    await asApp(tenant.id, async (pgClient) => {
      expect((await failureOf(pgClient, 'UPDATE "ApprovalStep" SET "comment" = $1 WHERE id = $2', ["edited", decided.id]))?.code).toBe("23514");
    });
  });

  // ── 7. Concurrent decisions ──────────────────────────────────────────────────────────────────────
  it("7 — two simultaneous approvals: one 200, one 409, and the outcome runs once", async () => {
    const { requestId } = await submitGeneric(tenant, staffUser, { requestType: "single" });
    const results = await Promise.all([asBoss.post(`${APPROVALS}/${requestId}/approve`, {}), asBoss.post(`${APPROVALS}/${requestId}/approve`, {})]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(genericCalls.filter((call) => call.requestId === requestId && call.outcome === "onApproved")).toHaveLength(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId: requestId, action: "approval.approve" } })).toBe(1);
  });

  // ── 8. The outcome and the decision commit together ──────────────────────────────────────────────
  it("8 — an outcome handler that fails rolls the decision back; the request stays pending", async () => {
    const { requestId } = await submitGeneric(tenant, staffUser, { requestType: "single" });
    genericOutcomes.onApproved = async () => {
      throw new Error("The downstream change failed");
    };
    const failed = await asBoss.post(`${APPROVALS}/${requestId}/approve`, {});
    expect(failed.status).toBe(500);

    const item = await detail(requestId);
    expect(item.status).toBe("pending");
    expect(pendingStep(item)?.approver?.userId).toBe(bossUser.id);
    expect(await notices(staffUser.id, "NT-04", requestId)).toHaveLength(0);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId: requestId, action: "approval.approve" } })).toBe(0);

    resetGenericOutcomes();
    expect((await asBoss.post(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(200);
  });

  // ── 9. Visibility ────────────────────────────────────────────────────────────────────────────────
  describe("9 — who sees a request", () => {
    let requestId: string;
    beforeAll(async () => {
      ({ requestId } = await submitGeneric(tenant, staffUser, { requestType: "single" }));
    });

    it("the requester, the approver, the manager above, HR and the auditor see it", async () => {
      for (const as of [asStaff, asBoss, asTop, asHr, asAuditor]) await detail(requestId, as);
      expect((await detail(requestId, asStaff)).can).toEqual({ approve: false, reject: false, sendBack: false, withdraw: true, reassign: false });
      expect((await detail(requestId, asBoss)).can).toMatchObject({ approve: true, withdraw: false });
    });

    it("a manager outside the requester's line gets a 404, and nothing in their inbox", async () => {
      expect((await asOutsider.get<ErrorBody>(`${APPROVALS}/${requestId}`)).status).toBe(404);
      expect((await asOutsider.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(404);
      const inbox = await asOutsider.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`);
      expect(inbox.body.items).toEqual([]);
    });

    it("HR may see it but not decide a step that is not theirs (409)", async () => {
      expect((await asHr.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
    });

    it("an employee with no approval permission has an empty inbox and cannot decide (409): authority is the step's, not a permission (spec 38)", async () => {
      const inbox = await asStaff.get<ApprovalInboxResponse>(`${APPROVALS}/inbox`);
      expect(inbox.status).toBe(200);
      expect(inbox.body.items).toEqual([]);
      expect((await asStaff.post<ErrorBody>(`${APPROVALS}/${requestId}/approve`, {})).status).toBe(409);
    });

    it("another tenant's request is a 404 for every route", async () => {
      registerGenericApprovalSource();
      await publishChain(other, "single", [{ kind: "reporting_manager" }]);
      const otherManager = await createEmployee(other, { name: "Other Manager" });
      const { user: otherBoss } = await createUser(other, Role.Manager, { employee: otherManager });
      const otherStaff = await createEmployee(other, { name: "Other Staff", managerId: otherManager.id });
      const { user: otherStaffUser } = await createUser(other, Role.Employee, { employee: otherStaff });
      const foreign = await submitGeneric(other, otherStaffUser, { requestType: "single" });
      expect(foreign.pendingApproverUserId).toBe(otherBoss.id);

      expect((await asHr.get<ErrorBody>(`${APPROVALS}/${foreign.requestId}`)).status).toBe(404);
      expect((await asHr.post<ErrorBody>(`${APPROVALS}/${foreign.requestId}/approve`, {})).status).toBe(404);
      expect((await asHr.post<ErrorBody>(`${APPROVALS}/${foreign.requestId}/reject`, { comment: "No" })).status).toBe(404);
      expect((await asAuditor.get<ErrorBody>(`${APPROVALS}/${foreign.requestId}`)).status).toBe(404);
      expect((await ownerPrisma.approvalRequest.findUniqueOrThrow({ where: { id: foreign.requestId } })).status).toBe("pending");
    });

    it("the inbox query is served by its index (PRD §11)", async () => {
      const plan = await ownerPrisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        // The ORDER BY is what the index's last column serves: without a sort step to fall back on, the planner has to
        // use it (spec 38: with more rows in the table, Postgres 18 sometimes chose a skip scan and a cheap sort instead).
        await tx.$executeRawUnsafe("SET LOCAL enable_sort = off");
        return tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
          `EXPLAIN SELECT * FROM "ApprovalStep" WHERE "tenantId" = $1 AND "resolvedApproverUserId" = $2 AND "status" = 'pending' ORDER BY "createdAt" ASC LIMIT 51`,
          tenant.id,
          bossUser.id,
        );
      });
      expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain("ApprovalStep_tenantId_resolvedApproverUserId_status_created_idx");
    });
  });

  // ── AC-04 (with spec 38): the approver leaves mid-flight ─────────────────────────────────────────
  it("AC-04 — when the approver leaves, the pending step moves to their own manager, and the history shows it", async () => {
    const lead = await createEmployee(tenant, { name: "Lata Lead", managerId: top.id });
    const { user: leadUser } = await createUser(tenant, Role.Manager, { employee: lead });
    const report = await createEmployee(tenant, { name: "Ravi Report", managerId: lead.id });
    const { user: reportUser } = await createUser(tenant, Role.Employee, { employee: report });

    const { requestId, pendingApproverUserId } = await submitGeneric(tenant, reportUser, { requestType: "single" });
    expect(pendingApproverUserId).toBe(leadUser.id);

    const exit = await asHr.post(`/api/core-hr/employees/${lead.id}/events`, {
      type: "exit",
      effectiveDate: todayInTimeZone("Asia/Kolkata"),
      reason: "Resigned",
      changes: {},
    });
    expect(exit.status, exit.text).toBe(201);

    const item = await detail(requestId);
    expect(item.steps.map((step) => [step.status, step.approver?.userId])).toEqual([
      ["escalated", leadUser.id],
      ["pending", topUser.id],
    ]);
    expect(item.steps[0]!.note).toMatch(/Lata Lead has left\. Moved to Tara Top\./);
    expect(item.steps[1]!.escalatedFromStepId).toBe(item.steps[0]!.id);
    expect(await notices(topUser.id, "NT-01", requestId)).toHaveLength(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId: requestId, action: "approval.reroute" } })).toBe(1);

    expect((await asTop.post<Detail>(`${APPROVALS}/${requestId}/approve`, {})).body.item.status).toBe("approved");
  });
});
