// Spec 41 capacity: a 5,000-row employee import, measured end to end on the real stack (HTTP, the validation and commit
// jobs, RLS, the embedded PostgreSQL the integration suite uses). Run with the perf harness:
//   npm run perf:baseline --workspace=apps/api -- src/perf/import-capacity.perf.test.ts
// The test prints one JSON line prefixed `IMPORT_CAPACITY_JSON ` with every measurement; context/perf-baseline.md records them.
//
// Two batches, both 5,000 rows:
//   A — all valid, all-or-nothing: must create exactly 5,000 employees with a join event and an audit row each.
//   B — 5,000 rows with 5 duplicate codes (copies of A's codes) and 5 empty names, partial mode: must create 4,990,
//       skip exactly those 10 with a reason each, and leave A's duplicated employees unchanged.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { Prisma } from "../generated/prisma/client.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { runImportCommit, runImportValidation } from "../test-support/jobs.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const CORE_HR = "/api/core-hr";
const HEADERS = "code,name,email,phone,joinedAt,department,designation,legalEntity,branch,costCentre,managerCode,status";
const ROWS = 5000;
const MB = 1024 * 1024;

const code = (batch: "A" | "B", i: number): string => `CAP${batch}${String(i).padStart(5, "0")}`;

/** One CSV row; `batch` keeps emails and phones unique across the two batches. */
const rowFor = (batch: "A" | "B", i: number, tenantName: string, overrides: { code?: string; name?: string } = {}): string => {
  const phone = `9${batch === "A" ? "1" : "2"}${String(i).padStart(8, "0")}`;
  return [
    overrides.code ?? code(batch, i),
    overrides.name ?? `Capacity ${batch} ${i}`,
    `cap${batch}${i}@capacity.test.example`,
    phone,
    "2024-01-15",
    "",
    "",
    tenantName,
    "",
    "",
    "",
    "active",
  ].join(",");
};

const csvFor = (batch: "A" | "B", tenantName: string, overrides: Map<number, { code?: string; name?: string }> = new Map()): string => {
  const lines = [HEADERS];
  for (let i = 0; i < ROWS; i += 1) lines.push(rowFor(batch, i, tenantName, overrides.get(i)));
  return `${lines.join("\n")}\n`;
};

/** Samples process memory and open database connections while a phase runs; the peaks are the phase's peaks. */
const startSampler = () => {
  const peak = { heapMb: 0, rssMb: 0, dbConnections: 0 };
  const take = async (): Promise<void> => {
    const memory = process.memoryUsage();
    peak.heapMb = Math.max(peak.heapMb, memory.heapUsed / MB);
    peak.rssMb = Math.max(peak.rssMb, memory.rss / MB);
    const [row] = await ownerPrisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database()`;
    peak.dbConnections = Math.max(peak.dbConnections, Number(row?.n ?? 0));
  };
  const timer = setInterval(() => void take().catch(() => undefined), 200);
  return {
    stop: async (): Promise<{ heapMb: number; rssMb: number; dbConnections: number }> => {
      clearInterval(timer);
      await take().catch(() => undefined);
      return { heapMb: round(peak.heapMb), rssMb: round(peak.rssMb), dbConnections: peak.dbConnections };
    },
  };
};

const round = (value: number): number => Math.round(value * 10) / 10;

const measured = async <T>(fn: () => Promise<T>): Promise<{ result: T; ms: number }> => {
  const started = performance.now();
  const result = await fn();
  return { result, ms: Math.round(performance.now() - started) };
};

describe("Spec 41 capacity: 5,000-row import", { timeout: 1_200_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let hrCookie: string;
  let hr: ApiClient;
  let hrUserId: string;
  const report: Record<string, unknown> = { rowsPerBatch: ROWS, host: `${process.platform} ${process.arch}`, node: process.version };

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    const hrUser = (await createUser(tenant, Role.Hr)).user;
    hrUserId = hrUser.id;
    hrCookie = tokenFor(hrUser).cookie;
    hr = createClient(server.baseUrl, tokenFor(hrUser));
  });

  afterAll(async () => {
    // Vitest does not echo console output in this harness, so the measurements go to a file: IMPORT_CAPACITY_OUT or
    // `.perf-results/import-capacity.json` under apps/api (gitignored).
    const out = process.env.IMPORT_CAPACITY_OUT ?? resolve(process.cwd(), ".perf-results", "import-capacity.json");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    await server?.close();
    await cleanupCreated();
  });

  const upload = async (csv: string, fileName: string): Promise<{ batchId: string; status: number; text: string }> => {
    const response = await fetch(`${server.baseUrl}${CORE_HR}/imports?kind=employees`, {
      method: "POST",
      headers: { cookie: hrCookie, "content-type": "text/csv", "x-file-name": fileName },
      body: csv,
    });
    const text = await response.text();
    return { batchId: response.status === 201 ? (JSON.parse(text) as { batchId: string }).batchId : "", status: response.status, text };
  };

  it("CAP-1: all-or-nothing 5,000 valid rows: upload, validation, commit and every consistency check", async () => {
    const csv = csvFor("A", tenant.name);
    const sampler = startSampler();
    const uploaded = await measured(() => upload(csv, "capacity-a.csv"));
    expect(uploaded.result.status, uploaded.result.text).toBe(201);
    const batchId = uploaded.result.batchId;
    const validated = await measured(() => runImportValidation(batchId));
    expect(validated.result.status).toBe("succeeded");
    const preview = await hr.get<{ validRows: number; invalidRows: number }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.body).toMatchObject({ validRows: ROWS, invalidRows: 0 });

    const accepted = await measured(() => hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "all_or_nothing" }));
    expect(accepted.result.status).toBe(202);
    const committed = await measured(() => runImportCommit(batchId));
    expect(committed.result.status).toBe("succeeded");
    const resources = await sampler.stop();

    const employees = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, code: { startsWith: "CAPA" } } });
    const joins = await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, type: "join", employee: { code: { startsWith: "CAPA" } } } });
    const creates = await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "employee.create" } });
    const batch = await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(employees).toBe(ROWS);
    expect(joins).toBe(ROWS);
    expect(creates).toBe(ROWS);
    expect(batch).toMatchObject({ status: "committed", importedRows: ROWS, skippedRows: 0, totalRows: ROWS });
    // Committed rows have their staged payload replaced by JSON null (import-service), not left as data.
    expect(await ownerPrisma.importRow.count({ where: { batchId, encryptedData: { not: Prisma.JsonNull } } })).toBe(0);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "employee.import.commit", recordId: batchId } })).toBe(1);

    report.batchA = {
      uploadMs: uploaded.ms,
      validationJobMs: validated.ms,
      commitRequestMs: accepted.ms,
      commitJobMs: committed.ms,
      peak: resources,
      employeesCreated: employees,
      joinEvents: joins,
      employeeCreateAudits: creates,
      reconciliation: { totalRows: batch.totalRows, importedRows: batch.importedRows, skippedRows: batch.skippedRows, encryptedRowsLeft: 0 },
    };
  });

  it("CAP-2: partial mode with planted duplicates and empty names creates the valid rows, skips exactly the bad ones, and never duplicates", async () => {
    const overrides = new Map<number, { code?: string; name?: string }>();
    const duplicates = [100, 1000, 2000, 3000, 4000];
    for (const i of duplicates) overrides.set(i, { code: code("A", i) });
    const blanks = [200, 800, 1500, 2500, 4500];
    for (const i of blanks) overrides.set(i, { name: "" });
    const bad = new Set([...duplicates, ...blanks]);

    const sampler = startSampler();
    const uploaded = await measured(() => upload(csvFor("B", tenant.name, overrides), "capacity-b.csv"));
    expect(uploaded.result.status, uploaded.result.text).toBe(201);
    const batchId = uploaded.result.batchId;
    const validated = await measured(() => runImportValidation(batchId));
    expect(validated.result.status).toBe("succeeded");
    const preview = await hr.get<{ validRows: number; invalidRows: number; issues: Array<{ rowNumber: number }> }>(`${CORE_HR}/imports/${batchId}/preview`);
    expect(preview.body.invalidRows).toBe(bad.size);
    expect(new Set(preview.body.issues.map((issue) => issue.rowNumber)).size).toBe(bad.size);

    const accepted = await measured(() => hr.post(`${CORE_HR}/imports/${batchId}/commit`, { mode: "partial" }));
    expect(accepted.result.status).toBe(202);
    const committed = await measured(() => runImportCommit(batchId));
    expect(committed.result.status).toBe("succeeded");
    const resources = await sampler.stop();

    const created = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, code: { startsWith: "CAPB" } } });
    const batch = await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: batchId } });
    const duplicatedStillOne = await Promise.all(duplicates.map((i) => ownerPrisma.employee.count({ where: { tenantId: tenant.id, code: code("A", i) } })));
    const reconciliation = await hr.get<{ importedRows: number; skippedRows: number }>(`${CORE_HR}/imports/${batchId}/results`);

    expect(created).toBe(ROWS - bad.size);
    expect(batch).toMatchObject({ status: "committed", importedRows: ROWS - bad.size, skippedRows: bad.size });
    expect(reconciliation.body).toMatchObject({ importedRows: ROWS - bad.size, skippedRows: bad.size });
    expect(duplicatedStillOne).toEqual(duplicates.map(() => 1));
    expect(await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, type: "join", employee: { code: { startsWith: "CAPB" } } } })).toBe(ROWS - bad.size);

    report.batchB = {
      uploadMs: uploaded.ms,
      validationJobMs: validated.ms,
      commitRequestMs: accepted.ms,
      commitJobMs: committed.ms,
      peak: resources,
      employeesCreated: created,
      skippedRows: bad.size,
      duplicateCodesKeptSingle: duplicatedStillOne.every((count) => count === 1),
      reconciliation: { totalRows: batch.totalRows, importedRows: batch.importedRows, skippedRows: batch.skippedRows },
    };
  });
});
