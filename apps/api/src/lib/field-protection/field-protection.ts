// Field-level response shaping (spec 27, PRD §7 rule 1 / §11, PLT-005). `shapeFields` is the only way a
// route may put a protected field into a response: without the permission the key is absent, not hidden
// (AC-01 — `"bank" in body === false`, not `body.bank === null`); with the `masked` scope it is a redacted
// form; with an unexpired `FieldGrant` it is always full, whatever the role grant says.
import type { FieldGroup } from "@hrms/shared";
import { writeAudit } from "../audit.js";
import {
  PROTECTED_FIELD_SHAPES,
  protectedFieldNames,
  registerProtectedFieldShape,
  type ProtectedFieldShape,
  type ProtectedFieldSpec,
} from "./field-protection-registry.js";
import { AppError } from "../errors.js";
import { can, type Access } from "../access/rbac.js";
import { tenantTransaction, type TenantTransactionClient } from "../tenant-scope.js";

export { PROTECTED_FIELD_SHAPES, protectedFieldNames, registerProtectedFieldShape };
export type { ProtectedFieldShape, ProtectedFieldSpec };

export type FieldAccessLevel = "full" | "masked" | "absent";

/**
 * Effective read access to one field group (PRD §7 rule 1: "effective access = role grants ∪ unexpired
 * field grants"). An active `FieldGrant` always wins to `full` — it exists precisely to lift someone past
 * their role's `masked`/`none`, never to narrow what the role already gives.
 */
export const resolveFieldAccessLevel = (roleScope: ReturnType<typeof can>, hasActiveGrant: boolean): FieldAccessLevel => {
  if (hasActiveGrant) return "full";
  if (roleScope === "none") return "absent";
  if (roleScope === "masked") return "masked";
  return "full";
};

export type FieldProtectionContext = {
  actorUserId: string;
  tenantId: string;
  recordType: string;
  recordId: string;
};

/**
 * Shapes one entity for one viewer: a protected key is omitted entirely at `absent`, replaced by its
 * masked form at `masked`, and left as-is at `full` — and only at `full` does `recordSensitiveRead` fire,
 * once per field, so nothing can leave this function unmasked without the hook seeing it.
 */
export const shapeFields = async <T extends Record<string, unknown>>(
  entity: T,
  fields: readonly ProtectedFieldSpec<T>[],
  access: Access,
  activeGrantGroups: ReadonlySet<FieldGroup>,
  ctx: FieldProtectionContext,
  // Defaults to the real hook; tests pass their own spy instead of fighting ESM's live-binding semantics
  // to intercept the default's internal call.
  onSensitiveRead: (event: SensitiveReadEvent) => Promise<void> = recordSensitiveRead,
): Promise<T> => {
  const result = { ...entity };

  for (const field of fields) {
    const scope = can(access, `field:${field.group}:read`);
    const level = resolveFieldAccessLevel(scope, activeGrantGroups.has(field.group));
    const value = entity[field.key];

    if (level === "absent") {
      delete (result as Record<string, unknown>)[field.key];
      continue;
    }

    if (level === "masked") {
      // Only touch the key when there is a real value to mask — leaving it alone when `value` is `null` or
      // `undefined` keeps a legitimate null as null and a truly absent key absent, instead of the spread
      // copy gaining an explicit `key: undefined` (which `"key" in result` would then see as present).
      if (value != null) (result as Record<string, unknown>)[field.key] = field.mask(value as NonNullable<T[keyof T]>);
      continue;
    }

    // "full": the value is already in `result` unchanged. Only a real value, not a legitimate null, counts
    // as a read worth recording.
    if (value != null) {
      await onSensitiveRead({ actor: ctx.actorUserId, tenantId: ctx.tenantId, group: field.group, recordType: ctx.recordType, recordId: ctx.recordId });
    }
  }

  return result;
};

/**
 * Every protected field of `entity` in its masked form, whatever the viewer's grants — for a view that is masked by
 * rule rather than by role (spec 34: an employee sees their own bank and identity numbers as the last four). Nothing
 * leaves unmasked, so no sensitive read is recorded. A null stays null and a missing key stays missing.
 */
export const maskProtectedFields = <T extends Record<string, unknown>>(entity: T, fields: readonly ProtectedFieldSpec<T>[]): T => {
  const result = { ...entity };
  for (const field of fields) {
    const value = entity[field.key];
    if (value != null) (result as Record<string, unknown>)[field.key] = field.mask(value as NonNullable<T[keyof T]>);
  }
  return result;
};

export type SensitiveReadEvent = {
  actor: string;
  tenantId: string;
  group: FieldGroup;
  recordType: string;
  recordId: string;
};

/** One `sensitive.read` row per (actor, record, group) per this window (spec 28) — a list screen showing 100
 * salaries is one row per person, not thousands, and re-opening a record every few seconds is one row too. */
export const SENSITIVE_READ_WINDOW_MS = 10 * 60 * 1000;

/** What the throttle looks for. Stored on the row (`AuditLog.throttleKey`), so "no second row" is checkable. */
export const sensitiveReadThrottleKey = (event: Pick<SensitiveReadEvent, "actor" | "recordType" | "recordId" | "group">): string =>
  [event.actor, event.recordType, event.recordId, event.group].join(":");

/**
 * Fires whenever a protected value is returned unmasked (spec 28, PLT-006): writes one `sensitive.read` audit
 * row, unless this actor already read this group of this record in the last ten minutes.
 *
 * It opens its own tenant transaction — a read has no mutation to be atomic with, and the row must exist
 * even when the response that follows fails. A failure here is NOT swallowed: if the read cannot be recorded
 * the value must not be returned. Must run inside a tenant request (`withTenant`) or `runWithTenantContext`.
 *
 * An advisory lock on the key serialises two requests that both find "no recent row", so the guarantee holds
 * under concurrency, not just in sequence.
 */
export const recordSensitiveRead = async (event: SensitiveReadEvent): Promise<void> => {
  const throttleKey = sensitiveReadThrottleKey(event);

  await tenantTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${throttleKey}))`;

    const recent = await tx.auditLog.findFirst({
      where: { action: "sensitive.read", throttleKey, createdAt: { gt: new Date(Date.now() - SENSITIVE_READ_WINDOW_MS) } },
      select: { id: true },
    });
    if (recent) return;

    await writeAudit(tx, {
      tenantId: event.tenantId,
      actorUserId: event.actor,
      action: "sensitive.read",
      recordType: event.recordType,
      recordId: event.recordId,
      diff: { group: { from: null, to: event.group } },
      throttleKey,
    });
  });
};

/** Mask helper: keeps the last `visible` characters, replaces the rest with a bullet per character — the
 * PRD's "bank → last four digits, identifiers → last four" (spec 27). */
export const maskLastCharacters =
  (visible = 4) =>
  (value: unknown): string => {
    const text = String(value);
    if (text.length <= visible) return "•".repeat(text.length);
    return "•".repeat(text.length - visible) + text.slice(-visible);
  };

/** Mask helper for values with no meaningful "last four" (a currency amount, a free-text note): hides the
 * value entirely while still showing the field exists, at a fixed width so its own length leaks nothing. */
export const maskRedacted = (): string => "••••••";

/** Active (unexpired) field grants for a user, as the set of groups they currently cover. */
export const loadActiveFieldGrantGroups = async (
  client: Pick<TenantTransactionClient, "fieldGrant">,
  userId: string,
): Promise<ReadonlySet<FieldGroup>> => {
  const rows = await client.fieldGrant.findMany({
    where: { userId, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { group: true },
  });
  return new Set(rows.map((row) => row.group as FieldGroup));
};

export type SensitiveDeniedEvent = {
  tenantId: string;
  actorUserId: string;
  group: FieldGroup;
  route: string;
};

/**
 * Writes the `sensitive.denied` row in its OWN transaction, committed before the 403 is thrown. It cannot
 * share the caller's: a caller that throws inside `tenantTransaction` rolls it back, and a refusal that
 * leaves no trace is exactly what this row exists to prevent.
 */
export const recordSensitiveDenied = async (event: SensitiveDeniedEvent): Promise<void> => {
  await tenantTransaction(async (tx) => {
    await writeAudit(tx, {
      tenantId: event.tenantId,
      actorUserId: event.actorUserId,
      action: "sensitive.denied",
      recordType: "FieldGroup",
      recordId: event.group,
      diff: { route: { from: null, to: event.route } },
    });
  });
};

export type RequireFieldAccessParams = {
  access: Access;
  activeGrantGroups: ReadonlySet<FieldGroup>;
  group: FieldGroup;
  mode: "read" | "write";
  tenantId: string;
  actorUserId: string;
  route: string;
  // Defaults to the real recorder; tests pass a spy (same pattern as `shapeFields`' `onSensitiveRead`).
  onDenied?: (event: SensitiveDeniedEvent) => Promise<void>;
};

/**
 * For an endpoint whose whole purpose is one field group (e.g. "get this employee's salary"), not one
 * field folded into a bigger response: `shapeFields` silently omits in that case (a list screen should
 * not 403 just because one column is hidden), but a route dedicated to a protected field must refuse
 * outright. 403 + a `sensitive.denied` audit row (PRD acceptance: "a user without the payroll permission
 * calling a salary endpoint gets 403 and an audit entry exists") — the row is committed first, see
 * `recordSensitiveDenied`.
 */
export const requireFieldAccess = async ({
  access,
  activeGrantGroups,
  group,
  mode,
  tenantId,
  actorUserId,
  route,
  onDenied = recordSensitiveDenied,
}: RequireFieldAccessParams): Promise<void> => {
  const scope = can(access, `field:${group}:${mode}`);
  const hasGrant = activeGrantGroups.has(group);
  const denied = mode === "write" ? scope === "none" && !hasGrant : resolveFieldAccessLevel(scope, hasGrant) === "absent";

  if (!denied) return;

  await onDenied({ tenantId, actorUserId, group, route });
  throw new AppError(403, "FORBIDDEN", "You do not have permission to view this field");
};
