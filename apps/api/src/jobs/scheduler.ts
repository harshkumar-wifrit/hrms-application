// The scheduler tick (spec 29): turns due `JobSchedule` rows into jobs. Safe to run on every worker at once —
// each schedule is locked `FOR UPDATE SKIP LOCKED` while it is handled, and the job's idempotency key
// (`<type>:<YYYY-MM-DDTHH:mm>`, UTC) means even two ticks that both get through enqueue one job.
import { platformPrisma } from "../lib/prisma.js";
import { cronMatches, parseCron } from "./cron.js";
import { enqueue } from "./enqueue.js";

const MS_PER_MINUTE = 60 * 1000;

/**
 * How far back a tick looks for a minute it missed (a tick that was late, a worker restarting). A schedule is not
 * "caught up" beyond this: a daily job missed during a day-long outage runs at its next slot, not as a backlog.
 */
export const SCHEDULER_LOOKBACK_MINUTES = 10;

const startOfMinute = (instant: Date): Date => new Date(Math.floor(instant.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE);

/** `2026-10-22T09:30` — the minute a schedule fired for, in UTC, as it appears in the idempotency key. */
export const minuteKey = (minute: Date): string => minute.toISOString().slice(0, 16);

export type SchedulerTickResult = {
  /** Schedules that fired and put a job on the queue (or found it already there). */
  fired: number;
  /** Schedules that could not be handled, with why — one broken row never stops the others. */
  failures: { scheduleId: string; message: string }[];
};

const fireIfDue = async (scheduleId: string, now: Date): Promise<boolean> =>
  platformPrisma.$transaction(async (tx) => {
    // Another worker holding this row means it is handling the schedule right now.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "JobSchedule" WHERE "id" = ${scheduleId} AND "enabled" = true FOR UPDATE SKIP LOCKED`;
    if (locked.length === 0) return false;

    // Read after taking the lock, so a tick that just finished on another worker is seen.
    const schedule = await tx.jobSchedule.findUnique({ where: { id: scheduleId } });
    if (!schedule) return false;

    const cron = parseCron(schedule.cron);
    const currentMinute = startOfMinute(now);
    const earliest = new Date(currentMinute.getTime() - SCHEDULER_LOOKBACK_MINUTES * MS_PER_MINUTE);

    // The latest due minute newer than the last one this schedule ran for.
    let due: Date | null = null;
    for (let minute = currentMinute; minute >= earliest; minute = new Date(minute.getTime() - MS_PER_MINUTE)) {
      if (schedule.lastRunAt && minute <= schedule.lastRunAt) break;
      if (cronMatches(cron, minute, schedule.timezone)) {
        due = minute;
        break;
      }
    }
    if (!due) return false;

    await enqueue(tx, { type: schedule.type, payload: {}, tenantId: schedule.tenantId, runAt: now, idempotencyKey: `${schedule.type}:${minuteKey(due)}` });
    await tx.jobSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: due } });
    return true;
  });

export const runSchedulerTick = async (now: Date = new Date()): Promise<SchedulerTickResult> => {
  const schedules = await platformPrisma.jobSchedule.findMany({ where: { enabled: true }, select: { id: true } });

  const result: SchedulerTickResult = { fired: 0, failures: [] };
  for (const { id } of schedules) {
    try {
      if (await fireIfDue(id, now)) result.fired += 1;
    } catch (err) {
      result.failures.push({ scheduleId: id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
};

/**
 * How far back a missed-slot search looks for a due minute. A daily schedule's latest missed slot is always within a day of
 * now, so two days also covers a schedule whose tenant timezone differs from the worker's.
 */
const MISSED_SEARCH_MINUTES = 2 * 24 * 60;

/**
 * Recovers schedules whose due slot passed while no worker was running (worker down, or restarted after the slot). The
 * regular tick only fires a slot within `SCHEDULER_LOOKBACK_MINUTES` of it, so a slot that passed earlier is found here: the
 * newest due minute before that window that is later than `lastRunAt` (or `createdAt` for a schedule never run). One job
 * is queued for that slot, keyed by it, and `lastRunAt` moves to it in the same locked transaction, so overlapping workers
 * and repeated checks queue it once. Several missed slots collapse into this one job, which catches up the history itself.
 * Only the schedule types named in `types` are touched.
 */
export const runMissedScheduleRecovery = async (types: readonly string[], now: Date = new Date()): Promise<{ recovered: number; failures: { scheduleId: string; message: string }[] }> => {
  const schedules = await platformPrisma.jobSchedule.findMany({ where: { enabled: true, type: { in: [...types] } }, select: { id: true } });
  const result: { recovered: number; failures: { scheduleId: string; message: string }[] } = { recovered: 0, failures: [] };
  for (const { id } of schedules) {
    try {
      if (await recoverIfMissed(id, now, types)) result.recovered += 1;
    } catch (err) {
      result.failures.push({ scheduleId: id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
};

const recoverIfMissed = async (scheduleId: string, now: Date, types: readonly string[]): Promise<boolean> =>
  platformPrisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "JobSchedule" WHERE "id" = ${scheduleId} AND "enabled" = true FOR UPDATE SKIP LOCKED`;
    if (locked.length === 0) return false;

    const schedule = await tx.jobSchedule.findUnique({ where: { id: scheduleId } });
    if (!schedule || !types.includes(schedule.type)) return false;

    const cron = parseCron(schedule.cron);
    const baseline = (schedule.lastRunAt ?? schedule.createdAt).getTime();
    // The regular tick owns the last few minutes; anything older that is still unrecorded was missed.
    const newest = startOfMinute(now).getTime() - SCHEDULER_LOOKBACK_MINUTES * MS_PER_MINUTE;
    const oldest = Math.max(baseline + MS_PER_MINUTE, newest - (MISSED_SEARCH_MINUTES - 1) * MS_PER_MINUTE);
    let missed: Date | null = null;
    for (let minute = newest; minute >= oldest; minute -= MS_PER_MINUTE) {
      if (cronMatches(cron, new Date(minute), schedule.timezone)) { missed = new Date(minute); break; }
    }
    if (!missed) return false;

    await enqueue(tx, { type: schedule.type, payload: {}, tenantId: schedule.tenantId, runAt: now, idempotencyKey: `${schedule.type}:recovery:${minuteKey(missed)}` });
    await tx.jobSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: missed } });
    return true;
  });
