// Spec 42 §6 — Phase 1 data and import acceptance, end to end over real HTTP against real Postgres.
// One fresh tenant: org setup (2 legal entities, 3 branches, departments, designations) → a synthetic 300-employee
// CSV with a reporting hierarchy and deliberately bad rows → validation preview → partial commit → reconciliation →
// employment-history import → as-of queries → an entity-scoped role assignment → a policy publish → the audit trail.
// PRD: PLT-009, AC-08, HRO-005, §6.1 exceptions, R-06, EMP-002, EMP-006, EMP-007, PLT-004, AC-01, PLT-007, HRO-002,
// AC-02, PLT-006 and the Phase 1 completion criterion "employees imported with history".
// Every person, email, phone and PAN below is synthetic (reserved `.example.test` domain, `ZZ...` PANs).
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type EmployeeListItem, type EmployeeListResponse, type PolicyTypeDetail, type PolicyVersionItem } from "@hrms/shared";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { runImportCommit, runImportValidation } from "../test-support/jobs.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const CORE_HR = "/api/core-hr";
const SETTINGS = "/api/settings";
const VALID_EMPLOYEES = 300;

type Item<T> = { item: T };
type Ref = { id: string; name: string };
type Issue = { rowNumber: number; column: string; message: string };
type Preview = { batchId: string; status: string; totalRows: number; validRows: number; invalidRows: number; issues: Issue[] };
type CommitResult = {
  batchId: string;
  kind: string;
  status: string;
  mode: string;
  totalRows: number;
  importedRows: number;
  skippedRows: number;
  created: Array<{ id: string; code: string; name: string }>;
  affectedEmployees: Array<{ id: string; code: string; name: string }>;
};
type Results = CommitResult & { skipped: Array<{ rowNumber: number; errors: Issue[] }> };

type EmployeeRow = {
  code: string;
  name: string;
  email: string;
  phone: string;
  joinedAt: string;
  department: string;
  designation: string;
  legalEntity: string;
  branch: string;
  costCentre: string;
  managerCode: string;
  status: string;
  pan: string;
};
/** A planted bad row: the columns it must be reported on and a fragment of the reason. */
type Expectation = { label: string; columns: string[]; reason: RegExp };

const pad = (value: number, width = 4): string => String(value).padStart(width, "0");
const addDays = (iso: string, days: number): string => {
  const date = new Date(`${iso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const cell = (value: string): string => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
const toCsv = (headers: readonly string[], rows: ReadonlyArray<Record<string, string>>): string =>
  `${[headers.join(","), ...rows.map((row) => headers.map((header) => cell(row[header] ?? "")).join(","))].join("\r\n")}\r\n`;
/** Minimal RFC 4180 reader for the API's own fully quoted CSV output. */
const parseCsv = (text: string): string[][] =>
  text
    .split(/\r\n/)
    .filter((line) => line.length > 0)
    .map((line) => {
      const cells: string[] = [];
      let current = "";
      let quoted = false;
      for (let index = 0; index < line.length; index += 1) {
        const char = line[index]!;
        if (quoted) {
          if (char === '"' && line[index + 1] === '"') {
            current += '"';
            index += 1;
          } else if (char === '"') quoted = false;
          else current += char;
        } else if (char === '"') quoted = true;
        else if (char === ",") {
          cells.push(current);
          current = "";
        } else current += char;
      }
      cells.push(current);
      return cells;
    });

describe("Spec 42 §6 Phase 1 acceptance: 300-employee, 2-entity, 3-branch import with history", { timeout: 300_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let hrUser: TestUser;
  let adminUser: TestUser;
  let hr: ApiClient;
  let admin: ApiClient;
  let hrCookie: string;

  const timings: Record<string, number> = {};
  const evidence: Record<string, unknown> = {};
  const timed = async <T>(step: string, run: () => Promise<T>): Promise<T> => {
    const started = performance.now();
    try {
      return await run();
    } finally {
      timings[step] = Math.round(performance.now() - started);
    }
  };

  // The commit is a background job (spec 41 on spec 29): confirm (202 `committing`), run the batch's job through the
  // real runner, then read the committed batch's results — the same body the synchronous commit used to return.
  const commitViaJob = async (batchId: string, mode: "partial" | "all_or_nothing") => {
    const accepted = await hr.post<{ status: string }>(`${CORE_HR}/imports/${batchId}/commit`, { mode });
    expect(accepted.status, accepted.text).toBe(202);
    expect(accepted.body.status).toBe("committing");
    const job = await runImportCommit(batchId);
    expect(job.status, job.lastError ?? "").toBe("succeeded");
    return hr.get<Results>(`${CORE_HR}/imports/${batchId}/results`);
  };

  // Shared state between the ordered steps.
  const entities: Record<"north" | "south", Ref> = { north: { id: "", name: "" }, south: { id: "", name: "" } };
  const branches: Record<"n1" | "n2" | "s1", Ref & { legalEntityId: string }> = {
    n1: { id: "", name: "", legalEntityId: "" },
    n2: { id: "", name: "", legalEntityId: "" },
    s1: { id: "", name: "", legalEntityId: "" },
  };
  const departments: Ref[] = [];
  const designations: Record<"lead" | "associate" | "senior", Ref> = {
    lead: { id: "", name: "" },
    associate: { id: "", name: "" },
    senior: { id: "", name: "" },
  };
  let employeeHeaders: string[] = [];
  let historyHeaders: string[] = [];
  const validRows: EmployeeRow[] = [];
  const expectedBad = new Map<number, Expectation>();
  const pans: string[] = [];
  let employeeCsv = "";
  let employeeBatchId = "";
  let historyBatchId = "";
  let employeesBefore = 0;
  const codeToId = new Map<string, string>();
  const promoted: string[] = [];
  const crossEntityTransfers: string[] = [];
  let historyValidCount = 0;
  let scopedUser: TestUser;
  let publishedPolicy: PolicyVersionItem;

  // The upload enqueues the validation job; run it here as the worker would (see bulk-import-export for the rationale).
  const upload = async (kind: "employees" | "employment_history", csv: string, fileName: string): Promise<Response> => {
    const response = await fetch(`${server.baseUrl}${CORE_HR}/imports?kind=${kind}`, {
      method: "POST",
      headers: { cookie: hrCookie, "content-type": "text/csv", "x-file-name": fileName },
      body: csv,
    });
    if (response.status === 201) await runImportValidation(((await response.clone().json()) as { batchId: string }).batchId);
    return response;
  };

  const headersFromTemplate = (template: string): string[] => {
    const rows = parseCsv(template).filter((row) => !row[0]!.startsWith("#"));
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ name: `Acceptance Holdings ${Date.now()}` });
    // The HR Admin runs the import, history and policy; the Super Admin assigns roles (role:assign is theirs).
    hrUser = (await createUser(tenant, Role.Hr)).user;
    adminUser = (await createUser(tenant, Role.TenantAdmin)).user;
    hrCookie = tokenFor(hrUser).cookie;
    hr = createClient(server.baseUrl, tokenFor(hrUser));
    admin = createClient(server.baseUrl, tokenFor(adminUser));
  });

  afterAll(async () => {
    console.log(`PHASE1_ACCEPTANCE_EVIDENCE ${JSON.stringify({ tenantId: tenant?.id, timingsMs: timings, ...evidence }, null, 2)}`);
    await server?.close();
    await cleanupCreated();
  });

  it("step 1 — sets up 2 legal entities, 3 branches, departments and designations through the API (org setup)", async () => {
    await timed("1_org_setup", async () => {
      const marker = tenant.marker;
      for (const [key, name] of [["north", `Synthetic North Pvt Ltd ${marker}`], ["south", `Synthetic South Pvt Ltd ${marker}`]] as const) {
        const response = await hr.post<Item<Ref>>(`${CORE_HR}/legal-entities`, { name, legalName: `${name} (synthetic)`, fiscalYearStartMonth: 4 });
        expect(response.status, response.text).toBe(201);
        entities[key] = { id: response.body.item.id, name };
      }
      const branchSpecs = [
        ["n1", `Alpha Branch ${marker}`, entities.north.id, "ALPHA"],
        ["n2", `Beta Branch ${marker}`, entities.north.id, "BETA"],
        ["s1", `Gamma Branch ${marker}`, entities.south.id, "GAMMA"],
      ] as const;
      for (const [key, name, legalEntityId, code] of branchSpecs) {
        const response = await hr.post<Item<Ref & { legalEntity: Ref }>>(`${CORE_HR}/branches`, { name, code, address: "1 Synthetic Road", legalEntityId });
        expect(response.status, response.text).toBe(201);
        expect(response.body.item.legalEntity.id).toBe(legalEntityId);
        branches[key] = { id: response.body.item.id, name, legalEntityId };
      }
      for (const name of [`Engineering ${marker}`, `Operations ${marker}`, `Finance ${marker}`]) {
        const response = await hr.post<Item<Ref>>(`${CORE_HR}/departments`, { name });
        expect(response.status, response.text).toBe(201);
        departments.push({ id: response.body.item.id, name });
      }
      for (const [key, name] of [["lead", `Lead ${marker}`], ["associate", `Associate ${marker}`], ["senior", `Senior Associate ${marker}`]] as const) {
        const response = await hr.post<Item<Ref>>(`${CORE_HR}/designations`, { name });
        expect(response.status, response.text).toBe(201);
        designations[key] = { id: response.body.item.id, name };
      }
    });
    evidence.org = { legalEntitiesCreated: 2, branchesCreated: 3, departmentsCreated: departments.length, designationsCreated: 3 };
  });

  it("step 2 — reads the import templates and builds a synthetic 300-employee CSV with planted bad rows", async () => {
    await timed("2_templates_and_csv", async () => {
      const employeeTemplate = await hr.get(`${CORE_HR}/imports/templates/employees`);
      const historyTemplate = await hr.get(`${CORE_HR}/imports/templates/employment_history`);
      expect(employeeTemplate.status).toBe(200);
      expect(historyTemplate.status).toBe(200);
      // The tenant's own reference values are listed in the template notes.
      expect(employeeTemplate.text).toContain(branches.s1.name);
      employeeHeaders = headersFromTemplate(employeeTemplate.text);
      historyHeaders = headersFromTemplate(historyTemplate.text);
      expect(employeeHeaders).toEqual(["code", "name", "email", "phone", "joinedAt", "department", "designation", "legalEntity", "branch", "costCentre", "managerCode", "status", "pan"]);
    });

    // Valid rows: PA-0001 is the top of the tree; everyone else reports to floor((i-2)/4)+1, so the chain is 75 managers
    // deep in fan-out of 4. i % 3 decides the placement: 1 → North/Alpha, 2 → North/Beta, 0 → South/Gamma.
    const placement = (i: number) =>
      i % 3 === 1 ? { entity: entities.north, branch: branches.n1 } : i % 3 === 2 ? { entity: entities.north, branch: branches.n2 } : { entity: entities.south, branch: branches.s1 };
    for (let i = 1; i <= VALID_EMPLOYEES; i += 1) {
      const { entity, branch } = placement(i);
      const pan = i <= 20 ? `ZZACC${pad(i)}Z` : "";
      if (pan) pans.push(pan);
      validRows.push({
        code: `PA-${pad(i)}`,
        name: `Synthetic Person ${pad(i)}`,
        email: `synthetic.${pad(i)}@acceptance.example.test`,
        phone: `70000${pad(i, 5)}`,
        joinedAt: addDays("2022-01-03", i * 3),
        department: departments[i % 3]!.name,
        designation: i <= 75 ? designations.lead.name : designations.associate.name,
        legalEntity: entity.name,
        branch: branch.name,
        costCentre: "",
        managerCode: i === 1 ? "" : `PA-${pad(Math.floor((i - 2) / 4) + 1)}`,
        status: "active",
        pan,
      });
    }

    const base = (n: number): EmployeeRow => ({
      code: `BAD-${pad(n, 2)}`,
      name: `Synthetic Bad ${pad(n, 2)}`,
      email: `bad.${pad(n, 2)}@acceptance.example.test`,
      phone: `79999${pad(n, 5)}`,
      joinedAt: "2024-01-15",
      department: departments[0]!.name,
      designation: designations.associate.name,
      legalEntity: entities.north.name,
      branch: branches.n1.name,
      costCentre: "",
      managerCode: "",
      status: "active",
      pan: "",
    });
    const bad: Array<{ row: EmployeeRow; expect: Expectation }> = [
      { row: { ...base(1), name: "" }, expect: { label: "missing required name", columns: ["name"], reason: /Enter the employee/ } },
      { row: { ...base(2), joinedAt: "2023-02-30" }, expect: { label: "impossible date", columns: ["joinedAt"], reason: /valid date/ } },
      { row: { ...base(3), branch: "Atlantis Branch" }, expect: { label: "unknown branch", columns: ["branch"], reason: /Branch was not found/ } },
      { row: { ...base(4), branch: branches.s1.name }, expect: { label: "branch not in entity", columns: ["branch"], reason: /under the selected legal entity/ } },
      { row: { ...base(5), code: "BAD-DUP" }, expect: { label: "duplicate code in file (1/2)", columns: ["code"], reason: /code is duplicated/ } },
      { row: { ...base(6), code: "BAD-DUP" }, expect: { label: "duplicate code in file (2/2)", columns: ["code"], reason: /code is duplicated/ } },
      { row: { ...base(7), email: "shared.dup@acceptance.example.test" }, expect: { label: "duplicate email (1/2)", columns: ["email"], reason: /email is duplicated/ } },
      { row: { ...base(8), email: "shared.dup@acceptance.example.test" }, expect: { label: "duplicate email (2/2)", columns: ["email"], reason: /email is duplicated/ } },
      { row: { ...base(9), managerCode: "BAD-10" }, expect: { label: "manager cycle (1/2)", columns: ["managerCode"], reason: /cycle/ } },
      { row: { ...base(10), managerCode: "BAD-09" }, expect: { label: "manager cycle (2/2)", columns: ["managerCode"], reason: /cycle/ } },
      { row: { ...base(11), managerCode: "NOPE-9999" }, expect: { label: "unknown manager", columns: ["managerCode"], reason: /Manager code was not found/ } },
      { row: { ...base(12), pan: "NOT-A-PAN" }, expect: { label: "malformed PAN", columns: ["pan"], reason: /valid PAN/ } },
      { row: { ...base(13), legalEntity: "Ghost Entity Ltd", branch: "" }, expect: { label: "unknown legal entity", columns: ["legalEntity"], reason: /Legal entity was not found/ } },
      { row: { ...base(14), department: "Astrology" }, expect: { label: "unknown department", columns: ["department"], reason: /Department was not found/ } },
    ];

    // File order: valid rows in reverse (reports before their managers, so commit must order by dependency), with a bad
    // row dropped in after every 20th valid row.
    const fileRows: EmployeeRow[] = [];
    const reversed = [...validRows].reverse();
    let badIndex = 0;
    reversed.forEach((row, index) => {
      fileRows.push(row);
      if ((index + 1) % 20 === 0 && badIndex < bad.length) {
        const planted = bad[badIndex]!;
        fileRows.push(planted.row);
        expectedBad.set(fileRows.length + 1, planted.expect); // header is line 1, first data row is line 2
        badIndex += 1;
      }
    });
    expect(badIndex).toBe(bad.length);
    employeeCsv = toCsv(employeeHeaders, fileRows);
    evidence.employeeCsv = { dataRows: fileRows.length, validRowsPlanted: VALID_EMPLOYEES, badRowsPlanted: bad.length, bytes: Buffer.byteLength(employeeCsv), pansOnValidRows: pans.length };
  });

  it("step 3 — upload stages the file and the preview reports exactly the planted bad rows, committing nothing (AC-08)", async () => {
    employeesBefore = await ownerPrisma.employee.count({ where: { tenantId: tenant.id } });
    const uploaded = await timed("3a_upload", () => upload("employees", employeeCsv, "synthetic-employees.csv"));
    expect(uploaded.status).toBe(201);
    const batch = (await uploaded.json()) as { batchId: string; status: string; totalRows: number };
    expect(batch).toMatchObject({ status: "validating", totalRows: VALID_EMPLOYEES + expectedBad.size });
    employeeBatchId = batch.batchId;

    const preview = await timed("3b_preview", () => hr.get<Preview>(`${CORE_HR}/imports/${employeeBatchId}/preview`));
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body).toMatchObject({ status: "validated", totalRows: VALID_EMPLOYEES + expectedBad.size, validRows: VALID_EMPLOYEES, invalidRows: expectedBad.size });

    const byRow = new Map<number, Issue[]>();
    for (const issue of preview.body.issues) byRow.set(issue.rowNumber, [...(byRow.get(issue.rowNumber) ?? []), issue]);
    expect([...byRow.keys()].sort((a, b) => a - b)).toEqual([...expectedBad.keys()].sort((a, b) => a - b));
    for (const [rowNumber, expectation] of expectedBad) {
      const issues = byRow.get(rowNumber) ?? [];
      for (const column of expectation.columns) {
        expect(issues.some((issue) => issue.column === column && expectation.reason.test(issue.message)), `${expectation.label} at row ${rowNumber}: ${JSON.stringify(issues)}`).toBe(true);
      }
      for (const issue of issues) expect(issue.message.length, `row ${rowNumber} has a reason`).toBeGreaterThan(0);
    }
    expect(preview.text).not.toContain("NOT-A-PAN");
    for (const pan of pans) expect(preview.text).not.toContain(pan);
    // Nothing is committed by upload or preview.
    expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id } })).toBe(employeesBefore);

    // All-or-nothing (the default) refuses while any row is invalid (§6.1 exceptions).
    const blocked = await hr.post(`${CORE_HR}/imports/${employeeBatchId}/commit`, { mode: "all_or_nothing" });
    expect(blocked.status).toBe(409);
    expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id } })).toBe(employeesBefore);

    evidence.preview = {
      totalRows: preview.body.totalRows,
      validRows: preview.body.validRows,
      invalidRows: preview.body.invalidRows,
      issues: preview.body.issues.length,
      plantedRows: [...expectedBad].map(([rowNumber, e]) => `${rowNumber}:${e.label}`),
      allOrNothingStatus: blocked.status,
    };
  });

  it("step 4 — partial commit creates exactly 300 employees with the right entity/branch split and reconciles (PLT-009, R-06)", async () => {
    const committed = await timed("4a_commit_partial", () => commitViaJob(employeeBatchId, "partial"));
    expect(committed.status, committed.text).toBe(200);
    expect(committed.body).toMatchObject({ status: "committed", mode: "partial", importedRows: VALID_EMPLOYEES, skippedRows: expectedBad.size });
    expect(committed.body.created).toHaveLength(VALID_EMPLOYEES);
    for (const created of committed.body.created) codeToId.set(created.code, created.id);

    const counts = await timed("4b_db_reconciliation", async () => {
      const tenantTotal = await ownerPrisma.employee.count({ where: { tenantId: tenant.id } });
      const north = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, legalEntityId: entities.north.id } });
      const south = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, legalEntityId: entities.south.id } });
      const alpha = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, branchId: branches.n1.id } });
      const beta = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, branchId: branches.n2.id } });
      const gamma = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, branchId: branches.s1.id } });
      const withManager = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, code: { startsWith: "PA-" }, managerId: { not: null } } });
      const joins = await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, type: "join", employeeId: { in: [...codeToId.values()] } } });
      const statutory = await ownerPrisma.statutoryIdentifier.count({ where: { tenantId: tenant.id, type: "pan" } });
      const badLeaked = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, code: { startsWith: "BAD-" } } });
      return { tenantTotal, north, south, alpha, beta, gamma, withManager, joins, statutory, badLeaked };
    });
    expect(counts.tenantTotal - employeesBefore).toBe(VALID_EMPLOYEES);
    expect(counts).toMatchObject({ north: 200, south: 100, alpha: 100, beta: 100, gamma: 100, withManager: VALID_EMPLOYEES - 1, joins: VALID_EMPLOYEES, statutory: pans.length, badLeaked: 0 });

    // The hierarchy landed as written in the file.
    const sample = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: codeToId.get("PA-0300")! }, include: { manager: { select: { code: true } } } });
    expect(sample.manager?.code).toBe(`PA-${pad(Math.floor((300 - 2) / 4) + 1)}`);

    // Results, reconciliation CSV and error CSV agree with each other and with the database.
    const results = await hr.get<Results>(`${CORE_HR}/imports/${employeeBatchId}/results`);
    expect(results.status).toBe(200);
    expect(results.body).toMatchObject({ importedRows: VALID_EMPLOYEES, skippedRows: expectedBad.size });
    expect(results.body.skipped.map((row) => row.rowNumber).sort((a, b) => a - b)).toEqual([...expectedBad.keys()].sort((a, b) => a - b));

    const reconciliation = await hr.get(`${CORE_HR}/imports/${employeeBatchId}/reconciliation.csv`);
    expect(reconciliation.status).toBe(200);
    const recRows = parseCsv(reconciliation.text);
    const summary = recRows.find((row) => row[0] === "summary")!;
    expect(summary[4]).toBe(`status=committed; mode=partial; rows=${VALID_EMPLOYEES + expectedBad.size}; imported=${VALID_EMPLOYEES}; skipped=${expectedBad.size}`);
    const createdLines = recRows.filter((row) => row[0] === "created");
    expect(createdLines).toHaveLength(VALID_EMPLOYEES);
    expect(new Set(createdLines.map((row) => row[2]))).toEqual(new Set(validRows.map((row) => row.code)));
    const skippedRowNumbers = new Set(recRows.filter((row) => row[0] === "skipped").map((row) => Number(row[1])));
    expect([...skippedRowNumbers].sort((a, b) => a - b)).toEqual([...expectedBad.keys()].sort((a, b) => a - b));
    const nullCounts = Object.fromEntries(recRows.filter((row) => row[0] === "null_count").map((row) => [row[3]!, Number(row[4])]));
    expect(nullCounts).toMatchObject({ costCentre: VALID_EMPLOYEES + expectedBad.size, name: 1 });

    const errors = await hr.get(`${CORE_HR}/imports/${employeeBatchId}/errors.csv`);
    expect(errors.status).toBe(200);
    const errorRows = parseCsv(errors.text);
    const errorHeader = errorRows[0]!;
    expect(errorHeader).not.toContain("pan");
    const rowNumberIndex = errorHeader.indexOf("rowNumber");
    expect(new Set(errorRows.slice(1).map((row) => Number(row[rowNumberIndex])))).toEqual(new Set(expectedBad.keys()));
    expect(errors.text).toContain("Atlantis Branch"); // the original row travels with the reason
    for (const text of [errors.text, reconciliation.text, results.text]) {
      expect(text).not.toContain("NOT-A-PAN");
      for (const pan of pans) expect(text).not.toContain(pan);
    }

    evidence.commit = {
      importedRows: committed.body.importedRows,
      skippedRows: committed.body.skippedRows,
      newEmployeesInTenant: counts.tenantTotal - employeesBefore,
      split: { northEntity: counts.north, southEntity: counts.south, alphaBranch: counts.alpha, betaBranch: counts.beta, gammaBranch: counts.gamma },
      employeesWithManager: counts.withManager,
      joinEvents: counts.joins,
      panRecordsEncrypted: counts.statutory,
      reconciliationCreatedLines: createdLines.length,
      reconciliationSkippedRows: skippedRowNumbers.size,
      errorCsvDistinctRows: new Set(errorRows.slice(1).map((row) => row[rowNumberIndex])).size,
    };
  });

  it("step 5 — imports employment history (promotions, transfers, manager changes) and the as-of queries differ before/after (EMP-002)", async () => {
    const rows: Array<Record<string, string>> = [];
    const blank = Object.fromEntries(historyHeaders.map((header) => [header, ""]));
    // 20 promotions on 1 Apr 2025: Associate → Senior Associate.
    for (let i = 101; i <= 120; i += 1) {
      const code = `PA-${pad(i)}`;
      promoted.push(code);
      rows.push({ ...blank, employeeCode: code, eventType: "promotion", effectiveDate: "2025-04-01", fromDesignation: designations.associate.name, toDesignation: designations.senior.name, reason: "Annual promotion cycle" });
    }
    // Branch transfers inside North on 1 Jul 2025: Alpha → Beta.
    const alphaTransfers = Array.from({ length: 30 }, (_, k) => 121 + k).filter((i) => i % 3 === 1);
    for (const i of alphaTransfers) {
      rows.push({ ...blank, employeeCode: `PA-${pad(i)}`, eventType: "transfer", effectiveDate: "2025-07-01", fromBranch: branches.n1.name, toBranch: branches.n2.name, reason: "Branch rebalancing" });
    }
    // Cross-entity transfers on 1 Sep 2025: North/Alpha → South/Gamma.
    for (const i of Array.from({ length: 20 }, (_, k) => 151 + k).filter((n) => n % 3 === 1)) {
      const code = `PA-${pad(i)}`;
      crossEntityTransfers.push(code);
      rows.push({ ...blank, employeeCode: code, eventType: "transfer", effectiveDate: "2025-09-01", fromLegalEntity: entities.north.name, toLegalEntity: entities.south.name, fromBranch: branches.n1.name, toBranch: branches.s1.name, reason: "Entity restructuring" });
    }
    // Manager changes on 1 Oct 2025.
    for (let i = 200; i <= 204; i += 1) {
      rows.push({ ...blank, employeeCode: `PA-${pad(i)}`, eventType: "manager_change", effectiveDate: "2025-10-01", fromManagerCode: `PA-${pad(Math.floor((i - 2) / 4) + 1)}`, toManagerCode: "PA-0003", reason: "Team reorganisation" });
    }
    historyValidCount = rows.length;
    // Two planted bad history rows.
    rows.push({ ...blank, employeeCode: "PA-9999", eventType: "promotion", effectiveDate: "2025-04-01", toDesignation: designations.senior.name, reason: "Unknown person" });
    const badHistoryUnknown = rows.length + 1;
    rows.push({ ...blank, employeeCode: "PA-0300", eventType: "promotion", effectiveDate: "2021-01-01", toDesignation: designations.senior.name, reason: "Before joining" });
    const badHistoryBeforeJoin = rows.length + 1;

    const uploaded = await timed("5a_history_upload", () => upload("employment_history", toCsv(historyHeaders, rows), "synthetic-history.csv"));
    expect(uploaded.status).toBe(201);
    historyBatchId = ((await uploaded.json()) as { batchId: string }).batchId;
    const preview = await timed("5b_history_preview", () => hr.get<Preview>(`${CORE_HR}/imports/${historyBatchId}/preview`));
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body).toMatchObject({ validRows: historyValidCount, invalidRows: 2 });
    expect(preview.body.issues.some((issue) => issue.rowNumber === badHistoryUnknown && issue.column === "employeeCode")).toBe(true);
    expect(preview.body.issues.some((issue) => issue.rowNumber === badHistoryBeforeJoin && issue.column === "effectiveDate" && /before the employee joined/.test(issue.message))).toBe(true);

    const committed = await timed("5c_history_commit_partial", () => commitViaJob(historyBatchId, "partial"));
    expect(committed.status, committed.text).toBe(200);
    expect(committed.body).toMatchObject({ kind: "employment_history", status: "committed", importedRows: historyValidCount, skippedRows: 2 });

    const historyEmployeeIds = rows.slice(0, historyValidCount).map((row) => codeToId.get(row.employeeCode!)!);
    const nonJoinEvents = await ownerPrisma.employmentEvent.count({ where: { tenantId: tenant.id, employeeId: { in: historyEmployeeIds }, type: { not: "join" } } });
    expect(nonJoinEvents).toBe(historyValidCount);

    // Single-employee as-of: the promotion and the cross-entity transfer.
    const asOf = async (code: string, date: string) => {
      const response = await hr.get<Item<EmployeeListItem>>(`${CORE_HR}/employees/${codeToId.get(code)!}/as-of?date=${date}`);
      expect(response.status, response.text).toBe(200);
      return response.body.item;
    };
    const asOfChecks = await timed("5d_as_of_queries", async () => {
      const promotedBefore = await asOf(promoted[0]!, "2025-03-31");
      const promotedAfter = await asOf(promoted[0]!, "2025-04-01");
      const movedBefore = await asOf(crossEntityTransfers[0]!, "2025-08-31");
      const movedAfter = await asOf(crossEntityTransfers[0]!, "2025-09-01");
      const managerBefore = await asOf("PA-0200", "2025-09-30");
      const managerAfter = await asOf("PA-0200", "2025-10-01");
      // Directory as-of (the "as-of report"): South headcount before and after the restructuring.
      const southOn = async (date: string) => {
        const response = await hr.get<EmployeeListResponse>(`${CORE_HR}/employees?asOf=${date}&legalEntityId=${entities.south.id}&status=all&pageSize=100`);
        expect(response.status, response.text).toBe(200);
        return response.body.total;
      };
      return {
        promotedBefore,
        promotedAfter,
        movedBefore,
        movedAfter,
        managerBefore,
        managerAfter,
        southBefore: await southOn("2025-08-31"),
        southAfter: await southOn("2025-09-01"),
      };
    });
    expect(asOfChecks.promotedBefore.designation?.id).toBe(designations.associate.id);
    expect(asOfChecks.promotedAfter.designation?.id).toBe(designations.senior.id);
    expect(asOfChecks.movedBefore.legalEntity.id).toBe(entities.north.id);
    expect(asOfChecks.movedBefore.branch?.id).toBe(branches.n1.id);
    expect(asOfChecks.movedAfter.legalEntity.id).toBe(entities.south.id);
    expect(asOfChecks.movedAfter.branch?.id).toBe(branches.s1.id);
    expect(asOfChecks.managerBefore.manager?.id).toBe(codeToId.get("PA-0050"));
    expect(asOfChecks.managerAfter.manager?.id).toBe(codeToId.get("PA-0003"));
    expect(asOfChecks.southBefore).toBe(100);
    expect(asOfChecks.southAfter).toBe(100 + crossEntityTransfers.length);
    // Today's record reflects the applied history.
    const current = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: codeToId.get(promoted[0]!)! } });
    expect(current.designationId).toBe(designations.senior.id);

    evidence.history = {
      rowsInFile: rows.length,
      eventsImported: committed.body.importedRows,
      skipped: committed.body.skippedRows,
      byType: { promotion: promoted.length, branchTransfer: alphaTransfers.length, crossEntityTransfer: crossEntityTransfers.length, managerChange: 5 },
      asOf: {
        [`${promoted[0]} designation 2025-03-31 → 2025-04-01`]: `${asOfChecks.promotedBefore.designation?.name} → ${asOfChecks.promotedAfter.designation?.name}`,
        [`${crossEntityTransfers[0]} entity 2025-08-31 → 2025-09-01`]: `${asOfChecks.movedBefore.legalEntity.name} → ${asOfChecks.movedAfter.legalEntity.name}`,
        "PA-0200 manager 2025-09-30 → 2025-10-01": `${asOfChecks.managerBefore.manager?.name} → ${asOfChecks.managerAfter.manager?.name}`,
        "South entity headcount 2025-08-31 → 2025-09-01": `${asOfChecks.southBefore} → ${asOfChecks.southAfter}`,
      },
    };
  });

  it("step 6 — a role assigned to one legal entity limits the directory to that entity; the other entity is 404 (PLT-004, AC-01)", async () => {
    scopedUser = (await createUser(tenant, Role.Hr, { templates: [] })).user;
    const scoped = createClient(server.baseUrl, tokenFor(scopedUser));
    expect((await scoped.get(`${CORE_HR}/employees?pageSize=100&status=all`)).status).toBe(403); // no role yet

    const assigned = await timed("6a_role_assign", () =>
      admin.post<Item<{ id: string; roleCode: string }>>(`${SETTINGS}/users/${scopedUser.id}/roles`, {
        roleId: tenant.roleIds.hr_executive,
        scopeEntityId: entities.south.id,
        reason: "Phase 1 acceptance: HR executive for the South entity",
      }),
    );
    expect(assigned.status, assigned.text).toBe(201);

    const listed = await timed("6b_scoped_directory", async () => {
      const items: EmployeeListItem[] = [];
      let total = 0;
      for (let page = 1; page <= 5; page += 1) {
        const response = await scoped.get<EmployeeListResponse>(`${CORE_HR}/employees?pageSize=100&status=all&page=${page}`);
        expect(response.status, response.text).toBe(200);
        total = response.body.total;
        items.push(...response.body.items);
        if (items.length >= total) break;
      }
      return { items, total };
    });
    const southNow = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, legalEntityId: entities.south.id } });
    expect(listed.total).toBe(southNow);
    expect(listed.items).toHaveLength(southNow);
    expect(listed.items.every((item) => item.legalEntity.id === entities.south.id)).toBe(true);

    const northEmployee = codeToId.get("PA-0001")!; // North / Alpha
    const southEmployee = codeToId.get("PA-0003")!; // South / Gamma
    const outside = await scoped.get(`${CORE_HR}/employees/${northEmployee}`);
    const inside = await scoped.get(`${CORE_HR}/employees/${southEmployee}`);
    const outsideAsOf = await scoped.get(`${CORE_HR}/employees/${northEmployee}/as-of?date=2025-06-01`);
    expect(outside.status).toBe(404);
    expect(outsideAsOf.status).toBe(404);
    expect(inside.status).toBe(200);

    evidence.scope = { role: "hr_executive", scopeEntity: entities.south.name, visibleTotal: listed.total, southEmployeesInDb: southNow, otherEntityEmployeeStatus: outside.status, otherEntityAsOfStatus: outsideAsOf.status, ownEntityEmployeeStatus: inside.status };
  });

  it("step 7 — a policy version is drafted, published and becomes the effective version (PLT-007, HRO-002)", async () => {
    const type = "employee_id_format";
    const before = await hr.get<PolicyTypeDetail>(`${SETTINGS}/policies/${type}`);
    expect(before.status, before.text).toBe(200);
    expect(before.body.type.current).toBeNull();
    const today = before.body.today;

    const draft = await timed("7a_policy_draft", () =>
      hr.post<Item<PolicyVersionItem>>(`${SETTINGS}/policies/${type}/drafts`, {
        scopeType: "none",
        effectiveFrom: today,
        config: { schemaVersion: 1, prefix: "SYN", separator: "-", padLength: 5, startAt: 1001, allowManualCodes: true },
        changeReason: "Phase 1 acceptance: company employee ID format",
      }),
    );
    expect(draft.status, draft.text).toBe(201);
    expect(draft.body.item.status).toBe("draft");

    const published = await timed("7b_policy_publish", () => hr.post<Item<PolicyVersionItem>>(`${SETTINGS}/policies/versions/${draft.body.item.id}/publish`));
    expect(published.status, published.text).toBe(200);
    publishedPolicy = published.body.item;
    expect(publishedPolicy).toMatchObject({ status: "active", inForce: true, version: 1, effectiveFrom: today });

    const after = await hr.get<PolicyTypeDetail>(`${SETTINGS}/policies/${type}`);
    expect(after.status).toBe(200);
    expect(after.body.type.current?.id).toBe(publishedPolicy.id);
    expect(after.body.type.summary).toContain("SYN-01001");

    evidence.policy = { type, version: publishedPolicy.version, effectiveFrom: publishedPolicy.effectiveFrom, inForce: publishedPolicy.inForce, currentMatchesPublished: after.body.type.current?.id === publishedPolicy.id, summary: after.body.type.summary };
  });

  it("step 8 — the audit trail holds every step with the right tenant and actor, and no PAN anywhere in it (PLT-006, AC-02)", async () => {
    const audit = await timed("8_audit_checks", async () => {
      const rows = await ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id } });
      const of = (action: string, recordId?: string) => rows.filter((row) => row.action === action && (recordId === undefined || row.recordId === recordId));
      return { rows, of };
    });
    const { rows, of } = audit;
    const importedIds = new Set(codeToId.values());

    for (const batchId of [employeeBatchId, historyBatchId]) {
      const uploads = of("employee.import.upload", batchId);
      const commits = of("employee.import.commit", batchId);
      expect(uploads).toHaveLength(1);
      expect(commits).toHaveLength(1);
      expect(uploads[0]!.actorUserId).toBe(hrUser.id);
      expect(commits[0]!.actorUserId).toBe(hrUser.id);
    }
    expect(of("employee.import.commit", employeeBatchId)[0]!.diff).toMatchObject({ importedRows: { to: VALID_EMPLOYEES }, skippedRows: { to: expectedBad.size }, mode: { to: "partial" } });
    expect(of("employee.import.commit", historyBatchId)[0]!.diff).toMatchObject({ importedRows: { to: historyValidCount }, skippedRows: { to: 2 } });

    const creates = of("employee.create").filter((row) => importedIds.has(row.recordId));
    expect(creates).toHaveLength(VALID_EMPLOYEES);
    expect(creates.every((row) => row.actorUserId === hrUser.id)).toBe(true);
    expect(creates.every((row) => (row.diff as { source?: { to?: string } } | null)?.source?.to === "import")).toBe(true);

    const events = of("employee.event").filter((row) => importedIds.has(row.recordId));
    expect(events).toHaveLength(historyValidCount);
    expect(events.every((row) => row.actorUserId === hrUser.id)).toBe(true);

    const assignment = of("user_role.assign").filter((row) => row.actorUserId === adminUser.id);
    expect(assignment.length).toBeGreaterThanOrEqual(1);
    expect(assignment.some((row) => JSON.stringify(row).includes(scopedUser.id) && row.reason !== null)).toBe(true);

    const publish = of("policy.publish", publishedPolicy.id);
    expect(publish).toHaveLength(1);
    expect(publish[0]!.actorUserId).toBe(hrUser.id);

    // Every row is this tenant's (queried by tenant) and none carries a PAN, raw or normalised.
    const serialised = rows.map((row) => `${JSON.stringify(row.diff)} ${row.reason ?? ""}`).join("\n");
    for (const pan of [...pans, "NOT-A-PAN", "NOTAPAN"]) expect(serialised).not.toContain(pan);
    const statutoryAuditRows = rows.filter((row) => /statutory/i.test(row.action) || /statutory/i.test(row.recordType)).length;
    expect(await ownerPrisma.auditLog.count({ where: { recordId: { in: [employeeBatchId, historyBatchId] }, NOT: { tenantId: tenant.id } } })).toBe(0);

    const actionCounts: Record<string, number> = {};
    for (const row of rows) actionCounts[row.action] = (actionCounts[row.action] ?? 0) + 1;
    evidence.audit = {
      tenantAuditRows: rows.length,
      importUploads: of("employee.import.upload").length,
      importCommits: of("employee.import.commit").length,
      employeeCreateFromImport: creates.length,
      employmentEvents: events.length,
      roleAssignments: assignment.length,
      policyPublish: publish.length,
      statutoryAuditRows,
      panValuesFoundInAudit: 0,
      actionCounts,
    };
  });
});
