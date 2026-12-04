import { z } from "zod";
import { calendarDate } from "./common.ts";
import type { EmployeeAuditChange } from "./employees.ts";

export const SETTINGS_AUDIT_PAGE_SIZES = [10, 25, 50] as const;
export const DEFAULT_SETTINGS_AUDIT_PAGE_SIZE = 25;

/** Where an audited change came from (spec 28) — mirrors the Prisma `AuditSource` enum. */
export const AUDIT_SOURCES = ["web", "api", "job", "device", "system"] as const;
export type AuditSourceName = (typeof AUDIT_SOURCES)[number];

/** The audit export refuses to build a file bigger than this (spec 28) — narrow the filters instead. */
export const AUDIT_EXPORT_MAX_ROWS = 50_000;

// Same forgiving shape as the employees query: a stale or hand-edited value falls back to "no filter".
export const settingsAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value): value is (typeof SETTINGS_AUDIT_PAGE_SIZES)[number] => SETTINGS_AUDIT_PAGE_SIZES.some((size) => size === value))
    .catch(DEFAULT_SETTINGS_AUDIT_PAGE_SIZE),
  actorUserId: z.string().trim().min(1).optional().catch(undefined),
  action: z.string().trim().min(1).max(100).optional().catch(undefined),
  /** The kind of record changed, as stored (`Employee`, `RoleDefinition`, …). */
  recordType: z.string().trim().min(1).max(100).optional().catch(undefined),
  recordId: z.string().trim().min(1).max(100).optional().catch(undefined),
  source: z.enum(AUDIT_SOURCES).optional().catch(undefined),
  /** Exact match on the client address recorded with the change. */
  ip: z.string().trim().min(1).max(64).optional().catch(undefined),
  /** `YYYY-MM-DD` in the tenant's timezone, inclusive. */
  from: calendarDate.optional().catch(undefined),
  to: calendarDate.optional().catch(undefined),
});

export type SettingsAuditQuery = z.infer<typeof settingsAuditQuerySchema>;

export type SettingsAuditEntry = {
  id: string;
  /** ISO timestamp — display it in the tenant's timezone. */
  createdAt: string;
  action: string;
  actor: string;
  /** Readable name of the record changed, e.g. "Employee · Arjun Mehta". */
  record: string;
  changes: EmployeeAuditChange[];
  /** Why the change was made, for the actions that require one (role administration, spec 26). */
  reason: string | null;
  recordType: string;
  recordId: string;
  /** Null on rows written before spec 28. */
  source: AuditSourceName | null;
  ip: string | null;
  userAgent: string | null;
  correlationId: string | null;
};

export type SettingsAuditResponse = {
  items: SettingsAuditEntry[];
  total: number;
  page: number;
  pageSize: number;
};

export type SettingsAuditOptionsResponse = {
  actors: { id: string; name: string }[];
  actions: string[];
  /** Every record type the log can name, with the label to show — from the server's one registry, not a list kept here. */
  recordTypes: { type: string; label: string }[];
  sources: AuditSourceName[];
};
