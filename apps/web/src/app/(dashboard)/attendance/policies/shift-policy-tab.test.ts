import { describe, expect, it } from "vitest";
import { resolveShiftPolicyTab } from "./shift-policy-tab";

describe("resolveShiftPolicyTab — the address bar decides the open tab (spec 49/50)", () => {
  const shiftManager = { canShifts: true, canRoster: true };
  const rosterOnly = { canShifts: false, canRoster: true };

  it("opens the tab named in the address when the user may see it", () => {
    expect(resolveShiftPolicyTab("roster", shiftManager)).toBe("roster");
    expect(resolveShiftPolicyTab("shifts", shiftManager)).toBe("shifts");
    expect(resolveShiftPolicyTab("rotations", shiftManager)).toBe("rotations");
    expect(resolveShiftPolicyTab("settings", shiftManager)).toBe("settings");
  });

  it("defaults to Shifts for a shift manager, and to Roster for someone who can only read the roster", () => {
    expect(resolveShiftPolicyTab(undefined, shiftManager)).toBe("shifts");
    expect(resolveShiftPolicyTab(null, rosterOnly)).toBe("roster");
    expect(resolveShiftPolicyTab("shifts", rosterOnly)).toBe("roster");
  });

  it("never opens a tab the user may not see, and ignores unknown values", () => {
    expect(resolveShiftPolicyTab("shifts", rosterOnly)).toBe("roster");
    expect(resolveShiftPolicyTab("rotations", rosterOnly)).toBe("roster");
    expect(resolveShiftPolicyTab("roster", { canShifts: true, canRoster: false })).toBe("shifts");
    expect(resolveShiftPolicyTab("admin", shiftManager)).toBe("shifts");
  });
});
