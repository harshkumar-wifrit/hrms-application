import { describe, expect, it } from "vitest";
import { attendanceDisplay, unprocessedLabel, type LiveAttendance } from "./attendance-display";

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
