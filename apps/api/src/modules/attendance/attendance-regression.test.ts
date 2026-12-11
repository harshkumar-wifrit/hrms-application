import { describe, expect, it } from "vitest";
import { belongsToDay, chooseWorkday, punchTimingFor, sessionStateOf, workdayWindow, type SessionPunch, type WorkdayCandidate } from "./attendance-window.js";
import { punchConflict } from "./punch-service.js";
import type { ScheduleResult } from "../shifts/schedule-rules.js";

// Regression matrix for the single Clock In / Clock Out rule (spec 51 lifecycle). Every timing is an explicit fixture: shift
// times, Early Clock In and Automatic Clock Out are passed in, never read from a company default, and every instant is fixed.

const MIN = 60_000;
let seq = 0;

type Fixture = { date: string; start: string; end: string; zone?: string; early: number | null; auto: number | null };

const punch = (direction: string, at: string, clientMeta: Record<string, unknown>, source = "web"): SessionPunch =>
  ({ id: `r${++seq}`, direction, source, punchedAt: new Date(at), clientMeta });

/** A workday's candidate, with its punches attributed the same way the live route attributes them. */
const workday = (fixture: Fixture, punches: SessionPunch[] = []): WorkdayCandidate => {
  const schedule = { date: fixture.date, status: "scheduled", zone: fixture.zone ?? "UTC", startAt: fixture.start, endAt: fixture.end,
    punchWindow: { earlyClockInMinutes: fixture.early, autoClockOutMinutes: fixture.auto } } as unknown as ScheduleResult;
  const timing = punchTimingFor(schedule, { earlyClockInMinutes: null, autoClockOutMinutes: null });
  const window = workdayWindow(schedule, timing);
  const own = punches.filter((row) => belongsToDay(row, window));
  return { date: fixture.date, schedule, timing, window, punches: own, state: sessionStateOf(own) };
};

// 09:00–17:00 day shift, Early Clock In 60 min (opens 08:00), Automatic Clock Out 60 min (deadline 18:00).
const day = (date: string, punches: SessionPunch[] = []) =>
  workday({ date, start: `${date}T09:00:00.000Z`, end: `${date}T17:00:00.000Z`, early: 60, auto: 60 }, punches);

const decide = (kind: "in" | "out" | "break_start" | "break_end", candidate: WorkdayCandidate | null, at: string, zone = "UTC") =>
  candidate ? punchConflict(kind, candidate, Date.parse(at), zone, "tracked") : null;

describe("single Clock In / Clock Out per workday (regression)", () => {
  const completedAt = (date: string) => [punch("in", `${date}T09:02:00.000Z`, { attendanceDate: date }), punch("out", `${date}T17:01:00.000Z`, { attendanceDate: date })];

  it("duplicate Clock In on an open workday is refused", () => {
    const candidate = day("2026-12-11", [punch("in", "2026-12-11T09:02:00.000Z", { attendanceDate: "2026-12-11" })]);
    expect(decide("in", candidate, "2026-12-11T10:00:00.000Z")?.reason).toBe("already_clocked_in");
  });

  it("duplicate Clock Out after the workday is completed is refused", () => {
    const candidate = day("2026-12-11", completedAt("2026-12-11"));
    expect(decide("out", candidate, "2026-12-11T17:30:00.000Z")?.reason).toBe("attendance_completed");
  });

  it("Clock Out without a Clock In is refused", () => {
    expect(decide("out", day("2026-12-11"), "2026-12-11T10:00:00.000Z")?.reason).toBe("not_clocked_in");
  });

  it("Clock In after completing the same workday is refused", () => {
    const candidate = day("2026-12-11", completedAt("2026-12-11"));
    expect(decide("in", candidate, "2026-12-11T17:30:00.000Z")?.reason).toBe("attendance_completed");
  });

  it("Clock In after the automatic completion of the same workday is refused and points to HR review", () => {
    const autoClosed = [punch("in", "2026-12-11T09:02:00.000Z", { attendanceDate: "2026-12-11" }), punch("out", "2026-12-11T18:00:00.000Z", { attendanceDate: "2026-12-11", automatic: true }, "system")];
    const candidate = day("2026-12-11", autoClosed);
    const conflict = decide("in", candidate, "2026-12-11T18:30:00.000Z");
    expect(conflict?.reason).toBe("auto_clocked_out");
    expect(conflict?.message).toMatch(/pending HR review/);
  });

  it("the next workday before its Early Clock In window opens is refused, and attributed to that next workday", () => {
    const candidates = [day("2026-12-11", completedAt("2026-12-11")), day("2026-12-12")];
    const at = "2026-12-12T07:30:00.000Z"; // the 12 Dec window opens 08:00
    const chosen = chooseWorkday(candidates, Date.parse(at), "in", "2026-12-12");
    expect(chosen?.date).toBe("2026-12-12");
    expect(decide("in", chosen, at)?.reason).toBe("clock_in_not_open");
  });

  it("the next workday after its Early Clock In window opens is accepted", () => {
    const candidates = [day("2026-12-11", completedAt("2026-12-11")), day("2026-12-12")];
    const at = "2026-12-12T08:30:00.000Z";
    const chosen = chooseWorkday(candidates, Date.parse(at), "in", "2026-12-12");
    expect(chosen?.date).toBe("2026-12-12");
    expect(decide("in", chosen, at)).toBeNull();
  });

  it("a workday in progress is not displaced by the next day when the shift spans the whole day (bug fixed: 18:21 Clock In)", () => {
    // 00:00–23:59 shift, no early window configured (legacy): the next workday's margin opens at 18:00 the evening before.
    const full = (date: string, punches: SessionPunch[] = []) => workday({ date, start: `${date}T00:00:00.000Z`, end: `${date}T23:59:00.000Z`, early: null, auto: null }, punches);
    const at = "2026-12-11T18:21:00.000Z";
    const chosen = chooseWorkday([full("2026-12-11"), full("2026-12-12")], Date.parse(at), "in", "2026-12-11");
    expect(chosen?.date).toBe("2026-12-11");
  });

  it("overlapping workdays: Clock In goes to the workday in progress, Clock Out to the open session", () => {
    const night = (date: string, next: string, punches: SessionPunch[] = []) =>
      workday({ date, start: `${date}T18:00:00.000Z`, end: `${next}T05:00:00.000Z`, early: 480, auto: 240 }, punches);
    const open = [night("2026-12-10", "2026-12-11", [punch("in", "2026-12-10T17:50:00.000Z", { attendanceDate: "2026-12-10" })]), night("2026-12-11", "2026-12-12")];
    expect(chooseWorkday(open, Date.parse("2026-12-11T03:00:00.000Z"), "out", "2026-12-11")?.date).toBe("2026-12-10");
    // The 12 Dec night shift opens at 10:00 on 11 Dec, so the open 10 Dec session takes this Clock In, which is then refused.
    expect(chooseWorkday(open, Date.parse("2026-12-11T03:00:00.000Z"), "in", "2026-12-11")?.date).toBe("2026-12-10");
  });

  it("Asia/Kolkata workday: 09:00 IST shift, instants are judged in the branch zone, not in UTC", () => {
    // 09:00 IST = 03:30 UTC. Window opens 08:00 IST (02:30 UTC) and closes 18:00 IST (12:30 UTC).
    const ist = (date: string, punches: SessionPunch[] = []) => workday({ date, zone: "Asia/Kolkata", start: `${date}T03:30:00.000Z`, end: `${date}T11:30:00.000Z`, early: 60, auto: 60 }, punches);
    const candidates = [ist("2026-12-11")];
    expect(decide("in", chooseWorkday(candidates, Date.parse("2026-12-11T02:20:00.000Z"), "in", "2026-12-11"), "2026-12-11T02:20:00.000Z", "Asia/Kolkata")?.reason).toBe("clock_in_not_open");
    expect(decide("in", chooseWorkday(candidates, Date.parse("2026-12-11T02:45:00.000Z"), "in", "2026-12-11"), "2026-12-11T02:45:00.000Z", "Asia/Kolkata")).toBeNull();
  });

  it("per-shift Early Clock In overrides the company rule; an empty shift value inherits it; an explicit zero is kept", () => {
    const rules = { earlyClockInMinutes: 60, autoClockOutMinutes: 30 };
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: 120, autoClockOutMinutes: null } }, rules).earlyClockInMinutes).toBe(120);
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: null, autoClockOutMinutes: null } }, rules).earlyClockInMinutes).toBe(60);
    expect(punchTimingFor({ punchWindow: { earlyClockInMinutes: 0, autoClockOutMinutes: null } }, rules).earlyClockInMinutes).toBe(0);
    // The same instant is accepted under a 2-hour override and refused under the company's 1-hour rule.
    const overridden = workday({ date: "2026-12-11", start: "2026-12-11T09:00:00.000Z", end: "2026-12-11T17:00:00.000Z", early: 120, auto: 60 });
    const company = workday({ date: "2026-12-11", start: "2026-12-11T09:00:00.000Z", end: "2026-12-11T17:00:00.000Z", early: 60, auto: 60 });
    expect(decide("in", overridden, "2026-12-11T07:30:00.000Z")).toBeNull();
    expect(decide("in", company, "2026-12-11T07:30:00.000Z")?.reason).toBe("clock_in_not_open");
  });

  it("a Clock In while the workday is still open is refused, even after its deadline", () => {
    const open = day("2026-12-11", [punch("in", "2026-12-11T09:02:00.000Z", { attendanceDate: "2026-12-11", autoClockOutAt: "2026-12-11T18:00:00.000Z" })]);
    expect(decide("in", open, "2026-12-11T18:30:00.000Z")?.reason).toBe("already_clocked_in");
  });
});
