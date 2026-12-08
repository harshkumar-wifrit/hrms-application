// Spec 29 / AU-14, AU-04, PRD §14: the background-job queue against a real Postgres — transactional enqueue,
// idempotency keys, concurrent workers, retry and dead-letter, stale-lock recovery, tenant isolation of handlers,
// the scheduler, and the platform console's replay / discard. The workers here are real runners; only the
// handlers are the test's own (the one handler this spec is allowed to ship).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { z } from "zod";
import { Role } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { writeAudit } from "../lib/audit.js";
import { platformPrisma } from "../lib/prisma.js";
import { tenantPrisma, tenantTransaction } from "../lib/tenant-scope.js";
import { enqueue, JobEnqueueError } from "../jobs/enqueue.js";
import { claimJobs, markSucceeded } from "../jobs/queue.js";
import { registerJob } from "../jobs/registry.js";
import { createJobRunner, type JobRunner } from "../jobs/runner.js";
import { runSchedulerTick } from "../jobs/scheduler.js";
import { cleanupCreated, createEmployee, createPlatformAdmin, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { deleteLedgerRows, ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (condition: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await sleep(20);
  }
};

// ── the test's own handlers ─────────────────────────────────────────────────────────────────────
const runs = new Map<string, number>();
const bump = (key: string): void => void runs.set(key, (runs.get(key) ?? 0) + 1);

registerJob("itest.count", {
  schema: z.object({ i: z.number() }),
  idempotent: true,
  timeoutMs: 5000,
  handler: async (_payload, ctx) => {
    await sleep(3);
    bump(ctx.jobId);
  },
});

registerJob("itest.noop", { schema: z.object({}).passthrough(), idempotent: true, timeoutMs: 5000, handler: async () => undefined });

registerJob("itest.boom", {
  schema: z.object({}),
  idempotent: true,
  maxAttempts: 3,
  timeoutMs: 5000,
  handler: async () => {
    throw new Error("boom");
  },
});

registerJob("itest.once-boom", {
  schema: z.object({}),
  idempotent: true,
  timeoutMs: 5000,
  handler: async (_payload, ctx) => {
    bump(ctx.jobId);
    if (ctx.attempt === 1) throw new Error("first try fails");
  },
});

registerJob("itest.slow", {
  schema: z.object({}),
  idempotent: true,
  timeoutMs: 50,
  maxAttempts: 2,
  handler: async (_payload, ctx) => {
    await new Promise<void>((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  },
});

// The first call hangs until released (a worker that went away mid-job); later calls finish at once.
let releaseHung: () => void = () => undefined;
const hung = new Promise<void>((resolve) => {
  releaseHung = resolve;
});
const effects = new Set<string>();
registerJob("itest.hang-once", {
  schema: z.object({}),
  idempotent: true,
  timeoutMs: 5000,
  handler: async (_payload, ctx) => {
    bump(ctx.jobId);
    if (runs.get(ctx.jobId) === 1) await hung;
    // Idempotent on purpose: a second run writes the same thing.
    effects.add(`effect-${ctx.jobId}`);
  },
});

type Seen = { employeeIds: string[]; foreignEmployee: unknown; jobsVisible: string[] };
const seen = new Map<string, Seen>();
registerJob("itest.tenant-read", {
  schema: z.object({ foreignEmployeeId: z.string() }),
  idempotent: true,
  timeoutMs: 5000,
  handler: async ({ foreignEmployeeId }, ctx) => {
    const employees = await tenantPrisma.employee.findMany({ select: { id: true } });
    const foreignEmployee = await tenantPrisma.employee.findUnique({ where: { id: foreignEmployeeId } });
    const jobs = await tenantPrisma.job.findMany({ select: { id: true } });
    await tenantTransaction((tx) =>
      writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: "system", action: "itest.job-audit", recordType: "Employee", recordId: ctx.jobId }),
    );
    seen.set(ctx.jobId, { employeeIds: employees.map((e) => e.id), foreignEmployee, jobsVisible: jobs.map((j) => j.id) });
  },
});

registerJob("itest.platform-reads-tenant-data", {
  schema: z.object({}),
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 5000,
  handler: async () => {
    await tenantPrisma.employee.findMany();
  },
});

registerJob("itest.scheduled", { schema: z.object({}), idempotent: true, timeoutMs: 5000, handler: async () => undefined });

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
let server: TestServer;
let a: TestTenant;
let b: TestTenant;
let platformClient: ApiClient;
let tenantAdminClient: ApiClient;
let platformUserId: string;

beforeAll(async () => {
  server = await startTestServer();
  a = await createTenant();
  b = await createTenant();
  const platformUser = await createPlatformAdmin();
  platformUserId = platformUser.id;
  platformClient = createClient(server.baseUrl, tokenFor(platformUser));
  tenantAdminClient = createClient(server.baseUrl, tokenFor((await createUser(a, Role.TenantAdmin)).user));
});

afterEach(async () => {
  runs.clear();
  await ownerPrisma.job.deleteMany({ where: { type: { startsWith: "itest." } } });
  await ownerPrisma.jobSchedule.deleteMany({ where: { type: { startsWith: "itest." } } });
  // The scheduler tests' tick also fires the every-five-minutes approvals schedules of other files' tenants (spec 38),
  // and the 15-minute digest tick (spec 45); a job of theirs left queued would be claimed ahead of the one a later test replays.
  await ownerPrisma.job.deleteMany({ where: { type: { in: ["approvals.sla-scan", "approvals.delegation-end", "notification.digest"] }, status: "queued" } });
});

afterAll(async () => {
  await server?.close();
  await deleteLedgerRows("AuditLog", (tx) => tx.auditLog.deleteMany({ where: { action: { in: ["itest.job-audit", "job.replay", "job.discard"] } } }));
  await ownerPrisma.workerHeartbeat.deleteMany({});
  await cleanupCreated();
});

const newJob = (overrides: Partial<Prisma.JobUncheckedCreateInput> = {}) =>
  ownerPrisma.job.create({ data: { tenantId: a.id, type: "itest.noop", payload: {}, ...overrides } });

// The integration suite runs two files at once against one database and no worker drains the queue meanwhile, so jobs
// other files enqueue (notification emails, approval scans…) wait on the same queue, often due earlier than this file's.
// An unfiltered runner here would claim those first — leaving this test's job queued — and run another file's work.
// Every runner and claim in this file is therefore limited to the file's own job types.
const ITEST_TYPES = [
  "itest.count", "itest.noop", "itest.boom", "itest.once-boom", "itest.slow", "itest.hang-once", "itest.tenant-read",
  "itest.platform-reads-tenant-data", "itest.from-a-newer-version", "itest.scheduled",
] as const;
const testRunner = (options: Parameters<typeof createJobRunner>[0]): JobRunner => createJobRunner({ types: ITEST_TYPES, ...options });

const jobsOfType = (type: string) => ownerPrisma.job.findMany({ where: { type }, orderBy: { createdAt: "asc" } });

// ── 1 & 2: transactional enqueue and idempotency keys ──────────────────────────────────────────
describe("AU-14 enqueue is part of the caller's transaction", () => {
  it("a transaction that rolls back leaves no job; one that commits leaves exactly one", async () => {
    await expect(
      inTenant(a.id, () =>
        tenantTransaction(async (tx) => {
          await enqueue(tx, { type: "itest.noop", payload: {}, tenantId: a.id });
          throw new Error("the change failed");
        }),
      ),
    ).rejects.toThrow("the change failed");
    expect(await jobsOfType("itest.noop")).toHaveLength(0);

    const job = await inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.noop", payload: {}, tenantId: a.id })));
    const stored = await jobsOfType("itest.noop");
    expect(stored.map((row) => row.id)).toEqual([job.id]);
    expect(stored[0]).toMatchObject({ tenantId: a.id, status: "queued", attempts: 0, maxAttempts: 5 });
  });

  it("a platform job rolls back the same way through a platform transaction", async () => {
    await expect(
      platformPrisma.$transaction(async (tx) => {
        await enqueue(tx, { type: "itest.noop", payload: {}, tenantId: null });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await jobsOfType("itest.noop")).toHaveLength(0);

    await platformPrisma.$transaction((tx) => enqueue(tx, { type: "itest.noop", payload: {}, tenantId: null }));
    expect(await jobsOfType("itest.noop")).toHaveLength(1);
  });

  it("is refused with the global client — it must be given a transaction", async () => {
    await expect(enqueue(platformPrisma as never, { type: "itest.noop", payload: {}, tenantId: null })).rejects.toThrow(/transaction client/);
  });

  it("uses the job type's maxAttempts, and runAt when asked", async () => {
    const runAt = new Date("2100-06-01T00:00:00.000Z");
    const job = await inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.boom", payload: {}, tenantId: a.id, runAt })));
    expect(job.maxAttempts).toBe(3);
    expect(job.runAt.toISOString()).toBe(runAt.toISOString());
  });

  it("the same idempotency key twice is one job, and the second call returns the first", async () => {
    const enqueueOnce = () =>
      inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.noop", payload: { n: 1 }, tenantId: a.id, idempotencyKey: "welcome:42" })));
    const first = await enqueueOnce();
    const second = await enqueueOnce();
    expect(second.id).toBe(first.id);
    expect(await jobsOfType("itest.noop")).toHaveLength(1);
  });

  it("a duplicate inside one transaction does not abort it", async () => {
    const [first, second] = await inTenant(a.id, () =>
      tenantTransaction(async (tx) => {
        const one = await enqueue(tx, { type: "itest.noop", payload: {}, tenantId: a.id, idempotencyKey: "twice" });
        const two = await enqueue(tx, { type: "itest.noop", payload: {}, tenantId: a.id, idempotencyKey: "twice" });
        return [one, two] as const;
      }),
    );
    expect(second.id).toBe(first.id);
    expect(await jobsOfType("itest.noop")).toHaveLength(1);
  });

  it("two tenants may use the same key: each gets its own job, and neither sees the other's", async () => {
    const forTenant = (tenant: TestTenant) =>
      inTenant(tenant.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.noop", payload: {}, tenantId: tenant.id, idempotencyKey: "daily" })));
    const jobA = await forTenant(a);
    const jobB = await forTenant(b);
    expect(jobA.id).not.toBe(jobB.id);
    expect(await jobsOfType("itest.noop")).toHaveLength(2);
  });

  it("a tenant's context cannot enqueue for another tenant or the platform", async () => {
    await expect(inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.noop", payload: {}, tenantId: b.id })))).rejects.toThrow(JobEnqueueError);
    await expect(inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.noop", payload: {}, tenantId: null })))).rejects.toThrow(JobEnqueueError);
    expect(await jobsOfType("itest.noop")).toHaveLength(0);
  });
});

// ── 9: payloads and unknown types ───────────────────────────────────────────────────────────────
describe("AU-14 payloads are validated on the way in and again on the way out", () => {
  it("an invalid payload is rejected at enqueue and nothing is written", async () => {
    await expect(
      inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.count", payload: { i: "not a number" }, tenantId: a.id }))),
    ).rejects.toThrow(/Invalid payload for job type 'itest.count': i:/);
    expect(await jobsOfType("itest.count")).toHaveLength(0);
  });

  it("an unknown type is rejected at enqueue", async () => {
    await expect(
      inTenant(a.id, () => tenantTransaction((tx) => enqueue(tx, { type: "itest.never-registered", payload: {}, tenantId: a.id }))),
    ).rejects.toThrow(/Unknown job type 'itest.never-registered'/);
  });

  it("an unknown type already on the queue dies with a readable error and is never retried", async () => {
    const job = await newJob({ type: "itest.from-a-newer-version" });
    await testRunner({ workerId: "w-unknown" }).runOnce();
    const after = await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ status: "dead", attempts: 1, lockedBy: null });
    expect(after.lastError).toBe("No handler is registered for job type 'itest.from-a-newer-version'");
    expect(after.finishedAt).not.toBeNull();
  });

  it("a stored payload that no longer fits the schema dies with a readable error", async () => {
    const job = await newJob({ type: "itest.count", payload: { i: "stale shape" } });
    await testRunner({ workerId: "w-invalid" }).runOnce();
    const after = await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("dead");
    expect(after.lastError).toMatch(/^Invalid payload for job type 'itest.count': i: /);
    expect(runs.size).toBe(0);
  });
});

// ── 3: concurrency ──────────────────────────────────────────────────────────────────────────────
describe("AU-14 workers never double-run a job", () => {
  it("two workers over one queue of 200 jobs run each exactly once", async () => {
    await ownerPrisma.job.createMany({
      data: Array.from({ length: 200 }, (_unused, i) => ({ tenantId: a.id, type: "itest.count", payload: { i } })),
    });

    const drain = async (runner: JobRunner): Promise<number> => {
      let claimed = 0;
      for (;;) {
        const n = await runner.runOnce();
        if (n === 0) return claimed;
        claimed += n;
      }
    };
    const [first, second] = await Promise.all([
      drain(testRunner({ workerId: "w-1", concurrency: 5 })),
      drain(testRunner({ workerId: "w-2", concurrency: 5 })),
    ]);

    expect(first + second).toBe(200);
    const rows = await jobsOfType("itest.count");
    expect(rows.every((row) => row.status === "succeeded" && row.attempts === 1 && row.lockedBy === null)).toBe(true);
    expect(runs.size).toBe(200);
    expect([...runs.values()].every((count) => count === 1)).toBe(true);
  });

  it("a runner limited to some job types claims only those and leaves the rest queued", async () => {
    const mine = await newJob({ type: "itest.noop" });
    const other = await newJob({ type: "itest.scheduled" });
    const runner = createJobRunner({ workerId: "w-types", types: ["itest.noop"] });
    for (let i = 0; i < 20 && (await ownerPrisma.job.findUniqueOrThrow({ where: { id: mine.id } })).status !== "succeeded"; i++) await runner.runOnce();
    expect((await ownerPrisma.job.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe("succeeded");
    const untouched = await ownerPrisma.job.findUniqueOrThrow({ where: { id: other.id } });
    expect(untouched).toMatchObject({ status: "queued", attempts: 0, lockedBy: null });
    await ownerPrisma.job.delete({ where: { id: other.id } });
  });

  it("claiming is exclusive even for the same instant: 50 simultaneous claims of 10 jobs hand out each once", async () => {
    await ownerPrisma.job.createMany({ data: Array.from({ length: 10 }, (_unused, i) => ({ tenantId: a.id, type: "itest.noop", payload: { i } })) });
    const claims = await Promise.all(Array.from({ length: 50 }, (_unused, i) => claimJobs(`w-${i}`, 3, 60_000, ITEST_TYPES)));
    const ids = claims.flat().map((job) => job.id);
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
  });
});

// ── 4: retry, backoff, dead letter ──────────────────────────────────────────────────────────────
describe("AU-14 a failing job is retried with growing delay, then dies", () => {
  it("waits longer after each failure and is dead after maxAttempts, keeping the last error", async () => {
    const job = await newJob({ type: "itest.boom", maxAttempts: 3 });
    const runner = testRunner({ workerId: "w-retry" });
    const delays: number[] = [];

    for (const expectedAttempt of [1, 2]) {
      const before = Date.now();
      await runner.runOnce();
      const row = await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(row).toMatchObject({ status: "failed", attempts: expectedAttempt, lastError: "boom", lockedBy: null, finishedAt: null });
      delays.push(row.runAt.getTime() - before);

      // Not due yet: nothing to claim.
      expect(await runner.runOnce()).toBe(0);
      await ownerPrisma.job.update({ where: { id: job.id }, data: { runAt: new Date(Date.now() - 1000) } });
    }

    // 1 minute, then 5 minutes, each within the 20% jitter.
    expect(delays[0]).toBeGreaterThan(0.79 * 60_000);
    expect(delays[0]).toBeLessThan(1.21 * 60_000);
    expect(delays[1]).toBeGreaterThan(0.79 * 5 * 60_000);
    expect(delays[1]).toBeLessThan(1.21 * 5 * 60_000);
    expect(delays[1]).toBeGreaterThan(delays[0]! * 2);

    await runner.runOnce();
    const dead = await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(dead).toMatchObject({ status: "dead", attempts: 3, lastError: "boom", lockedBy: null });
    expect(dead.finishedAt).not.toBeNull();

    // A dead job stays where it is: nothing claims it again.
    await ownerPrisma.job.update({ where: { id: job.id }, data: { runAt: new Date(Date.now() - 1000) } });
    expect(await runner.runOnce()).toBe(0);
  });

  it("a job that fails once and then succeeds ends succeeded, with its error cleared", async () => {
    const job = await newJob({ type: "itest.once-boom" });
    const runner = testRunner({ workerId: "w-recover" });
    await runner.runOnce();
    expect((await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("failed");

    await ownerPrisma.job.update({ where: { id: job.id }, data: { runAt: new Date(Date.now() - 1000) } });
    await runner.runOnce();
    expect(await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "succeeded", attempts: 2, lastError: null });
  });

  it("a handler that outlives its timeout fails the attempt, and its signal is aborted", async () => {
    const job = await newJob({ type: "itest.slow", maxAttempts: 2 });
    await testRunner({ workerId: "w-slow" }).runOnce();
    expect(await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "failed", lastError: "Timed out after 50 ms" });
  });
});

// ── 5: a worker that went away mid-job ──────────────────────────────────────────────────────────
describe("AU-14 a job whose worker died is taken over after the lock timeout", () => {
  it("a lock that is still fresh is respected; a stale one is reclaimed and the handler runs again", async () => {
    const job = await newJob({ type: "itest.count", payload: { i: 1 }, status: "running", attempts: 1, lockedAt: new Date(), lockedBy: "crashed-worker" });
    const runner = testRunner({ workerId: "w-takeover", lockTimeoutMs: 60_000 });
    expect(await runner.runOnce()).toBe(0);

    await ownerPrisma.job.update({ where: { id: job.id }, data: { lockedAt: new Date(Date.now() - 120_000) } });
    expect(await runner.runOnce()).toBe(1);
    expect(await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "succeeded", attempts: 2, lockedBy: null });
  });

  it("a worker that wakes up after being replaced cannot overwrite the new attempt's result", async () => {
    const job = await newJob({ type: "itest.hang-once" });
    const original = testRunner({ workerId: "w-original" });
    const originalRun = original.runOnce(); // hangs inside the handler
    await waitFor(() => runs.get(job.id) === 1);

    // Time passes: the original worker's lock is now stale, and a second worker takes the job over.
    await ownerPrisma.job.update({ where: { id: job.id }, data: { lockedAt: new Date(Date.now() - 120_000) } });
    await testRunner({ workerId: "w-replacement", lockTimeoutMs: 60_000 }).runOnce();
    expect(await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "succeeded", attempts: 2 });

    // The original finally finishes. Its late success is dropped; the handler ran twice and, being idempotent, left one effect.
    releaseHung();
    await originalRun;
    expect(await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(runs.get(job.id)).toBe(2);
    expect([...effects].filter((effect) => effect === `effect-${job.id}`)).toHaveLength(1);
    expect(await markSucceeded(job.id, "w-original")).toBe(false);
  });

  it("a job that has used its last attempt and lost its worker dies instead of looping for ever", async () => {
    const job = await newJob({ type: "itest.noop", status: "running", attempts: 5, maxAttempts: 5, lockedAt: new Date(Date.now() - 120_000), lockedBy: "crashed-worker" });
    await testRunner({ workerId: "w-poison", lockTimeoutMs: 60_000 }).runOnce();
    const after = await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("dead");
    expect(after.lastError).toMatch(/Gave up after 5 attempts/);
  });
});

// ── 6: tenant context ───────────────────────────────────────────────────────────────────────────
describe("AU-14 / AC-01 a tenant job's handler runs inside that tenant", () => {
  it("sees only its own tenant's rows through tenantPrisma, and its audit rows say source=job", async () => {
    const employeeA = await createEmployee(a);
    const employeeB = await createEmployee(b);
    const jobA = await newJob({ type: "itest.tenant-read", payload: { foreignEmployeeId: employeeB.id } });
    const jobB = await newJob({ tenantId: b.id, type: "itest.tenant-read", payload: { foreignEmployeeId: employeeA.id } });

    await testRunner({ workerId: "w-tenant", concurrency: 5 }).runOnce();

    const seenByA = seen.get(jobA.id)!;
    expect(seenByA.employeeIds).toContain(employeeA.id);
    expect(seenByA.employeeIds).not.toContain(employeeB.id);
    expect(seenByA.foreignEmployee).toBeNull();
    // Tenant A's handler sees tenant A's jobs and not tenant B's.
    expect(seenByA.jobsVisible).toContain(jobA.id);
    expect(seenByA.jobsVisible).not.toContain(jobB.id);

    const seenByB = seen.get(jobB.id)!;
    expect(seenByB.employeeIds).toContain(employeeB.id);
    expect(seenByB.employeeIds).not.toContain(employeeA.id);
    expect(seenByB.foreignEmployee).toBeNull();

    const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "itest.job-audit", recordId: jobA.id } });
    expect(audit).toMatchObject({ tenantId: a.id, source: "job" });
    expect(audit.correlationId).toBe(`job-${jobA.id}-1`);
    expect(audit.ip).toBeNull();
  });

  it("a platform job has no tenant context, so a handler that reaches for tenant data fails", async () => {
    const job = await newJob({ tenantId: null, type: "itest.platform-reads-tenant-data", maxAttempts: 1 });
    await testRunner({ workerId: "w-platform" }).runOnce();
    const after = await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("dead");
    expect(after.lastError).toMatch(/without tenant context/);
  });
});

// ── database wall ───────────────────────────────────────────────────────────────────────────────
describe("AC-01 row-level security on Job and JobSchedule", () => {
  const asApp = async <T>(tenantId: string | null, fn: (client: pg.Client) => Promise<T>): Promise<T> => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query("BEGIN");
      if (tenantId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      return await fn(client);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
  };
  const failureCode = async (client: pg.Client, sql: string, params: unknown[] = []): Promise<string | undefined> => {
    await client.query("SAVEPOINT attempt");
    try {
      await client.query(sql, params);
      await client.query("RELEASE SAVEPOINT attempt");
      return undefined;
    } catch (err) {
      await client.query("ROLLBACK TO SAVEPOINT attempt");
      return (err as { code?: string }).code;
    }
  };

  it("a tenant sees its own jobs and schedules only; platform jobs and the other tenant's are invisible", async () => {
    const mine = await newJob();
    const theirs = await newJob({ tenantId: b.id });
    const platform = await newJob({ tenantId: null });
    const schedule = await ownerPrisma.jobSchedule.create({ data: { tenantId: b.id, type: "itest.scheduled", cron: "0 0 * * *", timezone: "UTC" } });

    await asApp(a.id, async (client) => {
      const jobs = (await client.query('SELECT id FROM "Job"')).rows.map((row) => row.id);
      expect(jobs).toContain(mine.id);
      expect(jobs).not.toContain(theirs.id);
      expect(jobs).not.toContain(platform.id);
      expect((await client.query('SELECT id FROM "JobSchedule" WHERE id = $1', [schedule.id])).rowCount).toBe(0);
    });
    await asApp(null, async (client) => {
      expect((await client.query('SELECT count(*)::int AS n FROM "Job"')).rows[0].n).toBe(0);
    });
  });

  it("a tenant can enqueue for itself but not for another tenant or the platform, and cannot touch an existing job", async () => {
    const mine = await newJob();
    await asApp(a.id, async (client) => {
      const insert = (tenantId: string | null) =>
        failureCode(client, 'INSERT INTO "Job" (id, "tenantId", type, payload) VALUES ($1, $2, $3, $4)', [`j-${Math.random()}`, tenantId, "itest.noop", "{}"]);
      expect(await insert(a.id)).toBeUndefined();
      expect(await insert(b.id)).toBe("42501");
      expect(await insert(null)).toBe("42501");

      // Only the worker (hrms_platform) changes or removes a job.
      expect(await failureCode(client, `UPDATE "Job" SET status = 'dead' WHERE id = $1`, [mine.id])).toBe("42501");
      expect(await failureCode(client, 'DELETE FROM "Job" WHERE id = $1', [mine.id])).toBe("42501");
      expect(await failureCode(client, `INSERT INTO "JobSchedule" (id, type, cron, timezone) VALUES ('s1', 'itest.x', '* * * * *', 'UTC')`)).toBe("42501");
      expect(await failureCode(client, 'SELECT 1 FROM "WorkerHeartbeat"')).toBe("42501");
    });
  });
});

// ── 7: scheduler ────────────────────────────────────────────────────────────────────────────────
// Every other test file that creates a tenant through the API leaves it a schedule (employment events, documents and,
// since spec 38, an approvals scan every five minutes), and the tick fires ALL due schedules in the database. So these
// tests measure what the tick did to THEIR schedules — the jobs of type `itest.scheduled`, and their own failures —
// never the tick's total.
describe("AU-04 the scheduler tick turns due schedules into jobs, once", () => {
  const schedule = (overrides: Partial<Prisma.JobScheduleUncheckedCreateInput> = {}) =>
    ownerPrisma.jobSchedule.create({ data: { tenantId: a.id, type: "itest.scheduled", cron: "30 9 * * *", timezone: "UTC", ...overrides } });

  it("two ticks in the same minute produce one job, and so do two ticks racing each other", async () => {
    const row = await schedule();
    const at = (seconds: number) => new Date(Date.UTC(2026, 2, 1, 9, 30, seconds));

    await runSchedulerTick(at(5));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(1);
    await runSchedulerTick(at(40));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(1);

    // Forget that it ran: the idempotency key still refuses a second job for the same minute.
    await ownerPrisma.jobSchedule.update({ where: { id: row.id }, data: { lastRunAt: null } });
    await runSchedulerTick(at(50));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(1);

    // And two ticks at once, a minute later, from two workers.
    await ownerPrisma.jobSchedule.update({ where: { id: row.id }, data: { cron: "31 9 * * *" } });
    await Promise.all([runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 31, 1))), runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 31, 2)))]);
    const jobs = await jobsOfType("itest.scheduled");
    expect(jobs).toHaveLength(2);
    expect(jobs.map((job) => job.idempotencyKey).sort()).toEqual([`${a.id}:itest.scheduled:2026-03-01T09:30`, `${a.id}:itest.scheduled:2026-03-01T09:31`]);
    expect(jobs.every((job) => job.tenantId === a.id && job.status === "queued")).toBe(true);
    expect((await ownerPrisma.jobSchedule.findUniqueOrThrow({ where: { id: row.id } })).lastRunAt?.toISOString()).toBe("2026-03-01T09:31:00.000Z");
  });

  it("fires nothing at a minute that does not match, and nothing for a disabled schedule", async () => {
    await schedule();
    await schedule({ enabled: false, cron: "* * * * *" });
    await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 29, 59)));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(0);
  });

  it("reads the cron in the schedule's time zone", async () => {
    await schedule({ cron: "0 9 * * *", timezone: "Asia/Kolkata" });
    // 09:00 in Kolkata is 03:30 UTC.
    await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 0, 0)));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(0);
    await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 3, 30, 10)));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(1);
  });

  it("makes up a minute it just missed, but not an old one", async () => {
    await schedule();
    await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 34, 0)));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(1);
    await ownerPrisma.job.deleteMany({ where: { type: "itest.scheduled" } });
    await ownerPrisma.jobSchedule.updateMany({ where: { type: "itest.scheduled" }, data: { lastRunAt: null } });
    await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 45, 0)));
    expect(await jobsOfType("itest.scheduled")).toHaveLength(0);
  });

  it("one broken schedule is reported and does not stop the others", async () => {
    const broken = await schedule({ cron: "not a cron" });
    const unregistered = await schedule({ type: "itest.not-registered", cron: "* * * * *" });
    await schedule({ cron: "* * * * *" });

    const result = await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 30, 0)));
    const own = result.failures.filter((failure) => [broken.id, unregistered.id].includes(failure.scheduleId));
    expect(own.map((failure) => failure.scheduleId).sort()).toEqual([broken.id, unregistered.id].sort());
    expect(own.find((failure) => failure.scheduleId === unregistered.id)?.message).toMatch(/Unknown job type/);
    expect(await jobsOfType("itest.scheduled")).toHaveLength(1);
  });

  it("a platform schedule (no tenant) creates a platform job", async () => {
    await schedule({ tenantId: null });
    await runSchedulerTick(new Date(Date.UTC(2026, 2, 1, 9, 30, 0)));
    const [job] = await jobsOfType("itest.scheduled");
    expect(job).toMatchObject({ tenantId: null, idempotencyKey: "platform:itest.scheduled:2026-03-01T09:30" });
  });
});

// ── 8: the platform console ─────────────────────────────────────────────────────────────────────
describe("AU-14 dead-letter list, replay and discard (platform console)", () => {
  const deadJob = (overrides: Partial<Prisma.JobUncheckedCreateInput> = {}) =>
    newJob({ status: "dead", attempts: 5, lastError: "provider said no", finishedAt: new Date(), payload: { secret: "PAYLOAD-SECRET-VALUE" }, ...overrides });

  it("lists dead jobs with the tenant's name and the last error, and never the payload", async () => {
    const dead = await deadJob();
    const platformDead = await deadJob({ tenantId: null });
    const queued = await newJob({ type: "itest.noop" }); // queued: not listed

    // Other files leave their own dead jobs in this shared queue (VAL-3 in import-validation-job.int.test.ts parks one
    // `core-hr.import.validate` job), so the total is not this file's two jobs. It must count dead jobs only, and fall
    // between the database's dead count read just before and just after the request.
    const deadBefore = await ownerPrisma.job.count({ where: { status: "dead" } });
    const response = await platformClient.get<{ items: { id: string; tenant: { name: string } | null; lastError: string; attempts: number; type: string }[]; total: number }>("/api/jobs/dead");
    const deadAfter = await ownerPrisma.job.count({ where: { status: "dead" } });
    expect(response.status).toBe(200);
    const byId = new Map(response.body.items.map((item) => [item.id, item]));
    expect(byId.get(dead.id)).toMatchObject({ type: "itest.noop", attempts: 5, lastError: "provider said no", tenant: { name: a.name } });
    expect(byId.get(platformDead.id)?.tenant).toBeNull();
    expect(byId.has(queued.id)).toBe(false);
    expect(response.text).not.toContain("PAYLOAD-SECRET-VALUE");
    expect(response.body.total).toBeGreaterThanOrEqual(deadBefore);
    expect(response.body.total).toBeLessThanOrEqual(deadAfter);
    expect(response.body.items.length).toBeLessThanOrEqual(response.body.total);
  });

  it("summarises the queue by status and by type", async () => {
    type Summary = { byStatus: Record<string, number>; byType: { type: string; counts: Record<string, number>; total: number }[] };
    // The status counts are the whole queue, which other test files running in parallel add to AND drain while this
    // test runs (a before/after delta saw `queued: -2` in a full run). So: this file's own types are asserted exactly
    // (below), and the status totals must be exactly the per-type counts summed — both come from one response.
    await newJob();
    await newJob({ type: "itest.boom", status: "failed" });
    await deadJob();
    const response = await platformClient.get<Summary>("/api/jobs/summary");
    expect(response.status).toBe(200);
    for (const [status, count] of Object.entries(response.body.byStatus)) {
      expect(count, status).toBe(response.body.byType.reduce((sum, row) => sum + (row.counts[status] ?? 0), 0));
    }
    expect(response.body.byStatus.queued).toBeGreaterThanOrEqual(1);
    expect(response.body.byStatus.failed).toBeGreaterThanOrEqual(1);
    expect(response.body.byStatus.dead).toBeGreaterThanOrEqual(1);
    expect(response.body.byType.find((row) => row.type === "itest.noop")).toMatchObject({ total: 2, counts: { queued: 1, dead: 1 } });
    expect(response.body.byType.find((row) => row.type === "itest.boom")).toMatchObject({ total: 1, counts: { failed: 1 } });
  });

  it("replay puts a dead job back on the queue with fresh attempts and writes an audit row", async () => {
    const dead = await deadJob();
    const response = await platformClient.post(`/api/jobs/${dead.id}/replay`);
    expect(response.status, response.text).toBe(200);

    expect(await ownerPrisma.job.findUniqueOrThrow({ where: { id: dead.id } })).toMatchObject({
      status: "queued",
      attempts: 0,
      lastError: null,
      finishedAt: null,
      lockedBy: null,
    });
    const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "job.replay", recordId: dead.id } });
    expect(audit).toMatchObject({ tenantId: null, actorUserId: platformUserId, recordType: "Job", source: "web" });
    expect(audit.diff).toMatchObject({ status: { from: "dead", to: "queued" }, attempts: { from: 5, to: 0 }, jobType: { from: "itest.noop" } });
    expect(JSON.stringify(audit.diff)).not.toContain("PAYLOAD-SECRET-VALUE");

    // It really runs again.
    await testRunner({ workerId: "w-replay" }).runOnce();
    expect((await ownerPrisma.job.findUniqueOrThrow({ where: { id: dead.id } })).status).toBe("succeeded");
  });

  it("discard removes a dead job and writes an audit row naming it", async () => {
    const dead = await deadJob();
    const response = await platformClient.post(`/api/jobs/${dead.id}/discard`);
    expect(response.status, response.text).toBe(200);
    expect(await ownerPrisma.job.findUnique({ where: { id: dead.id } })).toBeNull();

    const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "job.discard", recordId: dead.id } });
    expect(audit).toMatchObject({ tenantId: null, actorUserId: platformUserId });
    expect(audit.diff).toMatchObject({ status: { from: "dead", to: "discarded" }, lastError: { from: "provider said no" } });
  });

  it("only a dead job can be replayed or discarded; an unknown id is 404", async () => {
    const queued = await newJob();
    for (const action of ["replay", "discard"]) {
      const notDead = await platformClient.post<ErrorBody>(`/api/jobs/${queued.id}/${action}`);
      expect(notDead.status).toBe(409);
      expect(notDead.body.error.code).toBe("CONFLICT");
      expect((await platformClient.post(`/api/jobs/no-such-job/${action}`)).status).toBe(404);
    }
    expect((await ownerPrisma.job.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe("queued");
    expect(await ownerPrisma.auditLog.count({ where: { action: { in: ["job.replay", "job.discard"] }, recordId: queued.id } })).toBe(0);
  });

  it("two replays of one dead job: one wins, one is a conflict, one audit row", async () => {
    const dead = await deadJob();
    const results = await Promise.all([platformClient.post(`/api/jobs/${dead.id}/replay`), platformClient.post(`/api/jobs/${dead.id}/replay`)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await ownerPrisma.auditLog.count({ where: { action: "job.replay", recordId: dead.id } })).toBe(1);
  });

  it("a tenant admin and an anonymous caller cannot reach any of it", async () => {
    const dead = await deadJob();
    const anonymous = createClient(server.baseUrl);
    for (const [method, path] of [
      ["GET", "/api/jobs/summary"],
      ["GET", "/api/jobs/dead"],
      ["POST", `/api/jobs/${dead.id}/replay`],
      ["POST", `/api/jobs/${dead.id}/discard`],
    ] as const) {
      expect((await tenantAdminClient.request(method, path)).status, `tenant admin ${method} ${path}`).toBe(403);
      expect((await anonymous.request(method, path)).status, `anonymous ${method} ${path}`).toBe(401);
    }
    expect((await ownerPrisma.job.findUniqueOrThrow({ where: { id: dead.id } })).status).toBe("dead");
  });
});

// ── the process around it ───────────────────────────────────────────────────────────────────────
describe("AU-14 the worker loop and /health/worker", () => {
  it("a started runner picks up work on its own and stops cleanly", async () => {
    const job = await newJob({ type: "itest.count", payload: { i: 1 } });
    const runner = testRunner({ workerId: "w-loop", pollIntervalMs: 20, tickIntervalMs: 60_000 });
    runner.start();
    try {
      await waitFor(async () => (await ownerPrisma.job.findUniqueOrThrow({ where: { id: job.id } })).status === "succeeded");
    } finally {
      await runner.stop();
    }
    // Stopped means stopped: the tick that `start()` began has finished too, so nothing writes a heartbeat afterwards.
    await ownerPrisma.workerHeartbeat.deleteMany({ where: { workerId: "w-loop" } });
    // Stopped: later work stays queued.
    const later = await newJob({ type: "itest.count", payload: { i: 2 } });
    await sleep(100);
    expect((await ownerPrisma.job.findUniqueOrThrow({ where: { id: later.id } })).status).toBe("queued");
    expect(await ownerPrisma.workerHeartbeat.count({ where: { workerId: "w-loop" } })).toBe(0);
  });

  it("reports 503 when no worker has ticked, and 200 with the queue depth once one has", async () => {
    await ownerPrisma.workerHeartbeat.deleteMany({});
    await newJob({ type: "itest.noop" });
    await newJob({ type: "itest.boom", status: "failed", runAt: new Date("2100-01-01T00:00:00.000Z") });
    await newJob({ status: "dead" });

    const anonymous = createClient(server.baseUrl);
    const down = await anonymous.get<{ status: string; lastTickAt: string | null; workers: number }>("/health/worker");
    expect(down.status).toBe(503);
    expect(down.body).toMatchObject({ status: "down", lastTickAt: null, workers: 0 });

    await testRunner({ workerId: "w-health" }).tick();
    const up = await anonymous.get<{ status: string; lastTickAt: string; workers: number; queue: { waiting: number; running: number; dead: number } }>("/health/worker");
    expect(up.status).toBe(200);
    expect(up.body.status).toBe("ok");
    expect(up.body.workers).toBe(1);
    expect(Date.now() - new Date(up.body.lastTickAt).getTime()).toBeLessThan(10_000);
    expect(up.body.queue.waiting).toBeGreaterThanOrEqual(2);
    expect(up.body.queue.dead).toBeGreaterThanOrEqual(1);
    // Counts only: no tenant, type or payload.
    expect(up.text).not.toContain("itest.");
  });
});
