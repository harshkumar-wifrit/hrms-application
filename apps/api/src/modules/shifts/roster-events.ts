// The `roster.changed` hook (spec 49 §19). A change to a shift version, an assignment, a default or a roster override that
// touches an OPEN PAST date (today or earlier, in the tenant's zone) is published so attendance processing (spec 53) can
// recompute the affected employee-days, and the "apply from date / reprocess" workflow can find them. A change that only
// affects future dates publishes nothing: nothing has been recorded against those dates yet.
//
// Delivery: a job (`enqueue`, spec 29) written INSIDE the transaction that made the change, so it exists if and only if the
// change committed. At least once, so listeners must be idempotent (recompute from current state, never apply a delta). The
// payload carries ids and dates only. Until spec 53 exists there are NO listeners: the event is recorded, nothing recomputes
// yet, and the attendance-side recomputation is reported as not built (see the spec's progress note).
import { z } from "zod";
import { enqueue } from "../../jobs/enqueue.js";
import { getTenantContext, type TenantTransactionClient } from "../../lib/tenant-scope.js";

export const ROSTER_CHANGED_JOB_TYPE = "roster.changed";

export const ROSTER_CHANGE_TYPES = ["shift_version_published", "shift_status_changed", "rotation_published", "default_changed", "assignment_changed", "override_changed", "timezone_changed"] as const;
export type RosterChangeType = (typeof ROSTER_CHANGE_TYPES)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** At most this many employees are listed; beyond it `truncated` is set and the branches or the date range describe the change. */
export const ROSTER_EVENT_LIST_LIMIT = 400;

export const rosterChangedPayloadSchema = z.strictObject({
  changeType: z.enum(ROSTER_CHANGE_TYPES),
  /** First and last open past date affected (inclusive). `to` never runs past today. */
  from: isoDate,
  to: isoDate,
  employeeIds: z.array(z.string().min(1)).max(ROSTER_EVENT_LIST_LIMIT),
  /** Branches whose employees may be affected; null = every branch (a company default). */
  branchIds: z.array(z.string().min(1)).max(ROSTER_EVENT_LIST_LIMIT).nullable(),
  truncated: z.boolean(),
  occurredAt: z.string().datetime(),
});
export type RosterChangedPayload = z.infer<typeof rosterChangedPayloadSchema>;
export type RosterChangedEvent = RosterChangedPayload & { tenantId: string };
export type RosterChangedListener = (event: RosterChangedEvent) => Promise<void>;

const listeners: RosterChangedListener[] = [];

/** For spec 53: subscribe to `roster.changed`. The listener must be idempotent. */
export const onRosterChanged = (listener: RosterChangedListener): (() => void) => {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
};

/** The job handler: calls every listener in the tenant context the worker set up. */
export const deliverRosterChanged = async (payload: RosterChangedPayload): Promise<void> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("roster.changed runs inside a tenant context (the job runner sets it)");
  for (const listener of [...listeners]) await listener({ ...payload, tenantId });
};

export type RosterChange = {
  changeType: RosterChangeType;
  /** The first date the change takes effect. */
  from: string;
  /** The last date it touches (open-ended = null). */
  to: string | null;
  /** Today in the tenant's zone: the boundary between recorded and future days. */
  today: string;
  employeeIds?: readonly string[];
  branchIds: readonly string[] | null;
};

/**
 * Records the event inside the caller's transaction when the change touches an open past date. Returns whether it did.
 * The date range is clipped to today: a future-only change publishes nothing.
 */
export const publishRosterChanged = async (tx: TenantTransactionClient, tenantId: string, change: RosterChange): Promise<boolean> => {
  if (change.from > change.today) return false;
  const to = change.to === null || change.to > change.today ? change.today : change.to;
  const employeeIds = [...new Set(change.employeeIds ?? [])].sort();
  const branchIds = change.branchIds === null ? null : [...new Set(change.branchIds)].sort();
  const truncated = employeeIds.length > ROSTER_EVENT_LIST_LIMIT || (branchIds?.length ?? 0) > ROSTER_EVENT_LIST_LIMIT;
  await enqueue(tx, {
    type: ROSTER_CHANGED_JOB_TYPE,
    tenantId,
    payload: {
      changeType: change.changeType,
      from: change.from,
      to,
      employeeIds: employeeIds.slice(0, ROSTER_EVENT_LIST_LIMIT),
      branchIds: branchIds && branchIds.length > ROSTER_EVENT_LIST_LIMIT ? null : branchIds,
      truncated,
      occurredAt: new Date().toISOString(),
    } satisfies RosterChangedPayload,
  });
  return true;
};
