// Specs 57–58 independent verification (2026-12-11): owner and ordinary Super Admin authority, manager self-read with
// individual overrides, hour units, credits on an overdrawn balance, import retries / failure recovery / concurrency with
// adjustments. Cross-batch opening balances are covered in leave-stabilization.int.test.ts (decision OB-1).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { inTenant } from "../test-support/tenant-context.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { postLeaveLedger } from "../modules/leave/ledger-service.js";
import { importCommitJobFor, runImportCommit, runImportValidation, runJobNow } from "../test-support/jobs.js";
import { withFailingAudit } from "../test-support/failing-audit.js";

const config = (leaveTypeId: string, overdraft = "0") => ({ schemaVersion: 1, policyName: "Verification leave rules", rules: [{
  leaveTypeId,
  eligibility: { genders: null, minimumTenureDays: 0, probation: "allowed", probationCap: null },
  application: { halfDayAllowed: false, minimumNoticeDays: 0, maximumBackdateDays: 0, maximumConsecutive: null, documentThreshold: null, documentTypeId: null },
  balance: { overdraftAllowed: overdraft !== "0", maximumOverdraft: overdraft, insufficientBalance: "block" },
  accrual: { frequency: "none", annualGrant: null, monthlyAmount: null, monthlyDay: null, proRata: "none", joiningDayCutoff: null, rounding: "none", probation: "accrue_unusable" },
  leaveYearStartMonth: 4,
  carryForward: { cap: "0", expiryMonths: null, excess: "lapse", maximumEncashable: null },
}] });

describe("Specs 57–58 verification", { timeout: 300_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  type Client = ReturnType<typeof createClient>;
  const configure = async (client: Client, unit: "day" | "hour" = "day", overdraft = "0", code = "ANNUAL") => {
    const created = await client.post<{ item: { id: string } }>("/api/settings/leave-types", { code, name: `${code} leave`, category: "earned", paid: true, unit });
    expect(created.status, created.text).toBe(201);
    const draft = await client.post<{ item: { id: string } }>("/api/settings/policies/leave_rules/drafts", {
      scopeType: "none", effectiveFrom: "2025-01-01", changeReason: "Verification policy", config: config(created.body.item.id, overdraft) });
    expect(draft.status, draft.text).toBe(201);
    const published = await client.post(`/api/settings/policies/versions/${draft.body.item.id}/publish`);
    expect(published.status, published.text).toBe(200);
    return created.body.item.id;
  };
  const upload = async (cookie: string, csv: string) => {
    const response = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie, "content-type": "text/csv" }, body: csv });
    expect(response.status).toBe(201);
    const { batchId } = await response.json() as { batchId: string };
    await runImportValidation(batchId);
    return batchId;
  };
  const hrSetup = async (unit: "day" | "hour" = "day", overdraft = "0") => {
    const tenant = await createTenant({ timezone: "UTC" });
    const admin = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(admin));
    const employee = await createEmployee(tenant);
    return { tenant, admin, client, employee, leaveTypeId: await configure(client, unit, overdraft) };
  };

  it("lets the organization owner configure, publish, read, credit, debit and import, but not use self-service", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const owner = await createUser(tenant, Role.TenantAdmin, { withEmployee: false });
    await ownerPrisma.tenant.update({ where: { id: tenant.id }, data: { ownerUserId: owner.user.id } });
    const client = createClient(server.baseUrl, tokenFor(owner.user));
    const employee = await createEmployee(tenant);
    const leaveTypeId = await configure(client);
    const base = { employeeId: employee.id, leaveTypeId };
    const credit = await client.post<{ balanceAfter: string }>("/api/leave/adjustments", { ...base, direction: "credit", quantity: "3.50", reason: "Owner credit", idempotencyKey: "owner-credit" });
    expect(credit.status, credit.text).toBe(201);
    expect(credit.body.balanceAfter).toBe("3.50");
    const debit = await client.post<{ balanceAfter: string }>("/api/leave/adjustments", { ...base, direction: "debit", quantity: "1.25", reason: "Owner debit", idempotencyKey: "owner-debit" });
    expect(debit.status, debit.text).toBe(201);
    expect(debit.body.balanceAfter).toBe("2.25");
    const balances = await client.get<{ items: Array<{ leaveTypeId: string; balance: string }> }>(`/api/leave/employees/${employee.id}/balances`);
    expect(balances.status).toBe(200);
    expect(balances.body.items.find((item) => item.leaveTypeId === leaveTypeId)?.balance).toBe("2.25");
    expect((await client.get<{ total: number }>(`/api/leave/employees/${employee.id}/ledger`)).body.total).toBe(2);
    const audit = await ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, action: "leave.adjust" } });
    expect(audit.map((row) => row.actorUserId)).toEqual([owner.user.id, owner.user.id]);
    expect((await client.get("/api/settings/audit?action=leave.adjust")).status).toBe(200);
    // Not an employee: self-service leave reads are refused.
    expect((await client.get("/api/leave/me/balances")).status).toBe(403);
    expect((await client.get("/api/leave/me/ledger")).status).toBe(403);
    const batchId = await upload(tokenFor(owner.user).cookie, `employeeCode,leaveTypeCode,balance,asOfDate\n${employee.code},ANNUAL,4.00,2026-04-01\n`);
    expect((await client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
    expect((await runImportCommit(batchId)).status).toBe("succeeded");
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: tenant.id, sourceId: batchId, kind: "opening" } })).toBe(1);
    // Cross-tenant: another company's employee and leave type are not found.
    const other = await hrSetup();
    expect((await client.get(`/api/leave/employees/${other.employee.id}/ledger`)).status).toBe(404);
    expect((await client.post("/api/leave/adjustments", { employeeId: other.employee.id, leaveTypeId: other.leaveTypeId,
      direction: "credit", quantity: "1.00", reason: "Cross-tenant", idempotencyKey: "owner-foreign" })).status).toBe(404);
    expect((await client.patch(`/api/settings/leave-types/${other.leaveTypeId}`, { name: "Hijack" })).status).toBe(404);
  });

  it("keeps an ordinary Super Admin at its template: reads and configures leave but cannot adjust or import", async () => {
    const s = await hrSetup();
    const superAdmin = (await createUser(s.tenant, Role.TenantAdmin)).user;
    const client = createClient(server.baseUrl, tokenFor(superAdmin));
    expect((await client.get(`/api/leave/employees/${s.employee.id}/balances`)).status).toBe(200);
    expect((await client.get("/api/settings/leave-types")).status).toBe(200);
    expect((await client.post("/api/leave/adjustments", { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
      direction: "credit", quantity: "1.00", reason: "Super admin", idempotencyKey: "sa-adjust" })).status).toBe(403);
    const response = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(superAdmin).cookie, "content-type": "text/csv" },
      body: `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,1.00,2026-04-01\n` });
    expect(response.status).toBe(403);
  });

  it("scopes manager, team lead and department head reads, and applies individual Allow and Deny on the next request", async () => {
    const s = await hrSetup();
    const managerUser = await createUser(s.tenant, Role.Manager);
    const report = await createEmployee(s.tenant, { managerId: managerUser.employee!.id });
    const stranger = await createEmployee(s.tenant);
    const manager = createClient(server.baseUrl, tokenFor(managerUser.user));
    expect((await manager.get(`/api/leave/employees/${managerUser.employee!.id}/balances`)).status).toBe(200);
    expect((await manager.get(`/api/leave/employees/${report.id}/balances`)).status).toBe(200);
    expect((await manager.get(`/api/leave/employees/${stranger.id}/balances`)).status).toBe(404);
    expect((await manager.get(`/api/leave/employees?q=${encodeURIComponent(stranger.code)}`)).body).toMatchObject({ items: [] });
    expect((await manager.post("/api/leave/adjustments", { employeeId: report.id, leaveTypeId: s.leaveTypeId,
      direction: "credit", quantity: "1.00", reason: "Manager attempt", idempotencyKey: "mgr-adjust" })).status).toBe(403);
    // An individual Allow of leave:read at `all` widens reach on the next request; removing it narrows it again.
    const allow = await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: managerUser.user.id,
      permission: "leave:read", effect: "allow", scope: "all", reason: "Verification allow", createdBy: s.admin.id } });
    expect((await manager.get(`/api/leave/employees/${stranger.id}/balances`)).status).toBe(200);
    await ownerPrisma.userPermissionOverride.update({ where: { id: allow.id }, data: { revokedAt: new Date(), revokedBy: "system", endReason: "revoked" } });
    expect((await manager.get(`/api/leave/employees/${stranger.id}/balances`)).status).toBe(404);
    // A role change applies on the next request: without the manager role the team member is out of reach.
    await ownerPrisma.userRole.deleteMany({ where: { userId: managerUser.user.id } });
    await grantRole(s.tenant, managerUser.user.id, "employee");
    expect((await manager.get(`/api/leave/employees/${report.id}/balances`)).status).toBe(404);
    expect((await manager.get("/api/leave/me/balances")).status).toBe(200);
    // An employee's self read is removed by an individual Deny.
    await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: managerUser.user.id,
      permission: "leave:read", effect: "deny", reason: "Verification deny", createdBy: s.admin.id } });
    expect((await manager.get("/api/leave/me/balances")).status).toBe(403);
    // Team lead: team scope like a manager. Department head: department scope.
    const leadUser = await createUser(s.tenant, Role.Employee, { templates: ["team_lead"] });
    const member = await createEmployee(s.tenant, { managerId: leadUser.employee!.id });
    const lead = createClient(server.baseUrl, tokenFor(leadUser.user));
    expect((await lead.get(`/api/leave/employees/${member.id}/ledger`)).status).toBe(200);
    expect((await lead.get(`/api/leave/employees/${stranger.id}/ledger`)).status).toBe(404);
    expect((await lead.get("/api/leave/me/ledger")).status).toBe(200);
    const department = await ownerPrisma.department.create({ data: { tenantId: s.tenant.id, name: "Verification department" } });
    const inside = await createEmployee(s.tenant, { departmentId: department.id });
    const headUser = await createUser(s.tenant, Role.Employee, { templates: [] });
    await grantRole(s.tenant, headUser.user.id, "department_head", { scopeDepartmentId: department.id });
    const head = createClient(server.baseUrl, tokenFor(headUser.user));
    expect((await head.get(`/api/leave/employees/${inside.id}/ledger`)).status).toBe(200);
    expect((await head.get(`/api/leave/employees/${stranger.id}/ledger`)).status).toBe(404);
    // Anonymous: no session, no access.
    expect((await fetch(`${server.baseUrl}/api/leave/employees/${inside.id}/ledger`)).status).toBe(401);
  });

  it("keeps hour-unit balances in hours with hundredths", async () => {
    const s = await hrSetup("hour");
    const base = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, reason: "Hourly" };
    expect((await s.client.post("/api/leave/adjustments", { ...base, direction: "credit", quantity: "4.75", idempotencyKey: "h1" })).status).toBe(201);
    expect((await s.client.post("/api/leave/adjustments", { ...base, direction: "debit", quantity: "1.25", idempotencyKey: "h2" })).status).toBe(201);
    expect((await s.client.post("/api/leave/adjustments", { ...base, direction: "debit", quantity: "0.001", idempotencyKey: "h3" })).status).toBe(400);
    const balances = await s.client.get<{ items: Array<{ leaveTypeId: string; balance: string; unit: string }> }>(`/api/leave/employees/${s.employee.id}/balances`);
    expect(balances.body.items.find((item) => item.leaveTypeId === s.leaveTypeId)).toMatchObject({ unit: "hour", balance: "3.50" });
  });

  it("accepts a credit on a balance already below the overdraft allowance, and still refuses a further debit", async () => {
    const s = await hrSetup();
    // A negative balance that predates the current rule (for example posted while an overdraft was allowed). An
    // adjustment, not an opening: the later import row below is this pair's one opening balance (OB-1).
    await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
      effectiveDate: "2026-04-01", amount: "-3.00", kind: "adjustment", reason: "Historical overdraft", sourceType: "test", sourceId: "negative",
      idempotencyKey: `negative:${s.tenant.id}`, createdBy: s.admin.id })));
    const base = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, reason: "Bring balance back" };
    const credit = await s.client.post<{ balanceAfter: string }>("/api/leave/adjustments", { ...base, direction: "credit", quantity: "1.00", idempotencyKey: "recover-credit" });
    expect(credit.status, credit.text).toBe(201);
    expect(credit.body.balanceAfter).toBe("-2.00");
    expect((await s.client.post("/api/leave/adjustments", { ...base, direction: "debit", quantity: "0.50", idempotencyKey: "further-debit" })).status).toBe(409);
    const batchId = await upload(tokenFor(s.admin).cookie, `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,1.00,2026-04-02\n`);
    expect((await s.client.get<{ invalidRows: number }>(`/api/leave/imports/${batchId}/preview`)).body.invalidRows).toBe(0);
  });

  it("posts nothing on a replayed commit job, recovers after a failed commit transaction, and serializes with adjustments", async () => {
    const s = await hrSetup();
    const csv = `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,2.00,2026-04-01\n`;
    // Transaction failure: the commit's audit insert fails, the job is retried, nothing is posted meanwhile.
    const batchId = await upload(tokenFor(s.admin).cookie, csv);
    expect((await s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
    await withFailingAudit(s.admin.id, "on-insert", async () => {
      const job = await runJobNow((await importCommitJobFor(batchId)).id);
      expect(job.status).toBe("failed");
      expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(0);
      expect((await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("committing");
    });
    // Recovery: the retried job commits once.
    expect((await runImportCommit(batchId)).status).toBe("succeeded");
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(1);
    // Duplicate delivery of a completed job: forced back to queued, it finds the batch committed and posts nothing.
    const job = await importCommitJobFor(batchId);
    await ownerPrisma.job.update({ where: { id: job.id }, data: { status: "queued" } });
    expect((await runJobNow(job.id)).status).toBe("succeeded");
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id, recordId: batchId, action: "leave.opening_import.commit" } })).toBe(1);
    // Concurrency: a negative opening row and a debit adjustment against the same 2.00 balance cannot both pass. Another
    // employee, whose 2.00 (dated 1 April, before the opening row) came from an adjustment, so the import row is their
    // first opening balance (OB-1).
    const racer = await createEmployee(s.tenant);
    await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { employeeId: racer.id, leaveTypeId: s.leaveTypeId,
      effectiveDate: "2026-04-01", amount: "2.00", kind: "adjustment", reason: "Race balance", sourceType: "test", sourceId: "race",
      idempotencyKey: `race-credit:${s.tenant.id}`, createdBy: s.admin.id })));
    const negative = await upload(tokenFor(s.admin).cookie, `employeeCode,leaveTypeCode,balance,asOfDate\n${racer.code},ANNUAL,-1.50,2026-04-02\n`);
    expect((await s.client.get<{ invalidRows: number }>(`/api/leave/imports/${negative}/preview`)).body.invalidRows).toBe(0);
    expect((await s.client.post(`/api/leave/imports/${negative}/commit`, { mode: "partial" })).status).toBe(202);
    const [adjustment] = await Promise.all([
      s.client.post("/api/leave/adjustments", { employeeId: racer.id, leaveTypeId: s.leaveTypeId, direction: "debit", quantity: "1.50", reason: "Race", idempotencyKey: "race-debit" }),
      runImportCommit(negative),
    ]);
    const total = (await ownerPrisma.leaveLedgerEntry.findMany({ where: { tenantId: s.tenant.id, employeeId: racer.id } }))
      .reduce((sum, entry) => sum + entry.amount.toNumber(), 0);
    expect(total).toBeGreaterThanOrEqual(0);
    const imported = await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: negative } });
    expect(imported + (adjustment.status === 201 ? 1 : 0)).toBe(1);
  });

  it("isolates leave types, policies, picker and import batches between tenants under RLS", async () => {
    const a = await hrSetup();
    const b = await hrSetup();
    const typesA = await a.client.get<{ items: Array<{ id: string }> }>("/api/settings/leave-types");
    expect(typesA.body.items.map((item) => item.id)).not.toContain(b.leaveTypeId);
    expect((await a.client.post(`/api/settings/leave-types/${b.leaveTypeId}/deactivate`)).status).toBe(404);
    const picker = await a.client.get<{ items: Array<{ id: string }> }>(`/api/leave/employees?q=${encodeURIComponent(b.employee.code)}`);
    expect(picker.body.items.map((item) => item.id)).not.toContain(b.employee.id);
    expect((await a.client.get(`/api/leave/employees/${a.employee.id}/ledger?leaveTypeId=${b.leaveTypeId}`)).status).toBe(404);
    const batchB = await upload(tokenFor(b.admin).cookie, `employeeCode,leaveTypeCode,balance,asOfDate\n${b.employee.code},ANNUAL,1.00,2026-04-01\n`);
    for (const path of ["", "/preview", "/results", "/errors.csv", "/reconciliation.csv"])
      expect((await a.client.get(`/api/leave/imports/${batchB}${path}`)).status).toBe(404);
    expect((await a.client.post(`/api/leave/imports/${batchB}/commit`, { mode: "partial" })).status).toBe(404);
    // RLS: inside tenant A's context, tenant B's ledger, types and batches are invisible even without a where clause.
    await inTenant(b.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { employeeId: b.employee.id, leaveTypeId: b.leaveTypeId,
      effectiveDate: "2026-04-01", amount: "1.00", kind: "opening", reason: "B only", sourceType: "test", sourceId: "b", idempotencyKey: "b-only", createdBy: b.admin.id })));
    const seen = await inTenant(a.tenant.id, () => tenantTransaction(async (tx) => ({
      ledger: await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "LeaveLedgerEntry" WHERE "tenantId" = ${b.tenant.id}`,
      types: await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "LeaveType" WHERE "tenantId" = ${b.tenant.id}`,
      batches: await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "ImportBatch" WHERE "tenantId" = ${b.tenant.id}`,
    })));
    expect([seen.ledger[0]!.n, seen.types[0]!.n, seen.batches[0]!.n]).toEqual([0n, 0n, 0n]);
  });

  it("refuses ledger changes from the schema owner through the trigger", async () => {
    const s = await hrSetup();
    const { entry } = await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
      effectiveDate: "2026-04-01", amount: "1.00", kind: "opening", reason: "Immutable", sourceType: "test", sourceId: "immutable",
      idempotencyKey: `immutable:${s.tenant.id}`, createdBy: s.admin.id })));
    await expect(ownerPrisma.$executeRaw`UPDATE "LeaveLedgerEntry" SET "amount" = 99 WHERE "id" = ${entry.id}`).rejects.toThrow();
    await expect(ownerPrisma.$executeRaw`DELETE FROM "LeaveLedgerEntry" WHERE "id" = ${entry.id}`).rejects.toThrow();
    expect((await ownerPrisma.leaveLedgerEntry.findUniqueOrThrow({ where: { id: entry.id } })).amount.toFixed(2)).toBe("1.00");
  });
});
