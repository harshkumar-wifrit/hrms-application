// The job handler registry (spec 29). A job type exists only if something registered it here; `enqueue()`
// validates payloads against the registered schema and the worker finds the handler by type. Both the API
// and the worker process call `registerJobHandlers()` (handlers.ts) at startup so they agree on the set.
import type { z } from "zod";
import type { ModuleCode } from "@hrms/shared";

export const DEFAULT_MAX_ATTEMPTS = 5;
/** No handler may run longer than this; the stale-lock timeout below is derived from it. */
export const MAX_JOB_TIMEOUT_MS = 10 * 60 * 1000;
/** A `running` job locked longer ago than this belongs to a crashed worker and is claimed again. */
export const DEFAULT_LOCK_TIMEOUT_MS = MAX_JOB_TIMEOUT_MS + 5 * 60 * 1000;

const MAX_ATTEMPTS_LIMIT = 20;

export type JobContext = {
  jobId: string;
  type: string;
  /** Null for a platform job. A tenant job's handler already runs inside this tenant's context. */
  tenantId: string | null;
  /** 1 on the first run. */
  attempt: number;
  maxAttempts: number;
  /** Aborted when the handler exceeds its `timeoutMs`. Honour it where the work can be stopped. */
  signal: AbortSignal;
};

/** What a dead-letter hook is told: the job, and the error it was parked with. */
export type DeadJobContext = Omit<JobContext, "signal"> & { error: string };

export type JobDefinition<TSchema extends z.ZodType> = {
  /** Validates the payload on enqueue and again on run. */
  schema: TSchema;
  handler: (payload: z.output<TSchema>, context: JobContext) => Promise<void>;
  /**
   * A job can run more than once — a retry, or a rerun after a worker died mid-job — so a handler must be safe
   * to repeat. Declaring it is mandatory; the type admits only `true`, and registration throws otherwise.
   */
  idempotent: true;
  maxAttempts?: number;
  timeoutMs: number;
  /**
   * Optional. Runs once the job has been moved to the dead-letter list after its last attempt — the handler threw on
   * it, timed out, or the worker running it stopped responding — in the job's tenant context, like the handler. For
   * recording the final outcome where users can see it (a batch marked failed, someone told). It must be idempotent
   * too, and it runs outside the handler, so it must not assume the handler's own work has stopped.
   */
  onDead?: (payload: z.output<TSchema>, context: DeadJobContext) => Promise<void>;
  /**
   * The company module this job serves (decision 2026-12-09, section 14). A tenant job whose module is suspended, expired or
   * not subscribed is SKIPPED: recorded as succeeded with a skip reason, the handler is not run, and it is not retried.
   * Omit it for jobs that must run whatever the subscription (retention, security, notices owed by law); those are listed
   * in the reconciliation report so the owner can decide, rather than guessed here.
   */
  module?: ModuleCode;
};

export type RegisteredJob = {
  type: string;
  schema: z.ZodType;
  handler: (payload: unknown, context: JobContext) => Promise<void>;
  maxAttempts: number;
  timeoutMs: number;
  onDead?: (payload: unknown, context: DeadJobContext) => Promise<void>;
  module?: ModuleCode;
};

const registry = new Map<string, RegisteredJob>();

export const registerJob = <TSchema extends z.ZodType>(type: string, definition: JobDefinition<TSchema>): void => {
  if (type.trim() === "" || type !== type.trim() || type.length > 100) {
    throw new Error("A job type must be a non-empty name of at most 100 characters, without surrounding spaces");
  }
  if (registry.has(type)) throw new Error(`Job type '${type}' is already registered`);
  // The type only admits `true`; a JavaScript caller or a cast is what this catches.
  if ((definition.idempotent as unknown) !== true) {
    throw new Error(`Job type '${type}' must declare idempotent: true — a job can run more than once`);
  }
  if (!Number.isInteger(definition.timeoutMs) || definition.timeoutMs < 1 || definition.timeoutMs > MAX_JOB_TIMEOUT_MS) {
    throw new Error(`Job type '${type}': timeoutMs must be a whole number of milliseconds between 1 and ${MAX_JOB_TIMEOUT_MS}`);
  }
  const maxAttempts = definition.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS_LIMIT) {
    throw new Error(`Job type '${type}': maxAttempts must be a whole number between 1 and ${MAX_ATTEMPTS_LIMIT}`);
  }

  registry.set(type, {
    type,
    schema: definition.schema,
    handler: definition.handler as RegisteredJob["handler"],
    maxAttempts,
    timeoutMs: definition.timeoutMs,
    ...(definition.onDead ? { onDead: definition.onDead as RegisteredJob["onDead"] } : {}),
    ...(definition.module ? { module: definition.module } : {}),
  });
};

export const getJobDefinition = (type: string): RegisteredJob | undefined => registry.get(type);

/** For tests: a file that registers its own handler removes it afterwards. */
export const unregisterJob = (type: string): void => {
  registry.delete(type);
};
