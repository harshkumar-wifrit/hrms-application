// The platform console's view of the queue (spec 29, AU-14): counts, the dead-letter list, and the two things a
// person may do to a dead job. Platform-only — a tenant sees failures of its own integrations through
// notifications (NT-24, spec 30), never through here — so this reads across tenants with `platformPrisma`.
import {
  DEAD_JOB_PAGE_SIZE,
  JOB_STATUSES,
  type DeadJobItem,
  type DeadJobListQuery,
  type DeadJobListResponse,
  type JobStatus,
  type JobStatusCounts,
  type JobSummaryResponse,
} from "@hrms/shared";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { platformPrisma } from "../../lib/prisma.js";

const emptyCounts = (): JobStatusCounts => Object.fromEntries(JOB_STATUSES.map((status) => [status, 0])) as JobStatusCounts;

export const getJobSummary = async (): Promise<JobSummaryResponse> => {
  const rows = await platformPrisma.job.groupBy({ by: ["type", "status"], _count: { _all: true } });

  const byStatus = emptyCounts();
  const types = new Map<string, JobStatusCounts>();
  for (const row of rows) {
    const status = row.status as JobStatus;
    byStatus[status] += row._count._all;
    const counts = types.get(row.type) ?? emptyCounts();
    counts[status] += row._count._all;
    types.set(row.type, counts);
  }

  const total = (counts: JobStatusCounts): number => JOB_STATUSES.reduce((sum, status) => sum + counts[status], 0);
  const byType = [...types.entries()]
    .map(([type, counts]) => ({ type, counts, total: total(counts) }))
    .sort((a, b) => b.total - a.total || a.type.localeCompare(b.type));

  return { byStatus, byType };
};

// Explicit `select`, so a payload can never reach the console by someone adding a field later.
const deadJobSelect = {
  id: true,
  type: true,
  attempts: true,
  maxAttempts: true,
  lastError: true,
  createdAt: true,
  finishedAt: true,
  tenant: { select: { id: true, name: true } },
} as const;

export const listDeadJobs = async (query: DeadJobListQuery): Promise<DeadJobListResponse> => {
  const where = { status: "dead" } as const;
  const [rows, total] = await Promise.all([
    platformPrisma.job.findMany({
      where,
      select: deadJobSelect,
      orderBy: [{ finishedAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * DEAD_JOB_PAGE_SIZE,
      take: DEAD_JOB_PAGE_SIZE,
    }),
    platformPrisma.job.count({ where }),
  ]);

  const items: DeadJobItem[] = rows.map((row) => ({
    id: row.id,
    type: row.type,
    tenant: row.tenant,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  }));

  return { items, total, page: query.page, pageSize: DEAD_JOB_PAGE_SIZE };
};

const NOT_FOUND = "Job not found";
const NOT_DEAD = "Only a dead job can be replayed or discarded — this one has moved on";

/** What the audit row says about the job: which one it was, never its payload. */
const identity = (job: { type: string; tenant: { name: string } | null }): AuditDiff => ({
  jobType: { from: job.type, to: job.type, changed: false },
  tenant: { from: job.tenant?.name ?? null, to: job.tenant?.name ?? null, changed: false },
});

const findDeadJob = async (tx: Pick<typeof platformPrisma, "job">, jobId: string) => {
  const job = await tx.job.findUnique({
    where: { id: jobId },
    select: { id: true, type: true, status: true, attempts: true, lastError: true, tenant: { select: { name: true } } },
  });
  if (!job) throw new AppError(404, "NOT_FOUND", NOT_FOUND);
  if (job.status !== "dead") throw new AppError(409, "CONFLICT", NOT_DEAD);
  return job;
};

/**
 * Puts a dead job back on the queue with a fresh set of attempts. The status check and the update are one
 * conditional write, so two people replaying the same job, or one replaying while another discards, cannot both win.
 */
export const replayJob = async (jobId: string, actorUserId: string): Promise<void> => {
  await platformPrisma.$transaction(async (tx) => {
    const job = await findDeadJob(tx, jobId);

    const { count } = await tx.job.updateMany({
      where: { id: jobId, status: "dead" },
      data: { status: "queued", attempts: 0, runAt: new Date(), lastError: null, finishedAt: null, lockedAt: null, lockedBy: null },
    });
    if (count !== 1) throw new AppError(409, "CONFLICT", NOT_DEAD);

    await writeAudit(tx, {
      tenantId: null,
      actorUserId,
      action: "job.replay",
      recordType: "Job",
      recordId: jobId,
      diff: {
        ...identity(job),
        status: { from: "dead", to: "queued" },
        attempts: { from: job.attempts, to: 0 },
        lastError: { from: job.lastError, to: null },
      },
    });
  });
};

/** Removes a dead job for good. The audit row is what remains: which job it was, how it failed, who gave up on it. */
export const discardJob = async (jobId: string, actorUserId: string): Promise<void> => {
  await platformPrisma.$transaction(async (tx) => {
    const job = await findDeadJob(tx, jobId);

    const { count } = await tx.job.deleteMany({ where: { id: jobId, status: "dead" } });
    if (count !== 1) throw new AppError(409, "CONFLICT", NOT_DEAD);

    await writeAudit(tx, {
      tenantId: null,
      actorUserId,
      action: "job.discard",
      recordType: "Job",
      recordId: jobId,
      diff: {
        ...identity(job),
        status: { from: "dead", to: "discarded" },
        attempts: { from: job.attempts, to: job.attempts, changed: false },
        lastError: { from: job.lastError, to: null },
      },
    });
  });
};
