// Spec 42 Phase 1 reconciliation D3b: what a Finance Executive can do with approvals, against real PostgreSQL.
//
// The Finance Executive template grants `approval:act: all`. The owner's condition for keeping that grant is that the
// approval engine ITSELF enforces the step assignment, tenant isolation, chain authorisation and segregation of duties.
// This file measures that condition:
//
//   - DECISIONS (passing, enforced): a request not assigned to the caller is not visible to them, so deciding it is a 404
//     whatever their reach; the caller's own request, whose step sits with someone else, is refused with 409 "not waiting
//     on you" (segregation of duties); the assigned finance approver decides their step; another tenant's request is a 404.
//   - VISIBILITY (FIN-2, closed): `canSeeRequest` no longer treats an org-wide `approval:act` (`all`) as a read grant.
//     Only line-management reach (team / targeted), `approval:configure` (HR/admin), `audit:read` at `all`, assignment,
//     delegation or being the requester make a request visible. FIN-2 is now an ordinary regression test.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type ApprovalRequestDetail } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { GENERIC_SOURCE, publishChain, registerGenericApprovalSource, submitGeneric } from "../test-support/approvals.js";

const APPROVALS = "/api/approvals";
const DIRECT_TO_FINANCE = "finance_direct";

describe("Spec 42 D3b: Finance Executive approval authorisation", { timeout: 120_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let bossUser: TestUser;
  let staffUser: TestUser;
  let financeUser: TestUser;
  let financeClient: ApiClient;
  let bossClient: ApiClient;
  let otherStaffUser: TestUser;
  let otherRequestId: string;
  let staffRequestId: string;
  let financeOwnRequestId: string;
  let fin1RequestId: string;
  let fin2RequestId: string;

  beforeAll(async () => {
    registerGenericApprovalSource();
    server = await startTestServer();
    tenant = await createTenant();
    other = await createTenant();

    // A reporting line: the boss manages the staff member and the finance employee. Finance is not in the staff member's line.
    const boss = await createEmployee(tenant, { name: `Boss ${tenant.marker}` });
    const staff = await createEmployee(tenant, { name: `Staff ${tenant.marker}`, managerId: boss.id });
    const financeEmployee = await createEmployee(tenant, { name: `Finance ${tenant.marker}`, managerId: boss.id });
    bossUser = (await createUser(tenant, Role.Manager, { employee: boss })).user;
    staffUser = (await createUser(tenant, Role.Employee, { employee: staff })).user;
    financeUser = (await createUser(tenant, Role.Employee, { employee: financeEmployee, templates: ["employee", "finance_executive"] })).user;

    const otherBoss = await createEmployee(other, { name: `Other boss ${other.marker}` });
    await createUser(other, Role.Manager, { employee: otherBoss });
    otherStaffUser = (await createUser(other, Role.Employee, { employee: await createEmployee(other, { name: `Other staff ${other.marker}`, managerId: otherBoss.id }) })).user;

    await publishChain(other, GENERIC_SOURCE, [{ kind: "reporting_manager" }]);
    // Requests from the staff member go to their manager; the direct chain puts the step on Finance by name.
    await publishChain(tenant, GENERIC_SOURCE, [{ kind: "reporting_manager" }]);
    await publishChain(tenant, DIRECT_TO_FINANCE, [{ kind: "user", userId: financeUser.id }]);

    staffRequestId = (await submitGeneric(tenant, staffUser, { payload: { amount: 1200 } })).requestId;
    financeOwnRequestId = (await submitGeneric(tenant, financeUser, { payload: { amount: 900 } })).requestId;
    // Fresh, still pending requests for the defect tests: the first test closes staffRequestId.
    fin1RequestId = (await submitGeneric(tenant, staffUser, { payload: { amount: 1300 } })).requestId;
    fin2RequestId = (await submitGeneric(tenant, staffUser, { payload: { amount: 1400 } })).requestId;
    otherRequestId = (await submitGeneric(other, otherStaffUser, { payload: { amount: 500 } })).requestId;

    financeClient = createClient(server.baseUrl, tokenFor(financeUser));
    bossClient = createClient(server.baseUrl, tokenFor(bossUser));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("the assigned approver decides their own step (the legitimate path keeps working)", async () => {
    const decided = await bossClient.post<{ item: ApprovalRequestDetail }>(`${APPROVALS}/${staffRequestId}/approve`, { comment: "Approved" });
    expect(decided.status, decided.text).toBe(200);
    expect(decided.body.item.status).toBe("approved");
  });

  it("a Finance Executive decides a request whose step is assigned to them, through the direct chain", async () => {
    const direct = await submitGeneric(tenant, staffUser, { requestType: DIRECT_TO_FINANCE, payload: { amount: 60000 } });
    const decided = await financeClient.post<{ item: ApprovalRequestDetail }>(`${APPROVALS}/${direct.requestId}/approve`, {});
    expect(decided.status, decided.text).toBe(200);
    expect(decided.body.item.status).toBe("approved");
  });

  it("tenant isolation holds: another tenant's request is a 404 to a Finance Executive here", async () => {
    const response = await financeClient.get(`${APPROVALS}/${otherRequestId}`);
    expect(response.status).toBe(404);
    const decided = await financeClient.post(`${APPROVALS}/${otherRequestId}/approve`, {});
    expect(decided.status).toBe(404);
  });

  // ── Open defects. Each `it.fails` passes while the guarantee is missing. See the header.

  it("a Finance Executive cannot decide a step assigned to someone else, despite approval:act at all", async () => {
    // The staff request's step sits with the boss. Finance's reach does not make it theirs, and since FIN-2 it does not even
    // make it visible: the engine answers 404, as for any request the caller cannot see, and the request stays pending.
    const response = await financeClient.post<ErrorBody>(`${APPROVALS}/${fin1RequestId}/approve`, {});
    expect(response.status, response.text).toBe(404);
    const still = await bossClient.get<{ item: ApprovalRequestDetail }>(`${APPROVALS}/${fin1RequestId}`);
    expect(still.body.item.status).toBe("pending");
  });

  it("segregation of duties: a Finance Executive cannot approve their own request", async () => {
    // The requester's own request has its step with the boss. Finance may not decide it, and cannot reach it as a delegate.
    const response = await financeClient.post<ErrorBody>(`${APPROVALS}/${financeOwnRequestId}/approve`, {});
    expect(response.status, response.text).toBe(409);
    const still = await bossClient.get<{ item: ApprovalRequestDetail }>(`${APPROVALS}/${financeOwnRequestId}`);
    expect(still.body.item.status).toBe("pending");
  });

  // ── FIN-2 (closed): read visibility is assignment-aware. `approval:act` is not a read grant.

  it("FIN-2: a Finance Executive cannot read a request that is not assigned to them", async () => {
    const response = await financeClient.get(`${APPROVALS}/${fin2RequestId}`);
    expect(response.status).toBe(404);
    // The assigned approver still reads it.
    const assigned = await bossClient.get<{ item: ApprovalRequestDetail }>(`${APPROVALS}/${fin2RequestId}`);
    expect(assigned.status, assigned.text).toBe(200);
  });
});
