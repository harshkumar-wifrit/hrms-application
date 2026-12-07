import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { createEmployee, createTenant, createUser, cleanupCreated, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";
import { applyDueEvents } from "../modules/core-hr/employment-history-service.js";

describe("Spec 47 resignation workflow", { timeout: 120_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let self: ApiClient;
  let manager: ApiClient;
  let hr: ApiClient;
  let outsider: ApiClient;
  let employeeId: string;
  let managerUserId: string;
  let bossId: string;
  let today: string;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    const other = await createTenant();
    const boss = await createEmployee(tenant, { name: "Resignation manager" });
    bossId = boss.id;
    const subject = await createEmployee(tenant, { name: "Resigning employee", managerId: boss.id });
    employeeId = subject.id;
    const user = await createUser(tenant, Role.Employee, { employee: subject });
    const bossUser = await createUser(tenant, Role.Manager, { employee: boss });
    const hrUser = await createUser(tenant, Role.Hr);
    const outsideUser = await createUser(other, Role.Hr);
    managerUserId = bossUser.user.id;
    const client = (u: typeof user.user) => createClient(server.baseUrl, tokenFor(u));
    self = client(user.user); manager = client(bossUser.user); hr = client(hrUser.user); outsider = client(outsideUser.user);
    today = todayInTimeZone("Asia/Kolkata");
    await ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType: "notice_period", scopeType: "none", scopeId: "", version: 1,
      status: "active", effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
      config: { schemaVersion: 1, probation: { length: 15, unit: "days" }, confirmed: { length: 60, unit: "days" } },
      changeReason: "Test notice", createdBy: hrUser.user.id,
    } });
  }, 120_000);

  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  const submit = (body: Record<string, unknown> = {}) => self.post<{ item: { id: string; approvalRequestId: string; proposedLastWorkingDay: string; status: string } }>("/api/resignations/mine", {
    category: "career", reason: "New opportunity", ...body,
  });

  it("previews, submits, deduplicates manager notice and prevents a second open request", async () => {
    const preview = await self.get<{ calculation: { proposedLastWorkingDay: string; duration: { length: number } } }>("/api/resignations/preview");
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.calculation.proposedLastWorkingDay).toBe(addDaysToIso(today, 60));
    const submitted = await submit();
    expect(submitted.status, submitted.text).toBe(201);
    expect(submitted.body.item.proposedLastWorkingDay).toBe(addDaysToIso(today, 60));
    const managerDetail = await manager.get<{ item: { reason: string } }>(`/api/resignations/approval/${submitted.body.item.approvalRequestId}`);
    expect(managerDetail.status, managerDetail.text).toBe(200);
    expect(managerDetail.body.item.reason).toBe("New opportunity");
    expect((await outsider.get(`/api/resignations/approval/${submitted.body.item.approvalRequestId}`)).status).toBe(404);
    expect((await submit()).status).toBe(409);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, userId: managerUserId, type: "NT-21" } })).toBe(0);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, userId: managerUserId, type: "NT-01" } })).toBe(1);
    expect((await outsider.get(`/api/resignations/managed/${submitted.body.item.id}`)).status).toBe(404);
    expect((await manager.get("/api/resignations/managed")).status).toBe(403);
    expect((await self.post(`/api/resignations/mine/${submitted.body.item.id}/withdraw`)).status).toBe(200);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, userId: managerUserId, type: "NT-21-WITHDRAWN" } })).toBe(1);
    expect((await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: submitted.body.item.id } })).status).toBe("withdrawn");
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId, type: "exit" } })).toBe(0);
    expect((await ownerPrisma.auditLog.findFirst({ where: { recordId: submitted.body.item.id, action: "resignation.submit" } }))?.id).toBeTruthy();
    expect((await ownerPrisma.auditLog.findFirst({ where: { recordId: submitted.body.item.id, action: "resignation.withdrawn" } }))?.id).toBeTruthy();
  });

  it("manager approves, HR records acceptance, and schedules the future exit", async () => {
    const preferred = addDaysToIso(today, 30);
    const submitted = await submit({ preferredLastWorkingDay: preferred, requestedDecision: "waiver" });
    expect(submitted.status, submitted.text).toBe(201);
    const id = submitted.body.item.id;
    const requestId = submitted.body.item.approvalRequestId;
    expect((await manager.post(`/api/approvals/${requestId}/approve`, {})).status).toBe(200);
    expect((await hr.post(`/api/resignations/managed/${id}/acceptance`, { agreedLastWorkingDay: preferred, finalDecision: "waiver" })).status).toBe(400);
    const prepared = await hr.post(`/api/resignations/managed/${id}/acceptance`, {
      agreedLastWorkingDay: preferred, adjustmentReason: "Approved early release", finalDecision: "waiver",
    });
    expect(prepared.status, prepared.text).toBe(200);
    const approved = await hr.post(`/api/approvals/${requestId}/approve`, {});
    expect(approved.status, approved.text).toBe(200);
    const row = await ownerPrisma.resignation.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("accepted");
    expect(row.finalDecision).toBe("waiver");
    expect(row.exitEmploymentEventId).toBeTruthy();
    expect((await ownerPrisma.employmentEvent.findUniqueOrThrow({ where: { id: row.exitEmploymentEventId! } })).effectiveDate.toISOString().slice(0, 10)).toBe(preferred);
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId } })).status).toBe("active");
    expect((await self.post(`/api/resignations/mine/${id}/withdraw`)).status).toBe(409);
    // A second resignation while the accepted exit is still scheduled could never be accepted: refused up front.
    const nt21Before = await ownerPrisma.notification.count({ where: { tenantId: tenant.id, type: "NT-21" } });
    expect((await submit()).status).toBe(409);
    expect(await ownerPrisma.resignation.count({ where: { employeeId, status: { in: ["pending", "sent_back"] } } })).toBe(0);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, type: "NT-21" } })).toBe(nt21Before);
    expect(await inTenant(tenant.id, () => applyDueEvents(new Date(`${preferred}T12:00:00.000Z`)))).toBeGreaterThan(0);
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId } })).status).toBe("exited");
    const before = await hr.get<{ items: Array<{ id: string; status: string }> }>(`/api/core-hr/employees?asOf=${today}&status=all`);
    expect(before.body.items.find((item) => item.id === employeeId)?.status).toBe("active");
    for (const action of ["resignation.prepare_acceptance", "resignation.accept"]) {
      expect(await ownerPrisma.auditLog.findFirst({ where: { recordId: id, action } })).not.toBeNull();
    }
  });

  it("recalculates the shortfall from the day HR agrees (spec 47 testing 4)", async () => {
    const extra = await createEmployee(tenant, { name: "Early release employee", managerId: bossId });
    const user = await createUser(tenant, Role.Employee, { employee: extra });
    const client = createClient(server.baseUrl, tokenFor(user.user));
    const submitted = await client.post<{ item: { id: string; approvalRequestId: string; proposedLastWorkingDay: string; notice: { shortfallDays: number } } }>(
      "/api/resignations/mine", { category: "career", reason: "Leaving early" });
    expect(submitted.status, submitted.text).toBe(201);
    expect(submitted.body.item.notice.shortfallDays).toBe(0);
    const { id, approvalRequestId, proposedLastWorkingDay } = submitted.body.item;
    expect((await manager.post(`/api/approvals/${approvalRequestId}/approve`, {})).status).toBe(200);
    const agreed = addDaysToIso(proposedLastWorkingDay, -15);
    expect((await hr.post(`/api/resignations/managed/${id}/acceptance`, { agreedLastWorkingDay: agreed, finalDecision: "none" })).status).toBe(400);
    const prepared = await hr.post<{ item: { notice: { shortfallDays: number } } }>(`/api/resignations/managed/${id}/acceptance`, {
      agreedLastWorkingDay: agreed, adjustmentReason: "Project ends early", finalDecision: "none" });
    expect(prepared.status, prepared.text).toBe(200);
    expect(prepared.body.item.notice.shortfallDays).toBe(15);
    expect((await ownerPrisma.resignation.findUniqueOrThrow({ where: { id } })).shortfallDays).toBe(15);
    const audit = await ownerPrisma.auditLog.findFirst({ where: { recordId: id, action: "resignation.prepare_acceptance" } });
    expect(audit?.diff).toMatchObject({ shortfallDays: { from: 0, to: 15 } });
    expect(audit?.reason).toBe("Project ends early");
    // Agreeing the full notice again clears it.
    const restored = await hr.post<{ item: { notice: { shortfallDays: number } } }>(`/api/resignations/managed/${id}/acceptance`, {
      agreedLastWorkingDay: proposedLastWorkingDay, finalDecision: "none" });
    expect(restored.body.item.notice.shortfallDays).toBe(0);
  });

  // Task 4: a contract override set after a resignation is submitted must not rewrite that resignation's snapshot, while the
  // next resignation uses the new term. Covers the PRD's notice rule (the term applies from the day a request is made).
  it("keeps an in-flight resignation's notice snapshot when HR changes the contract term, and applies the new term to the next request", async () => {
    const extra = await createEmployee(tenant, { name: "Snapshot employee", managerId: bossId });
    const user = await createUser(tenant, Role.Employee, { employee: extra });
    const client = createClient(server.baseUrl, tokenFor(user.user));
    const snapshotColumns = (row: { noticeLength: number; noticeUnit: string; noticeSource: string; policyVersionId: string | null; policyVersion: number | null; proposedLastWorkingDay: Date }) =>
      ({ noticeLength: row.noticeLength, noticeUnit: row.noticeUnit, noticeSource: row.noticeSource, policyVersionId: row.policyVersionId,
        policyVersion: row.policyVersion, proposedLastWorkingDay: row.proposedLastWorkingDay.toISOString().slice(0, 10) });

    const first = await client.post<{ item: { id: string; notice: { length: number; unit: string; source: string } } }>(
      "/api/resignations/mine", { category: "career", reason: "Submitted before the change" });
    expect(first.status, first.text).toBe(201);
    expect(first.body.item.notice).toMatchObject({ length: 60, unit: "days", source: "policy" });
    const firstId = first.body.item.id;
    const snapshotBefore = snapshotColumns(await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: firstId } }));

    // The authorised change: HR (`resignation:manage`) sets a 30-day contract term for this employee.
    const changed = await hr.request("PUT", `/api/resignations/employees/${extra.id}/notice-override`, { body: { duration: { length: 30, unit: "days" } } });
    expect(changed.status, changed.text).toBe(200);

    // The in-flight request keeps the term it was submitted under: the stored snapshot and what the employee sees.
    expect(snapshotColumns(await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: firstId } }))).toEqual(snapshotBefore);
    const stillOld = await client.get<{ item: { notice: { length: number; unit: string; source: string } } }>(`/api/resignations/mine/${firstId}`);
    expect(stillOld.body.item.notice).toMatchObject({ length: 60, unit: "days", source: "policy" });

    // Once the open request is withdrawn, the next one takes the applicable updated term.
    expect((await client.post(`/api/resignations/mine/${firstId}/withdraw`, {})).status).toBe(200);
    const second = await client.post<{ item: { id: string; notice: { length: number; unit: string; source: string } } }>(
      "/api/resignations/mine", { category: "career", reason: "Submitted after the change" });
    expect(second.status, second.text).toBe(201);
    expect(second.body.item.notice).toMatchObject({ length: 30, unit: "days", source: "contract" });
    expect(snapshotColumns(await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: firstId } }))).toEqual(snapshotBefore);
  });

  it("tells the manager when the resignation is withdrawn from the Requests screen", async () => {
    const extra = await createEmployee(tenant, { name: "Generic withdraw employee", managerId: bossId });
    const user = await createUser(tenant, Role.Employee, { employee: extra });
    const client = createClient(server.baseUrl, tokenFor(user.user));
    const submitted = await client.post<{ item: { id: string; approvalRequestId: string } }>("/api/resignations/mine", { category: "other", reason: "Changed my mind" });
    expect(submitted.status, submitted.text).toBe(201);
    const link = `/requests/${submitted.body.item.approvalRequestId}`;
    expect((await client.post(`/api/approvals/${submitted.body.item.approvalRequestId}/withdraw`, {})).status).toBe(200);
    expect((await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: submitted.body.item.id } })).status).toBe("withdrawn");
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, userId: managerUserId, type: "NT-21-WITHDRAWN", link } })).toBe(1);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, userId: user.user.id, type: "NT-21-WITHDRAWN" } })).toBe(0);
  });

  it("audits a contract override", async () => {
    const extra = await createEmployee(tenant, { name: "Override employee", managerId: bossId });
    const user = await createUser(tenant, Role.Employee, { employee: extra });
    const response = await hr.request("PUT", `/api/resignations/employees/${extra.id}/notice-override`, { body: { duration: { length: 3, unit: "months" } } });
    expect(response.status, response.text).toBe(200);
    expect(await ownerPrisma.auditLog.findFirst({ where: { recordId: extra.id, action: "employee.notice_override_update" } })).not.toBeNull();
    const preview = await createClient(server.baseUrl, tokenFor(user.user)).get<{ calculation: { duration: { length: number; unit: string }; source: { kind: string } } }>("/api/resignations/preview");
    expect(preview.body.calculation.duration).toEqual({ length: 3, unit: "months" });
    expect(preview.body.calculation.source.kind).toBe("contract");
  });

  it("blocks submission when the tenant has no applicable notice configuration", async () => {
    const other = await createTenant();
    const subject = await createEmployee(other, { name: "No notice employee" });
    const user = await createUser(other, Role.Employee, { employee: subject });
    const client = createClient(server.baseUrl, tokenFor(user.user));
    expect((await client.get("/api/resignations/preview")).status).toBe(409);
    expect((await client.post("/api/resignations/mine", { category: "other", reason: "Leaving" })).status).toBe(409);
    expect(await ownerPrisma.resignation.count({ where: { tenantId: other.id, employeeId: subject.id } })).toBe(0);
  });

  it("rejects acceptance inside a locked period without writing an exit", async () => {
    const extra = await createEmployee(tenant, { name: "Locked exit employee", managerId: bossId });
    const user = await createUser(tenant, Role.Employee, { employee: extra });
    const client = createClient(server.baseUrl, tokenFor(user.user));
    const submitted = await client.post<{ item: { id: string; approvalRequestId: string } }>("/api/resignations/mine", { category: "personal", reason: "Relocation" });
    expect(submitted.status, submitted.text).toBe(201);
    expect((await manager.post(`/api/approvals/${submitted.body.item.approvalRequestId}/approve`, {})).status).toBe(200);
    const agreed = addDaysToIso(today, 45);
    await ownerPrisma.periodLock.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId,
      kind: "attendance", periodStart: new Date(`${agreed}T00:00:00.000Z`), periodEnd: new Date(`${agreed}T00:00:00.000Z`), lockedBy: "system" } });
    expect((await hr.post(`/api/resignations/managed/${submitted.body.item.id}/acceptance`, {
      agreedLastWorkingDay: agreed, adjustmentReason: "Agreed release", finalDecision: "none",
    })).status).toBe(200);
    expect((await hr.post(`/api/approvals/${submitted.body.item.approvalRequestId}/approve`, {})).status).toBe(409);
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: extra.id, type: "exit" } })).toBe(0);
  });

  it("records rejection and send back through the shared engine", async () => {
    const extra = await createEmployee(tenant, { name: "Second resigning employee", managerId: bossId });
    const user = await createUser(tenant, Role.Employee, { employee: extra });
    const client = createClient(server.baseUrl, tokenFor(user.user));
    const submitted = await client.post<{ item: { id: string; approvalRequestId: string } }>("/api/resignations/mine", { category: "other", reason: "Moving" });
    expect(submitted.status, submitted.text).toBe(201);
    expect((await manager.post(`/api/approvals/${submitted.body.item.approvalRequestId}/send-back`, { comment: "Please clarify" })).status).toBe(200);
    expect((await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: submitted.body.item.id } })).status).toBe("sent_back");
    expect((await client.post(`/api/resignations/mine/${submitted.body.item.id}/resubmit`)).status).toBe(200);
    expect((await manager.post(`/api/approvals/${submitted.body.item.approvalRequestId}/reject`, { comment: "Not approved" })).status).toBe(200);
    expect((await ownerPrisma.resignation.findUniqueOrThrow({ where: { id: submitted.body.item.id } })).status).toBe("rejected");
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: extra.id, type: "exit" } })).toBe(0);
    expect(await ownerPrisma.auditLog.findFirst({ where: { recordId: submitted.body.item.id, action: "resignation.resubmit" } })).not.toBeNull();
  });

  it("keeps a manager-only resignation chain as a draft, but preview blocks it and publish refuses it (decision 47-3)", async () => {
    const chains = "/api/approvals/chains/resignation";
    const before = await hr.get<{ inForce: { version: number } | null }>(chains);
    expect(before.status, before.text).toBe(200);

    const saved = await hr.post(`${chains}/draft`, { steps: [{ kind: "reporting_manager", level: 1 }], changeReason: "Manager only, not finished" });
    expect(saved.status, saved.text).toBe(200);

    const preview = await hr.post<{ canPublish: boolean; problems: Array<{ code: string; severity: string }> }>(`${chains}/preview`, { requesterEmployeeId: employeeId, payload: {} });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.canPublish).toBe(false);
    expect(preview.body.problems).toContainEqual(expect.objectContaining({ code: "REQUEST_TYPE_RULE", severity: "blocking" }));

    const publish = await hr.post(`${chains}/publish`, { effectiveFrom: today, requesterEmployeeId: employeeId, payload: {} });
    expect(publish.status, publish.text).toBe(400);
    const after = await hr.get<{ inForce: { version: number } | null }>(chains);
    expect(after.body.inForce?.version).toBe(before.body.inForce?.version);

    // An HR-final draft previews without the rule problem.
    const fixed = await hr.post(`${chains}/draft`, {
      steps: [{ kind: "reporting_manager", level: 1 }, { kind: "role", roleCode: "hr_admin" }],
      changeReason: "Manager then HR Admin",
    });
    expect(fixed.status, fixed.text).toBe(200);
    const again = await hr.post<{ problems: Array<{ code: string }> }>(`${chains}/preview`, { requesterEmployeeId: employeeId, payload: {} });
    expect(again.body.problems.map((entry) => entry.code)).not.toContain("REQUEST_TYPE_RULE");
  });
});
