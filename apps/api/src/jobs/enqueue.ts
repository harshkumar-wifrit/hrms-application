import { randomUUID } from "node:crypto";
import type { Prisma } from "../generated/prisma/client.js";
import { getTenantContext } from "../lib/tenant-scope.js";
import { getJobDefinition } from "./registry.js";

// Structural for the same reason as writeAudit's: the `tx` from `tenantTransaction()` is an extended client
// whose method types are not assignable to the plain `Prisma.TransactionClient`'s, though both accept these calls.
export type EnqueueTransactionClient = {
  job: {
    createMany: (args: { data: Prisma.JobCreateManyInput[]; skipDuplicates?: boolean }) => PromiseLike<unknown>;
    findUnique: (args: { where: Prisma.JobWhereUniqueInput }) => PromiseLike<Prisma.JobModel | null>;
  };
};

export type EnqueueParams = {
  type: string;
  payload: unknown;
  /** The tenant the job belongs to, or null for a platform job. */
  tenantId: string | null;
  /** UTC. Defaults to now. */
  runAt?: Date;
  /** A second enqueue with the same key (per tenant) does nothing and returns the job already there. */
  idempotencyKey?: string;
};

/** A job that cannot be enqueued because of what the caller asked for — a programming error, never user input. */
export class JobEnqueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobEnqueueError";
  }
}

// Same reasoning as writeAudit(): a separate call could commit the change and lose the job (or the reverse).
const CLIENT_ONLY_METHODS = ["$connect", "$disconnect"] as const;

const assertIsTransactionClient = (tx: EnqueueTransactionClient): void => {
  if (CLIENT_ONLY_METHODS.some((method) => method in tx)) {
    throw new Error(
      "enqueue() must be called with the transaction client, not the global Prisma client — " +
        "wrap the change in platformPrisma.$transaction(...) or tenantTransaction(...) and pass its tx in.",
    );
  }
};

/**
 * The key as stored. The column is unique across the whole table, so the tenant is part of it: two tenants
 * enqueuing the same key (or the same schedule firing for both) never collide, and one tenant can neither
 * trip over nor probe another's keys.
 */
export const namespacedIdempotencyKey = (tenantId: string | null, key: string): string => `${tenantId ?? "platform"}:${key}`;

const describeIssues = (error: { issues: readonly { path: PropertyKey[]; message: string }[] }): string =>
  error.issues
    .slice(0, 3)
    .map((issue) => (issue.path.length > 0 ? `${issue.path.map(String).join(".")}: ${issue.message}` : issue.message))
    .join("; ");

/**
 * Puts a job on the queue **inside the caller's transaction**: the job exists if and only if the change that
 * asked for it commits (PRD §14 "Consistency"), the same discipline as `writeAudit()`. Pass the `tx` from
 * `tenantTransaction()` for a tenant job or `platformPrisma.$transaction()` for a platform one.
 *
 * The payload is validated against the type's schema before anything is written, and the stored payload is the
 * schema's output. A duplicate `idempotencyKey` is a silent no-op that returns the job already queued — the
 * insert is `ON CONFLICT DO NOTHING`, because a unique violation would abort the caller's whole transaction.
 */
export const enqueue = async (tx: EnqueueTransactionClient, params: EnqueueParams): Promise<Prisma.JobModel> => {
  assertIsTransactionClient(tx);

  const definition = getJobDefinition(params.type);
  if (!definition) {
    throw new JobEnqueueError(`Unknown job type '${params.type}' — register a handler for it before enqueuing it`);
  }

  const parsed = definition.schema.safeParse(params.payload);
  if (!parsed.success) {
    throw new JobEnqueueError(`Invalid payload for job type '${params.type}': ${describeIssues(parsed.error)}`);
  }

  // Inside a tenant request or tenant job the tenant is already fixed; refuse to name another rather than let the
  // scoped client quietly rewrite it.
  const context = getTenantContext();
  if (context && context.tenantId !== params.tenantId) {
    throw new JobEnqueueError("A job enqueued from inside a tenant's context must belong to that tenant");
  }

  const idempotencyKey = params.idempotencyKey ? namespacedIdempotencyKey(params.tenantId, params.idempotencyKey) : undefined;
  const id = randomUUID();

  await tx.job.createMany({
    data: [
      {
        id,
        tenantId: params.tenantId,
        type: params.type,
        payload: parsed.data as Prisma.InputJsonValue,
        runAt: params.runAt ?? new Date(),
        maxAttempts: definition.maxAttempts,
        idempotencyKey,
      },
    ],
    skipDuplicates: true,
  });

  const job = await tx.job.findUnique({ where: idempotencyKey ? { idempotencyKey } : { id } });
  if (!job) throw new Error("The job was not found after being enqueued");
  return job;
};
