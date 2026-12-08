import { ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../../lib/policy/types/attendance-rules.js";
import type { AttendancePunch, EvaluateDayInput, EvaluateDayResult } from "./evaluate-day.js";

const monday = "2026-02-02";
const at = (hour: number, minute = 0, day = monday): string => `${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;
const punch = (time: string, direction: AttendancePunch["direction"], source = "web", id?: string): AttendancePunch => ({ at: time, direction, source, ...(id ? { id } : {}) });

export const standardInput = (overrides: Partial<EvaluateDayInput> = {}): EvaluateDayInput => ({
  schedule: {
    date: monday,
    status: "scheduled",
    zone: "UTC",
    shift: { id: "shift-day", name: "Day shift", kind: "fixed" },
    startAt: at(9, 30),
    endAt: at(17, 30),
    flexible: null,
    hours: { scheduledMinutes: 480, breakMinutes: 0, netWorkingMinutes: 480 },
    breakPaid: true,
    thresholds: { graceInMinutes: null, graceOutMinutes: null, halfDayMinutes: null, fullDayMinutes: null },
    isWeeklyOff: false,
  },
  holiday: null,
  punches: [punch(at(9, 30), "in"), punch(at(17, 30), "out")],
  leave: null,
  regularization: null,
  rules: {
    config: ATTENDANCE_RULES_DEFAULTS,
    policyName: "Standard Attendance Policy",
    version: 1,
    scope: "Company",
  },
  ...overrides,
});

const withRules = (input: EvaluateDayInput, config: Partial<AttendanceRules>, policy: Partial<EvaluateDayInput["rules"]> = {}): EvaluateDayInput => ({
  ...input,
  rules: { ...input.rules, config: { ...input.rules.config, ...config }, ...policy },
});

export type ExpectedDay = Partial<Pick<
  EvaluateDayResult,
  "status" | "flags" | "firstInAt" | "lastOutAt" | "workedMinutes" | "breakMinutes" | "netMinutes" | "lateMinutes" | "earlyExitMinutes" | "leaveFraction" | "lopFraction" | "payableFraction"
>> & { detailIncludes?: string };

export type AttendanceDayCase = { name: string; input: EvaluateDayInput; expected: ExpectedDay };

export const evaluateDayCases: AttendanceDayCase[] = [
  { name: "on-time arrival", input: standardInput(), expected: { status: "present", workedMinutes: 480, netMinutes: 480, lateMinutes: 0, flags: [], payableFraction: 1, lopFraction: 0 } },
  { name: "arrival inside the grace period", input: standardInput({ punches: [punch(at(9, 40), "in"), punch(at(17, 40), "out")] }), expected: { status: "present", lateMinutes: 10, flags: [] } },
  { name: "late arrival beyond grace", input: standardInput({ punches: [punch(at(9, 42), "in"), punch(at(17, 42), "out")] }), expected: { status: "late", lateMinutes: 12, flags: ["late"] } },
  { name: "arrival exactly at the half-day cutoff", input: standardInput({ punches: [punch(at(10, 0), "in"), punch(at(18, 0), "out")] }), expected: { status: "late", lateMinutes: 30, flags: ["late"] } },
  { name: "arrival beyond the half-day cutoff", input: standardInput({ punches: [punch(at(10, 1), "in"), punch(at(18, 1), "out")] }), expected: { status: "half_day", lateMinutes: 31, flags: ["late", "late_cutoff"], payableFraction: 0.5 } },
  { name: "flexible arrival with complete same-day compensation", input: withRules(standardInput({ punches: [punch(at(9, 50), "in"), punch(at(17, 50), "out")] }), { flexibleArrivalEnabled: true }), expected: { status: "present", lateMinutes: 20, flags: ["late", "flex_arrival_compensated"], netMinutes: 480, detailIncludes: "Flexible arrival compensation: 20 min" } },
  { name: "flexible arrival with incomplete compensation and standard rules", input: withRules(standardInput({ punches: [punch(at(9, 50), "in"), punch(at(17, 30), "out")] }), { flexibleArrivalEnabled: true }), expected: { status: "half_day", lateMinutes: 20, flags: ["early_exit", "late", "flex_compensation_incomplete"], netMinutes: 460 } },
  { name: "incomplete compensation can apply its configured absent action", input: withRules(standardInput({ punches: [punch(at(9, 50), "in"), punch(at(17, 30), "out")] }), { flexibleArrivalEnabled: true, incompleteCompensationAction: "absent" }), expected: { status: "absent", flags: ["early_exit", "late", "flex_compensation_incomplete", "incomplete_compensation_action"], payableFraction: 0 } },
  { name: "flexible arrival 09:40 with a 30-minute window moves checkout to 17:40", input: withRules(standardInput({ punches: [punch(at(9, 40), "in"), punch(at(17, 40), "out")] }), { flexibleArrivalEnabled: true }), expected: { status: "present", lateMinutes: 10, flags: ["flex_arrival_compensated"], netMinutes: 480, earlyExitMinutes: 0 } },
  { name: "flexible arrival 10:00 is the last compensated arrival and moves checkout to 18:00", input: withRules(standardInput({ punches: [punch(at(10, 0), "in"), punch(at(18, 0), "out")] }), { flexibleArrivalEnabled: true }), expected: { status: "present", lateMinutes: 30, flags: ["late", "flex_arrival_compensated"], netMinutes: 480, earlyExitMinutes: 0 } },
  { name: "flexible arrival after 10:00 gets no compensation and the half-day cutoff applies", input: withRules(standardInput({ punches: [punch(at(10, 1), "in"), punch(at(18, 1), "out")] }), { flexibleArrivalEnabled: true }), expected: { status: "half_day", lateMinutes: 31, flags: ["flex_arrival_exceeded", "late", "late_cutoff"] } },
  { name: "short work below half-day hours is absent", input: standardInput({ punches: [punch(at(9, 30), "in"), punch(at(12, 29), "out")] }), expected: { status: "absent", workedMinutes: 179, netMinutes: 179, payableFraction: 0, lopFraction: 1 } },
  { name: "short work between half-day and full-day hours is half day", input: standardInput({ punches: [punch(at(9, 30), "in"), punch(at(14, 30), "out")] }), expected: { status: "half_day", netMinutes: 300, payableFraction: 0.5, lopFraction: 0.5 } },
  { name: "early exit is flagged", input: standardInput({ punches: [punch(at(9, 30), "in"), punch(at(17, 0), "out")] }), expected: { status: "half_day", earlyExitMinutes: 30, flags: ["early_exit"] } },
  { name: "missing check-in", input: standardInput({ punches: [punch(at(17, 30), "out")] }), expected: { status: "missing_punch", firstInAt: null, flags: ["unmatched_out_ignored", "missing_check_in"], payableFraction: 0 } },
  { name: "missing check-out", input: standardInput({ punches: [punch(at(9, 30), "in")] }), expected: { status: "missing_punch", flags: ["missing_check_out"], payableFraction: 0 } },
  { name: "no punches is absent without a missing-punch flag", input: standardInput({ punches: [] }), expected: { status: "absent", flags: [], netMinutes: 0, payableFraction: 0 } },
  { name: "single punch follows the half-day setting", input: withRules(standardInput({ punches: [punch(at(9, 30), "in")] }), { singlePunchHandling: "half_day" }), expected: { status: "missing_punch", payableFraction: 0.5, lopFraction: 0.5 } },
  { name: "duplicate punches from different sources within 60 seconds merge", input: standardInput({ punches: [punch(at(9, 30), "in", "web"), punch(at(9, 30, ), "in", "device"), punch(at(17, 30), "out", "web"), punch(at(17, 30), "out", "device")] }), expected: { status: "present", workedMinutes: 480, flags: ["duplicate_punch_merged"] } },
  { name: "fixed unpaid break is deducted before thresholds", input: standardInput({ schedule: { ...standardInput().schedule, hours: { scheduledMinutes: 480, breakMinutes: 30, netWorkingMinutes: 450 }, breakPaid: false } , punches: [punch(at(9, 30), "in"), punch(at(17, 30), "out")] }), expected: { status: "half_day", workedMinutes: 480, breakMinutes: 30, netMinutes: 450 } },
  { name: "fixed paid break is recorded but not deducted", input: standardInput({ schedule: { ...standardInput().schedule, hours: { scheduledMinutes: 480, breakMinutes: 30, netWorkingMinutes: 450 }, breakPaid: true } }), expected: { status: "present", breakMinutes: 30, netMinutes: 480 } },
  { name: "tracked unpaid break punches are deducted", input: withRules(standardInput({ schedule: { ...standardInput().schedule, breakPaid: false }, punches: [punch(at(9, 30), "in"), punch(at(12, 0), "break_start"), punch(at(12, 30), "break_end"), punch(at(17, 30), "out")] }), { breakMode: "tracked" }), expected: { status: "half_day", breakMinutes: 30, netMinutes: 450 } },
  { name: "tracked paid breaks are not deducted", input: withRules(standardInput({ schedule: { ...standardInput().schedule, breakPaid: true }, punches: [punch(at(9, 30), "in"), punch(at(12, 0), "break_start"), punch(at(12, 30), "break_end"), punch(at(17, 30), "out")] }), { breakMode: "tracked" }), expected: { status: "present", breakMinutes: 30, netMinutes: 480 } },
  { name: "incomplete tracked break is flagged and completed time remains intact", input: withRules(standardInput({ schedule: { ...standardInput().schedule, breakPaid: false }, punches: [punch(at(9, 30), "in"), punch(at(12, 0), "break_start"), punch(at(17, 30), "out")] }), { breakMode: "tracked" }), expected: { status: "present", breakMinutes: 0, netMinutes: 480, flags: ["incomplete_break"] } },
  { name: "no-break mode does not deduct a shift break", input: withRules(standardInput({ schedule: { ...standardInput().schedule, hours: { scheduledMinutes: 480, breakMinutes: 30, netWorkingMinutes: 450 }, breakPaid: false } }), { breakMode: "none" }), expected: { status: "present", breakMinutes: 0, netMinutes: 480 } },
  { name: "rounding none leaves net minutes unchanged", input: standardInput({ punches: [punch(at(9, 30), "in"), punch(at(17, 29), "out")] }), expected: { status: "half_day", netMinutes: 479 } },
  { name: "nearest rounds before thresholds", input: withRules(standardInput({ punches: [punch(at(9, 30), "in"), punch(at(17, 29), "out")] }), { roundingMode: "nearest", roundingIntervalMinutes: 15 }), expected: { status: "present", netMinutes: 480 } },
  { name: "floor rounds down before thresholds", input: withRules(standardInput({ punches: [punch(at(9, 30), "in"), punch(at(17, 29), "out")] }), { roundingMode: "floor", roundingIntervalMinutes: 15 }), expected: { status: "half_day", netMinutes: 465 } },
  { name: "ceil rounds up before thresholds", input: withRules(standardInput({ punches: [punch(at(9, 30), "in"), punch(at(17, 29), "out")] }), { roundingMode: "ceil", roundingIntervalMinutes: 15 }), expected: { status: "present", netMinutes: 480 } },
  { name: "overnight shift uses supplied attendance-date instants", input: standardInput({ schedule: { ...standardInput().schedule, date: "2026-02-02", startAt: "2026-02-02T22:00:00.000Z", endAt: "2026-02-03T06:00:00.000Z" }, punches: [punch("2026-02-02T22:00:00.000Z", "in"), punch("2026-02-03T06:00:00.000Z", "out")] }), expected: { status: "present", workedMinutes: 480, netMinutes: 480 } },
  { name: "flexible shift uses its window and required hours instead of fixed arrival compensation", input: withRules(standardInput({ schedule: { ...standardInput().schedule, startAt: at(8), endAt: at(20), shift: { id: "flex", name: "Flex shift", kind: "flexible" }, flexible: { windowStartAt: at(8), windowEndAt: at(20), requiredMinutes: 480, coreStartAt: null, coreEndAt: null } }, punches: [punch(at(10), "in"), punch(at(18), "out")] }), { flexibleArrivalEnabled: true }), expected: { status: "present", lateMinutes: 0, earlyExitMinutes: 0, flags: ["flex_shift_uses_window_rules"] } },
  { name: "configured weekly off retains work minutes", input: standardInput({ schedule: { ...standardInput().schedule, date: "2026-02-01", startAt: "2026-02-01T09:30:00.000Z", endAt: "2026-02-01T17:30:00.000Z", isWeeklyOff: true }, punches: [punch("2026-02-01T09:30:00.000Z", "in"), punch("2026-02-01T17:30:00.000Z", "out")] }), expected: { status: "weekly_off", workedMinutes: 480, flags: ["worked_on_weekly_off"] } },
  { name: "holiday work retains minutes and takes precedence over weekly off", input: standardInput({ schedule: { ...standardInput().schedule, date: "2026-02-01", startAt: "2026-02-01T09:30:00.000Z", endAt: "2026-02-01T17:30:00.000Z", isWeeklyOff: true }, holiday: { kind: "holiday", name: "Test holiday" }, punches: [punch("2026-02-01T09:30:00.000Z", "in"), punch("2026-02-01T17:30:00.000Z", "out")] }), expected: { status: "holiday", workedMinutes: 480, flags: ["worked_on_holiday"] } },
  { name: "full-day approved leave overrides absent attendance", input: standardInput({ punches: [], leave: { approved: true, fraction: 1, name: "Annual leave" } }), expected: { status: "on_leave", leaveFraction: 1, payableFraction: 1, lopFraction: 0 } },
  { name: "half-day leave and partial attendance combine", input: standardInput({ punches: [punch(at(9, 30), "in"), punch(at(13, 30), "out")], leave: { approved: true, fraction: 0.5, name: "Annual leave" } }), expected: { status: "half_day", leaveFraction: 0.5, payableFraction: 1, lopFraction: 0, flags: ["early_exit", "partial_leave"] } },
  { name: "half-day leave without worked time leaves the other half unpaid", input: standardInput({ punches: [], leave: { approved: true, fraction: 0.5 } }), expected: { status: "half_day", leaveFraction: 0.5, payableFraction: 0.5, lopFraction: 0.5, flags: ["partial_leave"] } },
  { name: "approved HR correction regularizes missing punches", input: standardInput({ punches: [], regularization: { approved: true, reason: "Approved by HR", statusOverride: "present", workedMinutesOverride: 480 } }), expected: { status: "present", workedMinutes: 480, flags: ["hr_corrected"], payableFraction: 1 } },
  { name: "approved HR time correction produces corrected status", input: standardInput({ punches: [], regularization: { approved: true, reason: "Corrected clock record", firstInAt: at(9, 30), lastOutAt: at(17, 30) } }), expected: { status: "corrected", workedMinutes: 480, flags: ["hr_corrected"], payableFraction: 1 } },
  { name: "historical policy version and group scope appear in the detailed explanation", input: withRules(standardInput(), {}, { policyName: "Sales Attendance", version: 3, scope: "Employee Group Sales" }), expected: { status: "present", detailIncludes: "Rule: Sales Attendance v3 · Employee Group Sales." } },
  { name: "shift thresholds override policy values", input: standardInput({ schedule: { ...standardInput().schedule, thresholds: { graceInMinutes: 15, graceOutMinutes: 20, halfDayMinutes: 210, fullDayMinutes: 420 } }, punches: [punch(at(9, 42), "in"), punch(at(17, 42), "out")] }), expected: { status: "present", lateMinutes: 12, flags: [], detailIncludes: "Hours thresholds: 210 min half day; 420 min full day. Late grace 15 min" } },
];

// This fixed input is useful to callers that need to run several cases without depending on wall-clock time.
export const attendanceExamplePunch = punch;
