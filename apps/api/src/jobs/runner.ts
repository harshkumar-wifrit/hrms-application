// The job runner (spec 29): claims due jobs, runs each handler, and records the outcome. One runner per worker
// process (`worker.ts`, or inside the API behind RUN_WORKER_IN_API). Several runners over one queue are safe —
// claiming is `FOR UPDATE SKIP LOCKED`, and every finishing write checks the job is still locked by this runner.
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { platformPrisma } from "../lib/prisma.js";
import { runAsJob } from "../lib/request-context.js";
import { runWithTenantContext } from "../lib/tenant-scope.js";
import { retryDelayMs } from "./backoff.js";
import { claimJobs, describeError, markDead, markFailed, markSkipped, markSucceeded } from "./queue.js";
import { DEFAULT_LOCK_TIMEOUT_MS, getJobDefinition, type JobContext, type RegisteredJob } from "./registry.js";
import { runMissedScheduleRecovery, runSchedulerTick } from "./scheduler.js";
import { ATTENDANCE_PROCESS_JOB } from "../modules/attendance/processing-job.js";

/** How often a worker looks for attendance slots that passed while no worker ran. The first tick after start always looks. */
const MISSED_SCHEDULE_CHECK_MS = 10 * 60 * 1000;
import { deriveModuleStatus, type ModuleCode, type SubStatus } from "@hrms/shared";

import type { Prisma } from "../generated/prisma/client.js";

export type JobRunnerOptions = {
  workerId?: string;
  /** Jobs run at the same time by this runner. */
  concurrency?: number;
  /** How long to wait before looking again when the queue was empty. */
  pollIntervalMs?: number;
  /** How often the scheduler runs and the heartbeat is written. */
  tickIntervalMs?: number;
  /** A `running` job locked longer ago than this is taken over (its worker died). */
  lockTimeoutMs?: number;
  /** Claim only these job types. Default: every type (the worker). Tests use it so a runner in one test file never
   * takes another file's jobs out of the shared test queue. */
  types?: readonly string[];
};

export type JobRunner = {
  readonly workerId: string;
  /** Starts the poll loop and the scheduler/heartbeat timer. */
  start: () => void;
  /** Stops claiming, waits for the jobs in flight, and stops the timer. */
  stop: () => Promise<void>;
  /** Claims up to `concurrency` jobs, runs them to completion, and returns how many it claimed. */
  runOnce: () => Promise<number>;
  /** One scheduler pass plus a heartbeat. */
  tick: () => Promise<void>;
  /** Runs one job this runner has already claimed (`running`, locked by this worker) and records its outcome. */
  execute: (job: Prisma.JobModel) => Promise<void>;
};

export const DEFAULT_TICK_INTERVAL_MS = 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_CONCURRENCY = 4;
const HEARTBEAT_RETENTION_MS = 24 * 60 * 60 * 1000;

const newWorkerId = (): string => `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;

// Infrastructure trouble (the database is unreachable). A job's own failure is recorded on the job, not logged.
const logProblem = (message: string, err: unknown): void => {
  console.error(`[worker] ${message}: ${err instanceof Error ? err.message : String(err)}`);
};

const sleep = (ms: number, wake: { current: (() => void) | null }): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      wake.current = null;
      resolve();
    }
    wake.current = done;
  });

/**
 * Why a company job must not run because its module is not usable, or null when it may run. Uses the same status rule as
 * the admin screens (`deriveModuleStatus`): suspended, expired or not subscribed at all are unusable; active, expiring and
 * grace are usable.
 */
export const unusableModuleReason = async (tenantId: string, module: ModuleCode, now: Date = new Date()): Promise<string | null> => {
  const row = await platformPrisma.tenantModule.findUnique({
    where: { tenantId_moduleCode: { tenantId, moduleCode: module } },
    select: { status: true, endsAt: true, graceDays: true },
  });
  if (!row) return `module ${module} is not subscribed`;
  const status = deriveModuleStatus({ status: row.status as SubStatus, endsAt: row.endsAt, graceDays: row.graceDays }, now);
  return status === "suspended" || status === "expired" ? `module ${module} is ${status}` : null;
};

/**
 * Runs `definition.handler` for one claimed job: inside the job's tenant context (so `tenantPrisma` sees only that
 * tenant) with the audit source set to `job`, raced against the handler's timeout. A timed-out handler is not
 * killed — JavaScript cannot — but its `signal` is aborted and its result is ignored; that it may still be running
 * is exactly why handlers must be idempotent.
 */
const runHandler = async (job: Prisma.JobModel, definition: RegisteredJob, payload: unknown): Promise<void> => {
  const controller = new AbortController();
  const context: JobContext = {
    jobId: job.id,
    type: job.type,
    tenantId: job.tenantId,
    attempt: job.attempts,
    maxAttempts: job.maxAttempts,
    signal: controller.signal,
  };

  const invoke = async (): Promise<void> => definition.handler(payload, context);
  const inContext = (): Promise<void> => (job.tenantId ? runWithTenantContext(job.tenantId, invoke) : invoke());

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out after ${definition.timeoutMs} ms`));
    }, definition.timeoutMs);
  });

  try {
    await Promise.race([runAsJob(inContext, `job-${job.id}-${job.attempts}`), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The definition's dead-letter hook (`onDead`), run after the job was parked: in the job's tenant context with the
 * audit source `job`, like the handler. A payload that no longer parses has nothing to tell the hook. Its own
 * failure is logged — the job is already dead, and the admin's dead-letter list still shows it.
 */
const runDeadHook = async (job: Prisma.JobModel, definition: RegisteredJob, error: string): Promise<void> => {
  const hook = definition.onDead;
  if (!hook) return;
  const parsed = definition.schema.safeParse(job.payload);
  if (!parsed.success) return;
  const context = { jobId: job.id, type: job.type, tenantId: job.tenantId, attempt: job.attempts, maxAttempts: job.maxAttempts, error };
  const invoke = async (): Promise<void> => hook(parsed.data, context);
  try {
    await runAsJob(() => (job.tenantId ? runWithTenantContext(job.tenantId, invoke) : invoke()), `job-${job.id}-dead`);
  } catch (err) {
    logProblem(`the dead-letter hook of job ${job.id} failed`, err);
  }
};

export const createJobRunner = (options: JobRunnerOptions = {}): JobRunner => {
  const workerId = options.workerId ?? newWorkerId();
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const startedAt = new Date();

  const execute = async (job: Prisma.JobModel): Promise<void> => {
    const definition = getJobDefinition(job.type);
    if (!definition) {
      await markDead(job.id, workerId, `No handler is registered for job type '${job.type}'`);
      return;
    }

    // The previous attempt was the last one allowed and its worker never reported back (a crash): nothing is left to try.
    if (job.attempts > job.maxAttempts) {
      const message = `Gave up after ${job.maxAttempts} attempts — the worker running the last one stopped responding`;
      if (await markDead(job.id, workerId, message)) await runDeadHook(job, definition, message);
      return;
    }

    const parsed = definition.schema.safeParse(job.payload);
    if (!parsed.success) {
      // A payload that does not fit the schema now will not fit it on a retry either.
      const first = parsed.error.issues[0];
      const where = first && first.path.length > 0 ? `${first.path.map(String).join(".")}: ` : "";
      await markDead(job.id, workerId, `Invalid payload for job type '${job.type}': ${where}${first?.message ?? "does not match the schema"}`);
      return;
    }

    // Section 14: a company job for a suspended, expired or unsubscribed module does not run, and is not a failure.
    if (job.tenantId && definition.module) {
      const reason = await unusableModuleReason(job.tenantId, definition.module);
      if (reason) {
        await markSkipped(job.id, workerId, reason);
        return;
      }
    }

    try {
      await runHandler(job, definition, parsed.data);
    } catch (err) {
      const message = describeError(err);
      if (job.attempts >= job.maxAttempts) {
        if (await markDead(job.id, workerId, message)) await runDeadHook(job, definition, message);
      } else {
        await markFailed(job.id, workerId, message, new Date(Date.now() + retryDelayMs(job.attempts)));
      }
      return;
    }
    await markSucceeded(job.id, workerId);
  };

  const runOnce = async (): Promise<number> => {
    const jobs = await claimJobs(workerId, concurrency, lockTimeoutMs, options.types);
    // `execute` records every outcome itself; one that cannot (the database went away) must not stop the others.
    await Promise.all(jobs.map((job) => execute(job).catch((err) => logProblem(`could not record the outcome of job ${job.id}`, err))));
    return jobs.length;
  };

  let lastMissedCheckAt = 0;
  const tick = async (): Promise<void> => {
    const now = new Date();
    const result = await runSchedulerTick(now);
    for (const failure of result.failures) logProblem(`schedule ${failure.scheduleId} could not be fired`, failure.message);

    // Attendance only: a missed nightly run is queued on the first tick after a restart, not at the next night's slot.
    if (now.getTime() - lastMissedCheckAt >= MISSED_SCHEDULE_CHECK_MS) {
      lastMissedCheckAt = now.getTime();
      const recovery = await runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now);
      if (recovery.recovered > 0) console.log(`[worker] queued ${recovery.recovered} missed attendance run(s)`);
      for (const failure of recovery.failures) logProblem(`missed schedule ${failure.scheduleId} could not be recovered`, failure.message);
    }

    await platformPrisma.workerHeartbeat.upsert({
      where: { workerId },
      create: { workerId, startedAt, lastTickAt: now },
      update: { lastTickAt: now },
    });
    await platformPrisma.workerHeartbeat.deleteMany({ where: { lastTickAt: { lt: new Date(now.getTime() - HEARTBEAT_RETENTION_MS) } } });
  };

  let running = false;
  let loop: Promise<void> | null = null;
  let ticker: NodeJS.Timeout | null = null;
  const wake: { current: (() => void) | null } = { current: null };

  const poll = async (): Promise<void> => {
    while (running) {
      let claimed = 0;
      try {
        claimed = await runOnce();
      } catch (err) {
        logProblem("could not claim jobs", err);
      }
      // A full batch means there is probably more waiting; an empty one means look again shortly.
      if (running && claimed < concurrency) await sleep(pollIntervalMs, wake);
    }
  };

  // Ticks still running. `stop()` waits for them as well as for the poll loop: otherwise a tick begun just before
  // `stop()` could still fire schedules and write a heartbeat after `stop()` resolved — after shutdown, or (seen in the
  // integration suite) after a health check had cleared every heartbeat.
  const ticksInFlight = new Set<Promise<void>>();
  const safeTick = (): void => {
    const pending: Promise<void> = tick()
      .catch((err) => logProblem("scheduler tick failed", err))
      .finally(() => ticksInFlight.delete(pending));
    ticksInFlight.add(pending);
  };

  return {
    workerId,
    start: () => {
      if (running) return;
      running = true;
      safeTick();
      // Its own timer, not part of the poll loop: a long job must not make the worker look dead.
      ticker = setInterval(safeTick, tickIntervalMs);
      loop = poll();
    },
    stop: async () => {
      running = false;
      if (ticker) clearInterval(ticker);
      ticker = null;
      wake.current?.();
      await loop;
      loop = null;
      await Promise.all([...ticksInFlight]);
    },
    runOnce,
    tick,
    execute,
  };
};
