import { createHash } from "node:crypto";
import {
  employeeInputSchema,
  employmentEventInputSchema,
  EmployeeStatus,
  normaliseStatutoryId,
  statutoryIdError,
  statutoryIdInputSchema,
  type EmployeeInput,
  type EmploymentEventInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { enqueue } from "../../jobs/enqueue.js";
import { notify } from "../../lib/notify/notify.js";
import { decryptField, encryptField, type EncryptedField } from "../../lib/field-protection/field-encryption.js";
import { fieldKeyProvider } from "../../lib/field-protection/field-encryption-provider.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { csvLine, parseImportCsv, type CsvDocument } from "./import-csv.js";
import { createEmployeeInTransaction, type MutationContext } from "./employee-service.js";
import { recordEmploymentEventInTransaction, type HistoryContext } from "./employment-history-service.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { loadTimelines } from "./employment-history-store.js";
import { projectionAsOf } from "./employment-timeline.js";
import { PROJECTION_SELECT, projectionOf } from "./employment-join.js";
import { hashField } from "../../lib/field-protection/field-encryption-provider.js";
import { requireStatutoryImportWrite, saveStatutoryIdInTransaction } from "./employee-record-service.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { resolveAccess } from "../../lib/access/access.js";
import { leaveRulesFor } from "../leave/rules-service.js";
import { OWN_LEAVE_MESSAGE } from "../leave/adjustment-service.js";
import { breaksOverdraftLimit, existingOpeningBalances, lockLeaveBalance, postLeaveLedger } from "../leave/ledger-service.js";
import type { LeaveRulesConfig } from "../../lib/policy/types/leave-rules.js";
import { dateOfIso, isoDateOf } from "../../lib/dates.js";

const EXPECTED_HEADERS = ["code", "name", "email", "phone", "joinedAt", "department", "designation", "legalEntity", "branch", "costCentre", "managerCode", "status"] as const;
const OPTIONAL_EMPLOYEE_HEADERS = ["pan"] as const;
const HISTORY_HEADERS = ["employeeCode", "eventType", "effectiveDate", "fromLegalEntity", "toLegalEntity", "fromBranch", "toBranch", "fromDepartment", "toDepartment", "fromDesignation", "toDesignation", "fromManagerCode", "toManagerCode", "reason"] as const;
const HISTORY_IMPORT_EVENT_TYPES = ["join", "transfer", "promotion", "confirmation", "designation_change", "manager_change", "exit"] as const;
const LEAVE_HEADERS = ["employeeCode", "leaveTypeCode", "balance", "asOfDate"] as const;
type ImportKind = "employees" | "employment_history" | "leave_opening_balance";

/** The row error for a change to one's own employment record (the same rule as the Job tab; `employment-history-service`). */
const OWN_RECORD_ROW_MESSAGE = "You cannot change your own employment record through an import. Another HR user must import this row.";
type ImportValues = Record<(typeof EXPECTED_HEADERS)[number], string> & Partial<Record<(typeof OPTIONAL_EMPLOYEE_HEADERS)[number], string>>;
type HistoryValues = Record<(typeof HISTORY_HEADERS)[number], string>;
type LeaveValues = Record<(typeof LEAVE_HEADERS)[number], string>;
/** The background job that commits a batch (spec 29); registered in `jobs/handlers.ts`. */
export const IMPORT_COMMIT_JOB_TYPE = "core-hr.import.commit";
/**
 * The commit transaction's time limit. A measured 300-row commit took about 9 s, so the 5,000-row cap needs a few
 * minutes; 8 minutes stays inside the job's 10-minute limit, so the transaction gives up (and rolls back) before the
 * queue does, and the handler sees the failure itself.
 */
export const IMPORT_COMMIT_TRANSACTION_TIMEOUT_MS = 8 * 60_000;
const IMPORT_COMMIT_TRANSACTION = { maxWait: 10_000, timeout: IMPORT_COMMIT_TRANSACTION_TIMEOUT_MS } as const;
/** The `core-hr.import.validate` job (spec 41 "validation as a job"; registered in `jobs/handlers.ts`). */
export const IMPORT_VALIDATE_JOB_TYPE = "core-hr.import.validate";
/**
 * Validation reads every staged row and the reference data in one transaction. Prisma's default interactive limit (5 s)
 * is too short for a 5,000-row file, so validation gets its own limit, sized from the measured run in
 * context/perf-baseline.md and still inside the job's time limit.
 */
export const IMPORT_VALIDATE_TRANSACTION_TIMEOUT_MS = 4 * 60_000;
const IMPORT_VALIDATE_TRANSACTION = { maxWait: 10_000, timeout: IMPORT_VALIDATE_TRANSACTION_TIMEOUT_MS } as const;

export type ImportCommitMode = "all_or_nothing" | "partial";

export type ImportIssue = { rowNumber: number; column: string; message: string };
export type ImportPreview = {
  batchId: string;
  status: "validated";
  totalRows: number;
  validRows: number;
  invalidRows: number;
  warnings: string[];
  issues: ImportIssue[];
};

const ctxFor = (tenantId: string) => ({ table: "ImportRow", column: "encryptedData", tenantId });
const invalid = (message: string): AppError => new AppError(400, "VALIDATION_ERROR", message);
const normalize = (value: string): string => value.trim().toLocaleLowerCase("en-US");
const decryptRow = (tenantId: string, value: Prisma.JsonValue): ImportValues => {
  try {
    return JSON.parse(decryptField(value as unknown as EncryptedField, ctxFor(tenantId), fieldKeyProvider)) as ImportValues;
  } catch {
    throw new Error("A staged import row could not be decrypted.");
  }
};

const headersFor = (kind: ImportKind): readonly string[] => kind === "employees" ? [...EXPECTED_HEADERS, ...OPTIONAL_EMPLOYEE_HEADERS] : kind === "employment_history" ? HISTORY_HEADERS : LEAVE_HEADERS;

const assertHeaders = (csv: CsvDocument, kind: ImportKind): void => {
  const required = kind === "employees" ? EXPECTED_HEADERS : kind === "employment_history" ? HISTORY_HEADERS : LEAVE_HEADERS;
  const expected = new Set<string>(headersFor(kind));
  const missing = required.filter((header) => !csv.headers.includes(header));
  const unexpected = csv.headers.filter((header) => !expected.has(header));
  if (missing.length || unexpected.length) {
    throw invalid([
      ...(missing.length ? [`Missing required columns: ${missing.join(", ")}.`] : []),
      ...(unexpected.length ? [`Unknown columns: ${unexpected.join(", ")}.`] : []),
    ].join(" "));
  }
};

export const uploadCsv = async (
  buffer: Buffer,
  filename: string,
  kind: ImportKind,
  ctx: { tenantId: string; userId: string },
): Promise<{ batchId: string; status: string; totalRows: number; warnings: string[] }> => {
  const csv = parseImportCsv(buffer);
  assertHeaders(csv, kind);
  const digest = createHash("sha256").update(buffer).digest("hex");
  const nullCounts = Object.fromEntries(csv.headers.map((header) => [header, csv.rows.filter(({ values }) => !values[header]?.trim()).length]));
  const safeName = filename.replace(/[\\/\x00-\x1f\x7f]/g, "_").slice(0, 120) || "employees.csv";
  return tenantTransaction(async (tx) => {
    // `validating` from the start: the validation job is enqueued in this same transaction, so the job exists exactly
    // when the batch says it is validating (nothing is validated synchronously during the upload request).
    const batch = await tx.importBatch.create({
      data: {
        tenantId: ctx.tenantId,
        uploadedBy: ctx.userId,
        kind,
        fileName: safeName,
        fileHash: digest,
        totalRows: csv.rows.length,
        nullCounts,
        status: "validating",
      },
    });
    if (csv.rows.length) {
      await tx.importRow.createMany({
        data: csv.rows.map(({ rowNumber, values }) => ({
          tenantId: ctx.tenantId,
          batchId: batch.id,
          rowNumber,
          encryptedData: encryptField(JSON.stringify(values), ctxFor(ctx.tenantId), fieldKeyProvider) as unknown as Prisma.InputJsonValue,
          status: "valid",
        })),
      });
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "employee.import.upload",
      recordType: "ImportBatch",
      recordId: batch.id,
      diff: { rowCount: { from: 0, to: csv.rows.length }, fileHash: { from: "", to: digest } },
    });
    await enqueue(tx, {
      type: IMPORT_VALIDATE_JOB_TYPE,
      tenantId: ctx.tenantId,
      payload: { batchId: batch.id },
      idempotencyKey: `import-validate:${batch.id}`,
    });
    return { batchId: batch.id, status: batch.status, totalRows: csv.rows.length, warnings: csv.warnings };
  });
};

export const uploadEmployeeCsv = (buffer: Buffer, filename: string, ctx: { tenantId: string; userId: string }) => uploadCsv(buffer, filename, "employees", ctx);

export const getImportTemplate = async (kind: ImportKind): Promise<string> => {
  const headers = headersFor(kind);
  const [departments, designations, entities, branches, centres] = await Promise.all([
    tenantPrisma.department.findMany({ select: { name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.designation.findMany({ select: { name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.legalEntity.findMany({ select: { name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.branch.findMany({ select: { name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.costCentre.findMany({ select: { name: true, code: true }, orderBy: { code: "asc" } }),
  ]);
  const orgNotes = [
    `# Departments: ${departments.map(({ name }) => name).join(" | ")}`,
    `# Designations: ${designations.map(({ name }) => name).join(" | ")}`,
    `# Legal entities: ${entities.map(({ name }) => name).join(" | ")}`,
    `# Branches: ${branches.map(({ name }) => name).join(" | ")}`,
    `# Cost centres (code or name): ${centres.map(({ code, name }) => `${code} (${name})`).join(" | ")}`,
  ];
  const notes = kind === "leave_opening_balance"
    ? ["# Employee and leave type codes must exist in this company.", "# Balance uses the leave type's day or hour unit, with at most two decimals. Dates use YYYY-MM-DD."]
    : kind === "employees"
    ? [
        "# Required fields: name, joinedAt, legalEntity.",
        "# Dates use YYYY-MM-DD. status values: active, exited (blank defaults to active).",
        "# Optional protected field: pan; requires field:statutory_id:write permission.",
        ...orgNotes,
      ]
    : [
        `# Dates use YYYY-MM-DD. Event types: ${HISTORY_IMPORT_EVENT_TYPES.join(", ")}.`,
        "# Reference values are tenant-local names; manager codes are employee codes.",
        "# from* columns document the prior assignment; to* columns are applied. Leave unchanged and unused fields blank.",
        ...orgNotes,
      ];
  return `${[...notes.map((note) => csvLine([note])), csvLine(headers)].join("\r\n")}\r\n`;
};

const lookupByName = (refs: Array<{ id: string; name: string }>, name: string): string | null =>
  refs.find((ref) => normalize(ref.name) === normalize(name))?.id ?? null;

/**
 * A history row's `toBranch`: branch names are unique only within a legal entity, so the branch is looked up under the
 * row's `toLegalEntity`, else the employee's current one. History validation and commit both use this, so a commit
 * resolves exactly the branch its validation accepted (AC-08).
 */
const lookupHistoryBranch = (
  branches: Array<{ id: string; name: string; legalEntityId: string }>,
  name: string,
  legalEntityId: string | null | undefined,
): string | null => branches.find((ref) => normalize(ref.name) === normalize(name) && ref.legalEntityId === legalEntityId)?.id ?? null;

/** Batch states the validation job may run from; `validated` answers with the stored result (a rerun is harmless). */
const VALIDATABLE: readonly string[] = ["validating", "uploaded"];

export const previewEmployeeImport = async (batchId: string, tenantId: string): Promise<ImportPreview> =>
  tenantTransaction(async (tx) => {
    // Serialize validation runs for this batch (a retry or a duplicate job waits here, then sees `validated`).
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
    if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
    if (batch.kind !== "employees" || !VALIDATABLE.includes(batch.status)) {
      if (batch.status === "validated") {
        const issues = batch.rows.flatMap((row) => row.errors as unknown as ImportIssue[]);
        return { batchId, status: "validated", totalRows: batch.totalRows, validRows: batch.validRows, invalidRows: batch.invalidRows, warnings: [], issues };
      }
      throw new AppError(409, "CONFLICT", "This import batch cannot be previewed in its current state");
    }

    const [departments, designations, entities, branches, costCentres, employees] = await Promise.all([
      tx.department.findMany({ select: { id: true, name: true } }),
      tx.designation.findMany({ select: { id: true, name: true } }),
      tx.legalEntity.findMany({ select: { id: true, name: true } }),
      tx.branch.findMany({ select: { id: true, name: true, legalEntityId: true } }),
      tx.costCentre.findMany({ select: { id: true, name: true, code: true } }),
      tx.employee.findMany({ select: { id: true, code: true, email: true, phone: true } }),
    ]);
  const existingPanHashes = new Set((await tx.statutoryIdentifier.findMany({ where: { type: "pan" }, select: { valueHash: true } })).map((row) => row.valueHash));
    const staged = batch.rows.map((row) => ({ rowNumber: row.rowNumber, value: decryptRow(tenantId, row.encryptedData) }));
    const codeCounts = new Map<string, number>();
    const emailCounts = new Map<string, number>();
    const phoneCounts = new Map<string, number>();
    const panCounts = new Map<string, number>();
    const stagedCodes = new Set(staged.map((row) => normalize(row.value.code)).filter(Boolean));
    for (const { value } of staged) {
      for (const [map, raw] of [[codeCounts, value.code], [emailCounts, value.email], [phoneCounts, value.phone]] as const) {
        const key = normalize(raw);
        if (key) map.set(key, (map.get(key) ?? 0) + 1);
      }
      if (value.pan?.trim()) {
        const hash = hashField(normaliseStatutoryId(value.pan));
        panCounts.set(hash, (panCounts.get(hash) ?? 0) + 1);
      }
    }
    const existingCodes = new Set(employees.map((employee) => normalize(employee.code)));
    const existingEmails = new Set(employees.map((employee) => normalize(employee.email ?? "")));
    const existingPhones = new Set(employees.map((employee) => normalize(employee.phone ?? "")));
    const employeeByCode = new Map(employees.map((employee) => [normalize(employee.code), employee.id]));
    const validManagerCodes = new Set([...employeeByCode.keys(), ...stagedCodes]);
    const issues: ImportIssue[] = [];
    const validRows: number[] = [];
    const invalidRows: number[] = [];
    const errorsByRow = new Map<number, ImportIssue[]>();
    const addIssue = (rowNumber: number, column: string, message: string): void => {
      const issue = { rowNumber, column, message };
      issues.push(issue);
      errorsByRow.set(rowNumber, [...(errorsByRow.get(rowNumber) ?? []), issue]);
    };
    const managerEdges = new Map<string, { rowNumber: number; managerCode: string }>();

    for (const { rowNumber, value } of staged) {
      if (!value.name.trim()) addIssue(rowNumber, "name", "Enter the employee name.");
      if (!value.joinedAt.trim()) addIssue(rowNumber, "joinedAt", "Enter the joining date (YYYY-MM-DD).");
      if (!value.legalEntity.trim()) addIssue(rowNumber, "legalEntity", "Select a legal entity.");
      if (value.status && ![EmployeeStatus.Active, EmployeeStatus.Exited].includes(value.status as typeof EmployeeStatus.Active)) {
        addIssue(rowNumber, "status", "Use active or exited.");
      }
      const input = employeeInputSchema.safeParse({
        code: value.code || null,
        name: value.name,
        email: value.email || null,
        phone: value.phone || null,
        joinedAt: value.joinedAt,
        departmentId: value.department ? lookupByName(departments, value.department) : null,
        designationId: value.designation ? lookupByName(designations, value.designation) : null,
        legalEntityId: lookupByName(entities, value.legalEntity) ?? "",
        branchId: value.branch ? branches.find((branch) => normalize(branch.name) === normalize(value.branch) && branch.legalEntityId === lookupByName(entities, value.legalEntity))?.id ?? null : null,
        costCentreId: value.costCentre ? costCentres.find((centre) => normalize(centre.code) === normalize(value.costCentre) || normalize(centre.name) === normalize(value.costCentre))?.id ?? null : null,
        managerId: null,
        status: value.status || EmployeeStatus.Active,
        acknowledgeDuplicate: false,
        duplicateReason: null,
      });
      if (!input.success) for (const issue of input.error.issues) addIssue(rowNumber, String(issue.path[0] ?? "row"), issue.message);
      if (value.code && (codeCounts.get(normalize(value.code))! > 1 || existingCodes.has(normalize(value.code)))) addIssue(rowNumber, "code", "This employee code is duplicated in the file or already exists.");
      if (value.email && (emailCounts.get(normalize(value.email))! > 1 || existingEmails.has(normalize(value.email)))) addIssue(rowNumber, "email", "This email is duplicated in the file or already exists.");
      if (value.phone && (phoneCounts.get(normalize(value.phone))! > 1 || existingPhones.has(normalize(value.phone)))) addIssue(rowNumber, "phone", "This phone is duplicated in the file or already exists.");
      if (value.pan?.trim()) {
        const panInput = statutoryIdInputSchema.safeParse({ idNumber: value.pan });
        if (!panInput.success || statutoryIdError("pan", panInput.data.idNumber)) addIssue(rowNumber, "pan", "Enter a valid PAN.");
        else {
          const hash = hashField(panInput.data.idNumber);
          if (panCounts.get(hash)! > 1 || existingPanHashes.has(hash)) addIssue(rowNumber, "pan", "This PAN is duplicated in the file or already exists in this company.");
        }
      }
      if (value.department && !lookupByName(departments, value.department)) addIssue(rowNumber, "department", "Department was not found in this company.");
      if (value.designation && !lookupByName(designations, value.designation)) addIssue(rowNumber, "designation", "Designation was not found in this company.");
      if (value.legalEntity && !lookupByName(entities, value.legalEntity)) addIssue(rowNumber, "legalEntity", "Legal entity was not found in this company.");
      if (value.branch && !branches.some((branch) => normalize(branch.name) === normalize(value.branch) && branch.legalEntityId === lookupByName(entities, value.legalEntity))) addIssue(rowNumber, "branch", "Branch was not found under the selected legal entity.");
      if (value.costCentre && !costCentres.some((centre) => normalize(centre.code) === normalize(value.costCentre) || normalize(centre.name) === normalize(value.costCentre))) addIssue(rowNumber, "costCentre", "Cost centre was not found in this company.");
      if (value.managerCode) {
        if (!validManagerCodes.has(normalize(value.managerCode))) addIssue(rowNumber, "managerCode", "Manager code was not found in this company or this file.");
        managerEdges.set(normalize(value.code), { rowNumber, managerCode: normalize(value.managerCode) });
      }
    }
    for (const { rowNumber, value } of staged) {
      const seen = new Set<string>();
      let cursor = normalize(value.code);
      while (managerEdges.has(cursor)) {
        if (seen.has(cursor)) {
          addIssue(rowNumber, "managerCode", "Reporting managers in this file contain a cycle.");
          break;
        }
        seen.add(cursor);
        cursor = managerEdges.get(cursor)!.managerCode;
      }
    }
    for (const { rowNumber } of staged) (errorsByRow.has(rowNumber) ? invalidRows : validRows).push(rowNumber);
    await tx.importRow.updateMany({
      where: { tenantId, batchId },
      data: { status: "valid", errors: [] },
    });
    for (const [rowNumber, rowIssues] of errorsByRow) {
      await tx.importRow.update({ where: { tenantId_batchId_rowNumber: { tenantId, batchId, rowNumber } }, data: { status: "invalid", errors: rowIssues as unknown as Prisma.InputJsonValue } });
    }
    await tx.importBatch.update({
      where: { id: batchId },
      data: { status: "validated", validRows: validRows.length, invalidRows: invalidRows.length, validatedAt: new Date(), stateChangedAt: new Date() },
    });
    await writeValidationAudit(tx, batch, { validRows: validRows.length, invalidRows: invalidRows.length });
    return { batchId, status: "validated", totalRows: staged.length, validRows: validRows.length, invalidRows: invalidRows.length, warnings: [], issues };
  }, IMPORT_VALIDATE_TRANSACTION);

/** The validation outcome, audited with the uploader as actor (the job runs on the uploader's behalf). No row values. */
const writeValidationAudit = (
  tx: Parameters<typeof writeAudit>[0],
  batch: { id: string; tenantId: string; uploadedBy: string },
  counts: { validRows: number; invalidRows: number },
): Promise<void> =>
  writeAudit(tx, {
    tenantId: batch.tenantId,
    actorUserId: batch.uploadedBy,
    action: "employee.import.validate",
    recordType: "ImportBatch",
    recordId: batch.id,
    diff: { status: { from: "validating", to: "validated" }, validRows: { from: 0, to: counts.validRows }, invalidRows: { from: 0, to: counts.invalidRows } },
  });

export const previewHistoryImport = async (batchId: string, tenantId: string): Promise<ImportPreview> =>
  tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
    if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
    if (batch.kind !== "employment_history") throw new AppError(409, "CONFLICT", "This batch is not an employment-history import");
    if (batch.status === "validated") {
      const issues = batch.rows.flatMap((row) => row.errors as unknown as ImportIssue[]);
      return { batchId, status: "validated", totalRows: batch.totalRows, validRows: batch.validRows, invalidRows: batch.invalidRows, warnings: [], issues };
    }
    if (!VALIDATABLE.includes(batch.status)) throw new AppError(409, "CONFLICT", "This import batch cannot be previewed in its current state");

    const [employees, departments, designations, entities, branches] = await Promise.all([
      tx.employee.findMany({ select: { id: true, code: true, joinedAt: true, ...PROJECTION_SELECT } }),
      tx.department.findMany({ select: { id: true, name: true } }),
      tx.designation.findMany({ select: { id: true, name: true } }),
      tx.legalEntity.findMany({ select: { id: true, name: true } }),
      tx.branch.findMany({ select: { id: true, name: true, legalEntityId: true } }),
    ]);
    const employeeByCode = new Map(employees.map((employee) => [normalize(employee.code), employee]));
    const staged = batch.rows.map((row) => ({ rowNumber: row.rowNumber, value: decryptRow(tenantId, row.encryptedData) as unknown as HistoryValues }));
    const timelines = await loadTimelines(employees.map((employee) => employee.id));
    const issues: ImportIssue[] = [];
    const errorsByRow = new Map<number, ImportIssue[]>();
    const seenKeys = new Set<string>();
    const previousDateByEmployee = new Map<string, string>();
    const issue = (rowNumber: number, column: string, message: string): void => {
      const result = { rowNumber, column, message };
      issues.push(result);
      errorsByRow.set(rowNumber, [...(errorsByRow.get(rowNumber) ?? []), result]);
    };
    // The own-record rule (as on the Job tab) applies to the import too: the uploader's own job record is a row error.
    const uploader = await tx.user.findUnique({ where: { id: batch.uploadedBy }, select: { employeeId: true } });
    for (const { rowNumber, value } of staged) {
      const codeKey = normalize(value.employeeCode);
      const employee = employeeByCode.get(codeKey);
      if (!employee) issue(rowNumber, "employeeCode", "Employee code was not found in this company.");
      else if (uploader?.employeeId && employee.id === uploader.employeeId) issue(rowNumber, "employeeCode", OWN_RECORD_ROW_MESSAGE);
      const isEventType = (HISTORY_IMPORT_EVENT_TYPES as readonly string[]).includes(value.eventType);
      const eventType = value.eventType;
      const isJoin = eventType === "join";
      if (!isEventType) issue(rowNumber, "eventType", "Use a supported employment event type.");
      if (/^\d{4}-\d{2}-\d{2}$/.test(value.effectiveDate)) {
        const previousDate = previousDateByEmployee.get(codeKey);
        if (previousDate && value.effectiveDate < previousDate) issue(rowNumber, "effectiveDate", "Employment events for an employee must be listed in chronological order.");
        previousDateByEmployee.set(codeKey, value.effectiveDate);
      }
      if (isJoin && employee && employee.joinedAt.toISOString().slice(0, 10) !== value.effectiveDate) {
        issue(rowNumber, "effectiveDate", "A join event must use the employee's recorded joining date.");
      }
      if (employee && !isJoin && (timelines.get(employee.id) ?? []).some((event) => event.effectiveDate === value.effectiveDate)) {
        issue(rowNumber, "effectiveDate", "This employee already has an employment event on this date.");
      }
      const duplicateKey = `${codeKey}:${normalize(value.effectiveDate)}`;
      if (codeKey && seenKeys.has(duplicateKey)) issue(rowNumber, "effectiveDate", "This employee has more than one imported event on this date.");
      seenKeys.add(duplicateKey);
      if (employee && /^\d{4}-\d{2}-\d{2}$/.test(value.effectiveDate) && new Date(`${value.effectiveDate}T00:00:00.000Z`) < employee.joinedAt) {
        issue(rowNumber, "effectiveDate", "An event cannot take effect before the employee joined.");
      }
      if (employee && /^\d{4}-\d{2}-\d{2}$/.test(value.effectiveDate)) {
        const before = projectionAsOf(timelines.get(employee.id) ?? [], value.effectiveDate, projectionOf(employee));
        const fromChecks: Array<[keyof HistoryValues, string | null]> = [
          ["fromLegalEntity", entities.find((ref) => ref.id === before.legalEntityId)?.name ?? null],
          ["fromBranch", branches.find((ref) => ref.id === before.branchId)?.name ?? null],
          ["fromDepartment", departments.find((ref) => ref.id === before.departmentId)?.name ?? null],
          ["fromDesignation", designations.find((ref) => ref.id === before.designationId)?.name ?? null],
          ["fromManagerCode", employees.find((ref) => ref.id === before.managerId)?.code ?? null],
        ];
        for (const [column, actual] of fromChecks) {
          if (value[column] && normalize(value[column]) !== normalize(actual ?? "")) issue(rowNumber, column, "This prior value does not match the employee's assignment on the effective date.");
        }
      }
      const legalEntityId = value.toLegalEntity ? lookupByName(entities, value.toLegalEntity) : undefined;
      const changes: Record<string, string | null> = {};
      if (value.toLegalEntity) changes.legalEntityId = legalEntityId ?? null;
      if (value.toBranch) changes.branchId = lookupHistoryBranch(branches, value.toBranch, legalEntityId ?? employee?.legalEntityId);
      if (value.toDepartment) changes.departmentId = lookupByName(departments, value.toDepartment);
      if (value.toDesignation) changes.designationId = lookupByName(designations, value.toDesignation);
      if (value.toManagerCode) changes.managerId = employeeByCode.get(normalize(value.toManagerCode))?.id ?? null;
      if (value.toLegalEntity && !legalEntityId) issue(rowNumber, "toLegalEntity", "Legal entity was not found in this company.");
      if (value.toBranch && !changes.branchId) issue(rowNumber, "toBranch", "Branch was not found under the selected legal entity.");
      if (value.toDepartment && !changes.departmentId) issue(rowNumber, "toDepartment", "Department was not found in this company.");
      if (value.toDesignation && !changes.designationId) issue(rowNumber, "toDesignation", "Designation was not found in this company.");
      if (value.toManagerCode && !changes.managerId) issue(rowNumber, "toManagerCode", "Manager code was not found in this company.");
      const parsed = isJoin ? null : employmentEventInputSchema.safeParse({ type: eventType as EmploymentEventInput["type"], effectiveDate: value.effectiveDate, reason: value.reason, changes, applyFromNextOpenPeriod: false });
      if (parsed && !parsed.success) for (const err of parsed.error.issues) issue(rowNumber, String(err.path.join(".") || "row"), err.message);
      if (employee && eventType === "manager_change" && changes.managerId === employee.id) issue(rowNumber, "toManagerCode", "An employee cannot be their own manager.");
    }
    const validRows = batch.rows.length - errorsByRow.size;
    await tx.importRow.updateMany({ where: { tenantId, batchId }, data: { status: "valid", errors: [] } });
    for (const [rowNumber, rowIssues] of errorsByRow) {
      await tx.importRow.update({ where: { tenantId_batchId_rowNumber: { tenantId, batchId, rowNumber } }, data: { status: "invalid", errors: rowIssues as unknown as Prisma.InputJsonValue } });
    }
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "validated", validRows, invalidRows: errorsByRow.size, validatedAt: new Date(), stateChangedAt: new Date() } });
    await writeValidationAudit(tx, batch, { validRows, invalidRows: errorsByRow.size });
    return { batchId, status: "validated", totalRows: batch.totalRows, validRows, invalidRows: errorsByRow.size, warnings: [], issues };
  }, IMPORT_VALIDATE_TRANSACTION);

const LEAVE_INACTIVE_MESSAGE = "This leave type is inactive. Activate it before importing its balances.";
const LEAVE_OVERDRAFT_MESSAGE = "This balance is below the overdraft allowed for this leave type.";
/**
 * Opening balances obey the overdraft rule that manual adjustments obey (§6.7: no balance below zero unless the policy
 * allows it), on the as-of date and every later entry date (`breaksOverdraftLimit`). A positive row never breaks it.
 */
const breaksOverdraft = (db: TenantTransactionClient, employeeId: string, leaveTypeId: string, asOfDate: string, balance: string, rule: LeaveRulesConfig["rules"][number]) =>
  breaksOverdraftLimit(db, employeeId, leaveTypeId, asOfDate, balance, rule);
/**
 * One opening balance per employee and leave type, across batches (Spec 58; decision OB-1). A second one — the same CSV
 * uploaded again as a new batch, or another file — would add to the first and inflate the balance. The same as-of date
 * is the case the rule names; another date is refused too until the owner decides that case (OB-2), because allowing it
 * would add both openings. A correction is an audited balance adjustment. The check reads the ledger, never file names or
 * hashes, and the commit repeats it under `lockLeaveBalance`, so two batches committing at once cannot both post.
 */
const openingConflictMessage = (existing: { effectiveDate: Date }[], asOfDate: string): string | null => {
  if (!existing.length) return null;
  const sameDate = existing.find((entry) => isoDateOf(entry.effectiveDate) === asOfDate);
  return sameDate
    ? `An opening balance for this employee and leave type as of ${asOfDate} was already imported. Use a balance adjustment to correct it.`
    : `An opening balance for this employee and leave type was already imported as of ${isoDateOf(existing[0]!.effectiveDate)}. A second opening balance would add to it; use a balance adjustment instead.`;
};

export const previewLeaveOpeningImport = async (batchId: string, tenantId: string): Promise<ImportPreview> => {
  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  if (batch.kind !== "leave_opening_balance") throw new AppError(409, "CONFLICT", "This is not a leave opening balance import");
  if (batch.status === "validated") return { batchId, status: "validated", totalRows: batch.totalRows, validRows: batch.validRows,
    invalidRows: batch.invalidRows, warnings: [], issues: batch.rows.flatMap((row) => row.errors as unknown as ImportIssue[]) };
  if (!VALIDATABLE.includes(batch.status)) throw new AppError(409, "CONFLICT", "This batch cannot be previewed in its current state");
  const access = await resolveAccess(batch.uploadedBy);
  const writable = await resolveVisibleEmployeeIds(access, "leave:adjust");
  const writableSet = writable === null ? null : new Set(writable);
  const [employees, leaveTypes] = await Promise.all([
    tenantPrisma.employee.findMany({ select: { id: true, code: true } }),
    tenantPrisma.leaveType.findMany({ select: { id: true, code: true, status: true } }),
  ]);
  const employeeByCode = new Map(employees.map((employee) => [normalize(employee.code), employee]));
  const typeByCode = new Map(leaveTypes.map((type) => [normalize(type.code), type]));
  const errorsByRow = new Map<number, ImportIssue[]>();
  const issues: ImportIssue[] = [];
  const seen = new Set<string>();
  const issue = (rowNumber: number, column: string, message: string) => {
    const item = { rowNumber, column, message };
    issues.push(item);
    errorsByRow.set(rowNumber, [...(errorsByRow.get(rowNumber) ?? []), item]);
  };
  for (const row of batch.rows) {
    const value = decryptRow(tenantId, row.encryptedData) as unknown as LeaveValues;
    const employee = employeeByCode.get(normalize(value.employeeCode));
    const leaveType = typeByCode.get(normalize(value.leaveTypeCode));
    if (!employee) issue(row.rowNumber, "employeeCode", "Employee code was not found in this company.");
    else if (access.employeeId !== null && employee.id === access.employeeId) issue(row.rowNumber, "employeeCode", OWN_LEAVE_MESSAGE);
    else if (writableSet !== null && !writableSet.has(employee.id))
      issue(row.rowNumber, "employeeCode", "You cannot adjust this employee's leave balance.");
    if (!leaveType) issue(row.rowNumber, "leaveTypeCode", "Leave type code was not found in this company.");
    else if (leaveType.status !== "active") issue(row.rowNumber, "leaveTypeCode", LEAVE_INACTIVE_MESSAGE);
    if (!/^-?(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value.balance) || /^-?0(?:\.0{1,2})?$/.test(value.balance))
      issue(row.rowNumber, "balance", "Enter a nonzero balance with at most two decimals and five whole digits.");
    const date = dateOfIso(value.asOfDate);
    if (Number.isNaN(date.getTime()) || isoDateOf(date) !== value.asOfDate)
      issue(row.rowNumber, "asOfDate", "Use a valid YYYY-MM-DD date.");
    if (employee && leaveType) {
      const key = `${employee.id}:${leaveType.id}`;
      if (seen.has(key)) issue(row.rowNumber, "leaveTypeCode", "This employee and leave type appear more than once in the file.");
      seen.add(key);
      if (!Number.isNaN(date.getTime()) && isoDateOf(date) === value.asOfDate) {
        const conflict = openingConflictMessage(await existingOpeningBalances(tenantPrisma, employee.id, leaveType.id, batchId), value.asOfDate);
        if (conflict) issue(row.rowNumber, "asOfDate", conflict);
        if (leaveType.status === "active" && /^-?(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value.balance) && !/^-?0(?:\.0{1,2})?$/.test(value.balance)) {
          try {
            const policy = await leaveRulesFor(employee.id, leaveType.id, value.asOfDate);
            if (await breaksOverdraft(tenantPrisma, employee.id, leaveType.id, value.asOfDate, value.balance, policy.rule))
              issue(row.rowNumber, "balance", LEAVE_OVERDRAFT_MESSAGE);
          } catch (error) {
            if (error instanceof AppError) issue(row.rowNumber, "asOfDate", "No applicable leave policy exists for this employee, type and date.");
            else throw error;
          }
        }
      }
    }
  }
  return tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const current = await tx.importBatch.findUnique({ where: { id: batchId } });
    if (!current || !VALIDATABLE.includes(current.status)) throw new AppError(409, "CONFLICT", "This batch cannot be validated now");
    await tx.importRow.updateMany({ where: { batchId }, data: { status: "valid", errors: [] } });
    for (const [rowNumber, errors] of errorsByRow) await tx.importRow.update({
      where: { tenantId_batchId_rowNumber: { tenantId, batchId, rowNumber } },
      data: { status: "invalid", errors: errors as unknown as Prisma.InputJsonValue },
    });
    const validRows = batch.rows.length - errorsByRow.size;
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "validated", validRows, invalidRows: errorsByRow.size,
      validatedAt: new Date(), stateChangedAt: new Date() } });
    await writeValidationAudit(tx, batch, { validRows, invalidRows: errorsByRow.size });
    return { batchId, status: "validated" as const, totalRows: batch.totalRows, validRows, invalidRows: errorsByRow.size, warnings: [], issues };
  }, IMPORT_VALIDATE_TRANSACTION);
};

/** Runs validation for a batch. Called by the `core-hr.import.validate` job (and by tests), never by a request. */
export const previewImport = async (batchId: string, tenantId: string): Promise<ImportPreview> => {
  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: batchId }, select: { kind: true } });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  return batch.kind === "employees" ? previewEmployeeImport(batchId, tenantId)
    : batch.kind === "employment_history" ? previewHistoryImport(batchId, tenantId) : previewLeaveOpeningImport(batchId, tenantId);
};

/**
 * `GET /imports/:id/preview`: reads the validation result. A batch still `validating` answers `pending` (the page polls
 * the batch status and asks again); a validated batch answers its stored result; any other state is refused. A request
 * never runs validation itself, so the response time does not grow with the file.
 */
export const getImportPreview = async (
  batchId: string,
  tenantId: string,
): Promise<ImportPreview | { pending: true; batchId: string; status: "validating" }> => {
  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: batchId }, select: { status: true } });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  if (batch.status === "validating") return { pending: true, batchId, status: "validating" };
  if (batch.status !== "validated") throw new AppError(409, "CONFLICT", "This import batch cannot be previewed in its current state");
  return previewImport(batchId, tenantId);
};

export const getImportBatch = async (batchId: string) => {
  const batch = await tenantPrisma.importBatch.findUnique({
    where: { id: batchId },
    select: { id: true, uploadedBy: true, fileName: true, kind: true, status: true, mode: true, totalRows: true, validRows: true, invalidRows: true, importedRows: true, skippedRows: true, nullCounts: true, failureMessage: true, createdAt: true, validatedAt: true, committedAt: true },
  });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  return batch;
};

/**
 * A leave batch's imported balances are shown only for employees the viewer may adjust now: the uploader's scope can
 * narrow after the upload. `visible` is the viewer's scope (`null` = all). Omitted (`undefined`) means no scope was
 * given, so nothing is shown (fails closed). Employee batches are not filtered here.
 */
const inLeaveScope = (visible: readonly string[] | null | undefined) =>
  (employeeId: string | null | undefined): boolean =>
    visible === null || (visible !== undefined && employeeId != null && visible.includes(employeeId));

export const getImportBatchResults = async (batchId: string, visibleEmployeeIds?: readonly string[] | null) => {
  const batch = await tenantPrisma.importBatch.findUnique({
    where: { id: batchId },
    include: { rows: { where: { status: { in: ["imported", "skipped"] } }, orderBy: { rowNumber: "asc" } } },
  });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  const ids = batch.rows.flatMap((row) => row.employeeId ? [row.employeeId] : []);
  const employees = ids.length ? await tenantPrisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } }) : [];
  const openingEntries = batch.kind === "leave_opening_balance" ? (await tenantPrisma.leaveLedgerEntry.findMany({
    where: { kind: "opening", sourceType: "import_batch", sourceId: batchId },
    select: { idempotencyKey: true, employeeId: true, leaveType: { select: { code: true, unit: true } }, amount: true, effectiveDate: true },
  })).filter((entry) => inLeaveScope(visibleEmployeeIds)(entry.employeeId)) : [];
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  return {
    batchId,
    kind: batch.kind,
    status: batch.status,
    mode: batch.mode,
    totalRows: batch.totalRows,
    importedRows: batch.importedRows,
    skippedRows: batch.skippedRows,
    nullCounts: batch.nullCounts,
    created: batch.kind === "employees" ? employees : [],
    affectedEmployees: batch.kind === "employment_history" ? employees : [],
    openingBalances: openingEntries.map((entry) => ({ rowNumber: Number(entry.idempotencyKey.split(":").at(-1)),
      employeeCode: employeeById.get(entry.employeeId)?.code ?? "", leaveTypeCode: entry.leaveType.code,
      unit: entry.leaveType.unit, balance: entry.amount.toFixed(2), asOfDate: isoDateOf(entry.effectiveDate) })),
    skipped: batch.rows.filter((row) => row.status === "skipped").map((row) => ({ rowNumber: row.rowNumber, errors: row.errors })),
  };
};

export const exportImportErrorsCsv = async (batchId: string): Promise<{ csv: string; fileName: string }> => {
  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: batchId }, include: { rows: { where: { status: { in: ["invalid", "skipped"] } }, orderBy: { rowNumber: "asc" } } } });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  const sourceHeaders = headersFor(batch.kind).filter((header) => header !== "pan");
  const lines = [csvLine([...sourceHeaders, "rowNumber", "errorColumn", "error"])];
  for (const row of batch.rows) {
    const issues = (row.errors as unknown as ImportIssue[]) ?? [];
    let values: Record<string, string> = {};
    if (row.encryptedData !== null && typeof row.encryptedData === "object") {
      try { values = decryptRow(batch.tenantId, row.encryptedData) as unknown as Record<string, string>; } catch { values = {}; }
    }
    for (const issue of issues) lines.push(csvLine([...sourceHeaders.map((header) => values[header] ?? ""), issue.rowNumber, issue.column, issue.message]));
  }
  return { csv: `${lines.join("\r\n")}\r\n`, fileName: `import-errors-${batch.id}.csv` };
};

export const exportImportReconciliationCsv = async (batchId: string, visibleEmployeeIds?: readonly string[] | null): Promise<{ csv: string; fileName: string }> => {
  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: batchId }, include: { rows: { where: { status: { in: ["imported", "skipped"] } }, orderBy: { rowNumber: "asc" } } } });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  const visible = inLeaveScope(visibleEmployeeIds);
  const ids = batch.rows.flatMap((row) => row.employeeId ? [row.employeeId] : []);
  const employees = ids.length ? await tenantPrisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } }) : [];
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const lines = [csvLine(["recordType", "rowNumber", "employeeCode", "employeeName", "detail"])];
  const openingEntries = batch.kind === "leave_opening_balance" ? (await tenantPrisma.leaveLedgerEntry.findMany({
    where: { kind: "opening", sourceType: "import_batch", sourceId: batchId },
    select: { idempotencyKey: true, employeeId: true, leaveType: { select: { code: true, unit: true } }, amount: true, effectiveDate: true },
  })).filter((entry) => visible(entry.employeeId)) : [];
  const openingByRow = new Map(openingEntries.map((entry) => [Number(entry.idempotencyKey.split(":").at(-1)), entry]));
  lines.push(csvLine(["summary", "", "", "", `status=${batch.status}; mode=${batch.mode}; rows=${batch.totalRows}; imported=${batch.importedRows}; skipped=${batch.skippedRows}`]));
  const nullCounts = batch.nullCounts as Record<string, number>;
  for (const [column, count] of Object.entries(nullCounts)) lines.push(csvLine(["null_count", "", "", column, String(count)]));
  for (const row of batch.rows) {
    const employee = row.employeeId ? byId.get(row.employeeId) : undefined;
    // A leave row outside the viewer's current scope is left out entirely (no code, name or balance).
    if (batch.kind === "leave_opening_balance" && row.status === "imported" && !visible(row.employeeId)) continue;
    if (row.status === "imported") {
      const opening = openingByRow.get(row.rowNumber);
      lines.push(csvLine([batch.kind === "employees" ? "created" : batch.kind === "employment_history" ? "history_event" : "opening_balance",
        row.rowNumber, employee?.code ?? "", employee?.name ?? "", opening
          ? `${opening.leaveType.code}: ${opening.amount.toFixed(2)} ${opening.leaveType.unit} as of ${isoDateOf(opening.effectiveDate)}` : "committed"]));
    }
    else {
      const issues = (row.errors as unknown as ImportIssue[]) ?? [];
      for (const item of issues) lines.push(csvLine(["skipped", row.rowNumber, employee?.code ?? "", employee?.name ?? "", `${item.column}: ${item.message}`]));
    }
  }
  return { csv: `${lines.join("\r\n")}\r\n`, fileName: `import-reconciliation-${batch.id}.csv` };
};

/** Cancel an uncommitted batch and erase the staged employee payloads immediately. */
export const cancelEmployeeImport = async (batchId: string, ctx: MutationContext) =>
  tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
    if (batch.status !== "uploaded" && batch.status !== "validated") {
      throw new AppError(409, "CONFLICT", "Only an uncommitted import batch can be cancelled.");
    }
    await tx.importRow.updateMany({ where: { tenantId: ctx.tenantId, batchId }, data: { encryptedData: Prisma.JsonNull } });
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "cancelled", stateChangedAt: new Date() } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee.import.cancel",
      recordType: "ImportBatch",
      recordId: batchId,
      diff: { status: { from: batch.status, to: "cancelled" } },
    });
    return { batchId, status: "cancelled" as const };
  });

/** Staged valid rows of an employee batch carry a PAN: committing them needs the statutory-identifier write permission. */
const requirePanPermissionIfStaged = async (batchId: string, ctx: MutationContext): Promise<void> => {
  const stagedRows = await tenantPrisma.importRow.findMany({ where: { batchId, status: "valid" }, select: { encryptedData: true } });
  const includesPan = stagedRows.some((row) => Boolean(decryptRow(ctx.tenantId, row.encryptedData).pan?.trim()));
  if (includesPan) await requireStatutoryImportWrite(ctx);
};

/**
 * Runs an employee batch's commit (the `core-hr.import.commit` job). One transaction, all or nothing, with a time
 * limit sized for the 5,000-row cap. Returns null when the batch is no longer `committing` — a rerun of a job whose
 * commit already happened, or a batch that has since failed — so the job is safe to repeat.
 */
export const commitEmployeeImport = async (
  batchId: string,
  mode: ImportCommitMode,
  ctx: MutationContext,
) => {
  await requirePanPermissionIfStaged(batchId, ctx);
  return tenantTransaction(async (tx) => {
  // Serialize commits for this batch. The batch status is checked again under the row lock, preventing retries
  // and concurrent runs from creating its employees twice.
  await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
  const batch = await tx.importBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
  if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  if (batch.status !== "committing") return null;
  if (batch.kind !== "employees") throw new AppError(409, "CONFLICT", "This import batch is not ready to commit");
  let invalidRows = batch.rows.filter((row) => row.status === "invalid");
  if (mode === "all_or_nothing" && invalidRows.length > 0) {
    throw new AppError(409, "CONFLICT", "All rows must pass validation before an all-or-nothing import can commit.");
  }

  const [departments, designations, entities, branches, costCentres, existing] = await Promise.all([
    tx.department.findMany({ select: { id: true, name: true } }),
    tx.designation.findMany({ select: { id: true, name: true } }),
    tx.legalEntity.findMany({ select: { id: true, name: true } }),
    tx.branch.findMany({ select: { id: true, name: true, legalEntityId: true } }),
    tx.costCentre.findMany({ select: { id: true, name: true, code: true } }),
    tx.employee.findMany({ select: { id: true, code: true } }),
  ]);
  const rows = batch.rows.filter((row) => row.status === "valid").map((row) => ({ row, value: decryptRow(ctx.tenantId, row.encryptedData) }));
  // In partial mode, a row cannot be imported when its manager row was skipped. Propagate that
  // decision through the reporting chain so a manager dependency never turns a partial batch into
  // an unexplained all-or-nothing failure.
  if (mode === "partial" && invalidRows.length) {
    const invalidCodes = new Set(invalidRows.map((row) => normalize(decryptRow(ctx.tenantId, row.encryptedData).code)));
    const skippedForManager = new Map<number, ImportIssue>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const { row, value } of rows) {
        if (!skippedForManager.has(row.rowNumber) && value.managerCode && invalidCodes.has(normalize(value.managerCode))) {
          const issue = { rowNumber: row.rowNumber, column: "managerCode", message: "This row was skipped because its reporting manager was not imported." };
          skippedForManager.set(row.rowNumber, issue);
          invalidCodes.add(normalize(value.code));
          changed = true;
        }
      }
    }
    for (const { row } of rows) {
      const issue = skippedForManager.get(row.rowNumber);
      if (issue) {
        invalidRows.push(row);
        await tx.importRow.update({
          where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } },
          data: { status: "invalid", errors: [issue] as unknown as Prisma.InputJsonValue },
        });
      }
    }
  }
  const employeeIds = new Map(existing.map((employee) => [normalize(employee.code), employee.id]));
  const pending = [...rows];
  const skippedRowNumbers = new Set(invalidRows.map((row) => row.rowNumber));
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    if (skippedRowNumbers.has(pending[index]!.row.rowNumber)) pending.splice(index, 1);
  }
  const created: Array<{ id: string; code: string; name: string }> = [];
  while (pending.length) {
    const nextIndex = pending.findIndex(({ value }) => !value.managerCode || employeeIds.has(normalize(value.managerCode)));
    if (nextIndex < 0) throw new AppError(409, "CONFLICT", "Manager dependencies could not be resolved; review the preview and try again.");
    const { row, value } = pending.splice(nextIndex, 1)[0]!;
    const legalEntityId = lookupByName(entities, value.legalEntity);
    const inputResult = employeeInputSchema.safeParse({
      code: value.code || null,
      name: value.name,
      email: value.email || null,
      phone: value.phone || null,
      joinedAt: value.joinedAt,
      departmentId: value.department ? lookupByName(departments, value.department) : null,
      designationId: value.designation ? lookupByName(designations, value.designation) : null,
      legalEntityId: legalEntityId ?? "",
      branchId: value.branch ? branches.find((branch) => normalize(branch.name) === normalize(value.branch) && branch.legalEntityId === legalEntityId)?.id ?? null : null,
      costCentreId: value.costCentre ? costCentres.find((centre) => normalize(centre.code) === normalize(value.costCentre) || normalize(centre.name) === normalize(value.costCentre))?.id ?? null : null,
      managerId: value.managerCode ? employeeIds.get(normalize(value.managerCode)) ?? null : null,
      status: value.status || EmployeeStatus.Active,
      acknowledgeDuplicate: false,
      duplicateReason: null,
    });
    if (!inputResult.success) throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer passes employee validation.`);
    // Revalidate current database references and duplicates inside this transaction, not from the earlier preview.
    const employee = await createEmployeeInTransaction(tx, inputResult.data as EmployeeInput, { ...ctx, source: "import" });
    if (value.pan?.trim()) {
      await saveStatutoryIdInTransaction(tx, employee.id, "pan", statutoryIdInputSchema.parse({ idNumber: value.pan }), ctx);
    }
    employeeIds.set(normalize(value.code), employee.id);
    created.push({ id: employee.id, code: employee.code, name: employee.name });
    await tx.importRow.update({
      where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } },
      data: { status: "imported", employeeId: employee.id, encryptedData: Prisma.JsonNull },
    });
  }

  for (const row of invalidRows) {
    await tx.importRow.update({
      where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } },
      // Keep the skipped source row encrypted so the post-commit error CSV remains downloadable.
      // Successful rows are erased in this transaction; retention cleanup for skipped rows follows the approved policy.
      data: { status: "skipped" },
    });
  }
  await tx.importBatch.update({
    where: { id: batchId },
    data: {
      status: "committed",
      stateChangedAt: new Date(),
      mode,
      importedRows: created.length,
      skippedRows: invalidRows.length,
      committedAt: new Date(),
    },
  });
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.actorUserId,
    action: "employee.import.commit",
    recordType: "ImportBatch",
    recordId: batchId,
    diff: {
      importedRows: { from: 0, to: created.length },
      skippedRows: { from: 0, to: invalidRows.length },
      mode: { from: batch.mode, to: mode },
      fileHash: { from: "", to: batch.fileHash },
    },
  });
  return { batchId, kind: "employees" as const, status: "committed" as const, mode, totalRows: batch.totalRows, importedRows: created.length, skippedRows: invalidRows.length, created, affectedEmployees: [] };
  }, IMPORT_COMMIT_TRANSACTION);
};

/** Runs an employment-history batch's commit (the `core-hr.import.commit` job); null when it is no longer `committing`. */
export const commitHistoryImport = async (
  batchId: string,
  mode: ImportCommitMode,
  ctx: MutationContext,
) => {
  const writable = await resolveVisibleEmployeeIds(ctx.access, "employee:write");
  return tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
    if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
    if (batch.status !== "committing") return null;
    if (batch.kind !== "employment_history") throw new AppError(409, "CONFLICT", "This import batch is not ready to commit");
    const invalidRows = batch.rows.filter((row) => row.status === "invalid");
    if (mode === "all_or_nothing" && invalidRows.length) throw new AppError(409, "CONFLICT", "All rows must pass validation before an all-or-nothing import can commit.");
    const validRows = batch.rows.filter((row) => row.status === "valid").map((row) => ({ row, value: decryptRow(ctx.tenantId, row.encryptedData) as unknown as HistoryValues }));
    const references = await Promise.all([
      tx.employee.findMany({ select: { id: true, code: true, legalEntityId: true } }),
      tx.department.findMany({ select: { id: true, name: true } }),
      tx.designation.findMany({ select: { id: true, name: true } }),
      tx.legalEntity.findMany({ select: { id: true, name: true } }),
      tx.branch.findMany({ select: { id: true, name: true, legalEntityId: true } }),
    ]);
    const [employees, departments, designations, entities, branches] = references;
    const employeeIds = new Map(employees.map((employee) => [normalize(employee.code), employee.id]));
    // Read before any row is applied, as validation read them: the fallback entity for a row's branch lookup.
    const currentLegalEntity = new Map(employees.map((employee) => [employee.id, employee.legalEntityId]));
    const sorted = validRows.sort((a, b) => normalize(a.value.employeeCode).localeCompare(normalize(b.value.employeeCode)) || a.value.effectiveDate.localeCompare(b.value.effectiveDate) || a.row.rowNumber - b.row.rowNumber);
    // The committer's own job record is never written, whatever the file says. The commit checks it again, because
    // the committer can differ from the uploader. All-or-nothing refuses the batch; partial skips these rows, as with other row errors.
    const ownRows = sorted.filter(({ value }) => ctx.access.employeeId !== null && employeeIds.get(normalize(value.employeeCode)) === ctx.access.employeeId);
    if (ownRows.length && mode === "all_or_nothing") {
      throw new AppError(409, "CONFLICT", `Row ${ownRows[0]!.row.rowNumber}: ${OWN_RECORD_ROW_MESSAGE}`);
    }
    for (const { row } of ownRows) {
      await tx.importRow.update({
        where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } },
        data: { status: "invalid", errors: [{ rowNumber: row.rowNumber, column: "employeeCode", message: OWN_RECORD_ROW_MESSAGE }] as unknown as Prisma.InputJsonValue },
      });
      invalidRows.push(row);
    }
    const ordered = sorted.filter((item) => !ownRows.includes(item));
    const affected = new Set<string>();
    for (const { row, value } of ordered) {
      const employeeId = employeeIds.get(normalize(value.employeeCode));
      if (!employeeId) throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer resolves to an employee in this company.`);
      if (value.eventType === "join") {
        const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { joinedAt: true } });
        const join = await tx.employmentEvent.findFirst({ where: { employeeId, type: "join" }, orderBy: [{ createdAt: "desc" }] });
        if (!employee || !join || employee.joinedAt.toISOString().slice(0, 10) !== value.effectiveDate || join.effectiveDate.toISOString().slice(0, 10) !== value.effectiveDate) {
          throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer matches the employee's recorded join event.`);
        }
        affected.add(employeeId);
        await tx.importRow.update({ where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } }, data: { status: "imported", employeeId, encryptedData: Prisma.JsonNull } });
        continue;
      }
      const legalEntityId = value.toLegalEntity ? lookupByName(entities, value.toLegalEntity) : undefined;
      const managerId = value.toManagerCode ? employeeIds.get(normalize(value.toManagerCode)) ?? null : undefined;
      const changes: Record<string, string | null> = {};
      if (value.toLegalEntity) changes.legalEntityId = legalEntityId ?? null;
      if (value.toBranch) changes.branchId = lookupHistoryBranch(branches, value.toBranch, legalEntityId ?? currentLegalEntity.get(employeeId));
      if (value.toDepartment) changes.departmentId = lookupByName(departments, value.toDepartment);
      if (value.toDesignation) changes.designationId = lookupByName(designations, value.toDesignation);
      if (value.toManagerCode) changes.managerId = managerId ?? null;
      if (value.toBranch && !changes.branchId) throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer resolves its branch under the selected legal entity.`);
      if (value.toManagerCode && !managerId) throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer resolves its reporting manager.`);
      const parsed = employmentEventInputSchema.safeParse({
        type: value.eventType,
        effectiveDate: value.effectiveDate,
        reason: value.reason,
        changes,
        applyFromNextOpenPeriod: false,
      });
      if (!parsed.success) throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer passes employment-history validation.`);
      await recordEmploymentEventInTransaction(tx, employeeId, parsed.data, ctx as HistoryContext, writable);
      affected.add(employeeId);
      await tx.importRow.update({
        where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } },
        data: { status: "imported", employeeId, encryptedData: Prisma.JsonNull },
      });
    }
    for (const row of invalidRows) {
      await tx.importRow.update({
        where: { tenantId_batchId_rowNumber: { tenantId: ctx.tenantId, batchId, rowNumber: row.rowNumber } },
        // Keep skipped history source rows encrypted for the downloadable post-commit error report.
        data: { status: "skipped" },
      });
    }
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "committed", mode, importedRows: ordered.length, skippedRows: invalidRows.length, committedAt: new Date(), stateChangedAt: new Date() } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee.import.commit",
      recordType: "ImportBatch",
      recordId: batchId,
      diff: { importedRows: { from: 0, to: ordered.length }, skippedRows: { from: 0, to: invalidRows.length }, mode: { from: batch.mode, to: mode }, fileHash: { from: "", to: batch.fileHash } },
    });
    const affectedRows = affected.size ? await tx.employee.findMany({ where: { id: { in: [...affected] } }, select: { id: true, code: true, name: true } }) : [];
    return { batchId, kind: "employment_history" as const, status: "committed" as const, mode, totalRows: batch.totalRows, importedRows: ordered.length, skippedRows: invalidRows.length, created: [], affectedEmployees: affectedRows };
  }, IMPORT_COMMIT_TRANSACTION);
};

export const commitLeaveOpeningImport = async (batchId: string, mode: ImportCommitMode, ctx: MutationContext) =>
  tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: "asc" } } } });
    if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
    if (batch.status !== "committing") return null;
    if (batch.kind !== "leave_opening_balance") throw new AppError(409, "CONFLICT", "This is not a leave opening balance import");
    if (mode === "all_or_nothing" && batch.rows.some((row) => row.status === "invalid"))
      throw new AppError(409, "CONFLICT", "All rows must pass validation before an all-or-nothing import can commit.");
    // Sequential: one transaction connection (pg refuses overlapping queries on a client).
    const employees = await tx.employee.findMany({ select: { id: true, code: true } });
    const leaveTypes = await tx.leaveType.findMany({ select: { id: true, code: true, status: true } });
    const employeeByCode = new Map(employees.map((employee) => [normalize(employee.code), employee]));
    const typeByCode = new Map(leaveTypes.map((type) => [normalize(type.code), type]));
    let importedRows = 0;
    let skippedRows = 0;
    // Preview reports duplicate pairs, but the commit must enforce the same accounting invariant
    // even if staged row statuses are stale. This set belongs to the batch, not to other batches.
    const postedPairs = new Set<string>();
    for (const row of batch.rows) {
      if (row.status === "invalid") {
        skippedRows += 1;
        await tx.importRow.update({ where: { id: row.id }, data: { status: "skipped" } });
        continue;
      }
      const value = decryptRow(ctx.tenantId, row.encryptedData) as unknown as LeaveValues;
      const employee = employeeByCode.get(normalize(value.employeeCode));
      const leaveType = typeByCode.get(normalize(value.leaveTypeCode));
      const problems: ImportIssue[] = [];
      if (!employee || !await canReachEmployee(tx, ctx.access, "leave:adjust", employee.id))
        problems.push({ rowNumber: row.rowNumber, column: "employeeCode", message: "You cannot adjust this employee's leave balance." });
      else if (ctx.access.employeeId === employee.id)
        problems.push({ rowNumber: row.rowNumber, column: "employeeCode", message: OWN_LEAVE_MESSAGE });
      if (!leaveType) problems.push({ rowNumber: row.rowNumber, column: "leaveTypeCode", message: "Leave type code was not found in this company." });
      else if (leaveType.status !== "active") problems.push({ rowNumber: row.rowNumber, column: "leaveTypeCode", message: LEAVE_INACTIVE_MESSAGE });
      const pair = employee && leaveType ? `${employee.id}:${leaveType.id}` : null;
      if (pair && postedPairs.has(pair))
        problems.push({ rowNumber: row.rowNumber, column: "leaveTypeCode", message: "This employee and leave type appear more than once in the file." });
      if (!/^-?(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value.balance) || /^-?0(?:\.0{1,2})?$/.test(value.balance))
        problems.push({ rowNumber: row.rowNumber, column: "balance", message: "Enter a nonzero balance with at most two decimals and five whole digits." });
      const day = dateOfIso(value.asOfDate);
      if (Number.isNaN(day.getTime()) || isoDateOf(day) !== value.asOfDate)
        problems.push({ rowNumber: row.rowNumber, column: "asOfDate", message: "Use a valid YYYY-MM-DD date." });
      let policy: Awaited<ReturnType<typeof leaveRulesFor>> | null = null;
      if (employee && leaveType && problems.length === 0) {
        try { policy = await leaveRulesFor(employee.id, leaveType.id, value.asOfDate, tx); }
        catch (error) {
          if (error instanceof AppError) problems.push({ rowNumber: row.rowNumber, column: "asOfDate", message: "No applicable leave policy exists for this employee, type and date." });
          else throw error;
        }
      }
      if (policy && employee && leaveType) {
        // The ledger is read under the same lock that postLeaveLedger takes, so a concurrent adjustment, or another batch
        // posting an opening balance for this pair, cannot slip in between (READ COMMITTED: reads after the lock see it).
        await lockLeaveBalance(tx, employee.id, leaveType.id);
        const conflict = openingConflictMessage(await existingOpeningBalances(tx, employee.id, leaveType.id, batchId), value.asOfDate);
        if (conflict) problems.push({ rowNumber: row.rowNumber, column: "asOfDate", message: conflict });
        else if (await breaksOverdraft(tx, employee.id, leaveType.id, value.asOfDate, value.balance, policy.rule))
          problems.push({ rowNumber: row.rowNumber, column: "balance", message: LEAVE_OVERDRAFT_MESSAGE });
      }
      if (problems.length) {
        // Fixed text only (the failure summary never quotes row data); the row's reasons are in the preview.
        if (mode === "all_or_nothing") throw new AppError(409, "CONFLICT", `Row ${row.rowNumber} no longer passes leave validation.`);
        skippedRows += 1;
        await tx.importRow.update({ where: { id: row.id }, data: { status: "skipped", errors: problems as unknown as Prisma.InputJsonValue } });
        continue;
      }
      const key = `import:${batchId}:${row.rowNumber}`;
      await postLeaveLedger(tx, { employeeId: employee!.id, leaveTypeId: leaveType!.id, effectiveDate: value.asOfDate,
        amount: value.balance, kind: "opening", reason: `Opening balance import ${batchId}, row ${row.rowNumber}`,
        sourceType: "import_batch", sourceId: batchId, idempotencyKey: key,
        policyVersionId: policy!.policy.versionId, createdBy: ctx.actorUserId });
      postedPairs.add(pair!);
      importedRows += 1;
      await tx.importRow.update({ where: { id: row.id }, data: { status: "imported", employeeId: employee!.id, encryptedData: Prisma.JsonNull } });
    }
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "committed", stateChangedAt: new Date(), mode,
      importedRows, skippedRows, committedAt: new Date() } });
    await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action: "leave.opening_import.commit",
      recordType: "ImportBatch", recordId: batchId,
      diff: { importedRows: { from: 0, to: importedRows }, skippedRows: { from: 0, to: skippedRows },
        mode: { from: batch.mode, to: mode }, fileHash: { from: "", to: batch.fileHash } } });
    return { batchId, kind: "leave_opening_balance" as const, status: "committed" as const, mode,
      totalRows: batch.totalRows, importedRows, skippedRows };
  }, IMPORT_COMMIT_TRANSACTION);

/**
 * `POST /imports/:id/commit`: checks the batch can be committed, marks it `committing` and enqueues the commit job
 * in the same transaction, so the job exists exactly when the batch says it is committing. Nothing is imported
 * here — the job does it (spec 41 "Commit runs in a transaction (chunked job for large files)"); the page polls
 * `GET /imports/:id` until the batch is `committed` or `failed`. The checks that need no data (state, mode, PAN
 * permission) answer now; the job repeats every check under the batch lock.
 */
export const requestImportCommit = async (batchId: string, mode: ImportCommitMode, ctx: MutationContext) => {
  const found = await tenantPrisma.importBatch.findUnique({ where: { id: batchId }, select: { kind: true, status: true } });
  if (!found) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  if (found.kind === "employees" && found.status === "validated") await requirePanPermissionIfStaged(batchId, ctx);
  return tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new AppError(404, "NOT_FOUND", "Import batch not found");
    if (batch.status !== "validated") throw new AppError(409, "CONFLICT", "This import batch is not ready to commit");
    if (mode === "all_or_nothing" && batch.invalidRows > 0) {
      throw new AppError(409, "CONFLICT", "All rows must pass validation before an all-or-nothing import can commit.");
    }
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "committing", failureMessage: null, stateChangedAt: new Date() } });
    await enqueue(tx, {
      type: IMPORT_COMMIT_JOB_TYPE,
      tenantId: ctx.tenantId,
      payload: { batchId, mode, actorUserId: ctx.actorUserId },
      idempotencyKey: `import-commit:${batchId}`,
    });
    return { batchId, kind: batch.kind, status: "committing" as const, mode, totalRows: batch.totalRows };
  });
};

const KIND_LABEL: Record<ImportKind, string> = { employees: "Employee import", employment_history: "Employment history import", leave_opening_balance: "Leave opening balance import" };

/**
 * Ends a batch as `failed` (spec 41 "Failures") when its `from` state is still current: a `committing` batch (the commit
 * transaction rolled back, so nothing was committed) or a `validating` batch (nothing was validated). Only the batch changes. The summary is shown on the batch page and sent to the uploader as NT-24; the
 * caller writes it from fixed text and row numbers, never from row values. Staged rows are left as they are: they
 * are erased on commit or cancel, or by the staging-retention job once the failed batch is 30 days old
 * (`import-retention.ts`).
 * A batch no longer `committing` (already committed, failed or cancelled) is left alone, so this is safe to repeat.
 */
export const failImportBatch = async (batchId: string, summary: string, from: "committing" | "validating" = "committing"): Promise<boolean> =>
  tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId } });
    if (!batch || batch.status !== from) return false;
    await tx.importBatch.update({ where: { id: batchId }, data: { status: "failed", failureMessage: summary, stateChangedAt: new Date() } });
    await writeAudit(tx, {
      tenantId: batch.tenantId,
      actorUserId: SYSTEM_ACTOR,
      action: "employee.import.fail",
      recordType: "ImportBatch",
      recordId: batchId,
      diff: { status: { from, to: "failed" } },
    });
    await notify(tx, {
      tenantId: batch.tenantId,
      type: "NT-24",
      recipients: [batch.uploadedBy],
      data: { source: `${KIND_LABEL[batch.kind]} of ${batch.fileName}`, errorSummary: summary },
      link: `/core-hr/import?batch=${encodeURIComponent(batchId)}`,
    });
    return true;
  });
