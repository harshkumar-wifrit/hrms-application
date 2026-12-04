// The pure half of employment history (spec 35): given an employee's events, what was in force on a date, and which
// primary reporting lines the manager changes add up to. No database here — the service loads the events and writes
// what these functions return, so the rules can be tested on their own.
import { EmployeeStatus, JOB_FIELDS, type EmploymentEventType } from "@hrms/shared";
import { addDaysToIso } from "../../lib/dates.js";

/** The fields an event can change: the job fields and the status. Together they are the projection on `Employee`. */
export const PROJECTED_FIELDS = [...JOB_FIELDS, "status"] as const;
export type ProjectedField = (typeof PROJECTED_FIELDS)[number];

export type Projection = {
  legalEntityId: string;
  branchId: string | null;
  departmentId: string | null;
  designationId: string | null;
  managerId: string | null;
  status: EmployeeStatus;
};

export type FieldChange = { from: string | null; to: string | null };
export type EventChanges = Partial<Record<ProjectedField, FieldChange>>;

export type TimelineEvent = {
  id: string;
  type: EmploymentEventType;
  /** `YYYY-MM-DD` */
  effectiveDate: string;
  createdAt: Date;
  changes: EventChanges;
};

const isFieldChange = (value: unknown): value is FieldChange => {
  if (typeof value !== "object" || value === null) return false;
  const { from, to } = value as Record<string, unknown>;
  const ok = (side: unknown): boolean => side === null || side === undefined || typeof side === "string";
  return ok(from) && ok(to);
};

/** The stored `changes` JSON, keeping only the projected fields (anything else in it is ignored, never trusted). */
export const parseChanges = (value: unknown): EventChanges => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const changes: EventChanges = {};
  for (const field of PROJECTED_FIELDS) {
    const change = (value as Record<string, unknown>)[field];
    if (isFieldChange(change)) changes[field] = { from: change.from ?? null, to: change.to ?? null };
  }
  return changes;
};

/** Oldest first. Two events on one day apply in the order they were recorded, so the later one wins. */
export const sortEvents = <T extends Pick<TimelineEvent, "id" | "effectiveDate" | "createdAt">>(events: readonly T[]): T[] =>
  [...events].sort(
    (a, b) =>
      a.effectiveDate.localeCompare(b.effectiveDate) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );

/**
 * What was in force on `date` (`YYYY-MM-DD`): per field, the `to` of the latest event on or before that date that
 * changed it. A field no event before `date` changed takes the value it had before its first change — the `to` of a
 * join, the `from` of anything else. A field no event ever changed keeps the record's own value (`record`).
 *
 * Status has one more rule: an employee recorded as exited with no exit event (exited before history began, date
 * unknown) reads as exited — the date is not invented, so neither is a period of being active.
 */
export const projectionAsOf = (events: readonly TimelineEvent[], date: string, record: Projection): Projection => {
  const sorted = sortEvents(events);
  const valueOf = (field: ProjectedField): string | null => {
    let before: string | null | undefined;
    let first: TimelineEvent | undefined;
    for (const event of sorted) {
      const change = event.changes[field];
      if (!change) continue;
      first ??= event;
      if (event.effectiveDate <= date) before = change.to;
    }
    if (before !== undefined) return before;
    if (first) return first.type === "join" ? first.changes[field]!.to : first.changes[field]!.from;
    return record[field];
  };

  const status = (valueOf("status") as EmployeeStatus | null) ?? record.status;
  const exitUnrecorded =
    record.status === EmployeeStatus.Exited && !sorted.some((event) => event.changes.status?.to === EmployeeStatus.Exited);

  return {
    // An employee always has a legal entity; a history that somehow lost it falls back to the record's.
    legalEntityId: valueOf("legalEntityId") ?? record.legalEntityId,
    branchId: valueOf("branchId"),
    departmentId: valueOf("departmentId"),
    designationId: valueOf("designationId"),
    managerId: valueOf("managerId"),
    status: exitUnrecorded ? EmployeeStatus.Exited : status,
  };
};

/** The fields whose value differs between two projections. */
export const changedFields = (current: Projection, next: Projection): ProjectedField[] =>
  PROJECTED_FIELDS.filter((field) => current[field] !== next[field]);

export type LineSegment = { managerId: string; effectiveFrom: string; effectiveTo: string | null };

/**
 * The primary reporting lines the manager changes add up to, oldest first: each manager is in force from their event's
 * date to the day before the next manager change (inclusive), the last one open-ended. A change to "no manager" leaves
 * a gap (PRD: gaps are allowed). Consecutive spans with the same manager are one line.
 */
export const primaryLineSegments = (events: readonly TimelineEvent[]): LineSegment[] => {
  // The last change recorded for each date wins.
  const byDate = new Map<string, string | null>();
  for (const event of sortEvents(events)) {
    const change = event.changes.managerId;
    if (change) byDate.set(event.effectiveDate, change.to);
  }
  const dates = [...byDate.keys()].sort();

  const segments: LineSegment[] = [];
  dates.forEach((date, index) => {
    const managerId = byDate.get(date) ?? null;
    const next = dates[index + 1];
    const effectiveTo = next ? addDaysToIso(next, -1) : null;
    const previous = segments.at(-1);
    if (managerId === null) return;
    if (previous && previous.managerId === managerId && previous.effectiveTo === addDaysToIso(date, -1)) {
      previous.effectiveTo = effectiveTo;
      return;
    }
    segments.push({ managerId, effectiveFrom: date, effectiveTo });
  });
  return segments;
};
