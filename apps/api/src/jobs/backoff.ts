// Retry delays (spec 29): 1, 5, 25, then 125 minutes, each stretched or shrunk by up to 20% so a burst of jobs
// that failed together (a provider outage) does not retry in lockstep. Later attempts stay at 125 minutes.
const BASE_DELAYS_MINUTES = [1, 5, 25, 125] as const;
const JITTER = 0.2;
const MS_PER_MINUTE = 60 * 1000;

/** How long to wait before the next try, given how many attempts have been made so far (1 = the first failed). */
export const retryDelayMs = (attemptsMade: number, random: () => number = Math.random): number => {
  const index = Math.min(Math.max(Math.floor(attemptsMade), 1), BASE_DELAYS_MINUTES.length) - 1;
  const base = BASE_DELAYS_MINUTES[index]! * MS_PER_MINUTE;
  return Math.round(base * (1 - JITTER + random() * 2 * JITTER));
};
