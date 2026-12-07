import "./lib/load-env.js";
import { Role } from "@hrms/shared";
import { createApp } from "./app.js";
import { createJobRunner } from "./jobs/runner.js";
import { env } from "./lib/env.js";

const app = createApp();

if (env.AUTH_RELAXED_PASSWORD_POLICY) {
  console.warn("[auth] AUTH_RELAXED_PASSWORD_POLICY=true — new passwords need only 4 characters. Local development only.");
}

const startupRole: Role = Role.PlatformAdmin;

app.listen(env.API_PORT, () => {
  // Temporary: no logger exists yet. Replace with the logger once a later spec introduces one.
  console.log(`API listening on port ${env.API_PORT} (shared types resolve, e.g. Role.${startupRole})`);
});

// Small deployments run the worker inside the API process (spec 29); otherwise it is `npm run worker`.
if (env.RUN_WORKER_IN_API) {
  const runner = createJobRunner({ concurrency: env.JOB_WORKER_CONCURRENCY });
  runner.start();
  console.log(`[worker] ${runner.workerId} started inside the API process`);
}
