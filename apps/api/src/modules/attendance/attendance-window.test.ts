import { describe, expect, it } from "vitest";
import {
  LEGACY_WINDOW_MINUTES, belongsToDay, chooseWorkday, punchTimingFor, sessionStateOf, storedAttendanceDate, storedAutoClockOutAt, workdayWindow,
  type SessionPunch, type WorkdayCandidate,
} from "./attendance-window.js";
import { punchConflict, punchRejection } from "./punch-service.js";
import type { ScheduleResult } from "../shifts/schedule-rules.js";

// Attendance lifecycle: one Clock In and one Clock Out per attendance workday, configurable Early Clock In and Automatic
// Clock Out, and the workday of a night shift. Times are UTC unless a zone is named.
const M = 60_000;

const schedule = (date: string, startAt: string | null, endAt: string | null, zone = "UTC", punchWindow: ScheduleResult["punchWindow"] = { earlyClockInMinutes: null, autoClockOutMinutes: null }) => ({
  date, status: (startAt ? "scheduled" : "off") as ScheduleResult["status"], zone, startAt, endAt, punchWindow,
});

let seq = 0;
const punch = (direction: string, at: string, extra: Partial<SessionPunch> = {}): SessionPunch => ({ id: `p${++seq}`, direction, source: "web", punchedAt: new Date(at), ...extra });

const candidate = (sched: ReturnType<typeof schedule>, early: number | null, auto: number | null, punches: SessionPunch[] = []): WorkdayCandidate => {
  const timing = punchTimingFor(sched, { earlyClockInMinutes: early, autoClockOutMinutes: auto });
  const window = workdayWindow(sched, timing);
  const own = punches.filter((row) => belongsToDay(row, window));
  return { date: sched.date, schedule: sched as unknown as ScheduleResult, timing, window, punches: own, state: sessionStateOf(own) };
};

describe("timing inheritance", () => {
  it("a shift value wins, an empty shift value inherits the company rule, and an explicit 0 is never treated as empty", () => {
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: 30, autoClockOutMinutes: null } }, { earlyClockInMinutes: 120, autoClockOutMinutes: 240 }))
      .toEqual({ earlyClockInMinutes: 30, autoClockOutMinutes: 240 });
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: 0, autoClockOutMinutes: 0 } }, { earlyClockInMinutes: 120, autoClockOutMinutes: 240 }))
      .toEqual({ earlyClockInMinutes: 0, autoClockOutMinutes: 0 });
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: null, autoClockOutMinutes: null } }, { earlyClockInMinutes: 0, autoClockOutMinutes: 0 }))
      .toEqual({ earlyClockInMinutes: 0, autoClockOutMinutes: 0 });
  });

  it("a policy published before the settings existed (fields absent) configures nothing", () => {
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: null, autoClockOutMinutes: null } }, {})).toEqual({ earlyClockInMinutes: null, autoClockOutMinutes: null });
    expect(punchTimingFor({}, null)).toEqual({ earlyClockInMinutes: null, autoClockOutMinutes: null });
  });
});

describe("workday window", () => {
  it("night shift 10 Dec 18:00 → 11 Dec 05:00, Early Clock In 8 h, Automatic Clock Out 4 h: opens 10 Dec 10:00, closes 11 Dec 09:00", () => {
    const window = workdayWindow(schedule("2026-12-10", "2026-12-10T18:00:00.000Z", "2026-12-11T05:00:00.000Z"), { earlyClockInMinutes: 480, autoClockOutMinutes: 240 });
    expect(new Date(window.clockInOpensAt!).toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(new Date(window.autoClockOutAt!).toISOString()).toBe("2026-12-11T09:00:00.000Z");
    expect(window.start).toBe(window.clockInOpensAt);
    expect(window.end).toBe(window.autoClockOutAt);
  });

  it("the same night shift in a branch zone (Asia/Kolkata): the instants follow the zone's shift times", () => {
    // 18:00 IST = 12:30Z; 05:00 IST next day = 23:30Z on the 10th.
    const window = workdayWindow(schedule("2026-12-10", "2026-12-10T12:30:00.000Z", "2026-12-10T23:30:00.000Z", "Asia/Kolkata"), { earlyClockInMinutes: 480, autoClockOutMinutes: 240 });
    expect(new Date(window.clockInOpensAt!).toISOString()).toBe("2026-12-10T04:30:00.000Z");
    expect(new Date(window.autoClockOutAt!).toISOString()).toBe("2026-12-11T03:30:00.000Z");
  });

  it("zero: no early window, and automatic clock-out at the shift end", () => {
    const window = workdayWindow(schedule("2026-12-10", "2026-12-10T09:00:00.000Z", "2026-12-10T18:00:00.000Z"), { earlyClockInMinutes: 0, autoClockOutMinutes: 0 });
    expect(window.clockInOpensAt).toBe(Date.parse("2026-12-10T09:00:00.000Z"));
    expect(window.autoClockOutAt).toBe(Date.parse("2026-12-10T18:00:00.000Z"));
  });

  it("not configured: no restriction, no automatic closure, the legacy attribution margin", () => {
    const window = workdayWindow(schedule("2026-12-10", "2026-12-10T09:00:00.000Z", "2026-12-10T18:00:00.000Z"), { earlyClockInMinutes: null, autoClockOutMinutes: null });
    expect(window.clockInOpensAt).toBeNull();
    expect(window.autoClockOutAt).toBeNull();
    expect(window.start).toBe(Date.parse("2026-12-10T09:00:00.000Z") - LEGACY_WINDOW_MINUTES * M);
    expect(window.end).toBe(Date.parse("2026-12-10T18:00:00.000Z") + LEGACY_WINDOW_MINUTES * M);
  });

  it("a day without a shift is its local calendar day, with no restriction and no closure", () => {
    const window = workdayWindow(schedule("2026-12-12", null, null, "Asia/Kolkata"), { earlyClockInMinutes: 60, autoClockOutMinutes: 60 });
    expect(new Date(window.start).toISOString()).toBe("2026-12-11T18:30:00.000Z");
    expect(window.clockInOpensAt).toBeNull();
    expect(window.autoClockOutAt).toBeNull();
  });
});

describe("recorded workday and deadline", () => {
  it("a punch that recorded its workday belongs only to that workday, whatever the window says", () => {
    const window = { date: "2026-12-11", start: Date.parse("2026-12-11T00:00:00Z"), end: Date.parse("2026-12-11T23:59:59Z") };
    expect(belongsToDay({ punchedAt: new Date("2026-12-11T02:00:00Z"), clientMeta: { attendanceDate: "2026-12-10" } }, window)).toBe(false);
    expect(belongsToDay({ punchedAt: new Date("2026-12-11T02:00:00Z"), clientMeta: null }, window)).toBe(true);
    expect(storedAttendanceDate({ attendanceDate: "nonsense" })).toBeNull();
    expect(storedAutoClockOutAt({ autoClockOutAt: "2026-12-11T09:00:00.000Z" })).toBe(Date.parse("2026-12-11T09:00:00.000Z"));
    expect(storedAutoClockOutAt({ autoClockOutAt: null })).toBeNull();
  });
});

describe("overnight attribution", () => {
  const night = (date: string, punches: SessionPunch[] = []) => candidate(schedule(date, `${date}T18:00:00.000Z`, `2026-12-${String(Number(date.slice(8)) + 1).padStart(2, "0")}T05:00:00.000Z`), 480, 240, punches);

  it("a Clock Out after midnight goes to the open session of the night shift that began the day before", () => {
    const clockIn = punch("in", "2026-12-10T17:55:00.000Z", { clientMeta: { attendanceDate: "2026-12-10" } });
    const candidates = [night("2026-12-10", [clockIn]), night("2026-12-11", [clockIn])];
    expect(chooseWorkday(candidates, Date.parse("2026-12-11T05:10:00.000Z"), "out", "2026-12-11")?.date).toBe("2026-12-10");
  });

  it("an early Clock In at 10:00 belongs to that evening's shift, not to the previous night", () => {
    const candidates = [night("2026-12-09"), night("2026-12-10")];
    expect(chooseWorkday(candidates, Date.parse("2026-12-10T10:00:00.000Z"), "in", "2026-12-10")?.date).toBe("2026-12-10");
  });

  it("consecutive shifts whose windows overlap: Clock In goes to the next workday not yet started, Clock Out to the open one", () => {
    const previous = punch("in", "2026-12-09T18:00:00.000Z", { clientMeta: { attendanceDate: "2026-12-09" } });
    const day = (date: string, punches: SessionPunch[] = []) => candidate(schedule(date, `${date}T09:00:00.000Z`, `${date}T18:00:00.000Z`), 600, 900, punches);
    const open = [candidate(schedule("2026-12-09", "2026-12-09T18:00:00.000Z", "2026-12-10T05:00:00.000Z"), 0, 360, [previous]), day("2026-12-10")];
    const at = Date.parse("2026-12-10T08:00:00.000Z");
    expect(chooseWorkday(open, at, "in", "2026-12-10")?.date).toBe("2026-12-10");
    expect(chooseWorkday(open, at, "out", "2026-12-10")?.date).toBe("2026-12-09");
    expect(chooseWorkday(open, at, "view", "2026-12-10")?.date).toBe("2026-12-09");
  });

  it("outside every window, the workday of the local date", () => {
    const candidates = [night("2026-12-10")];
    expect(chooseWorkday(candidates, Date.parse("2026-12-10T01:00:00.000Z"), "in", "2026-12-10")?.date).toBe("2026-12-10");
  });
});

describe("today's workday after a completed earlier day (view)", () => {
  // Day shift 10 Dec 09:00–18:00 (Early Clock In 60 min, Automatic Clock Out 180 min), recorded as worked on 10 Dec.
  const dayShift10 = (punches: SessionPunch[]) => candidate(schedule("2026-12-10", "2026-12-10T09:00:00.000Z", "2026-12-10T18:00:00.000Z"), 60, 180, punches);
  const worked10 = [
    punch("in", "2026-12-10T09:00:00.000Z", { clientMeta: { attendanceDate: "2026-12-10" } }),
    punch("out", "2026-12-10T17:47:00.000Z", { clientMeta: { attendanceDate: "2026-12-10" } }),
  ];
  const autoClosed10 = [
    punch("in", "2026-12-10T09:00:00.000Z", { clientMeta: { attendanceDate: "2026-12-10" } }),
    punch("out", "2026-12-10T21:00:00.000Z", { source: "system", clientMeta: { attendanceDate: "2026-12-10" } }),
  ];
  // Night shift 11 Dec 18:00 → 12 Dec 05:00; its Clock In window opens 17:00 on 11 Dec.
  const night11 = candidate(schedule("2026-12-11", "2026-12-11T18:00:00.000Z", "2026-12-12T05:00:00.000Z"), 60, 180);

  it("completed yesterday and the next workday's window not yet open: the view is today's workday, not yesterday", () => {
    const at = Date.parse("2026-12-11T15:00:00.000Z");
    expect(chooseWorkday([dayShift10(worked10), night11], at, "view", "2026-12-11")?.date).toBe("2026-12-11");
  });

  it("the same state for the Clock In route: today's workday, whose window the caller then refuses as not yet open", () => {
    const at = Date.parse("2026-12-11T15:00:00.000Z");
    expect(chooseWorkday([dayShift10(worked10), night11], at, "in", "2026-12-11")?.date).toBe("2026-12-11");
  });

  it("a morning shift before its Clock In window: today's workday, not the completed day before", () => {
    const today = candidate(schedule("2026-12-11", "2026-12-11T09:00:00.000Z", "2026-12-11T18:00:00.000Z"), 60, 180);
    const at = Date.parse("2026-12-11T07:00:00.000Z");
    expect(chooseWorkday([dayShift10(worked10), today], at, "view", "2026-12-11")?.date).toBe("2026-12-11");
  });

  it("an earlier day closed automatically and pending review stays the view until it is reviewed", () => {
    const at = Date.parse("2026-12-11T15:00:00.000Z");
    expect(chooseWorkday([dayShift10(autoClosed10), night11], at, "view", "2026-12-11")?.date).toBe("2026-12-10");
  });

  it("a next day that is not today does not replace the completed day (no change between workdays)", () => {
    const tomorrow = candidate(schedule("2026-12-12", "2026-12-12T09:00:00.000Z", "2026-12-12T18:00:00.000Z"), 60, 180);
    const at = Date.parse("2026-12-10T20:00:00.000Z");
    expect(chooseWorkday([dayShift10(worked10), tomorrow], at, "view", "2026-12-10")?.date).toBe("2026-12-10");
  });

  it("an open session still wins over today's upcoming workday", () => {
    const at = Date.parse("2026-12-10T12:00:00.000Z");
    const openDay = dayShift10([worked10[0]!]);
    expect(chooseWorkday([openDay, night11], at, "view", "2026-12-10")?.date).toBe("2026-12-10");
  });
});

describe("single Clock In and Clock Out (punchRejection)", () => {
  const day = (punches: SessionPunch[] = [], early: number | null = 120, auto: number | null = 240) =>
    candidate(schedule("2026-12-10", "2026-12-10T09:00:00.000Z", "2026-12-10T18:00:00.000Z"), early, auto, punches);
  const clockIn = () => punch("in", "2026-12-10T08:55:00.000Z", { clientMeta: { attendanceDate: "2026-12-10", autoClockOutAt: "2026-12-10T22:00:00.000Z" } });
  const at = (iso: string) => Date.parse(iso);

  it("first Clock In succeeds; a second is refused", () => {
    expect(punchRejection("in", day(), at("2026-12-10T08:55:00Z"), "UTC", "fixed")).toBeNull();
    expect(punchRejection("in", day([clockIn()]), at("2026-12-10T09:30:00Z"), "UTC", "fixed")).toBe("You are already clocked in.");
  });

  it("first Clock Out succeeds; a second is refused; Clock In after completion is refused", () => {
    const first = clockIn();
    expect(punchRejection("out", day([first]), at("2026-12-10T18:05:00Z"), "UTC", "fixed")).toBeNull();
    const done = day([first, punch("out", "2026-12-10T18:05:00.000Z", { clientMeta: { attendanceDate: "2026-12-10" } })]);
    expect(punchRejection("out", done, at("2026-12-10T18:10:00Z"), "UTC", "fixed")).toMatch(/already clocked out/);
    expect(punchRejection("in", done, at("2026-12-10T18:10:00Z"), "UTC", "fixed")).toBe("Attendance for 10 December 2026 is already completed. You can clock in again on your next working day.");
  });

  it("Clock Out without a Clock In is refused", () => {
    expect(punchRejection("out", day(), at("2026-12-10T18:00:00Z"), "UTC", "fixed")).toMatch(/not clocked in/);
  });

  it("Clock In before the early window is refused; at the exact boundary it is accepted", () => {
    expect(punchRejection("in", day(), at("2026-12-10T06:59:59Z"), "UTC", "fixed")).toMatch(/^Clock In opens at/);
    expect(punchRejection("in", day(), at("2026-12-10T07:00:00Z"), "UTC", "fixed")).toBeNull();
  });

  it("explicit zero: Clock In opens exactly at the shift start", () => {
    expect(punchRejection("in", day([], 0), at("2026-12-10T08:59:00Z"), "UTC", "fixed")).toMatch(/^Clock In opens at/);
    expect(punchRejection("in", day([], 0), at("2026-12-10T09:00:00Z"), "UTC", "fixed")).toBeNull();
  });

  it("not configured: no early restriction (existing behaviour)", () => {
    expect(punchRejection("in", day([], null, null), at("2026-12-10T03:30:00Z"), "UTC", "fixed")).toBeNull();
  });

  it("manual Clock Out is available until the recorded deadline, refused after it", () => {
    expect(punchRejection("out", day([clockIn()]), at("2026-12-10T22:00:00Z"), "UTC", "fixed")).toBeNull();
    expect(punchRejection("out", day([clockIn()]), at("2026-12-10T22:00:01Z"), "UTC", "fixed")).toMatch(/closed automatically for HR review/);
  });

  it("after an automatic Clock Out neither punch is accepted, and the message says it is pending review", () => {
    const closed = day([clockIn(), punch("out", "2026-12-10T22:00:00.000Z", { source: "system", clientMeta: { attendanceDate: "2026-12-10" } })]);
    expect(closed.state.autoClosed).toBe(true);
    expect(punchRejection("out", closed, at("2026-12-10T22:05:00Z"), "UTC", "fixed")).toMatch(/closed automatically/);
    expect(punchRejection("in", closed, at("2026-12-10T22:05:00Z"), "UTC", "fixed")).toMatch(/closed automatically/);
  });

  it("Clock In after the day's automatic clock-out deadline is refused (the workday has closed)", () => {
    expect(punchRejection("in", day(), at("2026-12-10T22:30:00Z"), "UTC", "fixed")).toMatch(/closed at/);
  });

  it("tracked breaks only inside an open session", () => {
    expect(punchRejection("break_start", day([clockIn()]), at("2026-12-10T12:00:00Z"), "UTC", "tracked")).toBeNull();
    expect(punchRejection("break_end", day([clockIn()]), at("2026-12-10T12:00:00Z"), "UTC", "tracked")).toBe("You are not on a break.");
    expect(punchRejection("break_start", day(), at("2026-12-10T12:00:00Z"), "UTC", "tracked")).toMatch(/not clocked in/);
  });

  it("a day that already holds duplicate Clock Ins (historical data) accepts no further Clock In", () => {
    const legacy = day([punch("in", "2026-12-10T09:00:00.000Z"), punch("in", "2026-12-10T09:01:00.000Z")]);
    expect(punchRejection("in", legacy, at("2026-12-10T10:00:00Z"), "UTC", "fixed")).toBe("You are already clocked in.");
  });
  it("every refusal carries a reason the offline queue can act on (punchConflict)", () => {
    const reason = (...args: Parameters<typeof punchConflict>) => punchConflict(...args)?.reason ?? null;
    const done = day([clockIn(), punch("out", "2026-12-10T18:05:00.000Z", { clientMeta: { attendanceDate: "2026-12-10" } })]);
    const auto = day([clockIn(), punch("out", "2026-12-10T22:00:00.000Z", { source: "system", clientMeta: { attendanceDate: "2026-12-10" } })]);
    expect(reason("in", day([clockIn()]), at("2026-12-10T09:30:00Z"), "UTC", "fixed")).toBe("already_clocked_in");
    expect(reason("in", done, at("2026-12-10T18:10:00Z"), "UTC", "fixed")).toBe("attendance_completed");
    expect(reason("out", done, at("2026-12-10T18:10:00Z"), "UTC", "fixed")).toBe("attendance_completed");
    expect(reason("out", auto, at("2026-12-10T22:05:00Z"), "UTC", "fixed")).toBe("auto_clocked_out");
    expect(reason("in", day(), at("2026-12-10T06:00:00Z"), "UTC", "fixed")).toBe("clock_in_not_open");
    expect(reason("in", day(), at("2026-12-10T22:30:00Z"), "UTC", "fixed")).toBe("clock_in_closed");
    expect(reason("out", day(), at("2026-12-10T18:00:00Z"), "UTC", "fixed")).toBe("not_clocked_in");
    expect(reason("out", day([clockIn()]), at("2026-12-10T08:00:00Z"), "UTC", "fixed")).toBe("before_clock_in");
    expect(reason("out", day([clockIn()]), at("2026-12-10T22:00:01Z"), "UTC", "fixed")).toBe("clock_out_deadline_passed");
    expect(reason("break_end", day([clockIn()]), at("2026-12-10T12:00:00Z"), "UTC", "tracked")).toBe("not_on_break");
    expect(reason("break_start", day([clockIn()]), at("2026-12-10T12:00:00Z"), "UTC", "fixed")).toBe("breaks_not_tracked");
    expect(punchConflict("out", day([clockIn()]), at("2026-12-10T18:00:00Z"), "UTC", "fixed")).toBeNull();
  });
});
