// What a new shift assignment does to an employee's existing ones (spec 49 §9, §12). Pure, so the individual route, the bulk
// preview and the bulk confirm all decide the same way.
//
//   * An OPEN assignment that began before the new start date is CLOSED the day before it (its period is kept, the change
//     is recorded), so "change the shift from 1 Dec" ends the old one on 30 Nov.
//   * Anything else that overlaps the new period is a CONFLICT and is never overwritten: an assignment that starts on or
//     after the new start, or one that already ends after it. The database (an exclusion constraint) is the backstop.
import { addIsoDays } from "./zoned-time.js";

export type ExistingAssignment = {
  id: string;
  shiftId: string | null;
  rotationPatternId: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type AssignmentPlan = {
  /** No conflicts: the change can be applied. */
  ok: boolean;
  /** Open assignments to end (set `effectiveTo`) so the new one can start. */
  closes: { id: string; effectiveTo: string }[];
  conflicts: { id: string; reason: string }[];
  /** The assignment in force on the new start date, if any (what the employee had before this change). */
  current: ExistingAssignment | null;
};

const covers = (row: ExistingAssignment, date: string): boolean => row.effectiveFrom <= date && (row.effectiveTo === null || date <= row.effectiveTo);

export const planAssignment = (existing: readonly ExistingAssignment[], from: string, to: string | null): AssignmentPlan => {
  const closes: AssignmentPlan["closes"] = [];
  const conflicts: AssignmentPlan["conflicts"] = [];
  const dayBefore = addIsoDays(from, -1);
  for (const row of existing) {
    const overlaps = row.effectiveFrom <= (to ?? "9999-12-31") && (row.effectiveTo === null || row.effectiveTo >= from);
    if (!overlaps) continue;
    if (row.effectiveTo === null && row.effectiveFrom < from) {
      closes.push({ id: row.id, effectiveTo: dayBefore });
    } else if (row.effectiveFrom >= from) {
      conflicts.push({ id: row.id, reason: `Already has an assignment starting ${row.effectiveFrom}. Cancel or change it first.` });
    } else {
      conflicts.push({ id: row.id, reason: `Already assigned until ${row.effectiveTo}, which runs past the new start date.` });
    }
  }
  return {
    ok: conflicts.length === 0,
    closes,
    conflicts,
    current: existing.find((row) => covers(row, from)) ?? null,
  };
};
