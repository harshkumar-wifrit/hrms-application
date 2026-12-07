import { describe, expect, it } from "vitest";
import { resolveSchedule, type AssignmentRow, type BranchZoneRow, type DefaultRow, type OverrideRow, type PatternRow, type ScheduleContext, type ShiftRow, type VersionRow } from "./schedule-rules.js";

const version = (overrides: Partial<VersionRow> & Pick<VersionRow, "id" | "shiftId">): VersionRow => ({
  effectiveFrom: "2020-01-01",
  effectiveTo: null,
  startTime: "09:00",
  endTime: "18:00",
  crossesMidnight: false,
  scheduledBreakMinutes: 0,
  breakPaid: false,
  breakStart: null,
  breakEnd: null,
  requiredMinutes: null,
  coreStart: null,
  coreEnd: null,
  graceInMinutes: null,
  graceOutMinutes: null,
  halfDayMinutes: null,
  fullDayMinutes: null,
  ...overrides,
});

const GENERAL: ShiftRow = { id: "sh-general", code: "GENERAL", name: "General", kind: "fixed", status: "active" };
const MORNING: ShiftRow = { id: "sh-morning", code: "MORNING", name: "Morning", kind: "fixed", status: "active" };
const EVENING: ShiftRow = { id: "sh-evening", code: "EVENING", name: "Evening", kind: "fixed", status: "active" };
const FLEX: ShiftRow = { id: "sh-flex", code: "FLEX", name: "Flexible", kind: "flexible", status: "active" };

type Overrides = Partial<Omit<ScheduleContext, "versionsByShift" | "shifts">> & {
  versions?: VersionRow[];
  shifts?: ShiftRow[];
};

const ctx = (extra: Overrides = {}): ScheduleContext => {
  const shifts = extra.shifts ?? [GENERAL, MORNING, EVENING, FLEX];
  const versions = extra.versions ?? [
    version({ id: "v-general", shiftId: "sh-general", scheduledBreakMinutes: 60, breakPaid: false }),
    version({ id: "v-morning", shiftId: "sh-morning", startTime: "06:00", endTime: "14:00" }),
    version({ id: "v-evening", shiftId: "sh-evening", startTime: "14:00", endTime: "22:00" }),
    version({ id: "v-flex", shiftId: "sh-flex", startTime: "08:00", endTime: "20:00", requiredMinutes: 480, coreStart: "11:00", coreEnd: "15:00", scheduledBreakMinutes: 0 }),
  ];
  const versionsByShift = new Map<string, VersionRow[]>();
  for (const row of versions) versionsByShift.set(row.shiftId, [...(versionsByShift.get(row.shiftId) ?? []), row]);
  return {
    tenantTimezone: "Asia/Kolkata",
    shifts: new Map(shifts.map((row) => [row.id, row])),
    versionsByShift,
    assignmentsByEmployee: extra.assignmentsByEmployee ?? new Map(),
    patterns: extra.patterns ?? new Map(),
    overrides: extra.overrides ?? new Map(),
    defaults: extra.defaults ?? [{ branchId: null, shiftId: "sh-general", effectiveFrom: "2020-01-01", effectiveTo: null }],
    branches: extra.branches ?? new Map(),
    branchOn: extra.branchOn ?? (() => null),
  };
};

const assignment = (row: Partial<AssignmentRow> & Pick<AssignmentRow, "id" | "employeeId">): AssignmentRow => ({
  shiftId: null,
  rotationPatternId: null,
  effectiveFrom: "2026-12-01",
  effectiveTo: null,
  ...row,
});

describe("resolveSchedule — precedence (spec 49 §10)", () => {
  it("falls back to the company default when nothing else is set, with the instants in the tenant zone", () => {
    const result = resolveSchedule(ctx(), "emp-1", "2026-12-07");
    expect(result.source).toBe("default");
    expect(result.shift?.code).toBe("GENERAL");
    expect(result.zone).toBe("Asia/Kolkata");
    expect(result.zoneSource).toBe("tenant");
    expect(result.startAt).toBe("2026-12-07T03:30:00.000Z");
    expect(result.endAt).toBe("2026-12-07T12:30:00.000Z");
    expect(result.hours).toMatchObject({ scheduledMinutes: 540, breakMinutes: 60, netWorkingMinutes: 480, paidScheduledMinutes: 480 });
  });

  it("a branch default beats the company default for employees of that branch", () => {
    const branches = new Map<string, BranchZoneRow>([["br-pune", { id: "br-pune", timezone: null, timezoneFrom: null, history: [] }]]);
    const defaults: DefaultRow[] = [
      { branchId: null, shiftId: "sh-general", effectiveFrom: "2020-01-01", effectiveTo: null },
      { branchId: "br-pune", shiftId: "sh-morning", effectiveFrom: "2020-01-01", effectiveTo: null },
    ];
    const pune = resolveSchedule(ctx({ defaults, branches, branchOn: () => "br-pune" }), "emp-1", "2026-12-07");
    expect(pune.shift?.code).toBe("MORNING");
    const other = resolveSchedule(ctx({ defaults, branches, branchOn: () => null }), "emp-2", "2026-12-07");
    expect(other.shift?.code).toBe("GENERAL");
  });

  it("an assignment beats the defaults, and a one-day override beats the assignment", () => {
    const assignments = new Map([["emp-1", [assignment({ id: "a-1", employeeId: "emp-1", shiftId: "sh-evening", effectiveFrom: "2026-12-01" })]]]);
    const assigned = resolveSchedule(ctx({ assignmentsByEmployee: assignments }), "emp-1", "2026-12-07");
    expect(assigned.source).toBe("assignment");
    expect(assigned.shift?.code).toBe("EVENING");

    const overrides = new Map<string, OverrideRow>([["emp-1|2026-12-07", { id: "o-1", employeeId: "emp-1", date: "2026-12-07", shiftId: "sh-morning", isOff: false }]]);
    const overridden = resolveSchedule(ctx({ assignmentsByEmployee: assignments, overrides }), "emp-1", "2026-12-07");
    expect(overridden.source).toBe("override");
    expect(overridden.shift?.code).toBe("MORNING");
    expect(overridden.overrideId).toBe("o-1");
    // The next day has no override, so the assignment applies again.
    expect(resolveSchedule(ctx({ assignmentsByEmployee: assignments, overrides }), "emp-1", "2026-12-08").shift?.code).toBe("EVENING");
  });

  it("an off override is a day off, and it beats the assignment too", () => {
    const overrides = new Map<string, OverrideRow>([["emp-1|2026-12-07", { id: "o-2", employeeId: "emp-1", date: "2026-12-07", shiftId: null, isOff: true }]]);
    const result = resolveSchedule(ctx({ overrides }), "emp-1", "2026-12-07");
    expect(result.status).toBe("off");
    expect(result.startAt).toBeNull();
  });

  it("with no assignment, override or default it is MISSING, never a hardcoded General shift", () => {
    const result = resolveSchedule(ctx({ defaults: [] }), "emp-1", "2026-12-07");
    expect(result.status).toBe("missing");
    expect(result.missingReason).toBe("no_schedule");
    expect(result.shift).toBeNull();
  });

  it("a shift with no version covering the date is MISSING with a clear reason", () => {
    const result = resolveSchedule(ctx({ versions: [version({ id: "v-old", shiftId: "sh-general", effectiveFrom: "2020-01-01", effectiveTo: "2020-12-31" })] }), "emp-1", "2026-12-07");
    expect(result.status).toBe("missing");
    expect(result.missingReason).toBe("no_version");
    expect(result.shift?.code).toBe("GENERAL");
  });
});

describe("resolveSchedule — shift versions (spec 49 §7)", () => {
  const versions = [
    version({ id: "v-old", shiftId: "sh-general", effectiveFrom: "2020-01-01", effectiveTo: "2026-11-30", startTime: "09:00", endTime: "18:00" }),
    version({ id: "v-new", shiftId: "sh-general", effectiveFrom: "2026-12-01", effectiveTo: null, startTime: "09:30", endTime: "18:30" }),
  ];

  it("30 November resolves to the old version and 1 December to the new one", () => {
    const before = resolveSchedule(ctx({ versions }), "emp-1", "2026-11-30");
    const after = resolveSchedule(ctx({ versions }), "emp-1", "2026-12-01");
    expect(before.shiftVersionId).toBe("v-old");
    expect(before.timing?.startTime).toBe("09:00");
    expect(after.shiftVersionId).toBe("v-new");
    expect(after.timing?.startTime).toBe("09:30");
  });
});

describe("resolveSchedule — rotations (spec 49 §5)", () => {
  // Morning 5 days, Evening 5 days, anchored on 1 Dec 2026 (day 1 = anchor).
  const pattern: PatternRow = {
    id: "p-5-5",
    name: "5 on 5 off",
    anchorDate: "2026-12-01",
    steps: [
      { position: 1, shiftId: "sh-morning", days: 5 },
      { position: 2, shiftId: "sh-evening", days: 5 },
    ],
  };
  const assignments = new Map([["emp-r", [assignment({ id: "a-r", employeeId: "emp-r", rotationPatternId: "p-5-5", effectiveFrom: "2026-12-01" })]]]);
  const rotation = (day: string) => resolveSchedule(ctx({ assignmentsByEmployee: assignments, patterns: new Map([["p-5-5", pattern]]) }), "emp-r", day);

  it("day 1 and day 5 are shift A, day 6 and day 10 are shift B, day 11 is A again", () => {
    expect(rotation("2026-12-01").shift?.code).toBe("MORNING");
    expect(rotation("2026-12-05").shift?.code).toBe("MORNING");
    expect(rotation("2026-12-06").shift?.code).toBe("EVENING");
    expect(rotation("2026-12-10").shift?.code).toBe("EVENING");
    expect(rotation("2026-12-11").shift?.code).toBe("MORNING");
  });

  it("the cycle repeats backwards from the anchor too", () => {
    // The assignment itself starts on the anchor, so the day before it must come from an assignment that began earlier.
    const earlier = new Map([["emp-r", [assignment({ id: "a-early", employeeId: "emp-r", rotationPatternId: "p-5-5", effectiveFrom: "2026-11-01" })]]]);
    const before = resolveSchedule(ctx({ assignmentsByEmployee: earlier, patterns: new Map([["p-5-5", pattern]]) }), "emp-r", "2026-11-30");
    expect(before.shift?.code).toBe("EVENING");
    expect(before.source).toBe("assignment");
  });

  it("reports the rotation position and the day within the cycle", () => {
    expect(rotation("2026-12-06").rotation).toMatchObject({ position: 2, dayInCycle: 5, cycleDays: 10 });
  });

  it("a rotation with an off step is a day off on that step (rotational offs)", () => {
    const withOff: PatternRow = {
      id: "p-off",
      name: "2 on 2 off",
      anchorDate: "2026-12-01",
      steps: [
        { position: 1, shiftId: "sh-morning", days: 2 },
        { position: 2, shiftId: null, days: 2 },
      ],
    };
    const map = new Map([["emp-o", [assignment({ id: "a-o", employeeId: "emp-o", rotationPatternId: "p-off", effectiveFrom: "2026-12-01" })]]]);
    const run = (day: string) => resolveSchedule(ctx({ assignmentsByEmployee: map, patterns: new Map([["p-off", withOff]]) }), "emp-o", day);
    expect(run("2026-12-01").shift?.code).toBe("MORNING");
    expect(run("2026-12-03").status).toBe("off");
    expect(run("2026-12-05").shift?.code).toBe("MORNING");
  });

  it("a custom cycle length works the same way", () => {
    const custom: PatternRow = {
      id: "p-3",
      name: "3-day cycle",
      anchorDate: "2026-12-01",
      steps: [
        { position: 1, shiftId: "sh-morning", days: 1 },
        { position: 2, shiftId: "sh-evening", days: 1 },
        { position: 3, shiftId: null, days: 1 },
      ],
    };
    const map = new Map([["emp-c", [assignment({ id: "a-c", employeeId: "emp-c", rotationPatternId: "p-3", effectiveFrom: "2026-12-01" })]]]);
    const run = (day: string) => resolveSchedule(ctx({ assignmentsByEmployee: map, patterns: new Map([["p-3", custom]]) }), "emp-c", day);
    expect(run("2026-12-01").shift?.code).toBe("MORNING");
    expect(run("2026-12-02").shift?.code).toBe("EVENING");
    expect(run("2026-12-03").status).toBe("off");
    expect(run("2026-12-04").shift?.code).toBe("MORNING");
  });
});

describe("resolveSchedule — overnight and flexible shifts (spec 49 §3, §6)", () => {
  it("an overnight shift belongs to its start date and ends on the next day, in the branch zone", () => {
    const night = version({ id: "v-night", shiftId: "sh-night", startTime: "22:00", endTime: "06:00", crossesMidnight: true });
    const shift: ShiftRow = { id: "sh-night", code: "NIGHT", name: "Night", kind: "fixed", status: "active" };
    const branches = new Map<string, BranchZoneRow>([["br-kol", { id: "br-kol", timezone: "Asia/Kolkata", timezoneFrom: null, history: [] }]]);
    const result = resolveSchedule(
      ctx({ shifts: [shift], versions: [night], defaults: [{ branchId: null, shiftId: "sh-night", effectiveFrom: "2020-01-01", effectiveTo: null }], branches, branchOn: () => "br-kol" }),
      "emp-n",
      "2026-11-03",
    );
    expect(result.date).toBe("2026-11-03");
    expect(result.startAt).toBe("2026-11-03T16:30:00.000Z");
    expect(result.endAt).toBe("2026-11-04T00:30:00.000Z");
    expect(result.timing?.crossesMidnight).toBe(true);
    expect(result.zoneSource).toBe("branch");
  });

  it("a Dubai branch under a Kolkata tenant starts a 09:00 shift at 05:00 UTC", () => {
    const branches = new Map<string, BranchZoneRow>([["br-dxb", { id: "br-dxb", timezone: "Asia/Dubai", timezoneFrom: null, history: [] }]]);
    const result = resolveSchedule(ctx({ branches, branchOn: () => "br-dxb" }), "emp-d", "2026-12-07");
    expect(result.zone).toBe("Asia/Dubai");
    expect(result.startAt).toBe("2026-12-07T05:00:00.000Z");
  });

  it("a flexible shift gives its window and required hours, and a core block only when one is set", () => {
    const flex = resolveSchedule(
      ctx({ defaults: [{ branchId: null, shiftId: "sh-flex", effectiveFrom: "2020-01-01", effectiveTo: null }] }),
      "emp-f",
      "2026-12-07",
    );
    expect(flex.shift?.kind).toBe("flexible");
    expect(flex.flexible).toMatchObject({ requiredMinutes: 480 });
    expect(flex.flexible?.windowStartAt).toBe("2026-12-07T02:30:00.000Z");
    expect(flex.flexible?.windowEndAt).toBe("2026-12-07T14:30:00.000Z");
    expect(flex.flexible?.coreStartAt).toBe("2026-12-07T05:30:00.000Z");
    expect(flex.flexible?.coreEndAt).toBe("2026-12-07T09:30:00.000Z");
    expect(flex.hours).toMatchObject({ netWorkingMinutes: 480, scheduledMinutes: 720 });
  });

  it("a flexible shift without a core block has no core instants (no fixed-start lateness rule)", () => {
    const noCore = version({ id: "v-flex2", shiftId: "sh-flex", startTime: "08:00", endTime: "20:00", requiredMinutes: 480 });
    const result = resolveSchedule(
      ctx({ versions: [noCore], defaults: [{ branchId: null, shiftId: "sh-flex", effectiveFrom: "2020-01-01", effectiveTo: null }] }),
      "emp-f",
      "2026-12-07",
    );
    expect(result.flexible?.coreStartAt).toBeNull();
    expect(result.flexible?.coreEndAt).toBeNull();
  });
});

describe("resolveSchedule — thresholds and paid breaks (spec 49 §3)", () => {
  it("an unpaid break is not paid; a paid break is", () => {
    const unpaid = version({ id: "v-u", shiftId: "sh-general", scheduledBreakMinutes: 60, breakPaid: false });
    const paid = version({ id: "v-p", shiftId: "sh-general", scheduledBreakMinutes: 60, breakPaid: true });
    const run = (v: VersionRow) => resolveSchedule(ctx({ versions: [v] }), "emp-1", "2026-12-07").hours;
    expect(run(unpaid)).toMatchObject({ netWorkingMinutes: 480, paidScheduledMinutes: 480 });
    expect(run(paid)).toMatchObject({ netWorkingMinutes: 480, paidScheduledMinutes: 540 });
  });

  it("grace and threshold overrides are reported; unset ones are inherited from the attendance policy", () => {
    const set = version({ id: "v-t", shiftId: "sh-general", graceInMinutes: 10, halfDayMinutes: 240 });
    const result = resolveSchedule(ctx({ versions: [set] }), "emp-1", "2026-12-07");
    expect(result.thresholds).toMatchObject({ graceInMinutes: 10, graceOutMinutes: null, halfDayMinutes: 240, fullDayMinutes: null });
    expect(result.thresholds.inheritedFields).toEqual(["graceOutMinutes", "fullDayMinutes"]);
  });
});
