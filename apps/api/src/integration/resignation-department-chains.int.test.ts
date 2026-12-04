// Feature 47 — department-specific resignation approval chains (company default + optional department overrides),
// approver resolution across the hierarchy, mandatory final HR acceptance, department heads, and tenant isolation.
// Profile Change and every other request type keep the tenant-wide chain only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type ApprovalChainStep } from "@hrms/shared";
import { todayInTimeZone } from "../lib/dates.js";
import { publishApprovalChain } from "../lib/approvals/chains.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const TZ = "Asia/Kolkata";
const MANAGER: ApprovalChainStep = { kind: "reporting_manager", level: 1 };
const HR: ApprovalChainStep = { kind: "role", roleCode: "hr_admin" };
const HEAD: ApprovalChainStep = { kind: "department_head" };

type Person = { userId: string; employeeId: string; client: ApiClient };
type Submitted = { item: { id: string; approvalRequestId: string } };
type Preview = {
  source: string;
  scope?: { departmentId: string | null; departmentName: string | null; usesCompanyDefault: boolean };
  steps: Array<{ approver: { name: string; userId: string } | null }>;
  problems: Array<{ code: string; severity: string; message: string }>;
  canPublish: boolean;
};
type Detail = {
  inForce: { version: number; steps: ApprovalChainStep[] } | null;
  draft: { useCompanyDefault?: boolean } | null;
  versions: Array<{ version: number; useCompanyDefault: boolean; status: string }>;
  scope?: { departmentId: string | null; usesCompanyDefault: boolean };
  companyDefault?: { version: number } | null;
  departments?: Array<{ id: string; name: string; usesCompanyDefault: boolean; version: number | null }>;
};

describe("Feature 47 department resignation approval chains", { timeout: 300_000 }, () => {
  let server: TestServer;
  let tA: TestTenant;
  let tB: TestTenant;
  let tC: TestTenant;
  let today: string;
  const dept: Record<string, string> = {};
  let ceo: Person, itHead: Person, itMgr: Person, itLead: Person, prodMgr: Person, hr1: Person, hr2: Person, hrExec: Person;
  let bHr: Person, bBoss: Person, bMgr: Person;
  let cBoss: Person, cHr: Person, cAdmin: Person;
  let defaultChainA: { id: string; version: number };

  const person = async (tenant: TestTenant, role: Role, name: string, opts: { managerId?: string; departmentId?: string; extra?: Array<Parameters<typeof grantRole>[2]> } = {}): Promise<Person> => {
    const employee = await createEmployee(tenant, { name, ...(opts.managerId ? { managerId: opts.managerId } : {}), ...(opts.departmentId ? { departmentId: opts.departmentId } : {}) });
    const { user } = await createUser(tenant, role, { employee });
    for (const code of opts.extra ?? []) await grantRole(tenant, user.id, code);
    return { userId: user.id, employeeId: employee.id, client: createClient(server.baseUrl, tokenFor(user)) };
  };
  const department = async (tenant: TestTenant, name: string, headEmployeeId?: string) =>
    (await ownerPrisma.department.create({ data: { tenantId: tenant.id, name, ...(headEmployeeId ? { headEmployeeId } : {}) } })).id;
  const noticePolicy = (tenant: TestTenant) =>
    ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType: "notice_period", scopeType: "none", scopeId: "", version: 1, status: "active",
      effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
      config: { schemaVersion: 1, probation: { length: 15, unit: "days" }, confirmed: { length: 60, unit: "days" } },
      changeReason: "Test notice", createdBy: "system",
    } });
  const publish = (tenant: TestTenant, steps: unknown, departmentId: string | null = null, effectiveFrom = "2020-01-01") =>
    inTenant(tenant.id, () => tenantTransaction((tx) => publishApprovalChain(tx, { tenantId: tenant.id, actorUserId: "system" }, {
      requestType: "resignation", departmentId, steps, effectiveFrom, changeReason: "Feature 47 test chain",
    })));
  const resign = (who: Person) => who.client.post<Submitted>("/api/resignations/mine", { category: "career", reason: "Moving on" });
  /** The approver of each live step of round 1, in order (escalated placeholders left out). */
  const routeOf = async (requestId: string) => {
    const steps = await ownerPrisma.approvalStep.findMany({
      where: { requestId, round: 1, status: { notIn: ["escalated", "skipped"] } },
      orderBy: [{ index: "asc" }, { createdAt: "asc" }],
      select: { resolvedApproverUserId: true, kind: true },
    });
    return steps.map((step) => step.resolvedApproverUserId);
  };
  const requestOf = (requestId: string) => ownerPrisma.approvalRequest.findUniqueOrThrow({ where: { id: requestId }, include: { chain: true } });

  beforeAll(async () => {
    server = await startTestServer();
    today = todayInTimeZone(TZ);
    tA = await createTenant({ timezone: TZ });
    tB = await createTenant({ timezone: TZ });
    tC = await createTenant({ timezone: TZ });
    for (const t of [tA, tB, tC]) await noticePolicy(t);

    // ── Tenant A: Production, IT (with head), Sales (no head), HR & Admin ──
    dept.prod = await department(tA, "Production");
    dept.it = await department(tA, "IT");
    dept.sales = await department(tA, "Sales");
    dept.hr = await department(tA, "HR & Admin");
    ceo = await person(tA, Role.Manager, "A CEO");
    itHead = await person(tA, Role.Manager, "A IT Head", { managerId: ceo.employeeId, departmentId: dept.it, extra: [] });
    await ownerPrisma.department.update({ where: { id: dept.it }, data: { headEmployeeId: itHead.employeeId } });
    await grantRole(tA, itHead.userId, "department_head", { scopeDepartmentId: dept.it });
    itMgr = await person(tA, Role.Manager, "A IT Manager", { managerId: itHead.employeeId, departmentId: dept.it });
    itLead = await person(tA, Role.Employee, "A IT Team Lead", { managerId: itMgr.employeeId, departmentId: dept.it, extra: ["team_lead"] });
    prodMgr = await person(tA, Role.Manager, "A Production Manager", { managerId: ceo.employeeId, departmentId: dept.prod });
    hr1 = await person(tA, Role.Hr, "A HR Admin One", { managerId: ceo.employeeId, departmentId: dept.hr });
    hr2 = await person(tA, Role.Hr, "A HR Admin Two", { managerId: ceo.employeeId, departmentId: dept.hr });
    hrExec = await person(tA, Role.Employee, "A HR Executive", { managerId: hr1.employeeId, departmentId: dept.hr });
    defaultChainA = await publish(tA, [{ ...MANAGER, slaHours: 24 }, { ...HR, slaHours: 48 }]);

    // ── Tenant B: its own IT department and its own default (manager → manager's manager → HR) ──
    dept.bIt = await department(tB, "IT");
    bBoss = await person(tB, Role.Manager, "B Boss");
    bHr = await person(tB, Role.Hr, "B HR Admin", { managerId: bBoss.employeeId });
    bMgr = await person(tB, Role.Manager, "B IT Manager", { managerId: bBoss.employeeId, departmentId: dept.bIt });
    await publish(tB, [MANAGER, { kind: "reporting_manager", level: 2 }, HR]);

    // ── Tenant C: a single HR Admin, and a tenant admin who must never stand in for HR (DEC-3) ──
    cBoss = await person(tC, Role.Manager, "C Boss");
    cHr = await person(tC, Role.Hr, "C Sole HR Admin", { managerId: cBoss.employeeId });
    cAdmin = await person(tC, Role.TenantAdmin, "C Tenant Admin");
    await publish(tC, [MANAGER, HR]);
  }, 300_000);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("A: a Production employee follows the company default — manager, then HR, then acceptance schedules the exit", async () => {
    const emp = await person(tA, Role.Employee, "A Production Employee", { managerId: prodMgr.employeeId, departmentId: dept.prod });
    const res = await resign(emp);
    expect(res.status, res.text).toBe(201);
    const request = await requestOf(res.body.item.approvalRequestId);
    expect(request.chainId).toBe(defaultChainA.id);
    expect(request.chain.departmentId).toBeNull();
    expect(request.chainSnapshot).toEqual([{ ...MANAGER, slaHours: 24 }, { ...HR, slaHours: 48 }]);
    const route = await routeOf(request.id);
    expect(route[0]).toBe(prodMgr.userId);
    expect([hr1.userId, hr2.userId]).toContain(route[1]);
    // Manager approval moves it to HR; HR acceptance completes it and schedules the exit.
    expect((await prodMgr.client.post(`/api/approvals/${request.id}/approve`, {})).status).toBe(200);
    const hrClient = route[1] === hr1.userId ? hr1.client : hr2.client;
    const proposed = (await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: res.body.item.id } })).proposedLastWorkingDay.toISOString().slice(0, 10);
    expect((await hrClient.post(`/api/resignations/managed/${res.body.item.id}/acceptance`, { agreedLastWorkingDay: proposed, finalDecision: "none" })).status).toBe(200);
    const approved = await hrClient.post(`/api/approvals/${request.id}/approve`, {});
    expect(approved.status, approved.text).toBe(200);
    const row = await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: res.body.item.id } });
    expect(row.status).toBe("accepted");
    expect(row.exitEmploymentEventId).toBeTruthy();
  });

  it("B: a department created after the default exists inherits it — no chain row is created for it", async () => {
    const chainsBefore = await ownerPrisma.approvalChain.count({ where: { tenantId: tA.id } });
    const created = await hr1.client.post<{ item: { id: string } }>("/api/core-hr/departments", { name: "Marketing" });
    expect(created.status, created.text).toBe(201);
    const marketing = created.body.item.id;
    expect(await ownerPrisma.approvalChain.count({ where: { tenantId: tA.id } })).toBe(chainsBefore);
    const mktMgr = await person(tA, Role.Manager, "A Marketing Manager", { managerId: ceo.employeeId, departmentId: marketing });
    const emp = await person(tA, Role.Employee, "A Marketing Employee", { managerId: mktMgr.employeeId, departmentId: marketing });
    const detail = await hr1.client.get<Detail>(`/api/approvals/chains/resignation?departmentId=${marketing}`);
    expect(detail.status, detail.text).toBe(200);
    expect(detail.body.inForce).toBeNull();
    expect(detail.body.scope?.usesCompanyDefault).toBe(true);
    expect(detail.body.departments?.find((item) => item.id === marketing)?.usesCompanyDefault).toBe(true);
    const res = await resign(emp);
    expect(res.status, res.text).toBe(201);
    const request = await requestOf(res.body.item.approvalRequestId);
    expect(request.chainId).toBe(defaultChainA.id);
    expect((await routeOf(request.id))[0]).toBe(mktMgr.userId);
    // Renaming the department changes nothing about which chain it follows (ids, never names).
    expect((await hr1.client.patch(`/api/core-hr/departments/${marketing}`, { name: "Brand Marketing" })).status).toBe(200);
  });

  let itChain: { id: string; version: number };
  let itEmp: Person;
  let pendingItRequest: string;
  let pendingDefaultRequest: string;

  it("C: an IT override is configured through the API and used only by IT; other departments keep the default", async () => {
    itEmp = await person(tA, Role.Employee, "A IT Employee", { managerId: itLead.employeeId, departmentId: dept.it });
    const steps = [{ ...MANAGER, slaHours: 24 }, { ...HEAD, slaHours: 24 }, { ...HR, slaHours: 48 }];
    const draft = await hr1.client.post("/api/approvals/chains/resignation/draft", { steps, changeReason: "IT needs the department head", departmentId: dept.it });
    expect(draft.status, draft.text).toBe(200);
    // A draft changes nothing in force.
    expect((await hr1.client.get<Detail>(`/api/approvals/chains/resignation?departmentId=${dept.it}`)).body.inForce).toBeNull();
    const preview = await hr1.client.post<Preview>("/api/approvals/chains/resignation/preview", { requesterEmployeeId: itEmp.employeeId, payload: {}, departmentId: dept.it });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.source).toBe("draft");
    expect(preview.body.scope).toEqual({ departmentId: dept.it, departmentName: "IT", usesCompanyDefault: false });
    // The team lead has no approval:act (PRD "A if delegated"), so the manager above takes step 1.
    expect(preview.body.steps.map((step) => step.approver?.userId)).toEqual([itMgr.userId, itHead.userId, expect.stringMatching(new RegExp(`^(${hr1.userId}|${hr2.userId})$`))]);
    expect(preview.body.canPublish).toBe(true);
    const published = await hr1.client.post<{ chain: { id: string; version: number; departmentId: string } }>("/api/approvals/chains/resignation/publish", {
      effectiveFrom: today, requesterEmployeeId: itEmp.employeeId, departmentId: dept.it,
    });
    expect(published.status, published.text).toBe(200);
    expect(published.body.chain).toMatchObject({ version: 1, departmentId: dept.it });
    itChain = published.body.chain;
    const audit = await ownerPrisma.auditLog.findFirst({ where: { recordId: itChain.id, action: "approval_chain.publish" } });
    expect(audit?.diff).toMatchObject({ departmentId: { to: dept.it }, useCompanyDefault: { to: false } });

    const res = await resign(itEmp);
    expect(res.status, res.text).toBe(201);
    pendingItRequest = res.body.item.approvalRequestId;
    const request = await requestOf(pendingItRequest);
    expect(request.chainId).toBe(itChain.id);
    expect(request.chainVersion).toBe(1);
    const route = await routeOf(request.id);
    expect(route.slice(0, 2)).toEqual([itMgr.userId, itHead.userId]);
    expect([hr1.userId, hr2.userId]).toContain(route[2]);

    // Production still uses the company default.
    const prodEmp = await person(tA, Role.Employee, "A Production Employee Two", { managerId: prodMgr.employeeId, departmentId: dept.prod });
    const prodRes = await resign(prodEmp);
    expect(prodRes.status, prodRes.text).toBe(201);
    pendingDefaultRequest = prodRes.body.item.approvalRequestId;
    expect((await requestOf(pendingDefaultRequest)).chainId).toBe(defaultChainA.id);
    const list = await hr1.client.get<Detail>("/api/approvals/chains/resignation");
    expect(list.body.departments?.find((item) => item.id === dept.it)).toMatchObject({ usesCompanyDefault: false, version: 1 });
    expect(list.body.departments?.find((item) => item.id === dept.prod)).toMatchObject({ usesCompanyDefault: true, version: null });
  });

  it("D/E: managers, team leads and department heads route to their own superiors — never themselves, never twice", async () => {
    // Team lead → manager, department head, HR.
    const lead = await resign(itLead);
    expect(lead.status, lead.text).toBe(201);
    const leadRoute = await routeOf(lead.body.item.approvalRequestId);
    expect(leadRoute.slice(0, 2)).toEqual([itMgr.userId, itHead.userId]);
    // Manager → their manager (the IT head); the head step then passes to the head's own superior (no one holds two steps).
    const mgr = await resign(itMgr);
    expect(mgr.status, mgr.text).toBe(201);
    const mgrRoute = await routeOf(mgr.body.item.approvalRequestId);
    expect(mgrRoute.slice(0, 2)).toEqual([itHead.userId, ceo.userId]);
    // Department head → their superior; the head step cannot route to the requester, so it goes to the next eligible.
    const head = await resign(itHead);
    expect(head.status, head.text).toBe(201);
    const headRoute = await routeOf(head.body.item.approvalRequestId);
    expect(headRoute[0]).toBe(ceo.userId);
    for (const route of [leadRoute, mgrRoute, headRoute]) {
      expect(new Set(route).size).toBe(route.length);
      expect([hr1.userId, hr2.userId]).toContain(route.at(-1));
    }
    expect(leadRoute).not.toContain(itLead.userId);
    expect(mgrRoute).not.toContain(itMgr.userId);
    expect(headRoute).not.toContain(itHead.userId);
    // The manager cannot approve their own resignation.
    expect((await itMgr.client.post(`/api/approvals/${mgr.body.item.approvalRequestId}/approve`, {})).status).not.toBe(200);
  });

  it("F: an HR employee and an HR Admin get an independent HR Admin as the final approver", async () => {
    const exec = await resign(hrExec);
    expect(exec.status, exec.text).toBe(201);
    expect(await routeOf(exec.body.item.approvalRequestId)).toEqual([hr1.userId, hr2.userId]);
    const admin = await resign(hr1);
    expect(admin.status, admin.text).toBe(201);
    expect(await routeOf(admin.body.item.approvalRequestId)).toEqual([ceo.userId, hr2.userId]);
  });

  it("G: the sole HR Admin's resignation is refused safely — no self-approval, no tenant-admin stand-in, nothing left behind", async () => {
    const before = {
      resignations: await ownerPrisma.resignation.count({ where: { tenantId: tC.id } }),
      requests: await ownerPrisma.approvalRequest.count({ where: { tenantId: tC.id } }),
      notifications: await ownerPrisma.notification.count({ where: { tenantId: tC.id } }),
    };
    const res = await resign(cHr);
    expect(res.status, res.text).toBe(409);
    expect((res.body as unknown as ErrorBody).error.message).toMatch(/no HR administrator/i);
    expect(await ownerPrisma.resignation.count({ where: { tenantId: tC.id } })).toBe(before.resignations);
    expect(await ownerPrisma.approvalRequest.count({ where: { tenantId: tC.id } })).toBe(before.requests);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tC.id } })).toBe(before.notifications);
    expect(await ownerPrisma.approvalStep.count({ where: { tenantId: tC.id, resolvedApproverUserId: cAdmin.userId } })).toBe(0);
  });

  it("H: a department-head step with no head is flagged in the preview and goes to HR on submission — never auto-approved", async () => {
    const salesMgr = await person(tA, Role.Manager, "A Sales Manager", { managerId: ceo.employeeId, departmentId: dept.sales });
    const salesEmp = await person(tA, Role.Employee, "A Sales Employee", { managerId: salesMgr.employeeId, departmentId: dept.sales });
    expect((await hr2.client.post("/api/approvals/chains/resignation/draft", { steps: [MANAGER, HEAD, HR], changeReason: "Sales head step", departmentId: dept.sales })).status).toBe(200);
    const preview = await hr2.client.post<Preview>("/api/approvals/chains/resignation/preview", { requesterEmployeeId: salesEmp.employeeId, payload: {}, departmentId: dept.sales });
    expect(preview.status, preview.text).toBe(200);
    const fallback = preview.body.problems.find((problem) => problem.code === "STEP_FALLS_BACK_TO_HR");
    expect(fallback?.message).toMatch(/no department head/i);
    expect((await hr2.client.post("/api/approvals/chains/resignation/publish", { effectiveFrom: today, requesterEmployeeId: salesEmp.employeeId, departmentId: dept.sales })).status).toBe(200);
    const res = await resign(salesEmp);
    expect(res.status, res.text).toBe(201);
    const steps = await ownerPrisma.approvalStep.findMany({ where: { requestId: res.body.item.approvalRequestId }, orderBy: [{ index: "asc" }, { createdAt: "asc" }] });
    expect(steps.find((step) => step.index === 1 && step.status === "escalated")?.note).toMatch(/department has no head/);
    const route = await routeOf(res.body.item.approvalRequestId);
    expect(route[0]).toBe(salesMgr.userId);
    expect(new Set(route.slice(1))).toEqual(new Set([hr1.userId, hr2.userId]));
    expect((await ownerPrisma.approvalRequest.findUniqueOrThrow({ where: { id: res.body.item.approvalRequestId } })).status).toBe("pending");
  });

  it("I: tenants never share chains or departments — B's IT uses B's default, A's department ids are 404 in B", async () => {
    const bEmp = await person(tB, Role.Employee, "B IT Employee", { managerId: bMgr.employeeId, departmentId: dept.bIt });
    const res = await resign(bEmp);
    expect(res.status, res.text).toBe(201);
    const request = await requestOf(res.body.item.approvalRequestId);
    expect(request.tenantId).toBe(tB.id);
    expect(request.chain.departmentId).toBeNull();
    expect(request.chainSnapshot).toHaveLength(3);
    expect(await routeOf(request.id)).toEqual([bMgr.userId, bBoss.userId, bHr.userId]);
    // Cross-tenant department ids are not found, for reads and every write.
    expect((await bHr.client.get(`/api/approvals/chains/resignation?departmentId=${dept.it}`)).status).toBe(404);
    expect((await bHr.client.post("/api/approvals/chains/resignation/draft", { steps: [MANAGER, HR], changeReason: "Test change reason", departmentId: dept.it })).status).toBe(404);
    expect((await hr1.client.post("/api/approvals/chains/resignation/publish", { effectiveFrom: today, requesterEmployeeId: itEmp.employeeId, departmentId: dept.bIt })).status).toBe(404);
    const bList = await bHr.client.get<Detail>("/api/approvals/chains/resignation");
    expect(bList.body.departments?.map((item) => item.id)).toEqual([dept.bIt]);
    expect(await ownerPrisma.approvalChain.count({ where: { tenantId: tB.id, departmentId: { not: null } } })).toBe(0);
  });

  it("J: a new company default applies to new requests only; in-flight requests keep their snapshot; IT keeps its override", async () => {
    const steps = [{ ...MANAGER, slaHours: 12 }, { ...HR, slaHours: 72 }];
    expect((await hr1.client.post("/api/approvals/chains/resignation/draft", { steps, changeReason: "Faster manager decision" })).status).toBe(200);
    const preview = await hr1.client.post<Preview>("/api/approvals/chains/resignation/preview", { requesterEmployeeId: itEmp.employeeId, payload: {} });
    // Previewing the company default with an IT employee says IT has its own workflow.
    expect(preview.body.problems.some((problem) => problem.code === "SCOPE_MISMATCH")).toBe(true);
    const prodSample = await person(tA, Role.Employee, "A Production Sample", { managerId: prodMgr.employeeId, departmentId: dept.prod });
    const published = await hr1.client.post<{ chain: { id: string; version: number; departmentId: null } }>("/api/approvals/chains/resignation/publish", {
      effectiveFrom: today, requesterEmployeeId: prodSample.employeeId,
    });
    expect(published.status, published.text).toBe(200);
    expect(published.body.chain).toMatchObject({ version: defaultChainA.version + 1, departmentId: null });
    const res = await resign(prodSample);
    const request = await requestOf(res.body.item.approvalRequestId);
    expect(request.chainId).toBe(published.body.chain.id);
    expect(request.chainSnapshot).toEqual(steps);
    // Earlier requests keep the chain they started with.
    const old = await requestOf(pendingDefaultRequest);
    expect(old.chainId).toBe(defaultChainA.id);
    expect(old.chainSnapshot).toEqual([{ ...MANAGER, slaHours: 24 }, { ...HR, slaHours: 48 }]);
    // IT is untouched by the default's new version.
    const itDetail = await hr1.client.get<Detail>(`/api/approvals/chains/resignation?departmentId=${dept.it}`);
    expect(itDetail.body.inForce?.version).toBe(1);
  });

  it("K: Use Company Default returns IT to the default from its date, keeps its history, and can be rolled back", async () => {
    const saved = await hr1.client.post<{ draft: { useCompanyDefault: boolean } }>("/api/approvals/chains/resignation/draft", {
      useCompanyDefault: true, changeReason: "IT no longer needs its own step", departmentId: dept.it,
    });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.draft.useCompanyDefault).toBe(true);
    const preview = await hr1.client.post<Preview>("/api/approvals/chains/resignation/preview", { requesterEmployeeId: itEmp.employeeId, payload: {}, departmentId: dept.it });
    expect(preview.body.scope?.usesCompanyDefault).toBe(true);
    expect(preview.body.steps).toHaveLength(2);
    const published = await hr1.client.post<{ chain: { version: number; steps: unknown[] } }>("/api/approvals/chains/resignation/publish", {
      effectiveFrom: today, requesterEmployeeId: itEmp.employeeId, departmentId: dept.it,
    });
    expect(published.status, published.text).toBe(200);
    expect(published.body.chain).toMatchObject({ version: 2, steps: [] });
    const detail = await hr1.client.get<Detail>(`/api/approvals/chains/resignation?departmentId=${dept.it}`);
    expect(detail.body.inForce).toBeNull();
    expect(detail.body.scope?.usesCompanyDefault).toBe(true);
    expect(detail.body.versions.map((version) => [version.version, version.useCompanyDefault])).toEqual([[2, true], [1, false]]);
    // New IT requests inherit the default; the in-flight IT request keeps its IT snapshot.
    const itEmp2 = await person(tA, Role.Employee, "A IT Employee Two", { managerId: itMgr.employeeId, departmentId: dept.it });
    const res = await resign(itEmp2);
    expect((await requestOf(res.body.item.approvalRequestId)).chain.departmentId).toBeNull();
    expect((await requestOf(pendingItRequest)).chainId).toBe(itChain.id);
    // Rollback to version 1 makes IT custom again — as a new version 3; nothing is edited in place.
    const restored = await hr1.client.post<{ chain: { version: number } }>("/api/approvals/chains/resignation/rollback", {
      version: 1, effectiveFrom: today, changeReason: "IT needs its head step again", requesterEmployeeId: itEmp.employeeId, departmentId: dept.it,
    });
    expect(restored.status, restored.text).toBe(200);
    expect(restored.body.chain.version).toBe(3);
    expect((await hr1.client.get<Detail>(`/api/approvals/chains/resignation?departmentId=${dept.it}`)).body.inForce?.version).toBe(3);
    expect(await ownerPrisma.approvalChain.count({ where: { tenantId: tA.id, departmentId: dept.it } })).toBe(3);
    // A department that never had an override already follows the default.
    expect((await hr1.client.post("/api/approvals/chains/resignation/draft", { useCompanyDefault: true, changeReason: "Test change reason", departmentId: dept.prod })).status).toBe(409);
  });

  it("L: a department chain without the final HR Admin step can be drafted but never published, rolled out or used", async () => {
    const managerOnly = [MANAGER];
    expect((await hr1.client.post("/api/approvals/chains/resignation/draft", { steps: managerOnly, changeReason: "Manager only", departmentId: dept.prod })).status).toBe(200);
    const preview = await hr1.client.post<Preview>("/api/approvals/chains/resignation/preview", { requesterEmployeeId: itEmp.employeeId, payload: {}, departmentId: dept.prod });
    expect(preview.body.canPublish).toBe(false);
    expect(preview.body.problems.some((problem) => problem.code === "REQUEST_TYPE_RULE" && problem.severity === "blocking")).toBe(true);
    const refused = await hr1.client.post<ErrorBody>("/api/approvals/chains/resignation/publish", { effectiveFrom: today, requesterEmployeeId: itEmp.employeeId, departmentId: dept.prod });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/HR Admin/);
    // Manager → Department Head without HR: refused too, at the service layer as well.
    await expect(publish(tA, [MANAGER, HEAD], dept.prod)).rejects.toThrow(/HR Admin/);
    expect(await ownerPrisma.approvalChain.count({ where: { tenantId: tA.id, departmentId: dept.prod, status: { not: "draft" } } })).toBe(0);
    // Read-time check: even a chain that reached the table some other way is refused at submission, leaving nothing.
    await ownerPrisma.approvalChain.create({ data: {
      tenantId: tA.id, requestType: "resignation", departmentId: dept.hr, version: 1, steps: managerOnly, status: "active",
      effectiveFrom: new Date("2020-01-01T00:00:00.000Z"), changeReason: "inserted outside the service", createdBy: "test",
    } });
    const hrEmp = await person(tA, Role.Employee, "A HR Clerk", { managerId: hr2.employeeId, departmentId: dept.hr });
    const before = await ownerPrisma.resignation.count({ where: { tenantId: tA.id } });
    const res = await resign(hrEmp);
    expect(res.status, res.text).toBe(409);
    expect(await ownerPrisma.resignation.count({ where: { tenantId: tA.id } })).toBe(before);
  });

  it("department heads: assigned through the department API, validated, audited, and a department with chain history is kept", async () => {
    const otherTenantEmployee = await createEmployee(tB, { name: "B Outsider" });
    const exited = await createEmployee(tA, { name: "A Former Staff", status: "exited" });
    const patch = (headEmployeeId: string | null) => hr1.client.patch<{ item: { head: { id: string } | null } } & ErrorBody>(`/api/core-hr/departments/${dept.sales}`, { name: "Sales", headEmployeeId });
    const cross = await patch(otherTenantEmployee.id);
    expect(cross.status).toBe(400);
    expect(cross.body.error.field).toBe("headEmployeeId");
    expect((await patch(exited.id)).status).toBe(400);
    const ok = await patch(prodMgr.employeeId);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.item.head?.id).toBe(prodMgr.employeeId);
    const audit = await ownerPrisma.auditLog.findFirst({ where: { recordId: dept.sales, action: "department.update" }, orderBy: { createdAt: "desc" } });
    expect(audit?.diff).toMatchObject({ headEmployeeId: { from: null, to: prodMgr.employeeId } });
    const list = await hr1.client.get<{ items: Array<{ id: string; head: { id: string; name: string } | null }> }>("/api/core-hr/departments");
    expect(list.body.items.find((item) => item.id === dept.sales)?.head).toEqual({ id: prodMgr.employeeId, name: "A Production Manager" });
    // Being head grants nothing: the user's roles are unchanged.
    expect(await ownerPrisma.userRole.count({ where: { userId: prodMgr.userId } })).toBe(1);
    expect((await patch(null)).body.item.head).toBeNull();
    // Designations never carry a head.
    const designation = await hr1.client.post<{ item: Record<string, unknown> }>("/api/core-hr/designations", { name: "Analyst", headEmployeeId: prodMgr.employeeId });
    expect(designation.status).toBe(201);
    expect(designation.body.item).not.toHaveProperty("head");
    // Sales has published chain history (scenario H), so it cannot be deleted: its history stays.
    await ownerPrisma.employee.updateMany({ where: { tenantId: tA.id, departmentId: dept.sales }, data: { departmentId: null } });
    const deleted = await hr1.client.delete<ErrorBody>(`/api/core-hr/departments/${dept.sales}`);
    expect(deleted.status).toBe(409);
    expect(deleted.body.error.message).toMatch(/resignation approval workflow/);
  });

  it("Profile Change stays tenant-wide: department scope is refused and its chain lookup is unchanged", async () => {
    const refusals = [
      await hr1.client.get<ErrorBody>(`/api/approvals/chains/profile_change?departmentId=${dept.it}`),
      await hr1.client.post<ErrorBody>("/api/approvals/chains/profile_change/draft", { steps: [HR], changeReason: "Test change reason", departmentId: dept.it }),
      await hr1.client.post<ErrorBody>("/api/approvals/chains/profile_change/preview", { requesterEmployeeId: itEmp.employeeId, payload: {}, departmentId: dept.it }),
      await hr1.client.post<ErrorBody>("/api/approvals/chains/profile_change/publish", { effectiveFrom: today, requesterEmployeeId: itEmp.employeeId, departmentId: dept.it }),
      await hr1.client.post<ErrorBody>("/api/approvals/chains/profile_change/rollback", { version: 1, effectiveFrom: today, changeReason: "Test change reason", requesterEmployeeId: itEmp.employeeId, departmentId: dept.it }),
    ];
    for (const refusal of refusals) {
      expect(refusal.status, refusal.text).toBe(400);
      expect(refusal.body.error.field).toBe("departmentId");
    }
    const detail = await hr1.client.get<Record<string, unknown>>("/api/approvals/chains/profile_change");
    expect(detail.status, detail.text).toBe(200);
    // Its response shape is unchanged: no department list, no scope.
    expect(detail.body).not.toHaveProperty("departments");
    expect(detail.body).not.toHaveProperty("scope");
    await expect(
      inTenant(tA.id, () => tenantTransaction((tx) => publishApprovalChain(tx, { tenantId: tA.id, actorUserId: "system" }, {
        requestType: "profile_change", departmentId: dept.it, steps: [HR], effectiveFrom: today, changeReason: "Test change reason",
      }))),
    ).rejects.toThrow(/Only resignation/);
    expect(await ownerPrisma.approvalChain.count({ where: { requestType: { not: "resignation" }, departmentId: { not: null } } })).toBe(0);
  });

  it("employees and managers (no approval:configure) cannot read or configure chains", async () => {
    const emp = await person(tA, Role.Employee, "A Plain Employee", { managerId: prodMgr.employeeId, departmentId: dept.prod });
    expect((await emp.client.get("/api/approvals/chains/resignation")).status).toBe(403);
    expect((await emp.client.post("/api/approvals/chains/resignation/draft", { steps: [MANAGER, HR], changeReason: "Test change reason", departmentId: dept.prod })).status).toBe(403);
    expect((await prodMgr.client.get(`/api/approvals/chains/resignation?departmentId=${dept.prod}`)).status).toBe(403);
  });
});
