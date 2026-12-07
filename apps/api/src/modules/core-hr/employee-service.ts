import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";
import { openJoiningIfFuture } from "../onboarding/joining-service.js";
import {
  EmployeeStatus,
  OrgUnitStatus,
  type EmployeeInput,
  type EmployeeListItem,
  type EmployeeListQuery,
  type EmployeeListResponse,
  type EmployeeOptionsResponse,
  type EmployeeSortKey,
  type ManagerOption,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import type { Access } from "../../lib/access/rbac.js";
import { coversPlacement, ownRecordRefusal, resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { issueEmployeeCode, previewEmployeeCode, resolveCodeFormat, type CodeScope } from "./employee-code.js";
import { checkContactDuplicates, type AcknowledgedDuplicates } from "./employee-duplicates.js";
import { recordJoin } from "./employment-join.js";
import { lockOrgUnit } from "./org-structure-service.js";
import { csvLine } from "./import-csv.js";
import { assertInWorkforce, workforceWhere } from "../../lib/access/ownership.js";

/** `access` is the actor's resolved roles: a scoped writer (HR Executive, one department) may only touch their scope. */
export type MutationContext = { tenantId: string; actorUserId: string; access: Access; source?: "import" };

/** Who is asking, for the read paths: everything their roles grant, from which `employee:read` is resolved. */
export type ReadContext = { access: Access };

// The tx handed to a tenantTransaction callback, or the scoped client itself — both are tenant-scoped.
type Client = Pick<typeof tenantPrisma, "employee" | "department" | "designation" | "legalEntity" | "branch" | "costCentre">;

const REF_SELECT = { select: { id: true, name: true } } as const;
export const EMPLOYEE_INCLUDE = {
  department: REF_SELECT,
  designation: REF_SELECT,
  legalEntity: REF_SELECT,
  branch: REF_SELECT,
  costCentre: { select: { id: true, code: true, name: true } },
  manager: REF_SELECT,
} as const;

type EmployeeRow = Prisma.EmployeeGetPayload<{ include: typeof EMPLOYEE_INCLUDE }>;

const MANAGER_OPTION_LIMIT = 20;

const toDateOnly = (date: Date): string => date.toISOString().slice(0, 10);
const fromDateOnly = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

export const toItem = (row: EmployeeRow): EmployeeListItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  email: row.email,
  phone: row.phone,
  joinedAt: toDateOnly(row.joinedAt),
  status: row.status,
  department: row.department,
  designation: row.designation,
  legalEntity: row.legalEntity,
  branch: row.branch,
  costCentre: row.costCentre,
  manager: row.manager,
});

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/**
 * The employee ids the caller may see, or `null` for "everyone in the tenant": the union of what their
 * roles reach (the reporting chain, each assigned department/branch/entity, everything) — resolved
 * server-side from the verified session's user, never from anything the client sent. A grant that reaches
 * only the caller's own record sees nothing here; the routes refuse those roles before this point.
 */
export const visibleEmployeeIds = ({ access }: ReadContext): Promise<string[] | null> =>
  resolveVisibleEmployeeIds(access, "employee:read");

export const buildEmployeeWhere = (query: EmployeeListQuery, visibleIds: string[] | null): Prisma.EmployeeWhereInput => {
  const where: Prisma.EmployeeWhereInput = {};

  if (visibleIds) where.id = { in: visibleIds };
  if (query.status !== "all") where.status = query.status;
  if (query.departmentId) where.departmentId = query.departmentId;
  if (query.designationId) where.designationId = query.designationId;
  if (query.legalEntityId) where.legalEntityId = query.legalEntityId;
  if (query.branchId) where.branchId = query.branchId;
  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: "insensitive" } },
      { code: { contains: query.q, mode: "insensitive" } },
      { email: { contains: query.q, mode: "insensitive" } },
    ];
  }

  return where;
};

// A whitelist keyed by the shared sort enum: the client never names a column, so it can't sort by
// (or probe) anything outside this list. `id` is the tie-breaker that keeps paging stable.
export const buildEmployeeOrderBy = (
  sort: EmployeeSortKey,
  dir: "asc" | "desc",
): Prisma.EmployeeOrderByWithRelationInput[] => {
  const primary: Record<EmployeeSortKey, Prisma.EmployeeOrderByWithRelationInput> = {
    code: { code: dir },
    name: { name: dir },
    joinedAt: { joinedAt: dir },
    status: { status: dir },
    department: { department: { name: dir } },
    designation: { designation: { name: dir } },
    manager: { manager: { name: dir } },
  };
  return [primary[sort], { id: "asc" }];
};

export const listEmployees = async (query: EmployeeListQuery, ctx: ReadContext): Promise<EmployeeListResponse> => {
  const visibleIds = await visibleEmployeeIds(ctx);
  // Decision OWN-1: `visibleIds` already leaves out the owner's legacy record (resolveVisibleEmployeeIds).
  const where = buildEmployeeWhere(query, visibleIds);

  const [rows, total] = await Promise.all([
    tenantPrisma.employee.findMany({
      where,
      include: EMPLOYEE_INCLUDE,
      orderBy: buildEmployeeOrderBy(query.sort, query.dir),
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    tenantPrisma.employee.count({ where }),
  ]);

  return { items: rows.map(toItem), total, page: query.page, pageSize: query.pageSize };
};

/** CSV export intentionally contains only directory fields; protected record sections are never selected here. */
export const exportEmployeesCsv = async (
  query: EmployeeListQuery,
  ctx: ReadContext & { tenantId: string; actorUserId: string },
): Promise<{ csv: string; rowCount: number }> => {
  const visibleIds = await visibleEmployeeIds(ctx);
  // Decision OWN-1: `visibleIds` already leaves out the owner's legacy record (resolveVisibleEmployeeIds).
  const where = buildEmployeeWhere(query, visibleIds);
  const rows = await tenantPrisma.employee.findMany({
    where,
    include: EMPLOYEE_INCLUDE,
    orderBy: buildEmployeeOrderBy(query.sort, query.dir),
    take: 5_001,
  });
  if (rows.length > 5_000) throw new AppError(400, "VALIDATION_ERROR", "Narrow the filters to export no more than 5,000 employees.");

  const columns = ["code", "name", "email", "phone", "joinedAt", "status", "department", "designation", "legalEntity", "branch", "costCentre", "manager"] as const;
  const lines = [csvLine(columns)];
  for (const row of rows) {
    lines.push(csvLine([
      row.code,
      row.name,
      row.email,
      row.phone,
      toDateOnly(row.joinedAt),
      row.status,
      row.department?.name,
      row.designation?.name,
      row.legalEntity.name,
      row.branch?.name,
      row.costCentre?.code,
      row.manager?.name,
    ]));
  }
  await tenantTransaction(async (tx) => {
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee.export",
      recordType: "Employee",
      recordId: "bulk-export",
      diff: { rowCount: { from: 0, to: rows.length }, filters: { from: "", to: JSON.stringify({ status: query.status, departmentId: query.departmentId, legalEntityId: query.legalEntityId, branchId: query.branchId }) } },
    });
  });
  return { csv: `${lines.join("\r\n")}\r\n`, rowCount: rows.length };
};

/** 404 — not 403 — for an id outside the caller's reach, whether it's another tenant's or not a report. */
export const getEmployee = async (id: string, ctx: ReadContext): Promise<EmployeeListItem> => {
  const visibleIds = await visibleEmployeeIds(ctx);
  if (visibleIds && !visibleIds.includes(id)) throw notFound();
  // Decision OWN-1: the owner's legacy record is 404 for everyone, HR's company-wide reach included. Every section of the
  // record (personal, bank, statutory, documents, history, audit) is read after this check.
  await assertInWorkforce(tenantPrisma, id);

  const row = await tenantPrisma.employee.findUnique({ where: { id }, include: EMPLOYEE_INCLUDE });
  if (!row) throw notFound();
  return toItem(row);
};

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export const listEmployeeOptions = async (): Promise<EmployeeOptionsResponse> => {
  const [departments, designations, legalEntities, branches, costCentres] = await Promise.all([
    tenantPrisma.department.findMany({ select: { id: true, name: true } }),
    tenantPrisma.designation.findMany({ select: { id: true, name: true } }),
    tenantPrisma.legalEntity.findMany({ select: { id: true, name: true, status: true } }),
    tenantPrisma.branch.findMany({ select: { id: true, name: true, legalEntityId: true, status: true } }),
    tenantPrisma.costCentre.findMany({ select: { id: true, code: true, name: true, status: true } }),
  ]);
  const active = (status: OrgUnitStatus): boolean => status === OrgUnitStatus.Active;
  return {
    departments: departments.sort(byName),
    designations: designations.sort(byName),
    legalEntities: legalEntities.map(({ id, name, status }) => ({ id, name, active: active(status) })).sort(byName),
    branches: branches
      .map(({ id, name, legalEntityId, status }) => ({ id, name, legalEntityId, active: active(status) }))
      .sort(byName),
    costCentres: costCentres
      .map(({ id, code, name, status }) => ({ id, code, name, active: active(status) }))
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { sensitivity: "base" })),
  };
};

/** Type-ahead source for the reporting-manager select. Exited employees can't be newly chosen. */
export const searchManagerOptions = async (q: string): Promise<ManagerOption[]> => {
  const term = q.trim();
  return tenantPrisma.employee.findMany({
    where: {
      ...(await workforceWhere(tenantPrisma)),
      status: EmployeeStatus.Active,
      ...(term
        ? {
            OR: [
              { name: { contains: term, mode: "insensitive" } },
              { code: { contains: term, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    select: { id: true, code: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: MANAGER_OPTION_LIMIT,
  });
};

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Employee not found");

const fieldError = (field: keyof EmployeeInput, message: string): AppError =>
  new AppError(400, "VALIDATION_ERROR", message, field);

const codeTakenError = (code: string): AppError =>
  fieldError("code", `Code ${code} is already used in your company.`);

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

// Postgres aborts one of two SERIALIZABLE transactions whose reads and writes can't be ordered. Under
// the driver adapter it surfaces two ways: as P2034 when a statement inside the transaction conflicts,
// and as a bare DriverAdapterError (`TransactionWriteConflict`, Postgres 40001) when the conflict is
// only detected at COMMIT — confirmed live by racing two edits that would close a reporting loop.
export const isSerializationFailure = (err: unknown): boolean => {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code === "P2034";
  if (!(err instanceof Error) || typeof err.cause !== "object" || err.cause === null) return false;
  const cause = err.cause as { kind?: unknown; originalCode?: unknown };
  return cause.kind === "TransactionWriteConflict" || cause.originalCode === "40001";
};

const EDITABLE_FIELDS = [
  "code",
  "name",
  "email",
  "phone",
  "joinedAt",
  "departmentId",
  "designationId",
  "legalEntityId",
  "branchId",
  "costCentreId",
  "managerId",
  "status",
] as const satisfies readonly (keyof EmployeeInput)[];

/**
 * Changed only through an employment event (spec 35). The edit form still sends them, as they are, so a save that
 * leaves them alone passes; one that changes them is refused with a pointer to "Change job details".
 */
const HISTORY_FIELDS = ["legalEntityId", "branchId", "departmentId", "designationId", "managerId", "status"] as const satisfies readonly (keyof EmployeeInput)[];

/** The official employment fields. Nobody may change their own (see `ownRecordRefusal`). */
const OWN_OFFICIAL_FIELDS = ["code", "joinedAt", "status", ...HISTORY_FIELDS, "costCentreId"] as const satisfies readonly (keyof EmployeeInput)[];

const HISTORY_FIELD_MESSAGE ="Job details change with an effective date: use “Change job details” on the Job tab.";

/** The stored fields a save can change — the input without its duplicate acknowledgement, and with a resolved code. */
export type EmployeeValues = Omit<EmployeeInput, "acknowledgeDuplicate" | "duplicateReason" | "code"> & { code: string };

const snapshotOf = (row: EmployeeRow): EmployeeValues => ({
  code: row.code,
  name: row.name,
  email: row.email,
  phone: row.phone,
  joinedAt: toDateOnly(row.joinedAt),
  departmentId: row.departmentId,
  designationId: row.designationId,
  legalEntityId: row.legalEntityId,
  branchId: row.branchId,
  costCentreId: row.costCentreId,
  managerId: row.managerId,
  status: row.status,
});

/** Changed fields only, as `{ from, to }` pairs — what an `employee.update` audit row records. */
export const diffEmployee = (current: EmployeeValues, next: EmployeeValues): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of EDITABLE_FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// Case-insensitive like the org names: "acm-0142" next to "ACM-0142" is the same code to a human.
// The DB's @@unique([tenantId, code]) stays as the backstop for two requests passing this together.
const assertCodeAvailable = async (client: Client, code: string, excludeId?: string): Promise<void> => {
  const clash = await client.employee.findFirst({
    where: { code: { equals: code, mode: "insensitive" }, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
    select: { id: true },
  });
  if (clash) throw codeTakenError(code);
};

// Department and designation ids come from the client, so confirm they're this tenant's. The scoped
// client turns another tenant's id into null, which is reported the same as one that doesn't exist.
const assertOrgReferences = async (
  client: Client,
  ids: { departmentId?: string | null; designationId?: string | null },
): Promise<void> => {
  if (ids.departmentId) {
    const found = await client.department.findUnique({ where: { id: ids.departmentId }, select: { id: true } });
    if (!found) throw fieldError("departmentId", "Select a department from the list");
  }
  if (ids.designationId) {
    const found = await client.designation.findUnique({ where: { id: ids.designationId }, select: { id: true } });
    if (!found) throw fieldError("designationId", "Select a designation from the list");
  }
};

/**
 * Legal entity, branch and cost centre ids come from the client too, so confirm they are this tenant's
 * (the scoped client turns another tenant's id into null — reported as "not in the list", never as a
 * forbidden). `next` is the record's target state; `changed` says which of the three are being newly
 * assigned: those must be active (an employee already on a since-deactivated unit can still be edited
 * without moving), and a branch must belong to the chosen legal entity whenever either of the pair changes.
 * Each newly assigned unit is read under a FOR SHARE lock, which is what makes a concurrent deactivation
 * of the same unit wait — see lockOrgUnit.
 */
const assertOrgUnitReferences = async (
  tx: TenantTransactionClient,
  tenantId: string,
  next: Pick<EmployeeInput, "legalEntityId" | "branchId" | "costCentreId">,
  changed: { legalEntity: boolean; branch: boolean; costCentre: boolean },
): Promise<void> => {
  if (changed.legalEntity) {
    const status = await lockOrgUnit(tx, "LegalEntity", next.legalEntityId, tenantId, "SHARE");
    if (status === null) throw fieldError("legalEntityId", "Select a legal entity from the list");
    if (status !== OrgUnitStatus.Active) throw fieldError("legalEntityId", "That legal entity is inactive");
  }

  if (next.branchId && (changed.branch || changed.legalEntity)) {
    const branch = await tx.branch.findUnique({ where: { id: next.branchId }, select: { legalEntityId: true } });
    if (!branch) throw fieldError("branchId", "Select a branch from the list");
    if (branch.legalEntityId !== next.legalEntityId) {
      throw fieldError("branchId", "That branch belongs to a different legal entity");
    }
    if (changed.branch) {
      const status = await lockOrgUnit(tx, "Branch", next.branchId, tenantId, "SHARE");
      if (status !== OrgUnitStatus.Active) throw fieldError("branchId", "That branch is inactive");
    }
  }

  if (next.costCentreId && changed.costCentre) {
    const status = await lockOrgUnit(tx, "CostCentre", next.costCentreId, tenantId, "SHARE");
    if (status === null) throw fieldError("costCentreId", "Select a cost centre from the list");
    if (status !== OrgUnitStatus.Active) throw fieldError("costCentreId", "That cost centre is inactive");
  }
};

/**
 * `employeeId` is null while creating — a brand-new employee can't be anyone's ancestor yet, so only
 * existence is checked. On edit, walks up the chain from the proposed manager: reaching the employee
 * means the new link would close a loop (A→B→A, or any longer cycle).
 */
const assertManagerAllowed = async (client: Client, employeeId: string | null, managerId: string): Promise<void> => {
  if (employeeId && managerId === employeeId) {
    throw fieldError("managerId", "An employee can't be their own manager");
  }

  const seen = new Set<string>();
  let cursor: string | null = managerId;

  while (cursor) {
    if (employeeId && cursor === employeeId) {
      throw fieldError(
        "managerId",
        "That would create a reporting loop — this person already reports to this employee, directly or indirectly",
      );
    }
    // Malformed data that already loops must not turn this into an infinite walk.
    if (seen.has(cursor)) break;
    seen.add(cursor);

    const row: { managerId: string | null } | null = await client.employee.findUnique({
      where: { id: cursor },
      select: { managerId: true },
    });
    if (!row) {
      if (cursor === managerId) throw fieldError("managerId", "Select a reporting manager from the list");
      break;
    }
    cursor = row.managerId;
  }
};

const createDiff = (input: EmployeeValues): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of EDITABLE_FIELDS) {
    if (input[field] !== null) diff[field] = { from: null, to: input[field] };
  }
  return diff;
};

/** What an acknowledged duplicate adds to the audit row: the codes it was saved despite (the reason goes on the row). */
const duplicateDiff = (duplicates: AcknowledgedDuplicates): AuditDiff =>
  duplicates ? { duplicateOf: { from: null, to: duplicates.codes } } : {};

const manualCodeRefused = (): AppError =>
  fieldError("code", "Codes come from your company's employee ID format. Leave this empty to take the next one.");

/** The next code the format would give an employee placed here and joining then (spec 34). Nothing is reserved. */
export const previewCode = (tenantId: string, scope: CodeScope) =>
  tenantTransaction((tx) => previewEmployeeCode(tx, tenantId, scope));

/**
 * A scoped writer (`employee:write` at department/branch/entity) can only place someone inside their own
 * scope. It is their tenant's data, so this is a 403 about the request — not the 404 used for ids they
 * cannot see.
 */
const assertPlacementWritable = (
  ctx: MutationContext,
  placement: Parameters<typeof coversPlacement>[2],
  teamIds: readonly string[],
): void => {
  if (!coversPlacement(ctx.access, "employee:write", placement, teamIds)) {
    throw new AppError(403, "FORBIDDEN", "That placement is outside the part of the company you manage");
  }
};

const withoutAcknowledgement = ({
  acknowledgeDuplicate: _acknowledged,
  duplicateReason: _reason,
  ...values
}: EmployeeInput): Omit<EmployeeInput, "acknowledgeDuplicate" | "duplicateReason"> => values;

/**
 * The code a new employee gets: the one typed, if the `employee_id_format` policy in force for their entity, branch and
 * joining date allows typed codes (it does while no format is published), otherwise the next one of the format.
 */
const codeForNewEmployee = async (tx: TenantTransactionClient, input: EmployeeInput, tenantId: string): Promise<string> => {
  const format = await resolveCodeFormat(tx, tenantId, input);
  if (input.code) {
    if (!format.manualAllowed) throw manualCodeRefused();
    await assertCodeAvailable(tx, input.code);
    return input.code;
  }
  return issueEmployeeCode(tx, tenantId, format.format);
};

export const createEmployeeInTransaction = async (
  tx: TenantTransactionClient,
  input: EmployeeInput,
  ctx: MutationContext,
): Promise<EmployeeListItem> => {
  assertPlacementWritable(ctx, input, []);
  await assertOrgReferences(tx, input);
  await assertOrgUnitReferences(tx, ctx.tenantId, input, {
    legalEntity: true,
    branch: input.branchId !== null,
    costCentre: input.costCentreId !== null,
  });
  if (input.managerId) await assertManagerAllowed(tx, null, input.managerId);
  const duplicates = await checkContactDuplicates(tx, ctx.tenantId, { employeeId: null, phone: input.phone, emails: [input.email] }, input);
  const code = await codeForNewEmployee(tx, input, ctx.tenantId);
  const values: EmployeeValues = { ...withoutAcknowledgement(input), code };

  const created = await tx.employee.create({
    data: {
      tenantId: ctx.tenantId,
      code,
      name: input.name,
      email: input.email,
      phone: input.phone,
      joinedAt: fromDateOnly(input.joinedAt),
      status: input.status,
      departmentId: input.departmentId,
      designationId: input.designationId,
      legalEntityId: input.legalEntityId,
      branchId: input.branchId,
      costCentreId: input.costCentreId,
      managerId: input.managerId,
    },
    include: EMPLOYEE_INCLUDE,
  });
  await recordJoin(tx, {
    tenantId: ctx.tenantId,
    employeeId: created.id,
    joinedAt: input.joinedAt,
    values: {
      legalEntityId: input.legalEntityId,
      branchId: input.branchId,
      departmentId: input.departmentId,
      designationId: input.designationId,
      managerId: input.managerId,
      status: input.status,
    },
    actorUserId: ctx.actorUserId,
  });
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.actorUserId,
    action: "employee.create",
    recordType: "Employee",
    recordId: created.id,
    diff: { ...createDiff(values), ...duplicateDiff(duplicates), ...(ctx.source === "import" ? { source: { from: null, to: "import" } } : {}) },
    reason: duplicates?.reason,
  });
  // Spec 46: a joining date after today opens a joining (pre-joining access, joining form, joiner tasks). The same
  // transaction, so an employee never exists without it. Imported or added, the rule is the same.
  if (input.status === EmployeeStatus.Active) {
    await openJoiningIfFuture(tx, { tenantId: ctx.tenantId, employeeId: created.id, joiningDate: input.joinedAt, actorUserId: ctx.actorUserId });
  }
  return toItem(created);
};

export const createEmployee = async (input: EmployeeInput, ctx: MutationContext): Promise<EmployeeListItem> => {
  try {
    return await tenantTransaction((tx) => createEmployeeInTransaction(tx, input, ctx));
  } catch (err) {
    if (isUniqueViolation(err)) {
      // A typed code taken between the check and the insert. A generated one can only collide with a code typed into
      // another create at the same moment — nothing to fix on this form, so it is a retryable conflict.
      if (input.code) throw codeTakenError(input.code);
      throw new AppError(409, "CONFLICT", "Another employee was added at the same time with the same code. Try again.");
    }
    throw err;
  }
};

export const updateEmployee = async (
  id: string,
  input: EmployeeInput,
  ctx: MutationContext,
): Promise<EmployeeListItem> => {
  // Who the caller may edit; `null` is everyone. Read before the transaction opens, on its own connection.
  const writable = await resolveVisibleEmployeeIds(ctx.access, "employee:write");

  try {
    return await tenantTransaction(
      async (tx) => {
        // An id outside the caller's scope is a 404, like another tenant's.
        if (writable && !writable.includes(id)) throw notFound();

        // tenantPrisma adds tenantId to this lookup, so another tenant's id resolves to null → 404.
        const current = await tx.employee.findUnique({ where: { id }, include: EMPLOYEE_INCLUDE });
        if (!current) throw notFound();
        // PLT-004: a protected administrator's record is changed only by someone with authority over them.
        await assertMayChangeEmployeeAccount(tx, ctx, id);

        // An empty code keeps the stored one.
        const next: EmployeeValues = { ...withoutAcknowledgement(input), code: input.code ?? current.code };
        const diff = diffEmployee(snapshotOf(current), next);
        // Nothing changed: no write, no audit row.
        if (Object.keys(diff).length === 0) return toItem(current);
        // Own official record (job, cost centre, joining date, code, status): refused for one's own row, whatever the
        // grant reaches. Name and contact details on one's own row are unchanged by this rule.
        if (ctx.access.employeeId === id && OWN_OFFICIAL_FIELDS.some((field) => diff[field])) throw ownRecordRefusal();

        // The job fields and the status are the projection of the employment history (spec 35): they change only
        // through an effective-dated event, never by editing the record.
        const historyField = HISTORY_FIELDS.find((field) => diff[field]);
        if (historyField) throw fieldError(historyField, HISTORY_FIELD_MESSAGE);
        // Spec 46 (decision 46-2): a pre-joining employee's joining date is their `join` event, which is never edited.
        // Changing only the column would let the two disagree on when access opens and tasks fall due.
        if (diff.joinedAt) {
          const joining = await tx.employeeJoining.findUnique({ where: { employeeId: id }, select: { status: true } });
          if (joining?.status === "pending") {
            throw fieldError("joinedAt", "This joiner's joining date can't be edited while the joining is awaiting confirmation. Cancel the joining and add them again with the new date.");
          }
        }

        assertPlacementWritable(ctx, { id, ...input }, writable ?? []);
        if (diff.code) {
          // Changing a code is typing one: allowed only where the format in force allows typed codes.
          const format = await resolveCodeFormat(tx, ctx.tenantId, input);
          if (!format.manualAllowed) throw manualCodeRefused();
          await assertCodeAvailable(tx, next.code, id);
        }
        await assertOrgUnitReferences(tx, ctx.tenantId, input, { legalEntity: false, branch: false, costCentre: Boolean(diff.costCentreId) });
        const duplicates =
          diff.phone || diff.email
            ? await checkContactDuplicates(
                tx,
                ctx.tenantId,
                { employeeId: id, phone: diff.phone ? input.phone : null, emails: diff.email ? [input.email] : [] },
                input,
              )
            : null;

        const updated = await tx.employee.update({
          where: { id },
          data: {
            ...(diff.code ? { code: next.code } : {}),
            ...(diff.name ? { name: input.name } : {}),
            ...(diff.email ? { email: input.email } : {}),
            ...(diff.phone ? { phone: input.phone } : {}),
            ...(diff.joinedAt ? { joinedAt: fromDateOnly(input.joinedAt) } : {}),
            ...(diff.costCentreId ? { costCentreId: input.costCentreId } : {}),
          },
          include: EMPLOYEE_INCLUDE,
        });

        await writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.actorUserId,
          action: "employee.update",
          recordType: "Employee",
          recordId: id,
          diff: { ...diff, ...duplicateDiff(duplicates) },
          reason: duplicates?.reason,
        });

        return toItem(updated);
      },
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw codeTakenError(input.code ?? "");
    if (isSerializationFailure(err)) {
      throw new AppError(409, "CONFLICT", "This employee was changed at the same time by someone else. Try again.");
    }
    throw err;
  }
};
