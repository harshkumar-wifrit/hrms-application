import { randomUUID } from "node:crypto";
import { AUDIT_EXPORT_MAX_ROWS, type SettingsAuditEntry, type SettingsAuditQuery } from "@hrms/shared";
import { buildAuditLogWhere, writeAudit } from "../../lib/audit.js";
import { AUDIT_EXPORT_ACTION } from "../../lib/audit-actions.js";
import { CSV_BOM, csvRow } from "../../lib/csv.js";
import { AppError } from "../../lib/errors.js";
import { getRequestContext } from "../../lib/request-context.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { auditFiltersFromQuery, buildAuditEntries } from "./audit-service.js";

// Rows are read and written to the client this many at a time, so the whole file is never in memory.
const PAGE_SIZE = 500;

const HEADER = [
  "Time (UTC)",
  "Time (company timezone)",
  "Actor",
  "Action",
  "Record type",
  "Record id",
  "Record",
  "Changes",
  "Reason",
  "Source",
  "IP address",
  "User agent",
  "Correlation id",
] as const;

/** "2026-10-21 14:03:22" in the zone — the format a spreadsheet sorts correctly. */
const formatLocal = (iso: string, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
};

const describeChangesText = (entry: SettingsAuditEntry): string =>
  entry.changes.map((change) => `${change.label}: ${change.from ?? "—"} → ${change.to ?? "—"}`).join("; ");

const toCsvRow = (entry: SettingsAuditEntry, timeZone: string): string =>
  csvRow([
    entry.createdAt,
    formatLocal(entry.createdAt, timeZone),
    entry.actor,
    entry.action,
    entry.recordType,
    entry.recordId,
    entry.record,
    describeChangesText(entry),
    entry.reason,
    entry.source,
    entry.ip,
    entry.userAgent,
    entry.correlationId,
  ]);

export type AuditExportContext = { tenantId: string; actorUserId: string };

/** The filters worth recording on the `audit.export` row — only those the exporter actually set. */
const recordedFilter = (query: SettingsAuditQuery): Record<string, string> => {
  const filter: Record<string, string> = {};
  for (const key of ["actorUserId", "action", "recordType", "recordId", "source", "ip", "from", "to"] as const) {
    const value = query[key];
    if (value) filter[key] = value;
  }
  return filter;
};

export type PreparedAuditExport = {
  /** `audit-log-2026-10-21.csv`, the date in the company's timezone. */
  fileName: string;
  /** The CSV, in chunks: the header first, then the rows newest first. */
  chunks: AsyncGenerator<string>;
};

/**
 * The audit log as CSV (spec 28, PRD §13 privacy 7). Everything that can fail happens here, BEFORE the caller
 * sends a single byte, so a refusal is still an ordinary JSON error:
 *
 *  1. read the company's timezone and count the rows the current filters match, up to a snapshot moment — over
 *     the cap is refused with a message (413);
 *  2. write the `audit.export` row (who, which filters, how many rows) in its own transaction, so an export that
 *     dies half way or is abandoned is still on record.
 *
 * The returned `chunks` then stream the rows `PAGE_SIZE` at a time through the same `buildAuditEntries` the Audit
 * tab uses (so protected values are redacted and names are the tenant's own). Every read goes through
 * `tenantPrisma`: only this tenant's rows, never another's or the platform's. The count in the audit row is
 * the count at the snapshot; a transaction that commits later but was stamped earlier can add a row to the file.
 * The export's own `audit.export` row is never one of them: it is stamped by this server's clock, which can be a
 * few milliseconds behind the database's snapshot (it shows on a database close by), so it is left out by id.
 */
export const prepareAuditExport = async (
  query: SettingsAuditQuery,
  ctx: AuditExportContext,
  // Only tests pass this — a row cap of 50,000 is not something to build 50,001 rows to prove.
  { maxRows = AUDIT_EXPORT_MAX_ROWS }: { maxRows?: number } = {},
): Promise<PreparedAuditExport> => {
  // One transaction for the three reads, so `app.tenant_id` is set once. New rows keep arriving while a long
  // export runs; pinning the upper bound keeps "N rows" true. The bound is the database's clock, the one that
  // stamps `createdAt` — this server's could be a little behind it and would silently leave the newest rows out.
  const { timeZone, where, total } = await tenantTransaction(async (tx) => {
    const tenant = await tx.tenant.findUnique({ where: { id: ctx.tenantId }, select: { timezone: true } });
    if (!tenant) throw new AppError(404, "NOT_FOUND", "Company not found");
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const filters = buildAuditLogWhere(auditFiltersFromQuery(query, tenant.timezone, now));
    return { timeZone: tenant.timezone, where: filters, total: await tx.auditLog.count({ where: filters }) };
  });

  if (total > maxRows) {
    throw new AppError(
      413,
      "PAYLOAD_TOO_LARGE",
      `This export has ${total.toLocaleString("en-US")} rows; the limit is ${maxRows.toLocaleString("en-US")}. Narrow the date range or add a filter and try again.`,
    );
  }

  const exportRowId = randomUUID();
  await tenantTransaction(async (tx) => {
    await writeAudit(tx, {
      id: exportRowId,
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: AUDIT_EXPORT_ACTION,
      recordType: "AuditLog",
      recordId: getRequestContext()?.correlationId ?? "export",
      diff: { filter: { from: null, to: recordedFilter(query) }, rows: { from: null, to: total } },
    });
  });

  async function* stream(): AsyncGenerator<string> {
    yield CSV_BOM + csvRow([...HEADER]);

    let cursor: string | undefined;
    for (;;) {
      const page = await tenantPrisma.auditLog.findMany({
        where: { AND: [where, { id: { not: exportRowId } }] },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (page.length === 0) return;

      const entries = await buildAuditEntries(page);
      yield entries.map((entry) => toCsvRow(entry, timeZone)).join("");

      if (page.length < PAGE_SIZE) return;
      cursor = page[page.length - 1]!.id;
    }
  }

  return { fileName: `audit-log-${formatLocal(new Date().toISOString(), timeZone).slice(0, 10)}.csv`, chunks: stream() };
};
