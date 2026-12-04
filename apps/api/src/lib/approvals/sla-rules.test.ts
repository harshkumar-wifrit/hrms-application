import { describe, expect, it } from "vitest";
import { hasReached, reminderMarks, slaAction, type SlaStepState } from "./sla-rules.js";

const HOUR = 60 * 60 * 1000;
const START = new Date("2026-11-03T09:00:00.000Z");
const at = (hours: number): Date => new Date(START.getTime() + hours * HOUR);

const step = (overrides: Partial<SlaStepState> = {}): SlaStepState => ({
  kind: "reporting_manager",
  activatedAt: START,
  dueAt: at(24),
  reminded50At: null,
  reminded90At: null,
  ...overrides,
});

describe("APR-004 / NT-02 / NT-03 SLA thresholds", () => {
  it("does nothing before half of the time limit has passed", () => {
    expect(slaAction(step(), at(0))).toEqual({ kind: "none" });
    expect(slaAction(step(), at(11.99))).toEqual({ kind: "none" });
  });

  it("sends the 50 % reminder at exactly half (12 h of 24 h)", () => {
    expect(slaAction(step(), at(12))).toEqual({ kind: "remind", percent: 50 });
  });

  it("sends the 90 % reminder at 21.6 h of 24 h, not a minute before", () => {
    const justBefore = new Date(at(21.6).getTime() - 60_000);
    expect(slaAction(step({ reminded50At: at(12) }), justBefore)).toEqual({ kind: "none" });
    expect(slaAction(step({ reminded50At: at(12) }), at(21.6))).toEqual({ kind: "remind", percent: 90 });
  });

  it("sends each reminder once: a rerun after the reminder was recorded does nothing", () => {
    expect(slaAction(step({ reminded50At: at(12) }), at(13))).toEqual({ kind: "none" });
    expect(slaAction(step({ reminded50At: at(12), reminded90At: at(22) }), at(23))).toEqual({ kind: "none" });
  });

  it("a scan that was late sends one reminder for the latest threshold, never two", () => {
    expect(slaAction(step(), at(22))).toEqual({ kind: "remind", percent: 90 });
    // The 90 % reminder closes off the 50 % one, so the next scan has nothing left.
    expect(reminderMarks(90, at(22))).toEqual({ reminded50At: at(22), reminded90At: at(22) });
    expect(slaAction(step(reminderMarks(90, at(22))), at(22.1))).toEqual({ kind: "none" });
  });

  it("escalates when the time limit has run out, whatever was sent before", () => {
    expect(slaAction(step({ reminded50At: at(12), reminded90At: at(22) }), at(24))).toEqual({ kind: "escalate" });
    expect(slaAction(step(), at(100))).toEqual({ kind: "escalate" });
  });

  it("leaves a step HR already holds with HR instead of escalating it again", () => {
    expect(slaAction(step({ kind: "hr_escalation" }), at(30))).toEqual({ kind: "remind", percent: 90 });
    expect(slaAction(step({ kind: "hr_escalation", reminded50At: at(12), reminded90At: at(22) }), at(30))).toEqual({ kind: "none" });
  });

  it("does nothing for a step with no time limit", () => {
    expect(slaAction(step({ dueAt: null }), at(1000))).toEqual({ kind: "none" });
    expect(slaAction(step({ activatedAt: null }), at(1000))).toEqual({ kind: "none" });
    expect(hasReached({ activatedAt: START, dueAt: null }, 50, at(1000))).toBe(false);
  });

  it("measures a 1-hour limit the same way (30 and 54 minutes)", () => {
    const short = step({ dueAt: at(1) });
    expect(slaAction(short, new Date(START.getTime() + 29 * 60_000))).toEqual({ kind: "none" });
    expect(slaAction(short, new Date(START.getTime() + 30 * 60_000))).toEqual({ kind: "remind", percent: 50 });
    expect(slaAction(short, new Date(START.getTime() + 54 * 60_000))).toEqual({ kind: "remind", percent: 90 });
  });
});
