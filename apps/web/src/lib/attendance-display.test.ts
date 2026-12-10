import { describe, expect, it } from "vitest";
import { attendanceDisplay, offlineConflictOutcome, pendingPunchesKey, provisionalDayLabel, readPendingPunches, readUnrecordedPunches, unprocessedLabel, unrecordedPunchesKey, type LiveAttendance, type ProvisionalDay } from "./attendance-display";

const live = (over: Partial<LiveAttendance>): LiveAttendance => ({
  activity: "clocked_in", activityLabel: "Clocked In", state: "on_time", stateLabel: "On Time",
  explanation: "Shift starts at 09:30 AM with a 10-minute grace period.", attention: false, review: { required: false, reasons: [] }, ...over,
});
const view = (l?: LiveAttendance) => ({ live: l, result: { explanation: { primary: "Missing punch — check-out is missing." } } });

describe("attendanceDisplay", () => {
  it("late arrival in progress: Clocked In, Late by 12 min, the shift-start explanation — never the missing-punch text", () => {
    const d = attendanceDisplay(view(live({ state: "late", stateLabel: "Late by 12 min" })), []);
    expect(d).toMatchObject({ activityLabel: "Clocked In", stateLabel: "Late by 12 min", tone: "warning", explanation: "Shift starts at 09:30 AM with a 10-minute grace period.", attention: false });
  });

  it("on time is green; on break keeps the arrival status", () => {
    expect(attendanceDisplay(view(live({})), [])).toMatchObject({ stateLabel: "On Time", tone: "success" });
    expect(attendanceDisplay(view(live({ activity: "on_break", activityLabel: "On Break" })), [])).toMatchObject({ activityLabel: "On Break", stateLabel: "On Time" });
  });

  it("missing clock-out is the attention state", () => {
    expect(attendanceDisplay(view(live({ state: "missing_clock_out", stateLabel: "Missing Clock Out", attention: true })), [])).toMatchObject({ tone: "danger", attention: true });
  });

  it("does not repeat the activity as a status", () => {
    expect(attendanceDisplay(view(live({ activity: "not_clocked_in", activityLabel: "Not Clocked In", state: "not_clocked_in", stateLabel: "Not Clocked In" })), []).stateLabel).toBeNull();
  });

  it("a completed day colours the evaluator's result", () => {
    expect(attendanceDisplay(view(live({ activity: "clocked_out", activityLabel: "Clocked Out", state: "day_result", stateLabel: "Present" })), []).tone).toBe("success");
    expect(attendanceDisplay(view(live({ activity: "clocked_out", activityLabel: "Clocked Out", state: "day_result", stateLabel: "Half Day" })), []).tone).toBe("warning");
  });

  it("queued offline punches show Pending Sync and the activity they will create, with no attendance claim", () => {
    const d = attendanceDisplay(view(live({ activity: "not_clocked_in", activityLabel: "Not Clocked In", state: "not_clocked_in", stateLabel: "Not Clocked In" })), [{ kind: "in" }]);
    expect(d).toMatchObject({ activityLabel: "Clocked In", stateLabel: "Pending Sync", pendingSync: true });
    expect(attendanceDisplay(view(live({})), [{ kind: "in" }, { kind: "break_start" }]).activityLabel).toBe("On Break");
  });

  it("passes review reasons through", () => {
    const d = attendanceDisplay(view(live({ review: { required: true, reasons: ["A punch was recorded offline. HR will review it."] } })), []);
    expect(d.reviewReasons).toEqual(["A punch was recorded offline. HR will review it."]);
  });

  it("falls back to the day's explanation for an old replay without live", () => {
    expect(attendanceDisplay(view(undefined), [])).toMatchObject({ stateLabel: null, explanation: "Missing punch — check-out is missing." });
  });
});

describe("unprocessedLabel (employee history: dates with no processed day)", () => {
  const calendar = { today: "2026-12-09", timezone: "Asia/Kolkata", joinedOn: "2026-12-03" };
  it("labels dates before joining, upcoming dates and today without claiming a status", () => {
    expect(unprocessedLabel("2026-12-01", calendar, null)).toBe("Before joining");
    expect(unprocessedLabel("2026-12-10", calendar, null)).toBe("Upcoming");
    expect(unprocessedLabel("2026-12-09", calendar, null)).toBe("Today · provisional");
    expect(unprocessedLabel("2026-12-05", calendar, null)).toBe("Not processed yet");
  });
  it("shows today's live reading as provisional", () => {
    expect(unprocessedLabel("2026-12-09", calendar, { date: "2026-12-09", live: { activityLabel: "Working", stateLabel: "On time" } })).toBe("Today · On time (provisional)");
  });
  it("falls back to the neutral label until the API has answered", () => {
    expect(unprocessedLabel("2026-12-10", null, null)).toBe("Not processed");
  });
});

describe("provisionalDayLabel (saved punches awaiting processing)", () => {
  const day = (over: Partial<ProvisionalDay>): ProvisionalDay => ({ date: "2026-12-09", state: "pending_processing", stateLabel: "Pending Processing", reason: null,
    firstInAt: "2026-12-09T03:30:00.000Z", lastOutAt: "2026-12-09T12:30:00.000Z", workedMinutes: 540, netMinutes: 480, breakMinutes: 60,
    shift: null, punches: [], provisional: true, ...over });
  it("shows the server's processing state, never an attendance status", () => {
    expect(provisionalDayLabel(day({}), 0)).toEqual({ label: "Pending Processing", state: "pending_processing", detail: null });
    expect(provisionalDayLabel(day({ state: "in_progress", stateLabel: "In Progress" }), 0)?.label).toBe("In Progress");
  });
  it("a blocked day says why", () => {
    expect(provisionalDayLabel(day({ state: "processing_blocked", stateLabel: "Processing Blocked", reason: "No published attendance rules policy applies on 2026-12-08." }), 0))
      .toMatchObject({ label: "Processing Blocked", detail: "No published attendance rules policy applies on 2026-12-08." });
  });
  it("queued device punches are Pending Sync and never shown as server-confirmed", () => {
    expect(provisionalDayLabel(undefined, 2)).toMatchObject({ label: "Pending Sync", state: "pending_sync" });
    expect(provisionalDayLabel(day({ state: "in_progress", stateLabel: "In Progress" }), 1)).toMatchObject({ label: "In Progress", detail: "1 pending sync" });
    expect(provisionalDayLabel(undefined, 0)).toBeNull();
  });
  it("reads the device queue defensively", () => {
    expect(readPendingPunches(null)).toEqual([]);
    expect(readPendingPunches("not json")).toEqual([]);
    expect(readPendingPunches(JSON.stringify([{ kind: "in", capturedAt: "2026-12-10T03:00:00.000Z" }, { bad: true }]))).toHaveLength(1);
    expect(pendingPunchesKey("t1", "e1")).toBe("attendance-pending:t1:e1");
  });
});

describe("attendance lifecycle timing", () => {
  it("shows a next-day time with its day, a same-day time as the clock time only", async () => {
    const { momentLabel } = await import("./attendance-display");
    const reference = new Date("2026-12-10T12:00:00Z");
    expect(momentLabel("2026-12-10T18:00:00Z", "UTC", reference)).toMatch(/^6:00\sPM$/);
    expect(momentLabel("2026-12-11T09:00:00Z", "UTC", reference)).toMatch(/^Fri,? 11 Dec, 9:00\sAM$/);
  });

  it("Clock In is closed before the early window opens and open from the exact boundary", async () => {
    const { clockInNotYetOpen } = await import("./attendance-display");
    const timing = { clockInOpensAt: "2026-12-10T07:00:00Z", autoClockOutAt: null };
    expect(clockInNotYetOpen(timing, new Date("2026-12-10T06:59:59Z"))).toBe(true);
    expect(clockInNotYetOpen(timing, new Date("2026-12-10T07:00:00Z"))).toBe(false);
    expect(clockInNotYetOpen({ clockInOpensAt: null, autoClockOutAt: null }, new Date("2026-12-10T01:00:00Z"))).toBe(false);
  });

  it("an automatic clock-out reads as a warning, never as a finished day", () => {
    expect(attendanceDisplay(view(live({ activity: "clocked_out", activityLabel: "Automatically Clocked Out", state: "auto_clock_out", stateLabel: "Pending Review" })), []).tone).toBe("warning");
  });
});

describe("offlineConflictOutcome (a refused offline punch)", () => {
  it("lets go only of a punch whose action is already recorded", () => {
    expect(offlineConflictOutcome("in", "already_clocked_in")).toBe("duplicate");
    expect(offlineConflictOutcome("break_start", "already_on_break")).toBe("duplicate");
    expect(offlineConflictOutcome("in", "attendance_completed")).toBe("completed");
    expect(offlineConflictOutcome("out", "attendance_completed")).toBe("completed");
  });
  it("keeps every punch that may be the only evidence of a real time", () => {
    for (const reason of ["auto_clocked_out", "clock_out_deadline_passed", "clock_in_closed", "clock_in_not_open", "not_clocked_in", "before_clock_in", "request_key_reused", "something_new", undefined, null, 42]) {
      expect(offlineConflictOutcome("out", reason)).toBe("keep");
    }
    expect(offlineConflictOutcome("in", "auto_clocked_out")).toBe("keep");
    expect(offlineConflictOutcome("break_end", "not_on_break")).toBe("keep");
  });
});

describe("readUnrecordedPunches", () => {
  it("reads valid entries and ignores malformed storage", () => {
    const item = { kind: "out", capturedAt: "2026-12-10T18:02:00Z", idempotencyKey: "k1", message: "closed automatically", reason: "auto_clocked_out" };
    expect(readUnrecordedPunches(JSON.stringify([item, { kind: "teleport" }, null]))).toEqual([item]);
    expect(readUnrecordedPunches("not json")).toEqual([]);
    expect(readUnrecordedPunches(null)).toEqual([]);
    expect(unrecordedPunchesKey("t", "e")).toBe("attendance-unrecorded:t:e");
  });
});
