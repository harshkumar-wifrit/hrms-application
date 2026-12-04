// Spec 39 — approval chain configuration (HRO-003 basic, APR-001 [Config], UF-H safeguards; OBJ-2, OBJ-4) and DEC-3
// (the HR-only approval fallback), against a real Postgres. Covers the spec's Testing list 1 to 7 and the DEC-3 change.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type ApprovalChainPreviewResponse, type ApprovalChainStep } from "@hrms/shared";
import { publishChain, registerGenericApprovalSource, submitGeneric, GENERIC_SOURCE } from "../test-support/approvals.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const CHAINS = "/api/approvals/chains";
const LONG_TEST_MS = 120_000;

type ChainDetail = {
  requestType: string;
  inForce: { id: string; version: number; effectiveFrom: string; steps: Array<Record<string, unknown>> } | null;
  draft: { id: string; version: number; steps: Array<Record<string, unknown>>; changeReason: string } | null;
  versions: Array<{ id: string; version: number; status: string; steps: Array<Record<string, unknown>> }>;
  warnings: Array<{ code: string; severity: string }>;
};

const MANAGER_STEP: ApprovalChainStep = { kind: "reporting_manager", level: 1 };

describe("Spec 39 approval chain configuration and the DEC-3 fallback", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let staff: Awaited<ReturnType<typeof createEmployee>>;
  let boss: Awaited<ReturnType<typeof createEmployee>>;
  let staffUser: TestUser;
  let bossUser: TestUser;
  let hrUser: TestUser;
  let financeUser: TestUser;
  let otherHrUser: TestUser;
  let asHr: ApiClient;
  let asBoss: ApiClient;
  let asStaff: ApiClient;
  let asOtherHr: ApiClient;

  const client = (user: TestUser): ApiClient => createClient(server.baseUrl, tokenFor(user));
  const reason = "Spec 39 test chain";

  const saveDraft = (type: string, steps: unknown[]) => asHr.post(`${CHAINS}/${type}/draft`, { steps, changeReason: reason });
  const preview = (requesterEmployeeId: string, payload: Record<string, unknown> = {}, as: ApiClient = asHr) =>
    as.post<ApprovalChainPreviewResponse>(`${CHAINS}/${GENERIC_SOURCE}/preview`, { requesterEmployeeId, payload });
  const detail = async (): Promise<ChainDetail> => {
    const response = await asHr.get<ChainDetail>(`${CHAINS}/${GENERIC_SOURCE}`);
    expect(response.status, response.text).toBe(200);
    return response.body;
  };

  beforeAll(async () => {
    registerGenericApprovalSource();
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    other = await createTenant({ timezone: "Asia/Kolkata" });

    boss = await createEmployee(tenant, { name: "Bala Boss" });
    staff = await createEmployee(tenant, { name: "Sita Staff", managerId: boss.id });
    ({ user: bossUser } = await createUser(tenant, Role.Manager, { employee: boss }));
    ({ user: staffUser } = await createUser(tenant, Role.Employee, { employee: staff }));
    ({ user: hrUser } = await createUser(tenant, Role.Hr));
    ({ user: financeUser } = await createUser(tenant, Role.Employee, { templates: ["employee", "finance_executive"] }));
    ({ user: otherHrUser } = await createUser(other, Role.Hr));

    asHr = client(hrUser);
    asBoss = client(bossUser);
    asStaff = client(staffUser);
    asOtherHr = client(otherHrUser);
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("builds 'manager, then finance above 50,000' and previews the path both ways (Testing 1)", async () => {
    const steps = [MANAGER_STEP, { kind: "role", roleCode: "finance_executive", condition: { field: "amount", op: "gt", value: 50000 } }];
    const saved = await saveDraft(GENERIC_SOURCE, steps);
    expect(saved.status, saved.text).toBe(200);

    const above = await preview(staff.id, { amount: 60000 });
    expect(above.status, above.text).toBe(200);
    expect(above.body.source).toBe("draft");
    expect(above.body.steps[0]!.approver?.name).toBe("Bala Boss");
    expect(above.body.steps[1]!.approver?.userId).toBe(financeUser.id);
    expect(above.body.steps[1]!.skipped).toBe(false);

    const below = await preview(staff.id, { amount: 10000 });
    expect(below.body.steps[1]!.skipped).toBe(true);
    expect(below.body.steps[1]!.conditionMatched).toBe(false);
  });

  it("blocks publishing while a step names a role nobody holds (Testing 2)", async () => {
    await saveDraft(GENERIC_SOURCE, [{ kind: "role", roleCode: "recruiter" }]);
    const response = await preview(staff.id);
    expect(response.body.canPublish).toBe(false);
    expect(response.body.problems.some((entry) => entry.code === "NO_ELIGIBLE_APPROVER" && entry.severity === "blocking")).toBe(true);

    const published = await asHr.post<ErrorBody>(`${CHAINS}/${GENERIC_SOURCE}/publish`, {
      effectiveFrom: "2026-01-01",
      requesterEmployeeId: staff.id,
      payload: {},
    });
    expect(published.status).toBe(409);
    expect(published.body.error.message).toContain("recruiter");
  });

  it("publishes version 1 with its reason and effective date, and clears the draft (Testing 4, first half)", async () => {
    await saveDraft(GENERIC_SOURCE, [MANAGER_STEP]);
    const response = await asHr.post<{ chain: { version: number; effectiveFrom: string } }>(`${CHAINS}/${GENERIC_SOURCE}/publish`, {
      effectiveFrom: "2026-01-01",
      requesterEmployeeId: staff.id,
      payload: {},
    });
    expect(response.status, response.text).toBe(200);
    expect(response.body.chain.version).toBe(1);

    const after = await detail();
    expect(after.draft).toBeNull();
    expect(after.inForce?.version).toBe(1);
    expect(after.versions.map((entry) => entry.version)).toEqual([1]);
    const audit = await ownerPrisma.auditLog.findFirst({ where: { tenantId: tenant.id, action: "approval_chain.publish" } });
    expect(audit?.reason).toBe(reason);
  });

  it("rollback publishes an earlier version as a NEW version and never edits the old one (Testing 5)", async () => {
    await saveDraft(GENERIC_SOURCE, [{ kind: "user", userId: financeUser.id }]);
    const second = await asHr.post(`${CHAINS}/${GENERIC_SOURCE}/publish`, { effectiveFrom: "2026-02-01", requesterEmployeeId: staff.id, payload: {} });
    expect(second.status, second.text).toBe(200);

    const before = await detail();
    const version1 = before.versions.find((entry) => entry.version === 1)!;
    const version1Steps = JSON.stringify(version1.steps);

    const rolledBack = await asHr.post<{ chain: { version: number } }>(`${CHAINS}/${GENERIC_SOURCE}/rollback`, {
      version: 1,
      effectiveFrom: "2026-03-01",
      changeReason: "Back to the manager-only chain",
      requesterEmployeeId: staff.id,
      payload: {},
    });
    expect(rolledBack.status, rolledBack.text).toBe(200);
    expect(rolledBack.body.chain.version).toBe(3);

    const after = await detail();
    expect(after.versions.map((entry) => entry.version).sort()).toEqual([1, 2, 3]);
    const restored = after.versions.find((entry) => entry.version === 3)!;
    expect(JSON.stringify(restored.steps)).toBe(version1Steps);
    expect(JSON.stringify(after.versions.find((entry) => entry.version === 1)!.steps)).toBe(version1Steps);
    expect(after.inForce?.version).toBe(3);
  });

  it("preview writes nothing: no request, step, notice, audit row or draft change (Testing 6)", async () => {
    await saveDraft(GENERIC_SOURCE, [MANAGER_STEP, { kind: "role", roleCode: "finance_executive" }]);
    const count = () =>
      Promise.all([
        ownerPrisma.approvalRequest.count({ where: { tenantId: tenant.id } }),
        ownerPrisma.approvalStep.count({ where: { tenantId: tenant.id } }),
        ownerPrisma.notification.count({ where: { tenantId: tenant.id } }),
        ownerPrisma.auditLog.count({ where: { tenantId: tenant.id } }),
      ]);
    const draftBefore = await detail();
    const before = await count();
    // Not vacuous: the draft saves above wrote audit rows, so the counter really sees this tenant's rows.
    expect(before[3]).toBeGreaterThan(0);
    for (let run = 0; run < 3; run += 1) expect((await preview(staff.id, { amount: 60000 })).status).toBe(200);
    expect(await count()).toEqual(before);
    expect((await detail()).draft).toEqual(draftBefore.draft);
  });

  it("warns about a self-approval path and a long chain, and still publishes (Testing 3)", async () => {
    // Five distinct HR approvers, so no step falls back to HR the way one shared HR user would (the engine never gives one
    // person two steps). The only findings left are the ones this test is about.
    const extra: TestUser[] = [];
    for (let index = 0; index < 5; index += 1) extra.push((await createUser(tenant, Role.Hr)).user);
    const steps = [
      { kind: "user", userId: staffUser.id },
      ...extra.map((approver) => ({ kind: "user", userId: approver.id })),
    ];
    await saveDraft(GENERIC_SOURCE, steps);
    const response = await preview(staff.id);
    const codes = response.body.problems.map((entry) => entry.code);
    expect(codes).toContain("SELF_APPROVAL");
    expect(codes).toContain("CHAIN_TOO_LONG");
    expect(response.body.problems.every((entry) => entry.severity === "warning")).toBe(true);
    expect(response.body.canPublish).toBe(true);

    const published = await asHr.post(`${CHAINS}/${GENERIC_SOURCE}/publish`, { effectiveFrom: "2026-04-01", requesterEmployeeId: staff.id, payload: {} });
    expect(published.status, published.text).toBe(200);
  });

  it("refuses to publish without a draft, and a preview with nothing to preview is a 409", async () => {
    const other2 = await createTenant({ timezone: "Asia/Kolkata" });
    const { user: otherHr2 } = await createUser(other2, Role.Hr);
    const emp = await createEmployee(other2, { name: "New Joiner" });
    const as = client(otherHr2);
    const noDraft = await as.post<ErrorBody>(`${CHAINS}/${GENERIC_SOURCE}/publish`, { effectiveFrom: "2026-01-01", requesterEmployeeId: emp.id, payload: {} });
    expect(noDraft.status).toBe(409);
    const noChain = await as.post<ErrorBody>(`${CHAINS}/${GENERIC_SOURCE}/preview`, { requesterEmployeeId: emp.id, payload: {} });
    expect(noChain.status).toBe(409);
  });

  it("only HR-capable configurers may use it: an employee and a manager get 403 (Testing 7)", async () => {
    expect((await asStaff.get(CHAINS)).status).toBe(403);
    expect((await asBoss.get(`${CHAINS}/${GENERIC_SOURCE}`)).status).toBe(403);
    expect((await asBoss.post(`${CHAINS}/${GENERIC_SOURCE}/draft`, { steps: [MANAGER_STEP], changeReason: reason })).status).toBe(403);
  });

  it("another tenant's administrator never sees this tenant's draft or versions (Testing 7, isolation)", async () => {
    const response = await asOtherHr.get<ChainDetail>(`${CHAINS}/${GENERIC_SOURCE}`);
    expect(response.status).toBe(200);
    expect(response.body.draft).toBeNull();
    expect(response.body.versions).toEqual([]);
    expect(response.body.inForce).toBeNull();
  });

  it("a request type with no registered source cannot be configured (404)", async () => {
    expect((await asHr.get(`${CHAINS}/not_a_configurable_type`)).status).toBe(404);
  });

  it("DEC-3: with no HR administrator, a request fails safely and Super Admin does not take the step", async () => {
    const noHr = await createTenant({ timezone: "Asia/Kolkata" });
    const emp = await createEmployee(noHr, { name: "Lone Employee" });
    const { user: superAdmin } = await createUser(noHr, Role.Employee, { templates: ["employee", "super_admin"] });
    await publishChain(noHr, GENERIC_SOURCE, [MANAGER_STEP], { effectiveFrom: "2026-01-01" });
    const holdsHr = await ownerPrisma.userRole.count({ where: { tenantId: noHr.id, role: { code: "hr_admin" } } });
    expect(holdsHr).toBe(0);

    const { user: requester } = await createUser(noHr, Role.Employee, { employee: emp });
    const submitted = submitGeneric(noHr, { id: requester.id, employeeId: emp.id });
    await expect(submitted).rejects.toThrow(/HR administrator/);

    const requests = await ownerPrisma.approvalRequest.count({ where: { tenantId: noHr.id } });
    expect(requests).toBe(0);
    const stepsForSuper = await ownerPrisma.approvalStep.count({ where: { tenantId: noHr.id, resolvedApproverUserId: superAdmin.id } });
    expect(stepsForSuper).toBe(0);
  });

  it("the stored chain steps keep their JSON shape through draft and publish", async () => {
    const steps = [{ kind: "role", roleCode: "finance_executive", slaHours: 24, condition: { field: "amount", op: "gte", value: 1000 } }];
    await saveDraft(GENERIC_SOURCE, steps);
    const draft = (await detail()).draft!;
    expect(draft.steps).toEqual(steps as unknown as Array<Record<string, unknown>>);
    expect(draft.steps[0]!.slaHours).toBe(24);
  });

  it("a request in flight keeps the chain it started with when a new version is published (Testing 4, second half)", async () => {
    const first = await submitGeneric(tenant, { id: staffUser.id, employeeId: staff.id });
    const before = await ownerPrisma.approvalRequest.findUniqueOrThrow({
      where: { id: first.requestId },
      select: { chainVersion: true, chainSnapshot: true },
    });

    // A new version, in force from a day already past, so new requests use it at once.
    await saveDraft(GENERIC_SOURCE, [{ kind: "user", userId: financeUser.id }]);
    const published = await asHr.post<{ chain: { version: number } }>(`${CHAINS}/${GENERIC_SOURCE}/publish`, {
      effectiveFrom: "2026-05-01",
      requesterEmployeeId: staff.id,
      payload: {},
    });
    expect(published.status, published.text).toBe(200);
    expect(published.body.chain.version).toBeGreaterThan(before.chainVersion);

    const after = await ownerPrisma.approvalRequest.findUniqueOrThrow({
      where: { id: first.requestId },
      select: { chainVersion: true, chainSnapshot: true },
    });
    expect(after.chainVersion).toBe(before.chainVersion);
    expect(after.chainSnapshot).toEqual(before.chainSnapshot);

    // A new request (its own source record) picks up the new version.
    const second = await submitGeneric(tenant, { id: staffUser.id, employeeId: staff.id });
    const fresh = await ownerPrisma.approvalRequest.findUniqueOrThrow({ where: { id: second.requestId }, select: { chainVersion: true } });
    expect(fresh.chainVersion).toBe(published.body.chain.version);
  });
});
