import { addDaysToIso, dateOfIso, isoDateOf, todayInTimeZone } from "./dates.js";
import type { NoticeDuration, NoticePeriod } from "./policy/types/notice-period.js";
import type { ResolvedPolicy } from "./policy/resolve.js";

export type NoticeSource =
  | { kind: "contract"; policyVersionId: null; policyVersion: null }
  | { kind: "policy"; policyVersionId: string; policyVersion: number };

export type NoticeCalculation = {
  submittedOn: string;
  proposedLastWorkingDay: string;
  duration: NoticeDuration;
  source: NoticeSource;
  preferredLastWorkingDay: string | null;
  shortfallDays: number;
};

/** Calendar arithmetic on ISO dates. A month clamps to its final valid day. */
export const noticeLastWorkingDay = (submittedOn: string, duration: NoticeDuration): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(submittedOn) || isoDateOf(dateOfIso(submittedOn)) !== submittedOn) {
    throw new Error("Submission date must be a valid YYYY-MM-DD date");
  }
  if (!Number.isInteger(duration.length) || duration.length < 1) throw new Error("Notice length must be positive");
  if (duration.unit === "days") return addDaysToIso(submittedOn, duration.length);
  if (duration.unit !== "months") throw new Error("Unsupported notice unit");
  const [year, month, day] = submittedOn.split("-").map(Number) as [number, number, number];
  const targetMonth = new Date(Date.UTC(year, month - 1 + duration.length, 1));
  const lastDay = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0)).getUTCDate();
  const anniversary = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth(), Math.min(day, lastDay)));
  return addDaysToIso(isoDateOf(anniversary), -1);
};

export const calculateNotice = (input: {
  submittedOn: string;
  policy: ResolvedPolicy<NoticePeriod>;
  probation: boolean;
  contractOverride?: NoticeDuration | null;
  preferredLastWorkingDay?: string | null;
}): NoticeCalculation | null => {
  const duration = input.contractOverride ?? input.policy.config[input.probation ? "probation" : "confirmed"];
  if (!duration) return null;
  const source: NoticeSource = input.contractOverride
    ? { kind: "contract", policyVersionId: null, policyVersion: null }
    : input.policy.versionId && input.policy.version !== null
      ? { kind: "policy", policyVersionId: input.policy.versionId, policyVersion: input.policy.version }
      : (() => { throw new Error("A notice duration requires a published policy version"); })();
  const proposedLastWorkingDay = noticeLastWorkingDay(input.submittedOn, duration);
  const preferredLastWorkingDay = input.preferredLastWorkingDay ?? null;
  if (preferredLastWorkingDay && isoDateOf(dateOfIso(preferredLastWorkingDay)) !== preferredLastWorkingDay) {
    throw new Error("Preferred last working day must be a valid YYYY-MM-DD date");
  }
  const shortfallDays = preferredLastWorkingDay && preferredLastWorkingDay < proposedLastWorkingDay
    ? Math.round((dateOfIso(proposedLastWorkingDay).getTime() - dateOfIso(preferredLastWorkingDay).getTime()) / 86400000)
    : 0;
  return { submittedOn: input.submittedOn, proposedLastWorkingDay, duration, source, preferredLastWorkingDay, shortfallDays };
};

export const submissionDayInTenant = (timeZone: string, submittedAt: Date = new Date()): string =>
  todayInTimeZone(timeZone, submittedAt);
