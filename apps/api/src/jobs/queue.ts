// The queue's database operations, run by the worker as `hrms_platform` (it has to see every tenant's jobs).
// Nothing here is reachable from a tenant request: `hrms_app` can only SELECT and INSERT its own tenant's jobs.
import { Prisma } from "../generated/prisma/client.js";
import { platformPrisma } from "../lib/prisma.js";

/** Longest `lastError` kept; a handler's message is for a human skimming the dead-letter list, not a log. */
const MAX_ERROR_LENGTH = 1000;

export const describeError = (err: unknown): string => {
  const message = err instanceof Error ? err.message || err.name : String(err);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…` : message;
};

/**
 * Claims up to `limit` due jobs for `workerId`: queued or failed jobs whose `runAt` has passed, and running jobs
 * whose lock is older than `lockTimeoutMs` (their worker died). `FOR UPDATE SKIP LOCKED` hands each row to exactly
 * one of any number of workers claiming at once. The claim increments `attempts`, so a job whose worker keeps
 * dying still runs out of attempts. Times come from the database clock, so workers on different machines agree;
 * the columns hold UTC, hence `AT TIME ZONE 'UTC'`.
 */
export const claimJobs = async (
  workerId: string,
  limit: number,
  lockTimeoutMs: number,
  /** Only these job types (a dedicated runner); undefined claims every type, as the worker does. */
  types?: readonly string[],
): Promise<Prisma.JobModel[]> => {
  if (limit < 1) return [];
  if (types && types.length === 0) return [];
  const typeFilter = types ? Prisma.sql`AND "type" IN (${Prisma.join(types)})` : Prisma.empty;

  const claimed = await platformPrisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH next AS (
      SELECT "id" FROM "Job"
      WHERE (("status" IN ('queued', 'failed') AND "runAt" <= (now() AT TIME ZONE 'UTC'))
         OR ("status" = 'running' AND "lockedAt" < (now() AT TIME ZONE 'UTC') - (${lockTimeoutMs}::bigint * interval '1 millisecond')))
        ${typeFilter}
      ORDER BY "runAt", "createdAt"
      LIMIT ${limit}::int
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "Job"
    SET "status" = 'running', "lockedAt" = (now() AT TIME ZONE 'UTC'), "lockedBy" = ${workerId}, "attempts" = "Job"."attempts" + 1
    FROM next
    WHERE "Job"."id" = next."id"
    RETURNING "Job"."id"`);

  if (claimed.length === 0) return [];
  return platformPrisma.job.findMany({ where: { id: { in: claimed.map((row) => row.id) } }, orderBy: [{ runAt: "asc" }, { createdAt: "asc" }] });
};

// Every finishing write is conditional on the job still being locked by this worker: if it ran so long that
// another worker reclaimed it, the late result is dropped instead of overwriting the newer attempt's.
const heldBy = (jobId: string, workerId: string): Prisma.JobWhereInput => ({ id: jobId, status: "running", lockedBy: workerId });

const released = { lockedAt: null, lockedBy: null } as const;

/** Each returns false when the worker no longer holds the job. */
export const markSucceeded = async (jobId: string, workerId: string): Promise<boolean> => {
  const { count } = await platformPrisma.job.updateMany({
    where: heldBy(jobId, workerId),
    data: { status: "succeeded", lastError: null, finishedAt: new Date(), ...released },
  });
  return count === 1;
};

/**
 * A job that was not run because its company module is suspended (section 14): finished, not failed, not retried. The
 * reason is kept in `lastError` so the job list shows why it did nothing; nothing else about it is an error.
 */
export const markSkipped = async (jobId: string, workerId: string, reason: string): Promise<boolean> => {
  const { count } = await platformPrisma.job.updateMany({
    where: heldBy(jobId, workerId),
    data: { status: "succeeded", lastError: `Skipped: ${reason}`, finishedAt: new Date(), ...released },
  });
  return count === 1;
};

export const markFailed = async (jobId: string, workerId: string, error: string, retryAt: Date): Promise<boolean> => {
  const { count } = await platformPrisma.job.updateMany({
    where: heldBy(jobId, workerId),
    data: { status: "failed", lastError: error, runAt: retryAt, ...released },
  });
  return count === 1;
};

export const markDead = async (jobId: string, workerId: string, error: string): Promise<boolean> => {
  const { count } = await platformPrisma.job.updateMany({
    where: heldBy(jobId, workerId),
    data: { status: "dead", lastError: error, finishedAt: new Date(), ...released },
  });
  return count === 1;
};
