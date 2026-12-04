// The time limit of an approval step (spec 38, APR-004; NT-02, NT-03): when a reminder is due and when a step has run out.
// Pure: no database, no clock of its own, so every boundary is tested directly.
//
// A step's `dueAt` is `activatedAt + slaHours` in plain calendar hours (Phase 1; the working-calendar refinement waits
// for holidays, LVE-007 — a step that becomes pending on Friday evening still runs through the weekend). The thresholds
// are constants here; making them per-chain settings is a Phase 2 question.

/** The share of the time limit used when a reminder (NT-02) goes out, each at most once. */
export const SLA_REMINDER_PERCENTS = [50, 90] as const;
export type SlaReminderPercent = (typeof SLA_REMINDER_PERCENTS)[number];

/** The share at which a step is escalated (NT-03). */
export const SLA_ESCALATION_PERCENT = 100;

export type SlaStepState = {
  kind: string;
  activatedAt: Date | null;
  dueAt: Date | null;
  reminded50At: Date | null;
  reminded90At: Date | null;
};

export type SlaAction = { kind: "none" } | { kind: "remind"; percent: SlaReminderPercent } | { kind: "escalate" };

/** Whether `percent` of the step's time has passed at `now`. Integer arithmetic, so 90 % of 24 h is exactly 21.6 h. */
export const hasReached = (step: Pick<SlaStepState, "activatedAt" | "dueAt">, percent: number, now: Date): boolean => {
  if (!step.activatedAt || !step.dueAt) return false;
  const total = step.dueAt.getTime() - step.activatedAt.getTime();
  if (total <= 0) return true;
  return (now.getTime() - step.activatedAt.getTime()) * 100 >= total * percent;
};

/**
 * What the scan should do with a pending step now:
 *   - at 100 %: escalate — except a step HR already holds, which has nowhere further to go (it stays with HR and is not
 *     escalated again; the reminders still apply);
 *   - at 90 % or 50 %: the highest threshold crossed that has not been sent. A scan that was late sends one reminder for
 *     the latest threshold, not one per threshold missed.
 */
export const slaAction = (step: SlaStepState, now: Date): SlaAction => {
  if (!step.activatedAt || !step.dueAt) return { kind: "none" };
  if (hasReached(step, SLA_ESCALATION_PERCENT, now) && step.kind !== "hr_escalation") return { kind: "escalate" };
  if (hasReached(step, 90, now) && !step.reminded90At) return { kind: "remind", percent: 90 };
  if (hasReached(step, 50, now) && !step.reminded50At && !step.reminded90At) return { kind: "remind", percent: 50 };
  return { kind: "none" };
};

/** The reminder columns to set when a reminder of `percent` goes out: a 90 % reminder also closes off the 50 % one. */
export const reminderMarks = (percent: SlaReminderPercent, now: Date): { reminded50At?: Date; reminded90At?: Date } =>
  percent === 90 ? { reminded50At: now, reminded90At: now } : { reminded50At: now };
