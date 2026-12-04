// Runs one particular queued job through the real runner (spec 29), for tests. Import commit jobs are born parked
// in the test database (global-setup.ts), so no other file's worker takes them; a test claims its own job by id the
// way `claimJobs` would (status `running`, locked by this worker, one more attempt) and hands it to `execute`, which
// records the outcome exactly as the worker does — retry with backoff, or dead-letter plus the type's `onDead` hook.
import { registerJobHandlers } from "../jobs/handlers.js";
import { IMPORT_COMMIT_JOB_TYPE, IMPORT_VALIDATE_JOB_TYPE } from "../modules/core-hr/import-service.js";
import { createJobRunner } from "../jobs/runner.js";
import type { Prisma } from "../generated/prisma/client.js";
import { ownerPrisma } from "./owner-prisma.js";

const runner = createJobRunner({ workerId: `itest-run-job-now-${process.pid}` });

/** Claims `jobId` (whatever its `runAt`, so a retry need not wait out the backoff) and runs it once. */
export const runJobNow = async (jobId: string): Promise<Prisma.JobModel> => {
  registerJobHandlers();
  const claimed = await ownerPrisma.$queryRaw<{ id: string }[]>`
    UPDATE "Job"
    SET "status" = 'running', "lockedAt" = (now() AT TIME ZONE 'UTC'), "lockedBy" = ${runner.workerId}, "attempts" = "attempts" + 1
    WHERE "id" = ${jobId} AND "status" IN ('queued', 'failed')
    RETURNING "id"`;
  if (claimed.length !== 1) throw new Error(`Job ${jobId} is not waiting to run`);
  await runner.execute(await ownerPrisma.job.findUniqueOrThrow({ where: { id: jobId } }));
  return ownerPrisma.job.findUniqueOrThrow({ where: { id: jobId } });
};

/** The commit job a `POST /imports/:id/commit` enqueued for this batch. */
export const importCommitJobFor = (batchId: string): Promise<Prisma.JobModel> =>
  ownerPrisma.job.findFirstOrThrow({ where: { type: IMPORT_COMMIT_JOB_TYPE, payload: { path: ["batchId"], equals: batchId } } });

/** The validation job an upload enqueued for this batch. */
export const importValidationJobFor = (batchId: string): Promise<Prisma.JobModel> =>
  ownerPrisma.job.findFirstOrThrow({ where: { type: IMPORT_VALIDATE_JOB_TYPE, payload: { path: ["batchId"], equals: batchId } } });

/** Runs the batch's validation job until it stops being retried (succeeded or dead), and returns the job. */
export const runImportValidation = async (batchId: string): Promise<Prisma.JobModel> => {
  let job = await importValidationJobFor(batchId);
  while (job.status === "queued" || job.status === "failed") job = await runJobNow(job.id);
  return job;
};

/** Runs the batch's commit job until it stops being retried (succeeded or dead), and returns the job. */
export const runImportCommit = async (batchId: string): Promise<Prisma.JobModel> => {
  let job = await importCommitJobFor(batchId);
  while (job.status === "queued" || job.status === "failed") job = await runJobNow(job.id);
  return job;
};
