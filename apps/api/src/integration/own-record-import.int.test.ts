import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { runImportCommit, runImportValidation } from "../test-support/jobs.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

/**
 * The own-record rule applies to a bulk employment-history import exactly as it does on the Job tab: an HR user's import
 * cannot change their own job (designation, manager, legal entity, …). Detected at preview (row error), refused at commit
 * (all-or-nothing) or skipped (partial), and the commit checks again for whoever confirms it.
 */
const CORE_HR = "/api/core-hr";
const HISTORY_HEADERS = "employeeCode,eventType,effectiveDate,fromLegalEntity,toLegalEntity,fromBranch,toBranch,fromDepartment,toDepartment,fromDesignation,toDesignation,fromManagerCode,toManagerCode,reason";

/** One promotion row in the 14-column history template (dates and designations only; no other field changes). */
const promotion = (code: string, from: string, to: string, reason: string): string =>
  `${code},promotion,2026-04-01,,,,,,,${from},${to},,,${reason}\n`;

describe("Own-record rule on bulk employment-history import", { timeout: 120_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let selfHrClient: ApiClient;
  let selfHrCookie: string;
  let selfHrEmployeeId: string;
  let otherHrClient: ApiClient;
  let otherHrCookie: string;
  let designationFrom: { id: string; name: string };
  let designationTo: { id: string; name: string };

  const upload = async (csv: string, cookie: string): Promise<{ status: number; batchId: string }> => {
    const response = await fetch(`${server.baseUrl}${CORE_HR}/imports?kind=employment_history`, {
      method: "POST",
      headers: { cookie, "content-type": "text/csv", "x-file-name": "employment_history.csv" },
      body: csv,
    });
    const body = (await response.json()) as { batchId: string };
    if (response.status === 201) await runImportValidation(body.batchId);
    return { status: response.status, batchId: body.batchId };
  };

  const commitJob = async (batchId: string, mode: "all_or_nothing" | "partial", client: ApiClient) => {
    const accepted = await client.post(`${CORE_HR}/imports/${batchId}/commit`, { mode });
    expect(accepted.status, accepted.text).toBe(202);
    const job = await runImportCommit(batchId);
    expect(job.status, job.lastError ?? "").toBe("succeeded");
    return client.get<{ status: string; importedRows: number; skippedRows: number }>(`${CORE_HR}/imports/${batchId}/results`);
  };

  const preview = (batchId: string, client: ApiClient = selfHrClient) =>
    client.get<{ validRows: number; invalidRows: number; issues: Array<{ rowNumber: number; column: string; message: string }> }>(`${CORE_HR}/imports/${batchId}/preview`);

  const designationOf = async (id: string) => (await ownerPrisma.employee.findUniqueOrThrow({ where: { id }, select: { designationId: true } })).designationId;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    const selfHr = await createUser(tenant, Role.Hr);
    selfHrEmployeeId = selfHr.employee!.id;
    selfHrCookie = tokenFor(selfHr.user).cookie;
    selfHrClient = createClient(server.baseUrl, tokenFor(selfHr.user));
    const otherHr = await createUser(tenant, Role.Hr);
    otherHrCookie = tokenFor(otherHr.user).cookie;
    otherHrClient = createClient(server.baseUrl, tokenFor(otherHr.user));
    designationFrom = await ownerPrisma.designation.create({ data: { tenantId: tenant.id, name: `Own junior ${tenant.marker}` } });
    designationTo = await ownerPrisma.designation.create({ data: { tenantId: tenant.id, name: `Own senior ${tenant.marker}` } });
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("flags the uploader's own row at preview, and an all-or-nothing commit is refused without changing the job", async () => {
    const own = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: selfHrEmployeeId }, select: { code: true, designationId: true } });
    const uploaded = await upload(HISTORY_HEADERS + "\n" + promotion(own.code, "", designationTo.name, "Self promotion"), selfHrCookie);
    expect(uploaded.status, "upload").toBe(201);
    const previewed = await preview(uploaded.batchId);
    expect(previewed.body).toMatchObject({ validRows: 0, invalidRows: 1 });
    expect(previewed.body.issues).toEqual([expect.objectContaining({ column: "employeeCode", message: expect.stringMatching(/your own employment record/) })]);

    const refused = await selfHrClient.post(`${CORE_HR}/imports/${uploaded.batchId}/commit`, { mode: "all_or_nothing" });
    expect(refused.status, refused.text).toBe(409);
    expect(await designationOf(selfHrEmployeeId)).toBe(own.designationId);
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: selfHrEmployeeId, type: "promotion" } })).toBe(0);
  });

  it("partial import skips only the uploader's own row and imports the other employee's row", async () => {
    const own = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: selfHrEmployeeId }, select: { code: true, designationId: true } });
    const colleague = await createEmployee(tenant, { name: `Colleague ${tenant.marker}`, designationId: designationFrom.id });
    const csv = HISTORY_HEADERS + "\n"
      + promotion(own.code, designationFrom.name, designationTo.name, "Self promotion")
      + promotion(colleague.code, designationFrom.name, designationTo.name, "Colleague promotion");
    const uploaded = await upload(csv, selfHrCookie);
    expect((await preview(uploaded.batchId)).body).toMatchObject({ validRows: 1, invalidRows: 1 });

    const results = await commitJob(uploaded.batchId, "partial", selfHrClient);
    expect(results.body).toMatchObject({ status: "committed", importedRows: 1, skippedRows: 1 });
    expect(await designationOf(selfHrEmployeeId)).toBe(own.designationId);
    expect(await designationOf(colleague.id)).toBe(designationTo.id);
  });

  it("refuses, at commit, a row for the committer's own job when a colleague uploaded the file", async () => {
    // The uploader is a different HR user, so the preview raises nothing for the row; the commit is the check that decides.
    const own = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: selfHrEmployeeId }, select: { code: true, designationId: true } });
    const uploaded = await upload(HISTORY_HEADERS + "\n" + promotion(own.code, "", designationTo.name, "Promotion by colleague"), otherHrCookie);
    expect(uploaded.status, "upload").toBe(201);
    expect((await preview(uploaded.batchId, otherHrClient)).body.invalidRows).toBe(0);

    // The committer is the person whose own record it is: all-or-nothing refuses the batch and nothing is written.
    const results = await commitJob(uploaded.batchId, "all_or_nothing", selfHrClient);
    expect(results.body.status).toBe("failed");
    expect(await designationOf(selfHrEmployeeId)).toBe(own.designationId);
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: selfHrEmployeeId, type: "promotion" } })).toBe(0);
  });

  it("still commits an authorised import of another employee's history (no false positive)", async () => {
    const colleague = await createEmployee(tenant, { name: `Plain colleague ${tenant.marker}`, designationId: designationFrom.id });
    const uploaded = await upload(HISTORY_HEADERS + "\n" + promotion(colleague.code, designationFrom.name, designationTo.name, "Promotion"), selfHrCookie);
    expect(uploaded.status, "upload").toBe(201);
    expect((await preview(uploaded.batchId)).body).toMatchObject({ validRows: 1, invalidRows: 0 });
    const results = await commitJob(uploaded.batchId, "all_or_nothing", selfHrClient);
    expect(results.body).toMatchObject({ status: "committed", importedRows: 1 });
    expect(await designationOf(colleague.id)).toBe(designationTo.id);
  });
});
