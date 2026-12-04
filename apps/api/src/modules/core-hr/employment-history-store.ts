// The transaction-level half of employment history (spec 35): read an employee's events, keep the primary reporting
// lines in step with them, and write the projection in force today onto `Employee`. Every function takes the caller's
// `tx`, so an event, its lines, the projection and the audit row commit together or not at all.
import type { Prisma } from "../../generated/prisma/client.js";
import { dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import {
  changedFields,
  parseChanges,
  primaryLineSegments,
  projectionAsOf,
  type EventChanges,
  type Projection,
  type ProjectedField,
  type TimelineEvent,
} from "./employment-timeline.js";
import { PROJECTION_SELECT, projectionOf } from "./employment-join.js";

type Db = Pick<TenantTransactionClient, "tenant" | "employee" | "employmentEvent" | "reportingLine">;

/** Today on the tenant's wall clock — the day that decides whether an event is in force yet. */
export const tenantToday = async (db: Pick<Db, "tenant">, tenantId: string, now: Date = new Date()): Promise<string> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  return todayInTimeZone(tenant?.timezone ?? "UTC", now);
};

const EVENT_SELECT = { id: true, type: true, effectiveDate: true, createdAt: true, changes: true } as const;

const toTimelineEvent = (row: Prisma.EmploymentEventGetPayload<{ select: typeof EVENT_SELECT }>): TimelineEvent => ({
  id: row.id,
  type: row.type,
  effectiveDate: isoDateOf(row.effectiveDate),
  createdAt: row.createdAt,
  changes: parseChanges(row.changes),
});

export const loadTimeline = async (db: Pick<Db, "employmentEvent">, employeeId: string): Promise<TimelineEvent[]> =>
  (await db.employmentEvent.findMany({ where: { employeeId }, select: EVENT_SELECT })).map(toTimelineEvent);

/** Every listed employee's events, for reading many employees "as of" one date (inside `db`'s transaction when given). */
export const loadTimelines = async (
  employeeIds: readonly string[],
  db: Pick<Db, "employmentEvent"> = tenantPrisma,
): Promise<Map<string, TimelineEvent[]>> => {
  const rows = await db.employmentEvent.findMany({
    where: { employeeId: { in: [...employeeIds] } },
    select: { ...EVENT_SELECT, employeeId: true },
  });
  const timelines = new Map<string, TimelineEvent[]>();
  for (const row of rows) {
    const list = timelines.get(row.employeeId) ?? [];
    list.push(toTimelineEvent(row));
    timelines.set(row.employeeId, list);
  }
  return timelines;
};

/**
 * Rebuilds the employee's primary reporting lines from their manager changes: lines that still match keep their row
 * (closed or reopened if their end moved), the rest are removed and the missing ones added. Shrinking goes before
 * growing and removing before adding, because the exclusion constraint checks every statement, not the commit.
 */
export const syncPrimaryLines = async (
  tx: Pick<Db, "reportingLine">,
  tenantId: string,
  employeeId: string,
  events: readonly TimelineEvent[],
): Promise<void> => {
  const desired = primaryLineSegments(events);
  const existing = await tx.reportingLine.findMany({ where: { employeeId, kind: "primary" } });

  const keyOf = (managerId: string, from: string): string => `${managerId}|${from}`;
  const wanted = new Map(desired.map((segment) => [keyOf(segment.managerId, segment.effectiveFrom), segment]));

  const remove: string[] = [];
  const shrink: { id: string; effectiveTo: string | null }[] = [];
  const grow: { id: string; effectiveTo: string | null }[] = [];
  for (const line of existing) {
    const key = keyOf(line.managerEmployeeId, isoDateOf(line.effectiveFrom));
    const segment = wanted.get(key);
    if (!segment) {
      remove.push(line.id);
      continue;
    }
    wanted.delete(key);
    const currentTo = line.effectiveTo ? isoDateOf(line.effectiveTo) : null;
    if (currentTo === segment.effectiveTo) continue;
    // An open end is the latest end there is.
    const shrinks = segment.effectiveTo !== null && (currentTo === null || segment.effectiveTo < currentTo);
    (shrinks ? shrink : grow).push({ id: line.id, effectiveTo: segment.effectiveTo });
  }

  if (remove.length > 0) await tx.reportingLine.deleteMany({ where: { id: { in: remove } } });
  for (const { id, effectiveTo } of [...shrink, ...grow]) {
    await tx.reportingLine.update({ where: { id }, data: { effectiveTo: effectiveTo ? dateOfIso(effectiveTo) : null } });
  }
  for (const segment of wanted.values()) {
    await tx.reportingLine.create({
      data: {
        tenantId,
        employeeId,
        managerEmployeeId: segment.managerId,
        kind: "primary",
        effectiveFrom: dateOfIso(segment.effectiveFrom),
        effectiveTo: segment.effectiveTo ? dateOfIso(segment.effectiveTo) : null,
      },
    });
  }
};

/**
 * Writes what is in force on `today` onto the employee — the only writer of the projected columns. Returns the
 * fields it changed, as `{ from, to }`, for the audit row (empty when the record already matched).
 */
export const refreshProjection = async (
  tx: Pick<Db, "employee" | "employmentEvent">,
  employeeId: string,
  today: string,
): Promise<EventChanges> => {
  const row = await tx.employee.findUnique({ where: { id: employeeId }, select: PROJECTION_SELECT });
  if (!row) return {};
  const current = projectionOf(row);
  const next = projectionAsOf(await loadTimeline(tx, employeeId), today, current);
  const fields = changedFields(current, next);
  if (fields.length === 0) return {};

  const data: Record<ProjectedField, string | null> = { ...next };
  await tx.employee.update({
    where: { id: employeeId },
    data: Object.fromEntries(fields.map((field) => [field, data[field]])) as Prisma.EmployeeUncheckedUpdateInput,
  });
  return Object.fromEntries(fields.map((field) => [field, { from: current[field], to: next[field] }])) as EventChanges;
};
