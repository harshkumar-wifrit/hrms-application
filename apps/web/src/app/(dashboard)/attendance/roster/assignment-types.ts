// The Assignments view's shapes, as `GET /api/roster/assignment-table` returns them (apps/api/src/modules/shifts/assignment-table.ts).
import type { TimingWindow } from "../shift-types";

export type AssignmentStatus = "active" | "upcoming" | "ended" | "unassigned";

export type AssignmentRecord = {
  id: string;
  shift: { id: string; code: string; name: string } | null;
  rotation: { id: string; name: string } | null;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type ShownShift = {
  kind: "shift" | "rotation" | "default";
  id: string | null;
  code: string | null;
  name: string;
  timing: TimingWindow | null;
};

export type AssignmentRow = {
  employee: { id: string; code: string; name: string; departmentName: string | null; branchName: string | null };
  canAssign: boolean;
  status: AssignmentStatus;
  assignment: AssignmentRecord | null;
  shown: ShownShift | null;
};

export type AssignmentTable = { today: string; page: number; pageSize: number; total: number; rows: AssignmentRow[] };

/** The same rule the server applies: upcoming after today, active while it covers today (open or later end), else ended. */
export const statusOn = (row: { effectiveFrom: string; effectiveTo: string | null }, today: string): Exclude<AssignmentStatus, "unassigned"> => {
  if (row.effectiveFrom > today) return "upcoming";
  return row.effectiveTo === null || row.effectiveTo >= today ? "active" : "ended";
};

export const STATUS_LABEL: Record<AssignmentStatus, string> = {
  active: "Active",
  upcoming: "Upcoming",
  ended: "Ended",
  unassigned: "Unassigned",
};
