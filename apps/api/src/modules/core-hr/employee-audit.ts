import {
  ACCOUNT_TYPE_LABELS,
  EMPLOYMENT_EVENT_LABELS,
  GENDER_LABELS,
  MARITAL_STATUS_LABELS,
  MONTH_NAMES,
  ROLE_LABELS,
  type AccountType,
  type EmployeeAuditChange,
  type EmployeeAuditResponse,
  type EmploymentEventType,
} from "@hrms/shared";
import { listTenantAuditLogs, SYSTEM_ACTOR } from "../../lib/audit.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { getEmployee, type ReadContext } from "./employee-service.js";

// An employee rarely has more than a handful of audit rows; this is a ceiling, not a page size. When
// it is hit the newest rows are kept, and `total` tells the UI that older ones were left out.
const AUDIT_LIMIT = 100;

const FIELD_LABELS: Record<string, string> = {
  code: "Employee code",
  name: "Name",
  email: "Email",
  phone: "Mobile",
  joinedAt: "Date of joining",
  departmentId: "Department",
  designationId: "Designation",
  legalEntityId: "Legal entity",
  branchId: "Branch",
  costCentreId: "Cost centre",
  managerId: "Reporting manager",
  status: "Status",
  // Not employee fields: the Settings audit log (spec 14) reuses this mapping for user and company rows.
  role: "Role",
  employeeId: "Linked employee",
  timezone: "Timezone",
  address: "Address",
  contactEmail: "Contact email",
  contactPhone: "Contact phone",
  // Legal entity, branch and cost centre rows (spec 24); `name`, `status` and `legalEntityId` reuse the labels above.
  legalName: "Legal name",
  fiscalYearStartMonth: "Fiscal year starts",
  // Role assignments and role definitions (spec 25/26).
  scopeEntityId: "Limited to legal entity",
  scopeBranchId: "Limited to branch",
  scopeDepartmentId: "Limited to department",
  basedOn: "Based on",
  // Cross-cutting audit rows (spec 28): `audit.export`, `sensitive.read`, `sensitive.denied`.
  filter: "Filters",
  rows: "Rows exported",
  group: "Field group",
  route: "Route",
  // Policy versions (spec 33).
  config: "Settings",
  version: "Version",
  scope: "Applies to",
  effectiveFrom: "Effective from",
  previousEffectiveTo: "Previous version ends",
  changeReason: "Reason",
  // The record's sections (spec 34). Protected values are stored as "[protected]" and shown as such.
  dateOfBirth: "Date of birth",
  gender: "Gender",
  personalEmail: "Personal email",
  maritalStatus: "Marital status",
  nationality: "Nationality",
  currentAddress: "Current address",
  permanentAddress: "Permanent address",
  education: "Education",
  emergencyContacts: "Emergency contacts",
  dependents: "Dependents",
  dependentCount: "Number of dependents",
  accountNumber: "Account number",
  ifsc: "IFSC",
  accountLast4: "Account ending",
  bankName: "Bank",
  holderName: "Account holder",
  accountId: "Bank account",
  identifier: "Identifier",
  idNumber: "Number",
  last4: "Number ending",
  expiresOn: "Expires on",
  duplicateOf: "Saved despite a possible duplicate of",
  // Employment history (spec 35). The job fields and `status` reuse the labels above.
  eventType: "Change",
  effectiveDate: "Effective date",
  requestedDate: "Date asked for",
  lockedPeriod: "Moved out of the locked period",
  events: "Changes now in force",
  dottedManagerId: "Dotted-line manager",
  effectiveTo: "Last day",
  // Add Employee wizard fields. Disability status is protected and its diff only ever holds "[protected]".
  fatherName: "Father's name",
  disabilityStatus: "Disability status",
  bankBranch: "Bank branch",
  bankBranchAddress: "Branch address",
  accountType: "Account type",
};

// `code` means the employee code on an Employee row but just "Code" on a branch or cost centre.
const LABEL_OVERRIDES: Record<string, Record<string, string>> = {
  Branch: { code: "Code" },
  CostCentre: { code: "Code" },
};

export type RawChange = { from: unknown; to: unknown };

/** Names for the ids an audit diff can hold, so a row reads "Production → Finance" rather than cuid → cuid. */
export type NameLookup = {
  departments: ReadonlyMap<string, string>;
  designations: ReadonlyMap<string, string>;
  employees: ReadonlyMap<string, string>;
  legalEntities: ReadonlyMap<string, string>;
  branches: ReadonlyMap<string, string>;
  costCentres: ReadonlyMap<string, string>;
  /** Role names by role code, for the role administration rows in the Settings audit log. */
  roles?: ReadonlyMap<string, string>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `AuditLog.diff` is free-form JSON; keep only entries shaped `{ from, to }` and ignore anything else. */
export const parseDiff = (value: unknown): Record<string, RawChange> => {
  if (!isRecord(value)) return {};
  const changes: Record<string, RawChange> = {};
  for (const [field, change] of Object.entries(value)) {
    if (isRecord(change) && "from" in change && "to" in change) changes[field] = { from: change.from, to: change.to };
  }
  return changes;
};

const formatDate = (isoDate: string): string => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

const capitalise = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

const describeObjectValue = (value: object): string => {
  if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
  const entries = Object.entries(value).filter(([, entry]) => entry !== null && entry !== undefined && entry !== "");
  return entries.length === 0 ? "none" : entries.map(([key, entry]) => `${key}: ${String(entry)}`).join(", ");
};

export const formatAuditValue = (field: string, value: unknown, names: NameLookup): string | null => {
  if (value === null || value === undefined || value === "") return null;
  // An address reads as one line: "12 MG Road, Bengaluru, Karnataka, 560001, India".
  if ((field === "currentAddress" || field === "permanentAddress") && isRecord(value)) {
    return Object.values(value).filter((part) => typeof part === "string" && part !== "").join(", ");
  }
  // A diff value can be an object (the filters an export was run with): "ip: 10.0.0.1, source: job", never "[object Object]".
  if (typeof value === "object") return describeObjectValue(value);
  const text = String(value);

  switch (field) {
    case "departmentId":
      return names.departments.get(text) ?? "Deleted department";
    case "designationId":
      return names.designations.get(text) ?? "Deleted designation";
    case "legalEntityId":
    case "scopeEntityId":
      return names.legalEntities.get(text) ?? "Unknown legal entity";
    case "branchId":
    case "scopeBranchId":
      return names.branches.get(text) ?? "Unknown branch";
    case "scopeDepartmentId":
      return names.departments.get(text) ?? "Deleted department";
    case "costCentreId":
      return names.costCentres.get(text) ?? "Unknown cost centre";
    case "fiscalYearStartMonth":
      return MONTH_NAMES[Number(text) - 1] ?? text;
    case "managerId":
    case "dottedManagerId":
    case "employeeId":
      return names.employees.get(text) ?? "Unknown employee";
    case "role":
      // A primary role ("hr") or, on a role assignment, a role code ("hr_admin") shown by the tenant's name for it.
      return ROLE_LABELS[text as keyof typeof ROLE_LABELS] ?? names.roles?.get(text) ?? text;
    case "basedOn":
      return names.roles?.get(text) ?? text;
    case "joinedAt":
    case "dateOfBirth":
    case "expiresOn":
    case "effectiveDate":
    case "requestedDate":
    case "effectiveTo":
      return formatDate(text);
    case "gender":
      return GENDER_LABELS[text as keyof typeof GENDER_LABELS] ?? text;
    case "maritalStatus":
      return MARITAL_STATUS_LABELS[text as keyof typeof MARITAL_STATUS_LABELS] ?? text;
    case "status":
      return capitalise(text);
    case "eventType":
      return EMPLOYMENT_EVENT_LABELS[text as EmploymentEventType] ?? text;
    case "accountType":
      return ACCOUNT_TYPE_LABELS[text as AccountType] ?? text;
    default:
      return text;
  }
};

export const describeChanges = (
  diff: Record<string, RawChange>,
  names: NameLookup,
  recordType?: string,
): EmployeeAuditChange[] =>
  Object.entries(diff).map(([field, { from, to }]) => ({
    label: (recordType ? LABEL_OVERRIDES[recordType]?.[field] : undefined) ?? FIELD_LABELS[field] ?? field,
    from: formatAuditValue(field, from, names),
    to: formatAuditValue(field, to, names),
  }));

const idsFor = (diffs: Record<string, RawChange>[], field: string): string[] => {
  const ids = new Set<string>();
  for (const diff of diffs) {
    const change = diff[field];
    if (!change) continue;
    for (const value of [change.from, change.to]) {
      if (typeof value === "string" && value) ids.add(value);
    }
  }
  return [...ids];
};

const toMap = (rows: { id: string; name: string }[]): Map<string, string> =>
  new Map(rows.map((row) => [row.id, row.name]));

/** A cost centre reads as "CODE · Name" wherever one is named. */
export const costCentreLabel = (row: { code: string; name: string }): string => `${row.code} · ${row.name}`;

/**
 * The audit trail of one employee, oldest first. The employee is looked up through `getEmployee`
 * first, so an id from another tenant (or outside a manager's reports) is a 404 rather than an empty
 * list that would confirm the id exists. Every query below goes through `tenantPrisma`, which adds the
 * session's tenantId.
 */
export const listEmployeeAudit = async (id: string, ctx: ReadContext): Promise<EmployeeAuditResponse> => {
  await getEmployee(id, ctx);

  const { items, total } = await listTenantAuditLogs({ recordType: "Employee", recordId: id, pageSize: AUDIT_LIMIT });
  const rows = items.map((item) => ({ item, diff: parseDiff(item.diff) }));
  const [names, actorNames] = await Promise.all([
    loadNameLookup(rows.map((row) => row.diff)),
    loadActorNames(items.map((item) => item.actorUserId)),
  ]);

  const entries = rows.map(({ item, diff }) => ({
    id: item.id,
    createdAt: item.createdAt.toISOString(),
    action: item.action,
    actor: actorNames.get(item.actorUserId) ?? "Unknown user",
    changes: describeChanges(diff, names),
  }));

  // The reader returns newest first so the cap keeps the latest rows; the tab reads oldest to newest.
  return { items: entries.reverse(), total };
};

/** Display names for the users who made changes; `system` (a background job, a back-fill) reads as "System". */
export const loadActorNames = async (userIds: readonly string[]): Promise<Map<string, string>> => {
  const ids = [...new Set(userIds)].filter((id) => id !== SYSTEM_ACTOR);
  const actors = ids.length
    ? await tenantPrisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, email: true, employee: { select: { name: true } } },
      })
    : [];
  return new Map([[SYSTEM_ACTOR, "System"], ...actors.map((actor): [string, string] => [actor.id, actor.employee?.name ?? actor.email])]);
};

/** Names for every id the diffs mention — one query per kind of id, through `tenantPrisma`. */
export const loadNameLookup = async (diffs: Record<string, RawChange>[]): Promise<NameLookup> => {
  const departmentIds = idsFor(diffs, "departmentId");
  const designationIds = idsFor(diffs, "designationId");
  const managerIds = [...idsFor(diffs, "managerId"), ...idsFor(diffs, "dottedManagerId")];
  const legalEntityIds = idsFor(diffs, "legalEntityId");
  const branchIds = idsFor(diffs, "branchId");
  const costCentreIds = idsFor(diffs, "costCentreId");

  const [departments, designations, managers, legalEntities, branches, costCentres] = await Promise.all([
    departmentIds.length
      ? tenantPrisma.department.findMany({ where: { id: { in: departmentIds } }, select: { id: true, name: true } })
      : [],
    designationIds.length
      ? tenantPrisma.designation.findMany({ where: { id: { in: designationIds } }, select: { id: true, name: true } })
      : [],
    managerIds.length
      ? tenantPrisma.employee.findMany({ where: { id: { in: managerIds } }, select: { id: true, name: true } })
      : [],
    legalEntityIds.length
      ? tenantPrisma.legalEntity.findMany({ where: { id: { in: legalEntityIds } }, select: { id: true, name: true } })
      : [],
    branchIds.length
      ? tenantPrisma.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } })
      : [],
    costCentreIds.length
      ? tenantPrisma.costCentre.findMany({ where: { id: { in: costCentreIds } }, select: { id: true, code: true, name: true } })
      : [],
  ]);

  return {
    departments: toMap(departments),
    designations: toMap(designations),
    employees: toMap(managers),
    legalEntities: toMap(legalEntities),
    branches: toMap(branches),
    costCentres: toMap(costCentres.map((row) => ({ id: row.id, name: costCentreLabel(row) }))),
  };
};
