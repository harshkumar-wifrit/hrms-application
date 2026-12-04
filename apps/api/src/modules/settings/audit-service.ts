import {
  AUDIT_SOURCES,
  type AuditSourceName,
  type SettingsAuditEntry,
  type SettingsAuditOptionsResponse,
  type SettingsAuditQuery,
  type SettingsAuditResponse,
} from "@hrms/shared";
import { listTenantAuditLogs, redactProtectedFields, SYSTEM_ACTOR, type AuditDiff, type AuditLogFilters } from "../../lib/audit.js";
import { endOfDayInTimeZone, startOfDayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { describeChanges, parseDiff, type NameLookup } from "../core-hr/employee-audit.js";
import { describeRecord, registeredRecordTypes } from "./record-registry.js";
import { displayName } from "./user-service.js";

type RawDiff = ReturnType<typeof parseDiff>;

/** One audit row as the database returns it — only the columns the Audit tab and the export read. */
export type AuditRow = {
  id: string;
  actorUserId: string;
  action: string;
  recordType: string;
  recordId: string;
  diff: unknown;
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
  source: string | null;
  correlationId: string | null;
  createdAt: Date;
};

// Which record type a diff field's value points at, so "Department: <cuid> → <cuid>" can read as names.
// A field not listed here is shown as it was written.
const DIFF_FIELD_TYPES: Readonly<Record<string, string>> = {
  managerId: "Employee",
  employeeId: "Employee",
  departmentId: "Department",
  scopeDepartmentId: "Department",
  designationId: "Designation",
  legalEntityId: "LegalEntity",
  scopeEntityId: "LegalEntity",
  branchId: "Branch",
  scopeBranchId: "Branch",
  costCentreId: "CostCentre",
};

const idsInDiffs = (diffs: RawDiff[], type: string): string[] => {
  const ids = new Set<string>();
  for (const diff of diffs) {
    for (const [field, change] of Object.entries(diff)) {
      if (DIFF_FIELD_TYPES[field] !== type) continue;
      for (const value of [change.from, change.to]) {
        if (typeof value === "string" && value) ids.add(value);
      }
    }
  }
  return [...ids];
};

// Role administration diffs name a role by its code ("hr_admin"); show the tenant's name for it.
const roleCodesInDiffs = (diffs: RawDiff[]): string[] => {
  const codes = new Set<string>();
  for (const diff of diffs) {
    for (const field of ["role", "basedOn"]) {
      const change = diff[field];
      if (!change) continue;
      for (const value of [change.from, change.to]) {
        if (typeof value === "string" && value) codes.add(value);
      }
    }
  }
  return [...codes];
};

/**
 * A stored diff, safe to show: parsed to `{ from, to }` pairs and with every protected field's values replaced
 * by "[protected]" again. `writeAudit()` already redacts at write time; doing it here too means a row written
 * before a field was registered as protected still cannot leak it through the Audit tab or the export.
 */
export const readableDiff = (value: unknown): RawDiff => parseDiff(redactProtectedFields(parseDiff(value) as AuditDiff));

/** Distinct values for the Actor, Action, Record type and Source filters — loaded once when the tab opens. */
export const getAuditOptions = async (): Promise<SettingsAuditOptionsResponse> => {
  const [users, actions] = await Promise.all([
    tenantPrisma.user.findMany({
      select: { id: true, name: true, email: true, employee: { select: { name: true } } },
    }),
    tenantPrisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
  ]);

  return {
    actors: users
      .map((user) => ({ id: user.id, name: displayName(user) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    actions: actions.map((row) => row.action),
    recordTypes: registeredRecordTypes(),
    sources: [...AUDIT_SOURCES],
  };
};

/**
 * Turns audit rows into what a person reads: the actor and the record by name, the changes with ids resolved.
 * One query per record type that appears on the page (never one per row), all through `tenantPrisma`, so a
 * name can only ever come from this tenant. The Audit tab and the CSV export both go through here.
 */
export const buildAuditEntries = async (items: readonly AuditRow[]): Promise<SettingsAuditEntry[]> => {
  const rows = items.map((item) => ({ item, diff: readableDiff(item.diff) }));
  const diffs = rows.map((row) => row.diff);

  const typesOnPage = new Set<string>([...items.map((item) => item.recordType), ...Object.values(DIFF_FIELD_TYPES), "User"]);
  const roleCodes = roleCodesInDiffs(diffs);

  const namesByType = new Map<string, Map<string, string>>();
  await Promise.all(
    [...typesOnPage].map(async (type) => {
      const descriptor = describeRecord(type);
      if (!descriptor) return;
      const ids = new Set<string>([
        ...items.filter((item) => item.recordType === type).map((item) => item.recordId),
        ...idsInDiffs(diffs, type),
        ...(type === "User" ? items.map((item) => item.actorUserId) : []),
      ]);
      namesByType.set(type, ids.size ? await descriptor.names([...ids]) : new Map());
    }),
  );
  const roleNamesByCode = roleCodes.length
    ? new Map(
        (
          await tenantPrisma.roleDefinition.findMany({ where: { code: { in: roleCodes } }, select: { code: true, name: true } })
        ).map((row) => [row.code, row.name]),
      )
    : new Map<string, string>();

  const namesFor = (type: string): Map<string, string> => namesByType.get(type) ?? new Map();
  const lookup: NameLookup = {
    departments: namesFor("Department"),
    designations: namesFor("Designation"),
    employees: namesFor("Employee"),
    legalEntities: namesFor("LegalEntity"),
    branches: namesFor("Branch"),
    costCentres: namesFor("CostCentre"),
    roles: roleNamesByCode,
  };
  const userNames = namesFor("User");

  // A deleted record is gone from its table, but its delete row still carries the name it had.
  const deletedName = (diff: RawDiff): string | null => {
    const from = diff.name?.from;
    return typeof from === "string" && from ? from : null;
  };

  return rows.map(({ item, diff }) => {
    const descriptor = describeRecord(item.recordType);
    const name = namesFor(item.recordType).get(item.recordId) ?? deletedName(diff);
    const typeLabel = descriptor?.label ?? item.recordType;
    return {
      id: item.id,
      createdAt: item.createdAt.toISOString(),
      action: item.action,
      actor: userNames.get(item.actorUserId) ?? (item.actorUserId === SYSTEM_ACTOR ? "System" : "Unknown user"),
      // "Company · Company" says the same thing twice.
      record: name && name !== typeLabel ? `${typeLabel} · ${name}` : typeLabel,
      changes: describeChanges(diff, lookup, item.recordType),
      reason: item.reason,
      recordType: item.recordType,
      recordId: item.recordId,
      source: (item.source as AuditSourceName | null) ?? null,
      ip: item.ip ?? null,
      userAgent: item.userAgent ?? null,
      correlationId: item.correlationId ?? null,
    };
  });
};

/**
 * The query's filters as the audit reader takes them. A date is a calendar day in the tenant's own timezone,
 * not the server's. `upTo` caps the range at a moment — the export uses it so its row count and its rows are
 * the same set even while new rows keep arriving.
 */
export const auditFiltersFromQuery = (query: SettingsAuditQuery, timeZone: string, upTo?: Date): AuditLogFilters => {
  const to = query.to ? endOfDayInTimeZone(query.to, timeZone) : undefined;
  return {
    actorUserId: query.actorUserId,
    action: query.action,
    recordType: query.recordType,
    recordId: query.recordId,
    source: query.source,
    ip: query.ip,
    from: query.from ? startOfDayInTimeZone(query.from, timeZone) : undefined,
    to: upTo && (!to || upTo < to) ? upTo : to,
  };
};

export const getTenantTimeZone = async (tenantId: string): Promise<string> => {
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  if (!tenant) throw new AppError(404, "NOT_FOUND", "Company not found");
  return tenant.timezone;
};

/**
 * The tenant's audit log, newest first, one page at a time. Rows come from `listTenantAuditLogs`, which
 * goes through `tenantPrisma` — so only this tenant's rows, never another tenant's or the platform's
 * (`tenantId: null`).
 */
export const listSettingsAudit = async (query: SettingsAuditQuery, tenantId: string): Promise<SettingsAuditResponse> => {
  const timeZone = await getTenantTimeZone(tenantId);

  const { items, total, page, pageSize } = await listTenantAuditLogs({
    ...auditFiltersFromQuery(query, timeZone),
    page: query.page,
    pageSize: query.pageSize,
  });

  return { items: await buildAuditEntries(items), total, page, pageSize };
};
