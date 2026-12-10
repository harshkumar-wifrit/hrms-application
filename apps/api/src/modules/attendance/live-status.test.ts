import { describe, expect, it } from "vitest";
import { ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../../lib/policy/types/attendance-rules.js";
import { evaluateDay, type AttendancePunch, type AttendanceSchedule } from "./evaluate-day.js";
import { liveAttendance } from "./live-status.js";

// Spec 51 item 4: the live reading of the Spec 50 evaluator's result. Asia/Kolkata is UTC+05:30, so 09:30 IST = 04:00Z.
const DAY = "2026-12-08";
const fixedShift = (startAt: string, endAt: string, graceIn: number | null = null): AttendanceSchedule => ({
  date: DAY, status: "scheduled", zone: "Asia/Kolkata", shift: { id: "s", name: "General", kind: "fixed" },
  startAt, endAt, flexible: null, hours: { scheduledMinutes: 540, breakMinutes: 60, netWorkingMinutes: 480 },
  thresholds: { graceInMinutes: graceIn, graceOutMinutes: null, halfDayMinutes: null, fullDayMinutes: null },
});
const GENERAL = fixedShift(`${DAY}T04:00:00.000Z`, `${DAY}T13:00:00.000Z`);

type Punch = { kind: AttendancePunch["direction"]; at: string; reviewFlags?: string[] };
const live = (opts: { punches: Punch[]; now: string; schedule?: AttendanceSchedule; config?: Partial<AttendanceRules>; holiday?: { kind: "holiday"; name: string } }) => {
  const schedule = opts.schedule ?? GENERAL;
  const config = { ...ATTENDANCE_RULES_DEFAULTS, ...opts.config };
  const result = evaluateDay({
    schedule, holiday: opts.holiday ?? null, leave: null, regularization: null,
    punches: opts.punches.map((p, i) => ({ id: String(i), source: "web", at: p.at, direction: p.kind })),
    rules: { config, policyName: "Standard", version: 1, scope: "Company" },
  });
  // The service's next-action rule: in → out, break_start → break_end (tracked only), out → in.
  let next: "in" | "out" | "break_end" = "in";
  for (const p of opts.punches) {
    if (p.kind === "in" || (config.breakMode === "tracked" && p.kind === "break_end")) next = "out";
    if (p.kind === "out") next = "in";
    if (config.breakMode === "tracked" && p.kind === "break_start") next = "break_end";
  }
  return { result, view: liveAttendance({
    punches: opts.punches.map((p) => ({ kind: p.kind, reviewFlags: p.reviewFlags ?? [] })), nextAction: next, result, schedule,
    lateGraceMinutes: config.lateGraceMinutes, now: new Date(opts.now),
  }) };
};

describe("liveAttendance", () => {
  it("09:42 on a 09:30 shift with 10 minutes' grace: Clocked In, Late by 12 min, explained by the shift start — not a missing punch", () => {
    const { result, view } = live({ punches: [{ kind: "in", at: `${DAY}T04:12:00.000Z` }], now: `${DAY}T04:13:00.000Z` });
    // The evaluator's own result is unchanged (Spec 50 semantics).
    expect(result.lateMinutes).toBe(12);
    expect(result.status).toBe("missing_punch");
    expect(result.explanation.primary).toBe("Missing punch — check-out is missing.");
    expect(view).toMatchObject({
      activity: "clocked_in", activityLabel: "Clocked In", state: "late", stateLabel: "Late by 12 min",
      explanation: "Shift starts at 09:30 AM with a 10-minute grace period.", attention: false, provisional: true,
      review: { required: false, reasons: [] },
    });
  });

  it("an arrival within grace is On Time", () => {
    const { view } = live({ punches: [{ kind: "in", at: `${DAY}T04:08:00.000Z` }], now: `${DAY}T06:00:00.000Z` });
    expect(view).toMatchObject({ activityLabel: "Clocked In", state: "on_time", stateLabel: "On Time" });
  });

  it("uses the shift's own grace when it overrides the policy", () => {
    const schedule = fixedShift(`${DAY}T04:00:00.000Z`, `${DAY}T13:00:00.000Z`, 15);
    const { view } = live({ punches: [{ kind: "in", at: `${DAY}T04:12:00.000Z` }], now: `${DAY}T05:00:00.000Z`, schedule });
    expect(view).toMatchObject({ state: "on_time", explanation: "Shift starts at 09:30 AM with a 15-minute grace period." });
  });

  it("before the first punch: Not Clocked In with the shift start", () => {
    const { view } = live({ punches: [], now: `${DAY}T03:00:00.000Z` });
    expect(view).toMatchObject({ activity: "not_clocked_in", stateLabel: "Not Clocked In", explanation: "Shift starts at 09:30 AM with a 10-minute grace period.", attention: false });
  });

  it("a tracked break shows On Break and keeps the arrival status", () => {
    const { view } = live({
      punches: [{ kind: "in", at: `${DAY}T04:12:00.000Z` }, { kind: "break_start", at: `${DAY}T07:30:00.000Z` }],
      now: `${DAY}T07:45:00.000Z`, config: { breakMode: "tracked" },
    });
    expect(view).toMatchObject({ activity: "on_break", activityLabel: "On Break", stateLabel: "Late by 12 min", attention: false });
    const back = live({
      punches: [{ kind: "in", at: `${DAY}T03:58:00.000Z` }, { kind: "break_start", at: `${DAY}T07:30:00.000Z` }, { kind: "break_end", at: `${DAY}T08:00:00.000Z` }],
      now: `${DAY}T08:05:00.000Z`, config: { breakMode: "tracked" },
    });
    expect(back.view).toMatchObject({ activity: "clocked_in", stateLabel: "On Time" });
  });

  it("after clock-out the evaluator's day result and explanation are shown", () => {
    const { result, view } = live({
      punches: [{ kind: "in", at: `${DAY}T04:12:00.000Z` }, { kind: "out", at: `${DAY}T13:05:00.000Z` }],
      now: `${DAY}T13:06:00.000Z`, config: { breakMode: "none" },
    });
    expect(result.status).toBe("late");
    expect(view).toMatchObject({ activity: "clocked_out", activityLabel: "Attendance Completed", state: "day_result", stateLabel: "Late", explanation: result.explanation.primary, attention: false });
    const onTime = live({ punches: [{ kind: "in", at: `${DAY}T04:00:00.000Z` }, { kind: "out", at: `${DAY}T13:00:00.000Z` }], now: `${DAY}T13:01:00.000Z`, config: { breakMode: "none" } });
    expect(onTime.view).toMatchObject({ stateLabel: "Present", explanation: "Present — completed 9 hours working time." });
  });

  it("still clocked in after the shift ended: Missing Clock Out needs attention", () => {
    const { view } = live({ punches: [{ kind: "in", at: `${DAY}T04:00:00.000Z` }], now: `${DAY}T13:30:00.000Z` });
    expect(view).toMatchObject({
      activity: "clocked_in", state: "missing_clock_out", stateLabel: "Missing Clock Out", attention: true,
      explanation: "Your shift ended at 06:30 PM. Please clock out, or ask HR to correct your attendance.",
    });
    // One minute before the end it is an ordinary active shift.
    expect(live({ punches: [{ kind: "in", at: `${DAY}T04:00:00.000Z` }], now: `${DAY}T12:59:00.000Z` }).view.attention).toBe(false);
  });

  it("an overnight shift (22:00–06:00) stays an active shift after midnight and ends at 06:00 the next morning", () => {
    const night = fixedShift(`${DAY}T16:30:00.000Z`, "2026-12-09T00:30:00.000Z");
    const punches: Punch[] = [{ kind: "in", at: `${DAY}T16:35:00.000Z` }];
    expect(live({ punches, now: "2026-12-08T20:00:00.000Z", schedule: night }).view).toMatchObject({
      activity: "clocked_in", state: "on_time", explanation: "Shift starts at 10:00 PM with a 10-minute grace period.", attention: false,
    });
    expect(live({ punches, now: "2026-12-09T00:31:00.000Z", schedule: night }).view).toMatchObject({
      state: "missing_clock_out", explanation: expect.stringContaining("06:00 AM"),
    });
  });

  it("offline and clock-drift punches add Review Required reasons without changing the status", () => {
    const { view } = live({
      punches: [{ kind: "in", at: `${DAY}T04:12:00.000Z`, reviewFlags: ["offline_sync"] }, { kind: "break_start", at: `${DAY}T07:00:00.000Z`, reviewFlags: ["clock_drift"] }],
      now: `${DAY}T07:10:00.000Z`, config: { breakMode: "tracked" },
    });
    expect(view.stateLabel).toBe("Late by 12 min");
    expect(view.review.required).toBe(true);
    expect(view.review.reasons).toEqual([
      "A punch was recorded offline. HR will review it.",
      "Your device clock did not match. The server time was used and HR will review it.",
    ]);
  });

  it("flags that share a fallback message list that reason once, so every reason text is unique", () => {
    const { view } = live({
      punches: [{ kind: "in", at: `${DAY}T04:12:00.000Z`, reviewFlags: ["out_of_fence", "location_unavailable"] }],
      now: `${DAY}T07:10:00.000Z`,
    });
    expect(view.review.reasons).toEqual(["A punch needs HR review."]);
  });

  it("a holiday, leave or weekly off speaks for itself, even when the employee works", () => {
    const { view } = live({ punches: [{ kind: "in", at: `${DAY}T04:30:00.000Z` }], now: `${DAY}T06:00:00.000Z`, holiday: { kind: "holiday", name: "Founders' Day" } });
    expect(view).toMatchObject({ activity: "clocked_in", state: "day_result", stateLabel: "Holiday", explanation: "Holiday — Founders' Day.", attention: false });
  });

  it("a flexible shift without core hours explains its window and is never late", () => {
    const schedule: AttendanceSchedule = {
      ...GENERAL, shift: { id: "f", name: "Flexi", kind: "flexible" }, startAt: null, endAt: null,
      flexible: { windowStartAt: `${DAY}T02:30:00.000Z`, windowEndAt: `${DAY}T14:30:00.000Z`, requiredMinutes: 480, coreStartAt: null, coreEndAt: null },
    };
    const { view } = live({ punches: [{ kind: "in", at: `${DAY}T06:00:00.000Z` }], now: `${DAY}T07:00:00.000Z`, schedule });
    expect(view).toMatchObject({ state: "on_time", explanation: "Flexible shift between 08:00 AM and 08:00 PM." });
  });

  it("no scheduled shift: No Shift, never a lateness claim", () => {
    const schedule: AttendanceSchedule = { ...GENERAL, status: "missing", shift: null, startAt: null, endAt: null, hours: null };
    const { view } = live({ punches: [{ kind: "in", at: `${DAY}T04:30:00.000Z` }], now: `${DAY}T05:00:00.000Z`, schedule });
    expect(view).toMatchObject({ activity: "clocked_in", state: "no_shift", stateLabel: "No Shift", attention: false });
  });
});
