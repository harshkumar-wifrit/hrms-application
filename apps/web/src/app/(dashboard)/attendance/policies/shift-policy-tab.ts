/**
 * The tab open on Shifts & policies. The address bar (`?tab=`) is the only record of it: the page, the in-page tabs and the
 * sidebar all read it through this function, so they cannot disagree. A tab the user may not open falls back to the default.
 */
export const SHIFT_POLICY_TABS = ["shifts", "roster", "rotations", "settings"] as const;
export type ShiftPolicyTab = (typeof SHIFT_POLICY_TABS)[number];

export function resolveShiftPolicyTab(requested: string | null | undefined, access: { canShifts: boolean; canRoster: boolean }): ShiftPolicyTab {
  const allowed: Record<ShiftPolicyTab, boolean> = { shifts: access.canShifts, roster: access.canRoster, rotations: access.canShifts, settings: access.canShifts };
  const tab = SHIFT_POLICY_TABS.find((candidate) => candidate === requested);
  if (tab && allowed[tab]) return tab;
  return access.canShifts ? "shifts" : "roster";
}
