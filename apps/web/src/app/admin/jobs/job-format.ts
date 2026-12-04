import type { WorkerHealth } from "@hrms/shared";

export type WorkerLine = { tone: "ok" | "down" | "unknown"; text: string };

/** What the page knows about the worker: still asking, could not ask, or the answer (null = the API said 503). */
export type WorkerState = WorkerHealth | null | "loading" | "unavailable";

/** One line about the worker for the page header. */
export function describeWorker(health: WorkerState): WorkerLine {
  if (health === "loading") return { tone: "unknown", text: "Checking the worker…" };
  if (health === "unavailable") return { tone: "unknown", text: "Worker status unavailable." };
  if (health === null || health.status === "down") {
    return { tone: "down", text: "No worker has reported in the last 3 minutes, so queued jobs are waiting. Start one with npm run worker." };
  }

  const waiting = health.queue.waiting;
  const workers = health.workers === 1 ? "1 worker" : `${health.workers} workers`;
  return { tone: "ok", text: `${workers} reporting · ${waiting === 0 ? "nothing waiting" : `${waiting} waiting`}.` };
}
