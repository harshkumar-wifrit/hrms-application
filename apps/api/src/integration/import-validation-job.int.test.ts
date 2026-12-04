// Spec 41 "validation as a job" (on spec 29): an upload stages the file and enqueues `core-hr.import.validate`; the
// page reads the result only after the job has validated the batch. Isolated PostgreSQL, real HTTP, real job runner.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { importValidationJobFor, runImportValidation } from "../test-support/jobs.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const CORE_HR = "/api/core-hr";
const EMPLOYEE_HEADERS = "code,name,email,phone,joinedAt,department,designation,legalEntity,branch,costCentre,managerCode,status";

describe("Spec 41 import validation job", { timeout: 90_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let hrUserId: string;
  let hr: ApiClient;
  let otherHr: ApiClient;
  let hrCookie: string;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    other = await createTenant();
    const hrUser = (await createUser(tenant, Role.Hr)).user;
    hrUserId = hrUser.id;
    hrCookie = tokenFor(hrUser).cookie;
    hr = createClient(server.baseUrl, tokenFor(hrUser));
    otherHr = createClient(server.baseUrl, tokenFor((await createUser(other, Role.Hr)).user));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const uploadCsv = (csv: string) =>
    fetch(`${server.baseUrl}${CORE_HR}/imports?kind=employees`, {
      method: "POST",
      headers: { cookie: hrCookie, "content-type": "text/csv", "x-file-name": "employees.csv" },
      body: csv,
    });

  const oneRow = (code: string) => `${EMPLOYEE_HEADERS}\n${code},Validation Job ${code},${code.toLowerCase()}@example.test,9000009999,2024-01-15,,,${tenant.name},,,,active\n`;

  it("VAL-1: an upload answers validating, queues one validation job and reads as pending until the job runs", async () => {
    const code = `VJ-PEND-${tenant.marker}`;
    const uploaded = await uploadCsv(oneRow(code));
    expect(uploaded.status).toBe(201);
    const { batchId, status } = (await uploaded.json()) as { batchId: string; status: string };
    expect(status).toBe("validating");

    // Nothing was validated during the request: the preview is pending (202), the batch says validating.
    const pending = await hr.get<{ status: string }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(pending.status).toBe(202);
    expect(pending.body).toMatchObject({ pending: true, batchId, status: "validating" });
    expect((await hr.get<{ item: { status: string } }>(`${CORE_HR}/imports/${batchId}`)).body.item.status).toBe("validating");

    // Cancelling while validation is queued or running is refused; the job owns the batch until it settles.
    const cancel = await hr.delete(`${CORE_HR}/imports/${batchId}`);
    expect(cancel.status).toBe(409);

    const job = await importValidationJobFor(batchId);
    expect(job).toMatchObject({ tenantId: tenant.id, status: "queued", attempts: 0 });
    expect(job.payload).toEqual({ batchId });
    // The enqueue helper prefixes the key with the tenant, so one batch cannot queue two validations.
    expect(job.idempotencyKey).toMatch(new RegExp(`:import-validate:${batchId}$`));
  });

  it("VAL-2: the job validates the batch once, the preview then shows the result, and the validation is audited", async () => {
    const code = `VJ-OK-${tenant.marker}`;
    const { batchId } = (await (await uploadCsv(oneRow(code))).json()) as { batchId: string };

    const done = await runImportValidation(batchId);
    expect(done.status).toBe("succeeded");

    const preview = await hr.get<{ status: string; validRows: number; invalidRows: number }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ status: "validated", validRows: 1, invalidRows: 0 });

    const audit = await ownerPrisma.auditLog.findFirst({ where: { tenantId: tenant.id, action: "employee.import.validate", recordId: batchId } });
    expect(audit).toMatchObject({ actorUserId: hrUserId, recordType: "ImportBatch" });
    // The audit diff carries counts and statuses only, never a row value.
    expect(JSON.stringify(audit?.diff)).not.toContain(code);

    // Exactly one validation audit row for the batch.
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "employee.import.validate", recordId: batchId } })).toBe(1);
  });

  it("VAL-3: a batch whose staged rows cannot be read fails after its retries, is marked failed, and tells only the uploader (NT-24)", async () => {
    const code = `VJ-BAD-${tenant.marker}`;
    const { batchId } = (await (await uploadCsv(oneRow(code))).json()) as { batchId: string };
    // Corrupt the staged payload: decryption fails, which is a system error, so the queue retries and then gives up.
    await ownerPrisma.importRow.updateMany({ where: { batchId }, data: { encryptedData: { broken: true } } });

    const dead = await runImportValidation(batchId);
    expect(dead.status).toBe("dead");
    expect(dead.attempts).toBe(dead.maxAttempts);

    const status = await hr.get<{ item: { status: string; failureMessage: string | null } }>(`${CORE_HR}/imports/${batchId}`);
    expect(status.body.item.status).toBe("failed");
    expect(status.body.item.failureMessage).toContain(`after ${dead.maxAttempts} attempts`);
    expect(status.body.item.failureMessage).not.toContain(code);
    expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id, code } })).toBe(0);

    const notices = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, type: "NT-24", link: `/core-hr/import?batch=${batchId}` } });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.userId).toBe(hrUserId);
  });

  it("VAL-4: another tenant cannot read or run a batch's validation (404, never its contents)", async () => {
    const code = `VJ-ISO-${tenant.marker}`;
    const { batchId } = (await (await uploadCsv(oneRow(code))).json()) as { batchId: string };
    const foreign = await otherHr.get(`${CORE_HR}/imports/${batchId}/preview`);
    expect(foreign.status).toBe(404);
    const foreignStatus = await otherHr.get(`${CORE_HR}/imports/${batchId}`);
    expect(foreignStatus.status).toBe(404);
  });
});
