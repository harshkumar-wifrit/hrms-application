// Spec 41: isolated PostgreSQL coverage for the employee/history import and scoped export workflows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { importCommitJobFor, runImportCommit, runImportValidation, runJobNow } from "../test-support/jobs.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const CORE_HR = "/api/core-hr";
const EMPLOYEE_HEADERS = "code,name,email,phone,joinedAt,department,designation,legalEntity,branch,costCentre,managerCode,status";

describe("Spec 41 bulk import and export", { timeout: 90_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let hr: ApiClient;
  let hrCookie: string;
  let hrUserId: string;
  let manager: ApiClient;
  let otherCookie: string;

  // The upload stages the file and enqueues the validation job. This helper runs that job as the worker would, so a
  // test that reads the preview next sees the validated result.
  const upload = async (kind: "employees" | "employment_history", csv: string, cookie = hrCookie): Promise<Response> => {
    const response = await fetch(`${server.baseUrl}${CORE_HR}/imports?kind=${kind}`, {
      method: "POST",
      headers: { cookie, "content-type": "text/csv", "x-file-name": `${kind}.csv` },
      body: csv,
    });
    if (response.status === 201) await runImportValidation(((await response.clone().json()) as { batchId: string }).batchId);
    return response;
  };

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    other = await createTenant();
    const hrUser = (await createUser(tenant, Role.Hr)).user;
    const managerUser = (await createUser(tenant, Role.Manager)).user;
    const otherHrUser = (await createUser(other, Role.Hr)).user;
    hrUserId = hrUser.id;
    hrCookie = tokenFor(hrUser).cookie;
    hr = createClient(server.baseUrl, tokenFor(hrUser));
    manager = createClient(server.baseUrl, tokenFor(managerUser));
    otherCookie = tokenFor(otherHrUser).cookie;
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  type CommitResults = { status: string; importedRows: number; skippedRows: number; kind: string; created: Array<{ id: string; code: string }> };

  /** Confirms the commit (202, `committing`), runs its job (spec 29) to the end, and reads the results. */
  const commitAndRun = async (batchId: string, mode: "all_or_nothing" | "partial", client: ApiClient = hr) => {
    const accepted = await client.post<{ status: string; batchId: string }>(`${CORE_HR}/imports/${batchId}/commit`, { mode });
    expect(accepted.status, accepted.text).toBe(202);
    expect(accepted.body).toMatchObject({ batchId, status: "committing", mode });
    const job = await runImportCommit(batchId);
    expect(job.status, job.lastError ?? "").toBe("succeeded");
    const results = await client.get<CommitResults>(`${CORE_HR}/imports/${batchId}/results`);
    expect(results.status, results.text).toBe(200);
    return results.body;
  };

  it("uploads, previews, commits, records join history/audit, and reconciles employee rows", async () => {
    const csv = `${EMPLOYEE_HEADERS}\nIMP-41-${tenant.marker},Import Person,import-${tenant.marker}@example.test,9000001111,2024-01-15,,,${tenant.name},,,,active\n`;
    const uploaded = await upload("employees", csv);
    expect(uploaded.status).toBe(201);
    const batch = (await uploaded.json()) as { batchId: string; status: string; totalRows: number };
    expect(batch).toMatchObject({ status: "validating", totalRows: 1 });

    const preview = await hr.get<{ validRows: number; invalidRows: number }>(`${CORE_HR}/imports/${batch.batchId}/preview`);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body).toMatchObject({ validRows: 1, invalidRows: 0 });
    const committed = await commitAndRun(batch.batchId, "all_or_nothing");
    expect(committed).toMatchObject({ status: "committed", importedRows: 1 });
    const employee = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: committed.created[0]!.id } });
    expect(employee.tenantId).toBe(tenant.id);
    expect(await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, employeeId: employee.id, type: "join" } })).toBe(1);
    const row = await ownerPrisma.importRow.findUniqueOrThrow({ where: { tenantId_batchId_rowNumber: { tenantId: tenant.id, batchId: batch.batchId, rowNumber: 2 } } });
    expect(row.status).toBe("imported");
    expect(row.encryptedData).toBeNull();
    const audits = await ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, recordType: "Employee", recordId: employee.id, action: "employee.create" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.diff).toMatchObject({ source: { to: "import" } });
    const report = await hr.get(`${CORE_HR}/imports/${batch.batchId}/reconciliation.csv`);
    expect(report.status).toBe(200);
    expect(report.text).toContain(employee.code);
    expect(report.text).toContain("imported=1");
  });

  it("serves tenant-scoped templates and catches duplicate PANs without disclosing their value", async () => {
    const employeeTemplate = await hr.get(`${CORE_HR}/imports/templates/employees`);
    const historyTemplate = await hr.get(`${CORE_HR}/imports/templates/employment_history`);
    expect(employeeTemplate.status).toBe(200);
    expect(employeeTemplate.text).toContain("# Required fields: name, joinedAt, legalEntity.");
    expect(employeeTemplate.text).toContain('"code","name","email","phone","joinedAt"');
    expect(employeeTemplate.text).toContain('"managerCode","status","pan"');
    expect(historyTemplate.status).toBe(200);
    expect(historyTemplate.text).toContain('"employeeCode","eventType","effectiveDate"');
    expect(historyTemplate.text).toContain("Event types: join, transfer, promotion");

    const headers = `${EMPLOYEE_HEADERS},pan`;
    const pan = "ABCDE1234F";
    const existing = await createEmployee(tenant, { name: `PAN holder ${tenant.marker}` });
    const saved = await hr.request("PUT", `${CORE_HR}/employees/${existing.id}/statutory-ids/pan`, { body: { idNumber: pan } });
    expect(saved.status, saved.text).toBe(200);
    const csv = `${headers}\nPAN-A-${tenant.marker},PAN A,pan-a-${tenant.marker}@example.test,9000004111,2024-01-15,,,${tenant.name},,,,active,${pan}\nPAN-B-${tenant.marker},PAN B,pan-b-${tenant.marker}@example.test,9000004222,2024-01-15,,,${tenant.name},,,,active,${pan}\n`;
    const uploaded = await upload("employees", csv);
    expect(uploaded.status).toBe(201);
    const { batchId } = (await uploaded.json()) as { batchId: string };
    const preview = await hr.get(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.text).not.toContain(pan);
    expect(preview.text).toContain("duplicated in the file");
    const errors = await hr.get(`${CORE_HR}/imports/${batchId}/errors.csv`);
    expect(errors.status).toBe(200);
    expect(errors.text).not.toContain(pan);
    expect(errors.text).toContain("PAN A");

    // Spec 41 Testing 4: a PAN already held by an existing employee is reported on its own (no in-file duplicate).
    const existingOnlyCsv = `${headers}\nPAN-C-${tenant.marker},PAN C,pan-c-${tenant.marker}@example.test,9000004444,2024-01-15,,,${tenant.name},,,,active,${pan}\n`;
    const existingOnly = await upload("employees", existingOnlyCsv);
    expect(existingOnly.status).toBe(201);
    const { batchId: existingOnlyBatchId } = (await existingOnly.json()) as { batchId: string };
    const existingOnlyPreview = await hr.get<{ validRows: number; invalidRows: number; issues: Array<{ column: string; message: string }> }>(
      `${CORE_HR}/imports/${existingOnlyBatchId}/preview`,
    );
    expect(existingOnlyPreview.body).toMatchObject({ validRows: 0, invalidRows: 1 });
    expect(existingOnlyPreview.body.issues.some((issue) => issue.column === "pan" && issue.message.includes("already exists"))).toBe(true);
    expect(existingOnlyPreview.text).not.toContain(pan);

    const otherEmployee = await createEmployee(other, { name: `Other PAN holder ${other.marker}` });
    const otherPan = "FGHIJ6789K";
    const otherSaved = await hr.request("PUT", `${CORE_HR}/employees/${otherEmployee.id}/statutory-ids/pan`, {
      body: { idNumber: otherPan },
      cookie: otherCookie,
    });
    expect(otherSaved.status, otherSaved.text).toBe(200);
    const isolatedCsv = `${headers}\nPAN-ISOLATED-${tenant.marker},Isolated PAN,isolated-${tenant.marker}@example.test,9000004333,2024-01-15,,,${tenant.name},,,,active,${otherPan}\n`;
    const isolatedUpload = await upload("employees", isolatedCsv);
    expect(isolatedUpload.status).toBe(201);
    const { batchId: isolatedBatchId } = (await isolatedUpload.json()) as { batchId: string };
    const isolatedPreview = await hr.get<{ validRows: number; invalidRows: number }>(`${CORE_HR}/imports/${isolatedBatchId}/preview`);
    expect(isolatedPreview.body).toMatchObject({ validRows: 1, invalidRows: 0 });
  });

  it("blocks all-or-nothing batches with invalid rows and exposes safe downloadable explanations", async () => {
    const csv = `${EMPLOYEE_HEADERS}\nIMP-BAD-${tenant.marker},Bad Person,bad-${tenant.marker}@example.test,9000002222,2024-01-15,Unknown,,${tenant.name},,,,active\n`;
    const uploaded = await upload("employees", csv);
    const { batchId } = (await uploaded.json()) as { batchId: string };
    const preview = await hr.get<{ invalidRows: number; issues: Array<{ column: string }> }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.invalidRows).toBe(1);
    expect(preview.body.issues.some((issue) => issue.column === "department")).toBe(true);
    const before = await ownerPrisma.employee.count({ where: { tenantId: tenant.id } });
    const commit = await hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" });
    expect(commit.status).toBe(409);
    expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id } })).toBe(before);
    const errorCsv = await hr.get(`${CORE_HR}/imports/${batchId}/errors.csv`);
    expect(errorCsv.status).toBe(200);
    expect(errorCsv.text).toContain("Unknown");
    expect(errorCsv.text).toContain("Department was not found");
    const cancelled = await hr.delete(`${CORE_HR}/imports/${batchId}`);
    expect(cancelled.status).toBe(200);
    const staged = await ownerPrisma.importRow.findFirstOrThrow({ where: { tenantId: tenant.id, batchId } });
    expect(staged.encryptedData).toBeNull();
  });

  it("commits only eligible partial rows and reconciles each committed and skipped row", async () => {
    const before = await ownerPrisma.employee.count({ where: { tenantId: tenant.id } });
    const csv = `${EMPLOYEE_HEADERS}\nIMP-PARTIAL-${tenant.marker},Partial Good,partial-${tenant.marker}@example.test,9000002888,2024-01-15,,,${tenant.name},,,,active\nIMP-SKIP-${tenant.marker},Partial Bad,skip-${tenant.marker}@example.test,9000002999,2024-01-15,Missing Department,,${tenant.name},,,,active\n`;
    const uploaded = await upload("employees", csv);
    expect(uploaded.status).toBe(201);
    const { batchId } = (await uploaded.json()) as { batchId: string };
    const preview = await hr.get<{ validRows: number; invalidRows: number }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.body).toMatchObject({ validRows: 1, invalidRows: 1 });
    const committed = await commitAndRun(batchId, "partial");
    expect(committed).toMatchObject({ status: "committed", importedRows: 1, skippedRows: 1 });
    expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id } })).toBe(before + 1);
    const rows = await ownerPrisma.importRow.findMany({ where: { tenantId: tenant.id, batchId }, orderBy: { rowNumber: "asc" } });
    expect(rows[0]).toMatchObject({ rowNumber: 2, status: "imported", encryptedData: null });
    expect(rows[1]!.status).toBe("skipped");
    expect(rows[1]!.encryptedData).not.toBeNull();
    const errors = await hr.get(`${CORE_HR}/imports/${batchId}/errors.csv`);
    expect(errors.text).toContain("Partial Bad");
    expect(errors.text).toContain("Missing Department");
    const reconciliation = await hr.get(`${CORE_HR}/imports/${batchId}/reconciliation.csv`);
    expect(reconciliation.text).toContain("rows=2; imported=1; skipped=1");
    expect(reconciliation.text).toContain("Partial Good");
    expect(reconciliation.text).toContain("department: Department was not found");
  });

  it("imports effective-dated history through the Spec 35 event service", async () => {
    const junior = await ownerPrisma.designation.create({ data: { tenantId: tenant.id, name: `Junior ${tenant.marker}` } });
    const senior = await ownerPrisma.designation.create({ data: { tenantId: tenant.id, name: `Senior ${tenant.marker}` } });
    const employee = await createEmployee(tenant, { name: `History person ${tenant.marker}`, designationId: junior.id });
    const csv = `employeeCode,eventType,effectiveDate,fromLegalEntity,toLegalEntity,fromBranch,toBranch,fromDepartment,toDepartment,fromDesignation,toDesignation,fromManagerCode,toManagerCode,reason\n${employee.code},promotion,2026-04-01,,,,,,,${junior.name},${senior.name},,,Promotion\n`;
    const uploaded = await upload("employment_history", csv);
    expect(uploaded.status).toBe(201);
    const { batchId } = (await uploaded.json()) as { batchId: string };
    const preview = await hr.get<{ validRows: number; issues: unknown[] }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body).toMatchObject({ validRows: 1, issues: [] });
    const commit = await commitAndRun(batchId, "all_or_nothing");
    expect(commit).toMatchObject({ status: "committed", importedRows: 1, kind: "employment_history" });
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employee.id } })).designationId).toBe(senior.id);
    expect(await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, employeeId: employee.id, type: "promotion" } })).toBe(1);
    const beforePromotion = await hr.get<{ item: { designation: { id: string } | null } }>(`${CORE_HR}/employees/${employee.id}/as-of?date=2026-03-31`);
    expect(beforePromotion.status, beforePromotion.text).toBe(200);
    expect(beforePromotion.body.item.designation?.id).toBe(junior.id);
  });

  it("keeps imported batches tenant-isolated and export permission enforced", async () => {
    const otherEmployee = await createEmployee(other, { name: `Other tenant ${other.marker}` });
    const own = await createEmployee(tenant, { name: `=1+1 ${tenant.marker}` });
    const exportStartedAt = new Date(Date.now() - 5_000); // margin for database/process clock difference
    const response = await hr.get(`${CORE_HR}/employees/export`);
    expect(response.status).toBe(200);
    expect(response.text).toContain("'=1+1");
    expect(response.text).not.toContain(otherEmployee.code);
    // Spec 41 Testing 7: directory columns only — no protected (PAN, bank, statutory) column or value — and audited.
    expect(response.text.split("\r\n")[0]).toBe('"code","name","email","phone","joinedAt","status","department","designation","legalEntity","branch","costCentre","manager"');
    expect(response.text).not.toContain("ABCDE1234F");
    const exportAudit = await ownerPrisma.auditLog.findFirst({
      where: { tenantId: tenant.id, actorUserId: hrUserId, action: "employee.export", createdAt: { gte: exportStartedAt } },
    });
    expect(exportAudit).not.toBeNull();
    expect(JSON.stringify(exportAudit!.diff)).not.toContain("ABCDE1234F");
    const denied = await manager.get(`${CORE_HR}/employees/export`);
    expect(denied.status).toBe(403);
    const csv = `${EMPLOYEE_HEADERS}\nIMP-OTHER-${other.marker},Import X,x-${other.marker}@example.test,9000003333,2024-01-15,,,${other.name},,,,active\n`;
    const uploaded = await upload("employees", csv, otherCookie);
    const { batchId } = (await uploaded.json()) as { batchId: string };
    const crossTenant = await hr.get(`${CORE_HR}/imports/${batchId}`);
    expect(crossTenant.status).toBe(404);
    expect(own.tenantId).toBe(tenant.id);
  });

  // ── AC-08 regression: branch names are unique only within a legal entity (`@@unique([tenantId, legalEntityId,
  // name])`). History validation resolved `toBranch` under the legal entity; the commit used to resolve it by name only,
  // so a validated batch could pick the other entity's branch and fail. Each other-entity branch is created FIRST, so a
  // name-only lookup finds it before the right one.
  describe("AC-08: history branches with the same name in two legal entities", () => {
    const HISTORY_HEADERS = "employeeCode,eventType,effectiveDate,fromLegalEntity,toLegalEntity,fromBranch,toBranch,fromDepartment,toDepartment,fromDesignation,toDesignation,fromManagerCode,toManagerCode,reason";
    let beta: { id: string; name: string };

    const historyBatch = async (row: string): Promise<string> => {
      const uploaded = await upload("employment_history", `${HISTORY_HEADERS}\n${row}\n`);
      expect(uploaded.status).toBe(201);
      const { batchId } = (await uploaded.json()) as { batchId: string };
      const preview = await hr.get<{ validRows: number; invalidRows: number; issues: unknown[] }>(`${CORE_HR}/imports/${batchId}/preview`);
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body, preview.text).toMatchObject({ validRows: 1, invalidRows: 0, issues: [] });
      return batchId;
    };

    beforeAll(async () => {
      beta = await ownerPrisma.legalEntity.create({ data: { tenantId: tenant.id, name: `Beta ${tenant.marker}` }, select: { id: true, name: true } });
    });

    it("a row without toLegalEntity commits the branch under the employee's own legal entity", async () => {
      const name = `Shared Fallback ${tenant.marker}`;
      const wrong = await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: beta.id, name } });
      const right = await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name } });
      const employee = await createEmployee(tenant, { name: `Branch fallback ${tenant.marker}` });
      const batchId = await historyBatch(`${employee.code},transfer,2026-05-01,,,,${name},,,,,,,Branch move`);

      const committed = await commitAndRun(batchId, "all_or_nothing");
      expect(committed).toMatchObject({ status: "committed", importedRows: 1, skippedRows: 0, kind: "employment_history" });
      const after = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employee.id } });
      expect(after.branchId).toBe(right.id);
      expect(after.branchId).not.toBe(wrong.id);
      expect(after.legalEntityId).toBe(tenant.legalEntityId);
      expect(after.tenantId).toBe(tenant.id);
      expect(await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, employeeId: employee.id, type: "transfer" } })).toBe(1);
    });

    it("a row with toLegalEntity commits that entity's branch, not a same-named branch elsewhere", async () => {
      const name = `Shared Target ${tenant.marker}`;
      const wrong = await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name } });
      const right = await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: beta.id, name } });
      const employee = await createEmployee(tenant, { name: `Branch target ${tenant.marker}` });
      const batchId = await historyBatch(`${employee.code},transfer,2026-05-01,,${beta.name},,${name},,,,,,,Entity move`);

      const committed = await commitAndRun(batchId, "all_or_nothing");
      expect(committed).toMatchObject({ status: "committed", importedRows: 1 });
      const after = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employee.id } });
      expect(after.legalEntityId).toBe(beta.id);
      expect(after.branchId).toBe(right.id);
      expect(after.branchId).not.toBe(wrong.id);
    });

    it("a branch that stops resolving after validation fails the commit, writing nothing", async () => {
      const name = `Vanishing ${tenant.marker}`;
      await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: beta.id, name } });
      const right = await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name } });
      const employee = await createEmployee(tenant, { name: `Branch vanish ${tenant.marker}` });
      const batchId = await historyBatch(`${employee.code},transfer,2026-05-01,,,,${name},,,,,,,Branch move`);
      const accepted = await hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" });
      expect(accepted.status, accepted.text).toBe(202);
      // Between confirmation and the job, the validated branch is renamed. Only the other entity's branch keeps the
      // name; the commit must refuse the row rather than fall back to it.
      await ownerPrisma.branch.update({ where: { id: right.id }, data: { name: `${name} renamed` } });

      const job = await runImportCommit(batchId);
      expect(job).toMatchObject({ status: "succeeded", attempts: 1 });
      const status = await hr.get<{ item: { status: string; failureMessage: string } }>(`${CORE_HR}/imports/${batchId}`);
      expect(status.body.item.status).toBe("failed");
      expect(status.body.item.failureMessage).toContain("no longer resolves its branch");
      expect(status.body.item.failureMessage).toContain("Nothing was imported.");
      const after = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employee.id } });
      expect(after.branchId).toBe(employee.branchId);
      expect(after.legalEntityId).toBe(tenant.legalEntityId);
      expect(await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, employeeId: employee.id, type: "transfer" } })).toBe(0);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId: batchId, action: "employee.import.commit" } })).toBe(0);
      expect((await ownerPrisma.importRow.findMany({ where: { tenantId: tenant.id, batchId } })).map((row) => row.status)).toEqual(["valid"]);
    });
  });

  // ── Spec 41 "Failures" (PLT-009, AC-08, NT-24): the commit runs as a job; a failure commits nothing ─────────────
  describe("commit job failures", () => {
    let failing: TestTenant;
    let failingHr: ApiClient;
    let failingHrUserId: string;
    let failingCookie: string;
    let colleagueId: string;
    const triggerName = `itest_import_fault_${Date.now()}`;

    const uploadValid = async (code: string) => {
      const csv = `${EMPLOYEE_HEADERS}\n${code},Faulty Person,${code.toLowerCase()}@example.test,9000005555,2024-01-15,,,${failing.name},,,,active\n`;
      const uploaded = await upload("employees", csv, failingCookie);
      expect(uploaded.status).toBe(201);
      const { batchId } = (await uploaded.json()) as { batchId: string };
      const preview = await failingHr.get<{ validRows: number }>(`${CORE_HR}/imports/${batchId}/preview`);
      expect(preview.body).toMatchObject({ validRows: 1 });
      return batchId;
    };

    beforeAll(async () => {
      failing = await createTenant();
      const hrUser = (await createUser(failing, Role.Hr)).user;
      colleagueId = (await createUser(failing, Role.Hr)).user.id;
      failingHrUserId = hrUser.id;
      failingCookie = tokenFor(hrUser).cookie;
      failingHr = createClient(server.baseUrl, tokenFor(hrUser));
      // Test-only fault: every employee insert for this one tenant fails inside the commit transaction, the way a
      // database outage would. Other tenants (and other test files) are untouched.
      await ownerPrisma.$executeRawUnsafe(`CREATE FUNCTION ${triggerName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'itest forced import failure for %', NEW."email"; END $$`);
      await ownerPrisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '10s'");
        await tx.$executeRawUnsafe(
          `CREATE TRIGGER ${triggerName} BEFORE INSERT ON "Employee" FOR EACH ROW WHEN (NEW."tenantId" = '${failing.id}') EXECUTE FUNCTION ${triggerName}()`,
        );
        // The trigger waits for other files' open transactions on "Employee" (up to lock_timeout); Prisma's default 5 s
        // interactive-transaction timeout expired first in a parallel run.
      }, { timeout: 20_000 });
    });

    afterAll(async () => {
      await ownerPrisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '10s'");
        await tx.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON "Employee"`);
      }, { timeout: 20_000 });
      await ownerPrisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${triggerName}()`);
    });

    it("NT-24 / PLT-009: a commit that keeps failing retries, ends failed with nothing committed, and notifies only the uploader", async () => {
      const code = `IMP-FAIL-${failing.marker}`;
      const batchId = await uploadValid(code);
      const employeesBefore = await ownerPrisma.employee.count({ where: { tenantId: failing.id } });

      const accepted = await failingHr.post<{ status: string }>(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" });
      expect(accepted.status, accepted.text).toBe(202);
      expect(accepted.body.status).toBe("committing");
      // The request itself imports nothing; the batch is committing until the job settles it.
      expect(await ownerPrisma.employee.count({ where: { tenantId: failing.id } })).toBe(employeesBefore);
      const queued = await importCommitJobFor(batchId);
      expect(queued).toMatchObject({ tenantId: failing.id, status: "queued", attempts: 0 });
      expect(queued.payload).toEqual({ batchId, mode: "all_or_nothing", actorUserId: failingHrUserId });

      // First attempt fails: the queue schedules a retry with backoff; the batch is still committing.
      const first = await runJobNow(queued.id);
      expect(first).toMatchObject({ status: "failed", attempts: 1 });
      expect(first.runAt.getTime()).toBeGreaterThan(Date.now());
      expect((await failingHr.get<{ item: { status: string } }>(`${CORE_HR}/imports/${batchId}`)).body.item.status).toBe("committing");

      // Every retry fails the same way; the last one dead-letters the job and its hook fails the batch.
      const dead = await runImportCommit(batchId);
      expect(dead.status).toBe("dead");
      expect(dead.attempts).toBe(dead.maxAttempts);

      const status = await failingHr.get<{ item: { status: string; failureMessage: string | null } }>(`${CORE_HR}/imports/${batchId}`);
      expect(status.status).toBe(200);
      expect(status.body.item.status).toBe("failed");
      expect(status.body.item.failureMessage).toContain("Nothing was imported.");
      expect(status.body.item.failureMessage).toContain(`after ${dead.maxAttempts} attempts`);
      for (const secret of [code, code.toLowerCase(), "Faulty Person", "itest forced"]) expect(status.body.item.failureMessage).not.toContain(secret);

      // Nothing committed: no employee, no join event, no commit audit; the staged row is left as it was.
      expect(await ownerPrisma.employee.count({ where: { tenantId: failing.id } })).toBe(employeesBefore);
      expect(await ownerPrisma.employee.count({ where: { code } })).toBe(0);
      const rows = await ownerPrisma.importRow.findMany({ where: { tenantId: failing.id, batchId } });
      expect(rows.map((row) => row.status)).toEqual(["valid"]);
      expect(rows[0]!.employeeId).toBeNull();
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: failing.id, recordId: batchId, action: "employee.import.commit" } })).toBe(0);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: failing.id, recordId: batchId, action: "employee.import.fail" } })).toBe(1);

      // NT-24 to the uploader only: one in-app notice linking to the batch, and one queued email delivery.
      const notices = await ownerPrisma.notification.findMany({ where: { tenantId: failing.id, type: "NT-24" } });
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ userId: failingHrUserId, inApp: true, link: `/core-hr/import?batch=${batchId}` });
      expect(notices.some((notice) => notice.userId === colleagueId)).toBe(false);
      for (const secret of [code, "Faulty Person", "itest forced"]) expect(`${notices[0]!.title} ${notices[0]!.body}`).not.toContain(secret);
      expect(notices[0]!.title).toContain("employees.csv");
      const deliveries = await ownerPrisma.notificationDelivery.findMany({ where: { notificationId: notices[0]!.id } });
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({ channel: "email", status: "queued" });

      // Idempotent: the job cannot be run again, and a failed batch can be neither committed nor cancelled.
      await expect(runJobNow(dead.id)).rejects.toThrow(/not waiting to run/);
      expect((await failingHr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(409);
      expect((await failingHr.delete(`${CORE_HR}/imports/${batchId}`)).status).toBe(409);
      expect(await ownerPrisma.notification.count({ where: { tenantId: failing.id, type: "NT-24" } })).toBe(1);
    });

    it("AC-08: a commit refused for a business reason fails at once (no pointless retries) without quoting the row", async () => {
      const code = `IMP-RACE-${tenant.marker}`;
      const csv = `${EMPLOYEE_HEADERS}\n${code},Race Person,race-${tenant.marker}@example.test,9000006666,2024-01-15,,,${tenant.name},,,,active\n`;
      const uploaded = await upload("employees", csv);
      const { batchId } = (await uploaded.json()) as { batchId: string };
      expect((await hr.get<{ validRows: number }>(`${CORE_HR}/imports/${batchId}/preview`)).body).toMatchObject({ validRows: 1 });
      const accepted = await hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" });
      expect(accepted.status, accepted.text).toBe(202);
      // Between confirmation and the job, someone takes the code: the commit's own revalidation refuses the row.
      const racer = await createEmployee(tenant, { name: `Racer ${tenant.marker}` });
      await ownerPrisma.employee.update({ where: { id: racer.id }, data: { code } });
      const before = await ownerPrisma.employee.count({ where: { tenantId: tenant.id } });

      const job = await runImportCommit(batchId);
      expect(job).toMatchObject({ status: "succeeded", attempts: 1 });
      const status = await hr.get<{ item: { status: string; failureMessage: string } }>(`${CORE_HR}/imports/${batchId}`);
      expect(status.body.item.status).toBe("failed");
      expect(status.body.item.failureMessage).toContain("on the code column");
      expect(status.body.item.failureMessage).not.toContain(code);
      expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id } })).toBe(before);
      const notices = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, type: "NT-24", link: `/core-hr/import?batch=${batchId}` } });
      expect(notices).toHaveLength(1);
      expect(notices[0]!.body).not.toContain(code);
    });

    it("AC-08: another tenant's batch id is 404 for status, commit, results and cancel", async () => {
      const batchId = await uploadValid(`IMP-ISO-${failing.marker}`);
      expect((await hr.get(`${CORE_HR}/imports/${batchId}`)).status).toBe(404);
      expect((await hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" })).status).toBe(404);
      expect((await hr.get(`${CORE_HR}/imports/${batchId}/results`)).status).toBe(404);
      expect((await hr.delete(`${CORE_HR}/imports/${batchId}`)).status).toBe(404);
      expect(await ownerPrisma.job.count({ where: { type: "core-hr.import.commit", payload: { path: ["batchId"], equals: batchId } } })).toBe(0);
      expect((await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("validated");
    });
  });
});
