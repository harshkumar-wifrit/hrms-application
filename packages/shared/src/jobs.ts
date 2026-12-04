import { z } from "zod";

// ─────────── Background jobs (spec 29) ───────────

// Mirrors the Prisma JobStatus enum. `failed` is "an attempt failed and a retry is scheduled"; `dead` is "out of
// attempts", the only state a person acts on (replay or discard).
export const JobStatus = {
  Queued: "queued",
  Running: "running",
  Succeeded: "succeeded",
  Failed: "failed",
  Dead: "dead",
} as const;

export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus];

export const JOB_STATUSES = Object.values(JobStatus) as JobStatus[];

export type JobStatusCounts = Record<JobStatus, number>;

export type JobSummaryResponse = {
  byStatus: JobStatusCounts;
  /** One row per job type that has any job, busiest first. */
  byType: { type: string; counts: JobStatusCounts; total: number }[];
};

/** A dead job as the platform console shows it. Deliberately has no payload: it can hold personal data. */
export type DeadJobItem = {
  id: string;
  type: string;
  /** Null for a platform job. Name only — never the tenant's data. */
  tenant: { id: string; name: string } | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  /** When it was declared dead. */
  finishedAt: string | null;
};

/** What `GET /health/worker` returns: is a worker alive, and how deep is the queue. */
export type WorkerHealth = {
  /** `ok` if a worker ticked recently, `down` if none did (or none ever has). */
  status: "ok" | "down";
  /** ISO time of the most recent tick across all workers, or null if there never was one. */
  lastTickAt: string | null;
  /** Workers that ticked recently. */
  workers: number;
  queue: {
    /** Queued, plus failed ones waiting for their retry time. */
    waiting: number;
    running: number;
    /** In the dead-letter list. */
    dead: number;
  };
};

export const DEAD_JOB_PAGE_SIZE = 25;

export const deadJobListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
});

export type DeadJobListQuery = z.infer<typeof deadJobListQuerySchema>;

export type DeadJobListResponse = { items: DeadJobItem[]; total: number; page: number; pageSize: number };
