import type { WorkerHealth } from "@hrms/shared";
import { platformPrisma } from "../lib/prisma.js";
import { DEFAULT_TICK_INTERVAL_MS } from "./runner.js";

// A worker ticks every minute; three missed ticks and it is treated as gone.
export const WORKER_STALE_AFTER_MS = 3 * DEFAULT_TICK_INTERVAL_MS;

/**
 * What `/health/worker` reports. The worker is a separate process, so this reads what it left behind in the
 * database (its heartbeat row and the queue itself) rather than anything in memory.
 */
export const getWorkerHealth = async (now: Date = new Date()): Promise<WorkerHealth> => {
  const [latest, alive, byStatus] = await Promise.all([
    platformPrisma.workerHeartbeat.aggregate({ _max: { lastTickAt: true } }),
    platformPrisma.workerHeartbeat.count({ where: { lastTickAt: { gte: new Date(now.getTime() - WORKER_STALE_AFTER_MS) } } }),
    platformPrisma.job.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);

  const count = (...statuses: string[]): number =>
    byStatus.filter((row) => statuses.includes(row.status)).reduce((sum, row) => sum + row._count._all, 0);
  const lastTickAt = latest._max.lastTickAt;

  return {
    status: alive > 0 ? "ok" : "down",
    lastTickAt: lastTickAt ? lastTickAt.toISOString() : null,
    workers: alive,
    queue: { waiting: count("queued", "failed"), running: count("running"), dead: count("dead") },
  };
};
