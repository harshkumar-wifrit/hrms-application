// The `holiday.changed` hook (spec 48): attendance processing (spec 53) recomputes the affected employee-days and leave
// (spec 60) re-evaluates day counts when the holidays that apply to someone change. Until those specs exist there are
// no listeners — a documented extension point, not a placeholder feature.
//
// Delivery: the event is a job (`enqueue`, spec 29) written INSIDE the transaction that made the change, so it exists
// if and only if the change committed — a rolled-back change, or a draft-only edit (never enqueued), produces nothing.
// The worker runs it in the tenant's context and calls each listener in turn. Delivery is AT LEAST ONCE (a failed
// listener retries the whole job with the queue's backoff, then parks it in the dead-letter list): listeners must be
// idempotent — recompute from the current state, never apply a delta. Not exactly-once, and not ordered across jobs.
//
// The payload carries ids and dates only — no names, no personal data — and the tenant comes from the job, never from
// the payload. Employee ids are listed only for an individual's change (a pick, a cancellation, a revocation); a
// calendar change names branches (null = every branch: a company default) and lets the consumer find who is affected.
import { z } from "zod";
import { enqueue } from "../../jobs/enqueue.js";
import { getTenantContext, type TenantTransactionClient } from "../../lib/tenant-scope.js";

export const HOLIDAY_CHANGED_JOB_TYPE = "holiday.changed";

export const HOLIDAY_CHANGE_TYPES = [
  "holiday_added",
  "holiday_removed",
  "holiday_moved",
  "holiday_kind_changed",
  "calendar_published",
  "allowance_changed",
  "assignment_changed",
  "default_changed",
  "optional_picked",
  "optional_cancelled",
  "optional_revoked",
  "eligibility_changed",
] as const;
export type HolidayChangeType = (typeof HOLIDAY_CHANGE_TYPES)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** At most this many dates or employees are listed; beyond it the range alone describes the change. */
export const EVENT_LIST_LIMIT = 400;

export const holidayChangedPayloadSchema = z.strictObject({
  calendarId: z.string().min(1).nullable(),
  changeType: z.enum(HOLIDAY_CHANGE_TYPES),
  /** The individual days that changed, when they are few; empty with `truncated` when the range is the answer. */
  dates: z.array(isoDate).max(EVENT_LIST_LIMIT),
  from: isoDate,
  to: isoDate,
  /** Branches whose employees may be affected; null = every branch (a company default calendar, or an eligibility change). */
  branchIds: z.array(z.string().min(1)).max(EVENT_LIST_LIMIT).nullable(),
  employeeIds: z.array(z.string().min(1)).max(EVENT_LIST_LIMIT),
  truncated: z.boolean(),
  occurredAt: z.string().datetime(),
});
export type HolidayChangedPayload = z.infer<typeof holidayChangedPayloadSchema>;

export type HolidayChangedEvent = HolidayChangedPayload & { tenantId: string };
export type HolidayChangedListener = (event: HolidayChangedEvent) => Promise<void>;

const listeners: HolidayChangedListener[] = [];

/** For specs 53 and 60: subscribe to `holiday.changed`. The listener must be idempotent (see above). */
export const onHolidayChanged = (listener: HolidayChangedListener): (() => void) => {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
};

/** The job handler: calls every listener with the event, in the tenant context the worker set up. */
export const deliverHolidayChanged = async (payload: HolidayChangedPayload): Promise<void> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("holiday.changed runs inside a tenant context (the job runner sets it)");
  for (const listener of [...listeners]) await listener({ ...payload, tenantId });
};

export type HolidayChange = {
  calendarId: string | null;
  changeType: HolidayChangeType;
  dates?: readonly string[];
  from: string;
  to: string;
  branchIds: readonly string[] | null;
  employeeIds?: readonly string[];
};

/** Records the event inside the caller's transaction. Call only for a change that has effect (never a draft edit). */
export const publishHolidayChanged = async (tx: TenantTransactionClient, tenantId: string, change: HolidayChange): Promise<void> => {
  const dates = [...new Set(change.dates ?? [])].sort();
  const employeeIds = [...new Set(change.employeeIds ?? [])].sort();
  const branchIds = change.branchIds === null ? null : [...new Set(change.branchIds)].sort();
  const truncated = dates.length > EVENT_LIST_LIMIT || employeeIds.length > EVENT_LIST_LIMIT || (branchIds?.length ?? 0) > EVENT_LIST_LIMIT;
  await enqueue(tx, {
    type: HOLIDAY_CHANGED_JOB_TYPE,
    tenantId,
    payload: {
      calendarId: change.calendarId,
      changeType: change.changeType,
      dates: dates.slice(0, EVENT_LIST_LIMIT),
      from: change.from,
      to: change.to,
      // Too many branches to list: every branch, which is what a consumer would recompute anyway.
      branchIds: branchIds && branchIds.length > EVENT_LIST_LIMIT ? null : branchIds,
      employeeIds: employeeIds.slice(0, EVENT_LIST_LIMIT),
      truncated,
      occurredAt: new Date().toISOString(),
    } satisfies HolidayChangedPayload,
  });
};
