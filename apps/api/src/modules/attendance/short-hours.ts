// Short hours (ATT-007; Spec 53 NT-07; Spec 55 exceptions) is the canonical `half_day` status without approved leave. The
// evaluator also assigns `half_day` for two policy reasons that are not short hours: a late arrival past the half-day
// cutoff (flag `late_cutoff`) and an incomplete flexible-arrival compensation with the half-day action (flag
// `incomplete_compensation_action`). Those two flags say which reason applies, so no status or flag is added here.

export const POLICY_HALF_DAY_FLAGS = ["late_cutoff", "incomplete_compensation_action"] as const;

/** Prisma filter for a short-hours day (the database form of `isShortHoursDay`). */
export const shortHoursWhere = {
  status: "half_day" as const,
  leaveFraction: 0,
  NOT: { flags: { hasSome: [...POLICY_HALF_DAY_FLAGS] } },
};

export const isShortHoursDay = (day: { status: string; leaveFraction: number; flags: readonly string[] }): boolean =>
  day.status === "half_day" && day.leaveFraction === 0 && !POLICY_HALF_DAY_FLAGS.some((flag) => day.flags.includes(flag));
