import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import pg from "pg";
import { Role } from "@hrms/shared";
import { Prisma } from "../generated/prisma/client.js";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { inTenant } from "../test-support/tenant-context.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { balanceOf, postLeaveLedger, reverseLeaveLedger } from "../modules/leave/ledger-service.js";
import { runImportCommit, runImportValidation } from "../test-support/jobs.js";
import { withFailingAudit } from "../test-support/failing-audit.js";

const config = (leaveTypeId: string, overdraft = "0") => ({ schemaVersion: 1, policyName: "Test leave rules", rules: [{
  leaveTypeId,
  eligibility: { genders: null, minimumTenureDays: 0, probation: "allowed", probationCap: null },
  application: { halfDayAllowed: true, minimumNoticeDays: 0, maximumBackdateDays: 0, maximumConsecutive: null, documentThreshold: null, documentTypeId: null },
  balance: { overdraftAllowed: overdraft !== "0", maximumOverdraft: overdraft, insufficientBalance: "block" },
  accrual: { frequency: "none", annualGrant: null, monthlyAmount: null, monthlyDay: null, proRata: "none", joiningDayCutoff: null, rounding: "none", probation: "accrue_unusable" },
  leaveYearStartMonth: 4,
  carryForward: { cap: "0", expiryMonths: null, excess: "lapse", maximumEncashable: null },
}] });

describe("Spec 58 leave ledger", { timeout: 300_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  const setup = async (overdraft = "0") => {
    const tenant = await createTenant({ timezone: "UTC" });
    const admin = (await createUser(tenant, Role.Hr)).user;
    const employee = await createEmployee(tenant);
    const client = createClient(server.baseUrl, tokenFor(admin));
    const typeResponse = await client.post<{ item: { id: string } }>("/api/settings/leave-types", {
      code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day",
    });
    expect(typeResponse.status, typeResponse.text).toBe(201);
    const leaveTypeId = typeResponse.body.item.id;
    const draft = await client.post<{ item: { id: string } }>("/api/settings/policies/leave_rules/drafts", {
      scopeType: "none", effectiveFrom: "2025-01-01", changeReason: "Test policy", config: config(leaveTypeId, overdraft),
    });
    expect(draft.status, draft.text).toBe(201);
    expect((await client.post(`/api/settings/policies/versions/${draft.body.item.id}/publish`)).status).toBe(200);
    return { tenant, admin, employee, client, leaveTypeId };
  };

  it("keeps decimal balance equal to signed entries across random postings, retries and reversals", async () => {
    const s = await setup();
    const commands = fc.array(fc.record({ cents: fc.integer({ min: -500, max: 500 }).filter((n) => n !== 0),
      day: fc.constantFrom("2026-04-01", "2026-04-15", "2026-05-01"), retry: fc.boolean(), reverse: fc.boolean() }), { minLength: 1, maxLength: 12 });
    await fc.assert(fc.asyncProperty(commands, async (sequence) => {
      const propertyEmployee = await createEmployee(s.tenant);
      let expectedCents = 0;
      const prefix = `property:${crypto.randomUUID()}`;
      for (const [index, command] of sequence.entries()) {
        const key = `${prefix}:${index}`;
        const input = { employeeId: propertyEmployee.id, leaveTypeId: s.leaveTypeId, effectiveDate: command.day,
          amount: new Prisma.Decimal(command.cents).div(100).toFixed(2), kind: "adjustment" as const,
          reason: "Property sequence", sourceType: "test", sourceId: key, idempotencyKey: key, createdBy: s.admin.id };
        const first = await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, input)));
        expectedCents += command.cents;
        if (command.retry) {
          const second = await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, input)));
          expect(second.created).toBe(false);
          expect(second.entry.id).toBe(first.entry.id);
        }
        if (command.reverse) {
          const reversed = await inTenant(s.tenant.id, () => tenantTransaction((tx) => reverseLeaveLedger(tx, first.entry.id,
            { effectiveDate: command.day, reason: "Property reversal", idempotencyKey: `${key}:reverse`, createdBy: s.admin.id }, async () => {})));
          expect(reversed.created).toBe(true);
          expectedCents -= command.cents;
        }
        const balance = await inTenant(s.tenant.id, () => balanceOf(propertyEmployee.id, s.leaveTypeId, "2026-05-01"));
        expect(balance.balance).toBe(new Prisma.Decimal(expectedCents).div(100).toFixed(2));
      }
      const actual = await ownerPrisma.leaveLedgerEntry.findMany({ where: { tenantId: s.tenant.id, employeeId: propertyEmployee.id } });
      const sum = actual.reduce((cents, entry) => cents + entry.amount.mul(100).toNumber(), 0);
      expect(sum).toBe(expectedCents);
    }), { numRuns: 12 });
  });

  it("filters future entries and derives an April leave year", async () => {
    const s = await setup("2");
    await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
      effectiveDate: "2026-04-01", amount: "1.75", kind: "opening", reason: "Opening", sourceType: "test", sourceId: "future",
      idempotencyKey: `future:${s.tenant.id}`, createdBy: s.admin.id })));
    expect((await inTenant(s.tenant.id, () => balanceOf(s.employee.id, s.leaveTypeId, "2026-03-31"))).balance).toBe("0.00");
    const after = await inTenant(s.tenant.id, () => balanceOf(s.employee.id, s.leaveTypeId, "2026-04-01"));
    expect(after).toMatchObject({ leaveYear: 2026, balance: "1.75", available: "3.75", overdraftAllowance: "2.00" });
  });

  it("reverses an original once, refuses duplicate and cross-tenant reversal", async () => {
    const s = await setup();
    const other = await setup();
    const original = await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, {
      employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, effectiveDate: "2026-04-01", amount: "2.25",
      kind: "opening", reason: "Original", sourceType: "test", sourceId: "original", idempotencyKey: "original-key", createdBy: s.admin.id,
    })));
    const correction = { effectiveDate: "2026-04-02", reason: "Correct original", idempotencyKey: "reverse-key", createdBy: s.admin.id };
    const reversed = await inTenant(s.tenant.id, () => tenantTransaction((tx) => reverseLeaveLedger(tx, original.entry.id, correction, async () => {})));
    expect(reversed.entry.amount.toFixed(2)).toBe("-2.25");
    expect((await inTenant(s.tenant.id, () => balanceOf(s.employee.id, s.leaveTypeId, "2026-04-02"))).balance).toBe("0.00");
    expect((await inTenant(s.tenant.id, () => tenantTransaction((tx) => reverseLeaveLedger(tx, original.entry.id, correction, async () => {})))).created).toBe(false);
    await expect(inTenant(s.tenant.id, () => tenantTransaction((tx) => reverseLeaveLedger(tx, original.entry.id,
      { ...correction, idempotencyKey: "different-reversal" }, async () => {})))).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(inTenant(other.tenant.id, () => tenantTransaction((tx) => reverseLeaveLedger(tx, original.entry.id,
      { ...correction, idempotencyKey: "other-tenant" }, async () => {})))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects conflicting idempotency payloads and cross-tenant references", async () => {
    const s = await setup();
    const other = await setup();
    const base = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, effectiveDate: "2026-04-01", amount: "2.00",
      kind: "opening" as const, reason: "Opening", sourceType: "test", sourceId: "same", idempotencyKey: "same-key", createdBy: s.admin.id };
    await inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, base)));
    await expect(inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { ...base, amount: "3.00" })))).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { ...base, employeeId: other.employee.id, idempotencyKey: "foreign" })))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await inTenant(other.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx,
      { ...base, employeeId: other.employee.id, leaveTypeId: other.leaveTypeId })))).created).toBe(true);
    await expect(ownerPrisma.leaveLedgerEntry.create({ data: {
      tenantId: s.tenant.id, employeeId: other.employee.id, leaveTypeId: s.leaveTypeId,
      leaveYear: 2026, effectiveDate: new Date("2026-04-01T00:00:00Z"), amount: "1.00", kind: "opening",
      reason: "Cross-tenant foreign key", sourceType: "test", sourceId: "foreign", idempotencyKey: "cross-tenant-fk", createdBy: s.admin.id,
    } })).rejects.toMatchObject({ code: "P2003" });
  });

  it("returns one entry to concurrent identical retries", async () => {
    const s = await setup();
    const body = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, direction: "credit", quantity: "1.75",
      reason: "Concurrent retry", idempotencyKey: `retry:${s.tenant.id}` };
    const responses = await Promise.all([s.client.post("/api/leave/adjustments", body), s.client.post("/api/leave/adjustments", body)]);
    expect(responses.map((item) => item.status).sort()).toEqual([200, 201]);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, idempotencyKey: body.idempotencyKey } })).toBe(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id, action: "leave.adjust" } })).toBe(1);
  });

  it("rolls the ledger entry back when the audit insert fails", async () => {
    const s = await setup();
    const body = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, direction: "credit", quantity: "1.00",
      reason: "Atomic audit check", idempotencyKey: `audit-failure:${s.tenant.id}` };
    await withFailingAudit(s.admin.id, "on-insert", async () => {
      expect((await s.client.post("/api/leave/adjustments", body)).status).toBeGreaterThanOrEqual(500);
    });
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, idempotencyKey: body.idempotencyKey } })).toBe(0);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id, action: "leave.adjust" } })).toBe(0);
  });

  it("rejects missing reasons, overdraft debits and posts one atomic audit event on retry", async () => {
    const s = await setup();
    const url = "/api/leave/adjustments";
    const body = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, direction: "credit", quantity: "5.00",
      reason: "Opening correction", idempotencyKey: `adjust:${s.tenant.id}` };
    expect((await s.client.post(url, { ...body, reason: "   " })).status).toBe(400);
    expect((await s.client.post(url, { ...body, reason: undefined })).status).toBe(400);
    expect((await s.client.post(url, body)).status).toBe(201);
    expect((await s.client.post(url, body)).status).toBe(200);
    expect((await s.client.post(url, { ...body, direction: "debit", quantity: "6.00", idempotencyKey: `debit:${s.tenant.id}` })).status).toBe(409);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, idempotencyKey: body.idempotencyKey } })).toBe(1);
    const audit = await ownerPrisma.auditLog.findMany({ where: { tenantId: s.tenant.id, action: "leave.adjust" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: s.admin.id, reason: body.reason });
    expect(audit[0]?.diff).toMatchObject({ balance: { from: "0.00", to: "5.00" } });
  });

  it("serializes two different concurrent debit keys against the same balance", async () => {
    const s = await setup();
    const url = "/api/leave/adjustments";
    const base = { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, reason: "Concurrent debit" };
    expect((await s.client.post(url, { ...base, direction: "credit", quantity: "5.00", idempotencyKey: "credit-five" })).status).toBe(201);
    const outcomes = await Promise.all([
      s.client.post(url, { ...base, direction: "debit", quantity: "4.00", idempotencyKey: "debit-a" }),
      s.client.post(url, { ...base, direction: "debit", quantity: "4.00", idempotencyKey: "debit-b" }),
    ]);
    expect(outcomes.map((item) => item.status).sort()).toEqual([201, 409]);
    expect((await ownerPrisma.leaveLedgerEntry.findMany({ where: { tenantId: s.tenant.id, employeeId: s.employee.id } })).length).toBe(2);
  });

  it("enforces employee, team and department scopes and gives auditors read-only access", async () => {
    const s = await setup();
    const otherTenant = await setup();
    const ownUser = await createUser(s.tenant, Role.Employee);
    const colleague = await createEmployee(s.tenant);
    const self = createClient(server.baseUrl, tokenFor(ownUser.user));
    expect((await self.get("/api/leave/me/ledger")).status).toBe(200);
    expect((await self.get(`/api/leave/employees/${colleague.id}/ledger`)).status).toBe(404);
    expect((await s.client.get(`/api/leave/employees/${otherTenant.employee.id}/ledger`)).status).toBe(404);
    const managerUser = await createUser(s.tenant, Role.Manager);
    const teamMember = await createEmployee(s.tenant, { managerId: managerUser.employee!.id });
    const manager = createClient(server.baseUrl, tokenFor(managerUser.user));
    expect((await manager.get(`/api/leave/employees/${teamMember.id}/ledger`)).status).toBe(200);
    expect((await manager.get(`/api/leave/employees/${colleague.id}/ledger`)).status).toBe(404);
    // A team-scoped manager still reads their own balance and ledger (the manager template overrides leave:read to team).
    expect((await manager.get("/api/leave/me/balances")).status).toBe(200);
    expect((await manager.get("/api/leave/me/ledger")).status).toBe(200);
    const visible = await manager.get<{ items: Array<{ id: string }> }>("/api/leave/employees");
    expect(visible.body.items.map((item) => item.id)).toEqual(expect.arrayContaining([managerUser.employee!.id, teamMember.id]));
    expect(visible.body.items.map((item) => item.id)).not.toContain(colleague.id);
    await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: managerUser.user.id,
      permission: "leave:read", effect: "deny", reason: "Remove leave access", createdBy: s.admin.id } });
    expect((await manager.get("/api/leave/me/balances")).status).toBe(403);
    expect((await manager.get(`/api/leave/employees/${teamMember.id}/ledger`)).status).toBe(403);
    expect((await manager.get("/api/leave/employees")).status).toBe(403);
    const elsewhere = await ownerPrisma.department.create({ data: { tenantId: s.tenant.id, name: "Other department" } });
    const executiveUser = await createUser(s.tenant, Role.Hr, { templates: [] });
    await grantRole(s.tenant, executiveUser.user.id, "hr_executive", { scopeDepartmentId: elsewhere.id });
    const executive = createClient(server.baseUrl, tokenFor(executiveUser.user));
    expect((await executive.post("/api/leave/adjustments", { employeeId: colleague.id, leaveTypeId: s.leaveTypeId,
      direction: "credit", quantity: "1.00", reason: "Scoped test", idempotencyKey: "out-of-scope" })).status).toBe(404);
    const auditorUser = await createUser(s.tenant, Role.Employee, { templates: ["auditor"] });
    const auditor = createClient(server.baseUrl, tokenFor(auditorUser.user));
    expect((await auditor.get(`/api/leave/employees/${colleague.id}/ledger`)).status).toBe(200);
    expect((await auditor.post("/api/leave/adjustments", { employeeId: colleague.id, leaveTypeId: s.leaveTypeId,
      direction: "credit", quantity: "1.00", reason: "Forbidden", idempotencyKey: "auditor" })).status).toBe(403);
  });

  it("lets payroll read ledger entries only inside locked attendance periods, with no balances or adjustments", async () => {
    const s = await setup();
    const credit = await s.client.post<{ entry: { effectiveDate: string } }>("/api/leave/adjustments", { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
      direction: "credit", quantity: "2.00", reason: "Locked-period credit", idempotencyKey: "locked-credit" });
    expect(credit.status, credit.text).toBe(201);
    const entryDate = String(credit.body.entry.effectiveDate).slice(0, 10);
    const payroll = await createUser(s.tenant, Role.Employee, { templates: ["payroll_admin"] });
    const payrollClient = createClient(server.baseUrl, tokenFor(payroll.user));
    const range = `employeeId=${s.employee.id}&from=${entryDate}&to=${entryDate}`;
    const lock = await ownerPrisma.periodLock.create({ data: { tenantId: s.tenant.id, kind: "attendance",
      periodStart: new Date(`${entryDate}T00:00:00Z`), periodEnd: new Date(`${entryDate}T00:00:00Z`), lockedBy: s.admin.id } });
    try {
      const locked = await payrollClient.get<{ items: unknown[]; total: number }>(`/api/leave/locked/ledger?${range}`);
      expect(locked.status, locked.text).toBe(200);
      expect(locked.body.total).toBe(1);
      // Payroll holds leave:read for self only, so another employee's balances stay out of reach (404, not 403).
      expect((await payrollClient.get(`/api/leave/employees/${s.employee.id}/balances`)).status).toBe(404);
      expect((await payrollClient.post("/api/leave/adjustments", { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
        direction: "credit", quantity: "1.00", reason: "Payroll attempt", idempotencyKey: "payroll-adjust" })).status).toBe(403);
      const other = await createEmployee(s.tenant);
      expect((await payrollClient.get<{ total: number }>(`/api/leave/locked/ledger?employeeId=${other.id}&from=${entryDate}&to=${entryDate}`)).body.total).toBe(0);
      // Another tenant's employee, even inside an open lock in this tenant, is refused as not found.
      const foreign = await setup();
      expect((await payrollClient.get(`/api/leave/locked/ledger?employeeId=${foreign.employee.id}&from=${entryDate}&to=${entryDate}`)).status).toBe(404);
    } finally {
      await ownerPrisma.periodLock.update({ where: { id: lock.id }, data: { reopenedAt: new Date(), reopenReason: "test cleanup" } });
    }
    const closed = await payrollClient.get<{ total: number }>(`/api/leave/locked/ledger?${range}`);
    expect(closed.body.total).toBe(0);
  });

  it("previews errors, blocks all-or-nothing, commits valid rows partially and reconciles", async () => {
    const s = await setup();
    const csv = `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,2.25,2026-04-01\nUNKNOWN,ANNUAL,1.00,2026-04-01\n${s.employee.code},UNKNOWN,1.00,2026-04-01\n${s.employee.code},ANNUAL,invalid,2026-04-01\n`;
    const response = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(s.admin).cookie, "content-type": "text/csv" }, body: csv });
    expect(response.status).toBe(201);
    const { batchId } = await response.json() as { batchId: string };
    await runImportValidation(batchId);
    const preview = await s.client.get<{ validRows: number; invalidRows: number; issues: Array<{ rowNumber: number; column: string; message: string }> }>(`/api/leave/imports/${batchId}/preview`);
    expect(preview.body.invalidRows).toBe(3);
    expect(preview.body.issues).toEqual(expect.arrayContaining([expect.objectContaining({ rowNumber: 3, column: "employeeCode" }),
      expect.objectContaining({ rowNumber: 4, column: "leaveTypeCode" }), expect.objectContaining({ rowNumber: 5, column: "balance" })]));
    expect((await s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(409);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(0);
    expect((await s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "partial" })).status).toBe(202);
    await runImportCommit(batchId);
    const result = await s.client.get<{ importedRows: number; skippedRows: number }>(`/api/leave/imports/${batchId}/results`);
    expect(result.body).toMatchObject({ importedRows: 1, skippedRows: 3 });
    expect((await s.client.get(`/api/leave/imports/${batchId}/reconciliation.csv`)).text).toContain("2.25");
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id, recordId: batchId, action: "leave.opening_import.commit" } })).toBe(1);
  });

  it("flags duplicate opening rows and prevents a second credit if staged validation becomes stale", async () => {
    const s = await setup();
    const csv = `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,4.00,2026-04-01\n${s.employee.code.toLowerCase()},annual,4.00,2026-04-01\n`;
    const upload = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(s.admin).cookie,
      "content-type": "text/csv" }, body: csv });
    expect(upload.status).toBe(201);
    const { batchId } = await upload.json() as { batchId: string };
    await runImportValidation(batchId);
    const preview = await s.client.get<{ validRows: number; invalidRows: number; issues: Array<{ rowNumber: number; column: string }> }>(`/api/leave/imports/${batchId}/preview`);
    expect(preview.body).toMatchObject({ validRows: 1, invalidRows: 1 });
    expect(preview.body.issues).toEqual(expect.arrayContaining([expect.objectContaining({ rowNumber: 3, column: "leaveTypeCode" })]));
    expect((await s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(409);
    // Simulate an out-of-date valid flag. The commit must enforce duplicate protection itself.
    await ownerPrisma.importRow.update({ where: { tenantId_batchId_rowNumber: { tenantId: s.tenant.id, batchId, rowNumber: 3 } }, data: { status: "valid", errors: [] } });
    expect((await s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "partial" })).status).toBe(202);
    await runImportCommit(batchId);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(1);
    const result = await s.client.get<{ importedRows: number; skippedRows: number }>(`/api/leave/imports/${batchId}/results`);
    expect(result.body).toMatchObject({ importedRows: 1, skippedRows: 1 });
  });

  it("shows an uploader's imported balances only while the employee stays inside their current scope", async () => {
    const s = await setup();
    const home = await ownerPrisma.department.create({ data: { tenantId: s.tenant.id, name: "Import home department" } });
    const elsewhere = await ownerPrisma.department.create({ data: { tenantId: s.tenant.id, name: "Import other department" } });
    const inScope = await createEmployee(s.tenant, { departmentId: home.id });
    const executiveUser = await createUser(s.tenant, Role.Hr, { templates: [] });
    await grantRole(s.tenant, executiveUser.user.id, "hr_executive", { scopeDepartmentId: home.id });
    const executive = createClient(server.baseUrl, tokenFor(executiveUser.user));
    const csv = `employeeCode,leaveTypeCode,balance,asOfDate\n${inScope.code},ANNUAL,3.00,2026-04-01\n`;
    const upload = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(executiveUser.user).cookie, "content-type": "text/csv" }, body: csv });
    expect(upload.status).toBe(201);
    const { batchId } = await upload.json() as { batchId: string };
    await runImportValidation(batchId);
    expect((await executive.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
    await runImportCommit(batchId);
    const before = await executive.get<{ openingBalances: Array<{ employeeCode: string }> }>(`/api/leave/imports/${batchId}/results`);
    expect(before.body.openingBalances).toEqual([expect.objectContaining({ employeeCode: inScope.code, balance: "3.00" })]);
    // The uploader's scope narrows after the upload: the employee moves to a department they no longer reach.
    await ownerPrisma.employee.update({ where: { id: inScope.id }, data: { departmentId: elsewhere.id } });
    const after = await executive.get<{ openingBalances: unknown[] }>(`/api/leave/imports/${batchId}/results`);
    expect(after.status).toBe(200);
    expect(after.body.openingBalances).toEqual([]);
    const reconciliation = await executive.get(`/api/leave/imports/${batchId}/reconciliation.csv`);
    expect(reconciliation.status).toBe(200);
    expect(reconciliation.text).not.toContain(inScope.code);
    // The ledger itself is untouched: the posted entry still exists (the display filter never changes postings).
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(1);
  });

  it("refuses an HR user's adjustment to their own balance, directly and through an import row", async () => {
    const s = await setup();
    const hr = await createUser(s.tenant, Role.Hr);
    const hrClient = createClient(server.baseUrl, tokenFor(hr.user));
    const own = await hrClient.post("/api/leave/adjustments", { employeeId: hr.employee!.id, leaveTypeId: s.leaveTypeId,
      direction: "credit", quantity: "1.00", reason: "Own balance", idempotencyKey: "own-adjust" });
    expect(own.status).toBe(403);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, idempotencyKey: "own-adjust" } })).toBe(0);
    const csv = `employeeCode,leaveTypeCode,balance,asOfDate\n${hr.employee!.code},ANNUAL,2.00,2026-04-01\n${s.employee.code},ANNUAL,2.00,2026-04-01\n`;
    const upload = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(hr.user).cookie, "content-type": "text/csv" }, body: csv });
    expect(upload.status).toBe(201);
    const { batchId } = await upload.json() as { batchId: string };
    await runImportValidation(batchId);
    const preview = await hrClient.get<{ invalidRows: number; issues: Array<{ rowNumber: number; column: string }> }>(`/api/leave/imports/${batchId}/preview`);
    expect(preview.body.invalidRows).toBe(1);
    // Row numbers are file line numbers: the header is line 1, so the caller's own row is line 2.
    expect(preview.body.issues).toEqual([expect.objectContaining({ rowNumber: 2, column: "employeeCode" })]);
    expect((await hrClient.post(`/api/leave/imports/${batchId}/commit`, { mode: "partial" })).status).toBe(202);
    await runImportCommit(batchId);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, employeeId: hr.employee!.id } })).toBe(0);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: batchId } })).toBe(1);
  });

  it("applies the overdraft and inactive-type rules to opening balances", async () => {
    const s = await setup();
    const preview = async (csv: string) => {
      const response = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(s.admin).cookie, "content-type": "text/csv" }, body: csv });
      expect(response.status).toBe(201);
      const { batchId } = await response.json() as { batchId: string };
      await runImportValidation(batchId);
      return (await s.client.get<{ invalidRows: number; issues: Array<{ column: string; message: string }> }>(`/api/leave/imports/${batchId}/preview`)).body;
    };
    const overdrawn = await preview(`employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,-1.00,2026-04-01\n`);
    expect(overdrawn.invalidRows).toBe(1);
    expect(overdrawn.issues).toEqual([expect.objectContaining({ column: "balance" })]);
    expect((await s.client.post(`/api/settings/leave-types/${s.leaveTypeId}/deactivate`)).status).toBe(200);
    const inactive = await preview(`employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,2.00,2026-04-01\n`);
    expect(inactive.invalidRows).toBe(1);
    expect(inactive.issues).toEqual([expect.objectContaining({ column: "leaveTypeCode" })]);
  });

  it("does not queue a second commit or expose another tenant's import batch", async () => {
    const s = await setup();
    const other = await setup();
    const csv = `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,1.00,2026-04-01\n`;
    const upload = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie: tokenFor(s.admin).cookie,
      "content-type": "text/csv" }, body: csv });
    const { batchId } = await upload.json() as { batchId: string };
    expect((await other.client.get(`/api/leave/imports/${batchId}`)).status).toBe(404);
    await runImportValidation(batchId);
    const commits = await Promise.all([
      s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" }),
      s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" }),
    ]);
    expect(commits.map((item) => item.status).sort()).toEqual([202, 409]);
    await runImportCommit(batchId);
    expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, idempotencyKey: `import:${batchId}:2` } })).toBe(1);
    expect((await s.client.post(`/api/leave/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(409);
  });

  it("refuses UPDATE, DELETE and TRUNCATE for both runtime roles", async () => {
    const s = await setup();
    for (const url of [process.env.DATABASE_URL, process.env.DATABASE_URL_PLATFORM]) {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [s.tenant.id]);
        for (const sql of ['UPDATE "LeaveLedgerEntry" SET "reason" = "reason"', 'DELETE FROM "LeaveLedgerEntry"', 'TRUNCATE "LeaveLedgerEntry"']) {
          await client.query("SAVEPOINT attempt");
          await expect(client.query(sql)).rejects.toMatchObject({ code: "42501" });
          await client.query("ROLLBACK TO SAVEPOINT attempt");
        }
      } finally { await client.query("ROLLBACK"); await client.end(); }
    }
  });
});
