import "./lib/load-env.js";
import { registerJobHandlers } from "./jobs/handlers.js";
import { createJobRunner } from "./jobs/runner.js";
import { env } from "./lib/env.js";

// The background-job worker (spec 29): its own process, `npm run worker`. It connects as `hrms_platform` because
// it claims jobs across every tenant; a tenant job's handler still runs inside that tenant's context.
registerJobHandlers();

const runner = createJobRunner({ concurrency: env.JOB_WORKER_CONCURRENCY });
runner.start();
// Temporary: no logger exists yet, same as index.ts.
console.log(`[worker] ${runner.workerId} started`);

// Time a stopping worker gives its jobs in flight. One that is still running when it expires is left behind:
// its lock goes stale and another worker takes the job over.
const SHUTDOWN_GRACE_MS = 30 * 1000;

const shutdown = (signal: string): void => {
  console.log(`[worker] ${signal} received, finishing jobs in flight`);
  const forced = setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS);
  forced.unref();
  runner
    .stop()
    .catch((err) => console.error(`[worker] error while stopping: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => process.exit(0));
};

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
