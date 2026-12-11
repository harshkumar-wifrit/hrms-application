// Specs 57–58 stabilization (2026-12-11): one opening balance per employee and leave type across batches (OB-1/OB-2),
// probation reconstructed on a past date after confirmation cleared the current end date (G-08), leave self-service for
// employee-linked users whose administrative scope excludes their own record (LV-SELF-1), `leave:adjust` as a Deny-only
// key (LV-ADJ-1), and the overdraft rule checked against the policy in force on each later date.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { inTenant } from "../test-support/tenant-context.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { tenantPrisma, tenantTransaction } from "../lib/tenant-scope.js";
import { existingOpeningBalances, postLeaveLedger } from "../modules/leave/ledger-service.js";
import { checkEligibility } from "../modules/leave/rules-service.js";
import { applyProbationOnDayOne, probationStatusOn } from "../modules/onboarding/probation.js";
import { runImportCommit, runImportValidation } from "../test-support/jobs.js";

type Probation = "allowed" | "not_allowed";
const rules = (leaveTypeId: string, overdraft = "0", probation: Probation = "allowed") => ({ schemaVersion: 1, policyName: "Stabilization leave rules", rules: [{
  leaveTypeId,
  eligibility: { genders: null, minimumTenureDays: 0, probation, probationCap: null },
  application: { halfDayAllowed: false, minimumNoticeDays: 0, maximumBackdateDays: 0, maximumConsecutive: null, documentThreshold: null, documentTypeId: null },
  balance: { overdraftAllowed: overdraft !== "0", maximumOverdraft: overdraft, insufficientBalance: "block" },
  accrual: { frequency: "none", annualGrant: null, monthlyAmount: null, monthlyDay: null, proRata: "none", joiningDayCutoff: null, rounding: "none", probation: "accrue_unusable" },
  leaveYearStartMonth: 4,
  carryForward: { cap: "0", expiryMonths: null, excess: "lapse", maximumEncashable: null },
}] });

type Client = ReturnType<typeof createClient>;
type Preview = { validRows: number; invalidRows: number; issues: Array<{ rowNumber: number; column: string; message: string }> };

describe("Specs 57–58 stabilization", { timeout: 300_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  const publish = async (client: Client, leaveTypeId: string, effectiveFrom: string, overdraft = "0", probation: Probation = "allowed") => {
    const draft = await client.post<{ item: { id: string } }>("/api/settings/policies/leave_rules/drafts", {
      scopeType: "none", effectiveFrom, changeReason: `Stabilization policy from ${effectiveFrom}`, config: rules(leaveTypeId, overdraft, probation) });
    expect(draft.status, draft.text).toBe(201);
    const published = await client.post(`/api/settings/policies/versions/${draft.body.item.id}/publish`);
    expect(published.status, published.text).toBe(200);
  };
  const setup = async (options: { overdraft?: string; probation?: Probation; effectiveFrom?: string } = {}) => {
    const tenant = await createTenant({ timezone: "UTC" });
    const admin = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(admin));
    const created = await client.post<{ item: { id: string } }>("/api/settings/leave-types", { code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day" });
    expect(created.status, created.text).toBe(201);
    const leaveTypeId = created.body.item.id;
    await publish(client, leaveTypeId, options.effectiveFrom ?? "2025-01-01", options.overdraft, options.probation);
    return { tenant, admin, client, leaveTypeId, employee: await createEmployee(tenant) };
  };
  const upload = async (cookie: string, csv: string) => {
    const response = await fetch(`${server.baseUrl}/api/leave/imports`, { method: "POST", headers: { cookie, "content-type": "text/csv" }, body: csv });
    expect(response.status).toBe(201);
    const { batchId } = await response.json() as { batchId: string };
    await runImportValidation(batchId);
    return batchId;
  };
  const csvFor = (code: string, balance: string, asOf: string) => `employeeCode,leaveTypeCode,balance,asOfDate\n${code},ANNUAL,${balance},${asOf}\n`;
  const openings = (tenantId: string, employeeId: string) => ownerPrisma.leaveLedgerEntry.count({ where: { tenantId, employeeId, kind: "opening" } });

  describe("one opening balance per employee and leave type, across batches (OB-1, OB-2)", () => {
    it("refuses the same opening row in a later batch at preview, in both commit modes, and leaves adjustment as the correction", async () => {
      const s = await setup();
      const cookie = tokenFor(s.admin).cookie;
      const first = await upload(cookie, csvFor(s.employee.code, "5.00", "2026-04-01"));
      expect((await s.client.post(`/api/leave/imports/${first}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
      expect((await runImportCommit(first)).status).toBe("succeeded");

      // The same file again, as a new batch: a different batch id and keys, the same logical opening balance.
      const second = await upload(cookie, csvFor(s.employee.code, "5.00", "2026-04-01"));
      const preview = await s.client.get<Preview>(`/api/leave/imports/${second}/preview`);
      expect(preview.body).toMatchObject({ validRows: 0, invalidRows: 1 });
      expect(preview.body.issues).toEqual([expect.objectContaining({ rowNumber: 2, column: "asOfDate",
        message: expect.stringContaining("as of 2026-04-01 was already imported") })]);
      expect((await s.client.post(`/api/leave/imports/${second}/commit`, { mode: "all_or_nothing" })).status).toBe(409);
      expect((await s.client.post(`/api/leave/imports/${second}/commit`, { mode: "partial" })).status).toBe(202);
      expect((await runImportCommit(second)).status).toBe("succeeded");
      expect(await ownerPrisma.leaveLedgerEntry.count({ where: { tenantId: s.tenant.id, sourceId: second } })).toBe(0);
      expect(await openings(s.tenant.id, s.employee.id)).toBe(1);
      // Correcting an imported amount is an audited adjustment.
      const correction = await s.client.post<{ balanceAfter: string }>("/api/leave/adjustments", { employeeId: s.employee.id, leaveTypeId: s.leaveTypeId,
        direction: "debit", quantity: "1.00", reason: "Opening balance was one day too high", idempotencyKey: "opening-correction" });
      expect(correction.status, correction.text).toBe(201);
      expect(correction.body.balanceAfter).toBe("4.00");
    });

    it("refuses a second opening balance on another date too, until the owner decides that case (OB-2)", async () => {
      const s = await setup();
      const cookie = tokenFor(s.admin).cookie;
      const first = await upload(cookie, csvFor(s.employee.code, "3.00", "2026-04-01"));
      expect((await s.client.post(`/api/leave/imports/${first}/commit`, { mode: "partial" })).status).toBe(202);
      await runImportCommit(first);
      const later = await upload(cookie, csvFor(s.employee.code, "6.00", "2026-07-01"));
      const preview = await s.client.get<Preview>(`/api/leave/imports/${later}/preview`);
      expect(preview.body.issues).toEqual([expect.objectContaining({ column: "asOfDate",
        message: expect.stringContaining("already imported as of 2026-04-01") })]);
      // Another employee in the same file is unaffected; partial commits them.
      const other = await createEmployee(s.tenant);
      const mixed = await upload(cookie, `employeeCode,leaveTypeCode,balance,asOfDate\n${s.employee.code},ANNUAL,6.00,2026-07-01\n${other.code},ANNUAL,2.00,2026-07-01\n`);
      expect((await s.client.get<Preview>(`/api/leave/imports/${mixed}/preview`)).body).toMatchObject({ validRows: 1, invalidRows: 1 });
      expect((await s.client.post(`/api/leave/imports/${mixed}/commit`, { mode: "partial" })).status).toBe(202);
      await runImportCommit(mixed);
      expect(await openings(s.tenant.id, s.employee.id)).toBe(1);
      expect(await openings(s.tenant.id, other.id)).toBe(1);
    });

    it("re-checks at commit under the balance lock: a batch whose clean preview went stale cannot post", async () => {
      const s = await setup();
      const cookie = tokenFor(s.admin).cookie;
      // Both previewed before either commits, so both previews are clean.
      const a = await upload(cookie, csvFor(s.employee.code, "2.00", "2026-04-01"));
      const b = await upload(cookie, csvFor(s.employee.code, "2.00", "2026-04-01"));
      const c = await upload(cookie, csvFor(s.employee.code, "2.00", "2026-04-01"));
      for (const id of [a, b, c]) expect((await s.client.get<Preview>(`/api/leave/imports/${id}/preview`)).body.invalidRows).toBe(0);
      expect((await s.client.post(`/api/leave/imports/${a}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
      await runImportCommit(a);
      // All-or-nothing: the stale batch fails as a whole, with the fixed row refusal.
      expect((await s.client.post(`/api/leave/imports/${b}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
      await runImportCommit(b);
      const failed = await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: b } });
      expect(failed.status).toBe("failed");
      expect(failed.failureMessage).toBe("Row 2 no longer passes leave validation. Nothing was imported.");
      // Partial: the row is skipped with its reason.
      expect((await s.client.post(`/api/leave/imports/${c}/commit`, { mode: "partial" })).status).toBe(202);
      await runImportCommit(c);
      const skipped = await ownerPrisma.importRow.findFirstOrThrow({ where: { batchId: c, rowNumber: 2 } });
      expect(skipped.status).toBe("skipped");
      expect(JSON.stringify(skipped.errors)).toContain("was already imported");
      expect(await openings(s.tenant.id, s.employee.id)).toBe(1);
    });

    it("lets only one of two batches committing at the same moment post the opening balance", async () => {
      const s = await setup();
      const cookie = tokenFor(s.admin).cookie;
      const a = await upload(cookie, csvFor(s.employee.code, "4.50", "2026-04-01"));
      const b = await upload(cookie, csvFor(s.employee.code, "4.50", "2026-04-01"));
      for (const id of [a, b]) expect((await s.client.post(`/api/leave/imports/${id}/commit`, { mode: "partial" })).status).toBe(202);
      await Promise.all([runImportCommit(a), runImportCommit(b)]);
      expect(await openings(s.tenant.id, s.employee.id)).toBe(1);
      const results = await ownerPrisma.importBatch.findMany({ where: { id: { in: [a, b] } }, select: { importedRows: true, skippedRows: true } });
      expect(results.map((batch) => batch.importedRows).sort()).toEqual([0, 1]);
      const balance = await s.client.get<{ items: Array<{ leaveTypeId: string; balance: string }> }>(`/api/leave/employees/${s.employee.id}/balances`);
      expect(balance.body.items.find((item) => item.leaveTypeId === s.leaveTypeId)?.balance).toBe("4.50");
    });

    it("does not count a batch's own posted rows against its retry, and keeps tenants apart", async () => {
      const s = await setup();
      const other = await setup();
      const batch = await upload(tokenFor(s.admin).cookie, csvFor(s.employee.code, "1.00", "2026-04-01"));
      expect((await s.client.post(`/api/leave/imports/${batch}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
      await runImportCommit(batch);
      const seen = await inTenant(s.tenant.id, async () => ({
        others: await existingOpeningBalances(tenantPrisma, s.employee.id, s.leaveTypeId, batch),
        all: await existingOpeningBalances(tenantPrisma, s.employee.id, s.leaveTypeId),
      }));
      expect(seen.others).toEqual([]);
      expect(seen.all).toHaveLength(1);
      // Another tenant's ledger never answers this question, even for its own ANNUAL type and an opening of its own.
      const foreign = await upload(tokenFor(other.admin).cookie, csvFor(other.employee.code, "1.00", "2026-04-01"));
      expect((await other.client.get<Preview>(`/api/leave/imports/${foreign}/preview`)).body.invalidRows).toBe(0);
      expect(await inTenant(other.tenant.id, () => existingOpeningBalances(tenantPrisma, s.employee.id, s.leaveTypeId))).toEqual([]);
    });
  });

  describe("probation on a past date (G-08 reconstruction)", () => {
    // createEmployee joins everyone on 2024-01-15. A three-month rule ends probation on 2024-04-14.
    const probationRule = (tenant: TestTenant) => ownerPrisma.policyVersion.create({ data: { tenantId: tenant.id, policyType: "probation_period",
      scopeType: "none", scopeId: "", version: 1, effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
      config: { schemaVersion: 1, length: 3, unit: "months" }, status: "active", changeReason: "Stabilization probation rule", createdBy: "system" } });
    const dayOne = (tenant: TestTenant, employeeId: string, actorUserId: string) => inTenant(tenant.id, () =>
      tenantTransaction((tx) => applyProbationOnDayOne(tx, { tenantId: tenant.id, employeeId, joiningDate: "2024-01-15", actorUserId })));
    const confirm = async (client: Client, employeeId: string, effectiveDate: string) => {
      const event = await client.post(`/api/core-hr/employees/${employeeId}/events`, { type: "confirmation", effectiveDate, reason: "Probation complete" });
      expect([200, 201], event.text).toContain(event.status);
    };
    const statusOn = (tenant: TestTenant, employeeId: string, date: string) => inTenant(tenant.id, () => probationStatusOn(tenantPrisma, employeeId, date));

    it("keeps February on probation after an April confirmation cleared the end date, and drives leave eligibility by date", async () => {
      const s = await setup({ probation: "not_allowed", effectiveFrom: "2024-01-01" });
      await probationRule(s.tenant);
      expect((await dayOne(s.tenant, s.employee.id, s.admin.id)).probationEndDate).toBe("2024-04-14");
      await confirm(s.client, s.employee.id, "2024-04-20");
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: s.employee.id } })).probationEndDate).toBeNull();

      expect(await statusOn(s.tenant, s.employee.id, "2024-02-15")).toMatchObject({ status: "on_probation", probationEndDate: "2024-04-14",
        endDateSource: "audit", confirmedOn: "2024-04-20", spellStart: "2024-01-15" });
      // The end date passed without a confirmation in force: reported, not decided (G-08).
      expect((await statusOn(s.tenant, s.employee.id, "2024-04-16")).status).toBe("scheduled_end_passed");
      expect((await statusOn(s.tenant, s.employee.id, "2024-04-20")).status).toBe("confirmed");
      expect((await statusOn(s.tenant, s.employee.id, "2024-01-01")).status).toBe("not_employed");

      const february = await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2024-02-15"));
      expect(february).toMatchObject({ eligible: false, onProbation: true, probationStatus: "on_probation" });
      expect(february.reasons.join(" ")).toContain("not available during probation");
      const may = await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2024-05-01"));
      expect(may).toMatchObject({ eligible: true, onProbation: false, probationStatus: "confirmed" });
    });

    it("follows an extension HR typed and a later-recorded confirmation that corrects the first", async () => {
      const s = await setup();
      await probationRule(s.tenant);
      // Extension: HR types a later end date through the joining screen's route (audited as employee.probation_set).
      await ownerPrisma.employeeJoining.create({ data: { tenantId: s.tenant.id, employeeId: s.employee.id, status: "pending", createdBy: "system" } });
      await dayOne(s.tenant, s.employee.id, s.admin.id);
      const extended = await fetch(`${server.baseUrl}/api/onboarding/joiners/${s.employee.id}/probation`, { method: "PUT",
        headers: { cookie: tokenFor(s.admin).cookie, "content-type": "application/json" },
        body: JSON.stringify({ probationEndDate: "2024-07-14", reason: "Probation extended by three months" }) });
      expect(extended.status, await extended.clone().text()).toBe(200);
      await confirm(s.client, s.employee.id, "2024-07-20");
      expect(await statusOn(s.tenant, s.employee.id, "2024-06-01")).toMatchObject({ status: "on_probation", probationEndDate: "2024-07-14" });
      expect((await statusOn(s.tenant, s.employee.id, "2024-07-16")).status).toBe("scheduled_end_passed");

      // A confirmation recorded on the wrong date is corrected by a newer confirmation event (events are never edited).
      const corrected = await createEmployee(s.tenant);
      await dayOne(s.tenant, corrected.id, s.admin.id);
      await confirm(s.client, corrected.id, "2024-04-20");
      await confirm(s.client, corrected.id, "2024-05-10");
      expect(await statusOn(s.tenant, corrected.id, "2024-04-25")).toMatchObject({ status: "scheduled_end_passed", confirmedOn: "2024-05-10" });
      expect((await statusOn(s.tenant, corrected.id, "2024-05-10")).status).toBe("confirmed");
    });

    it("never invents an end date: no probation recorded, and a confirmation whose probation end was never recorded", async () => {
      const s = await setup({ probation: "not_allowed", effectiveFrom: "2024-01-01" });
      expect((await statusOn(s.tenant, s.employee.id, "2024-02-15")).status).toBe("no_probation");
      await confirm(s.client, s.employee.id, "2024-04-20");
      expect(await statusOn(s.tenant, s.employee.id, "2024-02-15")).toMatchObject({ status: "end_unknown", probationEndDate: null, confirmedOn: "2024-04-20" });
      // Eligibility keeps its previous answer for this undecided case (not on probation) and reports the status.
      expect(await inTenant(s.tenant.id, () => checkEligibility(s.employee.id, s.leaveTypeId, "2024-02-15")))
        .toMatchObject({ onProbation: false, probationStatus: "end_unknown" });
    });
  });

  describe("leave self-service next to an administrative scope (LV-SELF-1)", () => {
    it("lets a Department Head and an HR Executive read their own leave outside the department they manage, and nobody else's", async () => {
      const s = await setup();
      const managed = await ownerPrisma.department.create({ data: { tenantId: s.tenant.id, name: "Managed department" } });
      const inside = await createEmployee(s.tenant, { departmentId: managed.id });
      const stranger = await createEmployee(s.tenant);
      for (const code of ["department_head", "hr_executive"] as const) {
        const holder = await createUser(s.tenant, Role.Employee, { templates: [] });
        await grantRole(s.tenant, holder.user.id, code, { scopeDepartmentId: managed.id });
        const client = createClient(server.baseUrl, tokenFor(holder.user));
        expect((await client.get("/api/leave/me/balances")).status, code).toBe(200);
        expect((await client.get("/api/leave/me/ledger")).status, code).toBe(200);
        expect((await client.get(`/api/leave/employees/${holder.employee!.id}/balances`)).status, code).toBe(200);
        expect((await client.get(`/api/leave/employees/${inside.id}/ledger`)).status, code).toBe(200);
        expect((await client.get(`/api/leave/employees/${stranger.id}/ledger`)).status, code).toBe(404);
        const picker = (await client.get<{ items: Array<{ id: string }> }>("/api/leave/employees")).body.items.map((item) => item.id);
        expect(picker, code).toEqual(expect.arrayContaining([holder.employee!.id, inside.id]));
        expect(picker, code).not.toContain(stranger.id);
        // Self-service read does not become self-adjustment, nor reach beyond the department.
        if (code === "hr_executive") {
          for (const employeeId of [holder.employee!.id, stranger.id]) {
            const refused = await client.post("/api/leave/adjustments", { employeeId, leaveTypeId: s.leaveTypeId, direction: "credit", quantity: "1.00",
              reason: "Scope test", idempotencyKey: `exec-${employeeId}` });
            expect([403, 404]).toContain(refused.status);
          }
        }
        // An individual Deny removes every leave read, own record included.
        await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: holder.user.id,
          permission: "leave:read", effect: "deny", reason: "Self-service deny", createdBy: s.admin.id } });
        expect((await client.get("/api/leave/me/balances")).status, code).toBe(403);
        expect((await client.get(`/api/leave/employees/${holder.employee!.id}/balances`)).status, code).toBe(403);
      }
    });

    it("keeps Team Lead and Manager self-service, and an employee-linked Super Admin reads their own leave", async () => {
      const s = await setup();
      for (const templates of [["team_lead"], ["manager"], ["super_admin"]] as const) {
        const holder = await createUser(s.tenant, Role.Employee, { templates });
        const client = createClient(server.baseUrl, tokenFor(holder.user));
        expect((await client.get("/api/leave/me/balances")).status, templates[0]).toBe(200);
      }
    });

    it("decides custom roles by their grants: leave:read without leave:apply does not open one's own record outside its scope", async () => {
      const s = await setup();
      const managed = await ownerPrisma.department.create({ data: { tenantId: s.tenant.id, name: "Custom scope department" } });
      const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: s.tenant.id, code: "leave_viewer", name: "Leave viewer", isSystem: false } });
      await ownerPrisma.roleGrant.create({ data: { tenantId: s.tenant.id, roleId: role.id, permission: "leave:read", scope: "department" } });
      const holder = await createUser(s.tenant, Role.Employee, { templates: [] });
      await ownerPrisma.userRole.create({ data: { tenantId: s.tenant.id, userId: holder.user.id, roleId: role.id, grantedBy: "system", scopeDepartmentId: managed.id } });
      const client = createClient(server.baseUrl, tokenFor(holder.user));
      expect((await client.get("/api/leave/me/balances")).status).toBe(404);
      // The same role with personal self-service (leave:apply at self) reads the holder's own record.
      await ownerPrisma.roleGrant.create({ data: { tenantId: s.tenant.id, roleId: role.id, permission: "leave:apply", scope: "self" } });
      expect((await client.get("/api/leave/me/balances")).status).toBe(200);
      // A role with self-service but no leave:read at all stays unauthorized.
      const applyOnly = await ownerPrisma.roleDefinition.create({ data: { tenantId: s.tenant.id, code: "apply_only", name: "Apply only", isSystem: false } });
      await ownerPrisma.roleGrant.create({ data: { tenantId: s.tenant.id, roleId: applyOnly.id, permission: "leave:apply", scope: "self" } });
      const applicant = await createUser(s.tenant, Role.Employee, { templates: [] });
      await ownerPrisma.userRole.create({ data: { tenantId: s.tenant.id, userId: applicant.user.id, roleId: applyOnly.id, grantedBy: "system" } });
      expect((await createClient(server.baseUrl, tokenFor(applicant.user)).get("/api/leave/me/balances")).status).toBe(403);
    });
  });

  describe("leave:adjust is Deny-only (LV-ADJ-1)", () => {
    it("ignores an individual Allow, honours an individual Deny, and keeps the owner's authority", async () => {
      const s = await setup();
      const body = (key: string) => ({ employeeId: s.employee.id, leaveTypeId: s.leaveTypeId, direction: "credit", quantity: "1.00", reason: "Override test", idempotencyKey: key });
      // A stale Allow row (the policy refuses to save one) grants nothing at read time.
      const manager = await createUser(s.tenant, Role.Manager);
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: manager.user.id,
        permission: "leave:adjust", effect: "allow", scope: "all", reason: "Stale allow", createdBy: s.admin.id } });
      expect((await createClient(server.baseUrl, tokenFor(manager.user)).post("/api/leave/adjustments", body("allow"))).status).toBe(403);
      // HR Admin keeps the role's authority until an individual Deny removes it.
      const hr = await createUser(s.tenant, Role.Hr);
      const hrClient = createClient(server.baseUrl, tokenFor(hr.user));
      expect((await hrClient.post("/api/leave/adjustments", body("hr-before"))).status).toBe(201);
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: hr.user.id,
        permission: "leave:adjust", effect: "deny", reason: "Remove adjustment", createdBy: s.admin.id } });
      expect((await hrClient.post("/api/leave/adjustments", body("hr-after"))).status).toBe(403);
      expect((await fetch(`${server.baseUrl}/api/leave/imports/template.csv`, { headers: { cookie: tokenFor(hr.user).cookie } })).status).toBe(403);
      // The organization owner's authority is applied after every Deny (OWN-1).
      const owner = await createUser(s.tenant, Role.TenantAdmin, { withEmployee: false });
      await ownerPrisma.tenant.update({ where: { id: s.tenant.id }, data: { ownerUserId: owner.user.id } });
      await ownerPrisma.userPermissionOverride.create({ data: { tenantId: s.tenant.id, userId: owner.user.id,
        permission: "leave:adjust", effect: "deny", reason: "Owner deny", createdBy: s.admin.id } });
      expect((await createClient(server.baseUrl, tokenFor(owner.user)).post("/api/leave/adjustments", body("owner"))).status).toBe(201);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id, action: "leave.adjust" } })).toBe(2);
    });
  });

  describe("overdraft against the policy in force on each later date", () => {
    it("refuses a back-dated debit that a later, stricter version would leave overdrawn, and accepts one that keeps every balance allowed", async () => {
      // v1 from 2025-01-01 allows 5 days of overdraft; v2 from 2026-06-01 allows none.
      const s = await setup({ overdraft: "5.00" });
      await publish(s.client, s.leaveTypeId, "2026-06-01", "0");
      const credit = (employeeId: string) => inTenant(s.tenant.id, () => tenantTransaction((tx) => postLeaveLedger(tx, { employeeId, leaveTypeId: s.leaveTypeId,
        effectiveDate: "2025-02-01", amount: "2.00", kind: "adjustment", reason: "Earlier credit", sourceType: "test", sourceId: employeeId,
        idempotencyKey: `credit:${employeeId}`, createdBy: s.admin.id })));
      await credit(s.employee.id);
      // -4.00 on 2025-03-01 leaves -2.00: allowed by v1 on that day, overdrawn under v2 from 2026-06-01 onwards.
      const refused = await upload(tokenFor(s.admin).cookie, csvFor(s.employee.code, "-4.00", "2025-03-01"));
      expect((await s.client.get<Preview>(`/api/leave/imports/${refused}/preview`)).body.issues)
        .toEqual([expect.objectContaining({ column: "balance", message: "This balance is below the overdraft allowed for this leave type." })]);
      // -2.00 leaves 0.00 on every later day: allowed.
      const fine = await createEmployee(s.tenant);
      await credit(fine.id);
      const accepted = await upload(tokenFor(s.admin).cookie, csvFor(fine.code, "-2.00", "2025-03-01"));
      expect((await s.client.get<Preview>(`/api/leave/imports/${accepted}/preview`)).body.invalidRows).toBe(0);
      expect((await s.client.post(`/api/leave/imports/${accepted}/commit`, { mode: "all_or_nothing" })).status).toBe(202);
      expect((await runImportCommit(accepted)).status).toBe("succeeded");
      // A credit is never refused, and a debit today under v2 is refused on a zero balance.
      expect((await s.client.post("/api/leave/adjustments", { employeeId: fine.id, leaveTypeId: s.leaveTypeId, direction: "debit", quantity: "0.50",
        reason: "Today under v2", idempotencyKey: "v2-debit" })).status).toBe(409);
      expect((await s.client.post("/api/leave/adjustments", { employeeId: fine.id, leaveTypeId: s.leaveTypeId, direction: "credit", quantity: "0.50",
        reason: "Today credit", idempotencyKey: "v2-credit" })).status).toBe(201);
    });
  });
});
