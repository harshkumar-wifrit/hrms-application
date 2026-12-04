// Spec 42 §3 — repeatable performance baseline (PRD §14 NFRs, decision D-8).
//
// Seeds one tenant with 500 synthetic employees over 2 legal entities, then measures through the real Express stack
// (createApp on an ephemeral port, native fetch, session cookies) against the embedded Postgres as hrms_app (RLS on):
//   - read API latency (p50/p95/p99) — target p95 < 500 ms
//   - write API latency — target p95 < 1.5 s
//   - "dashboard-equivalent first content": wall clock of the parallel API calls a landing page needs — target < 2 s
//     (API side only; browser paint is not measured here — see context/perf-baseline.md)
//   - a controlled concurrent-session ramp (distinct signed-in users), with error rates
//   - the added cost of row-level security (same query as hrms_app under RLS vs hrms_platform, which bypasses it)
//   - the per-request role resolution cost (resolveAccess)
// Results are printed and, when PERF_OUT is set, written as JSON. It asserts only that it measured and that error
// rates are zero — a target miss is recorded with a plan, not a test failure (spec 42 §3).
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { resolveAccess } from "../lib/access/access.js";
import { platformPrisma } from "../lib/prisma.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestSession, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const EMPLOYEES = 500;
const READ_REQUESTS = Number(process.env.PERF_READ_REQUESTS ?? 400);
const WRITE_REQUESTS = Number(process.env.PERF_WRITE_REQUESTS ?? 120);
const CONCURRENCY = Number(process.env.PERF_CONCURRENCY ?? 10);
const SESSION_STEPS = (process.env.PERF_SESSION_STEPS ?? "25,50,100,200").split(",").map(Number);
const MICRO_ITERATIONS = 400;

type Stats = { n: number; errors: number; errorRate: number; p50: number; p95: number; p99: number; max: number; mean: number };

const stats = (samples: number[], errors = 0): Stats => {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] ?? 0;
  const round = (v: number): number => Math.round(v * 10) / 10;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / Math.max(1, sorted.length);
  return { n: sorted.length, errors, errorRate: errors / Math.max(1, sorted.length), p50: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)), max: round(at(1)), mean: round(mean) };
};

/** Runs `total` calls of `fn` with at most `concurrency` in flight; returns per-call latency and non-2xx count. */
const load = async (total: number, concurrency: number, fn: (i: number) => Promise<number>): Promise<Stats> => {
  const samples: number[] = [];
  let errors = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < total) {
      const i = next++;
      const start = performance.now();
      const status = await fn(i);
      samples.push(performance.now() - start);
      if (status < 200 || status >= 300) errors++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
  return stats(samples, errors);
};

const time = async (iterations: number, fn: () => Promise<unknown>): Promise<Stats> => {
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  return stats(samples);
};

describe("Spec 42 performance baseline (500 employees, 2 entities)", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let admin: ApiClient;
  let adminSession: TestSession;
  let employeeIds: string[] = [];
  let seeded: { id: string; code: string; name: string; email: string | null; legalEntityId: string; departmentId: string | null; joinedAt: Date }[] = [];
  const sessions: TestSession[] = [];
  const results: Record<string, unknown> = {};

  beforeAll(async () => {
    const seedStart = performance.now();
    server = await startTestServer();
    tenant = await createTenant();
    const second = await ownerPrisma.legalEntity.create({ data: { tenantId: tenant.id, name: `Second ${tenant.marker}` } });
    const entities = [tenant.legalEntityId, second.id];
    const departments = await Promise.all(
      ["Engineering", "Operations", "Finance", "People", "Sales"].map((name) => ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `${name} ${tenant.marker}` } })),
    );
    await ownerPrisma.employee.createMany({
      data: Array.from({ length: EMPLOYEES }, (_, i) => ({
        tenantId: tenant.id,
        legalEntityId: entities[i % 2]!,
        departmentId: departments[i % departments.length]!.id,
        code: `P-${String(i + 1).padStart(4, "0")}`,
        name: `Perf Person ${String(i + 1).padStart(4, "0")}`,
        email: `perf-${i + 1}@${tenant.marker}.test.example`,
        joinedAt: new Date(Date.UTC(2020 + (i % 5), i % 12, 1 + (i % 27))),
      })),
    });
    seeded = await ownerPrisma.employee.findMany({
      where: { tenantId: tenant.id },
      select: { id: true, code: true, name: true, email: true, legalEntityId: true, departmentId: true, joinedAt: true },
      orderBy: { code: "asc" },
    });
    employeeIds = seeded.map((e) => e.id);
    const { user } = await createUser(tenant, Role.TenantAdmin);
    adminSession = tokenFor(user);
    admin = createClient(server.baseUrl, adminSession);
    // Distinct signed-in users for the concurrent-session ramp, each backed by one of the seeded employees.
    const maxSessions = Math.max(...SESSION_STEPS);
    const backing = await ownerPrisma.employee.findMany({ where: { tenantId: tenant.id, code: { startsWith: "P-" } }, take: maxSessions, orderBy: { code: "desc" } });
    for (const employee of backing) {
      const { user: member } = await createUser(tenant, Role.Employee, { employee });
      sessions.push(tokenFor(member));
    }
    const size = await ownerPrisma.$queryRaw<{ size: string; employees: bigint }[]>`SELECT pg_size_pretty(pg_database_size(current_database())) AS size, (SELECT count(*) FROM "Employee") AS employees`;
    results.environment = {
      date: new Date().toISOString(),
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      database: "embedded Postgres 18 (local), app role hrms_app with RLS",
      databaseSize: size[0]?.size,
      employeesInDatabase: Number(size[0]?.employees ?? 0),
      tenantEmployees: employeeIds.length,
      legalEntities: entities.length,
      sessionsSeeded: sessions.length,
      seedSeconds: Math.round((performance.now() - seedStart) / 100) / 10,
      concurrency: CONCURRENCY,
    };
  });

  afterAll(async () => {
    if (process.env.PERF_OUT) writeFileSync(process.env.PERF_OUT, JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    await server?.close();
    await cleanupCreated();
  });

  it("measures read API latency", async () => {
    const pick = (i: number): string => employeeIds[(i * 7) % employeeIds.length]!;
    const reads: Record<string, (i: number) => string> = {
      "GET /api/core-hr/employees (page of 25)": (i) => `/api/core-hr/employees?pageSize=25&page=${(i % 20) + 1}`,
      "GET /api/core-hr/employees?search": (i) => `/api/core-hr/employees?pageSize=25&search=Person%20${String((i % 500) + 1).padStart(4, "0")}`,
      "GET /api/core-hr/employees/:id": (i) => `/api/core-hr/employees/${pick(i)}`,
      "GET /api/auth/me": () => "/api/auth/me",
      "GET /api/notifications/unread-count": () => "/api/notifications/unread-count",
    };
    const read: Record<string, Stats> = {};
    let errors = 0;
    for (const [name, path] of Object.entries(reads)) {
      await load(20, CONCURRENCY, async (i) => (await admin.get(path(i))).status); // warm-up, not recorded
      const s = await load(READ_REQUESTS, CONCURRENCY, async (i) => (await admin.get(path(i))).status);
      read[name] = s;
      errors += s.errors;
    }
    // Aggregate p95 across endpoints: re-run a mixed workload so the percentile is over one sample set.
    const names = Object.keys(reads);
    const mixed = await load(READ_REQUESTS, CONCURRENCY, async (i) => (await admin.get(reads[names[i % names.length]!]!(i))).status);
    results.read = { perEndpoint: read, mixed, targetP95Ms: 500 };
    expect(errors + mixed.errors).toBe(0);
  });

  it("measures write API latency", async () => {
    const write: Record<string, Stats> = {};
    write["PATCH /api/core-hr/employees/:id (name)"] = await load(WRITE_REQUESTS, CONCURRENCY, async (i) => {
      // The edit form sends the whole record (employeeInputSchema), job fields unchanged (a job change is an
      // effective-dated event, spec 35); only the name changes.
      const e = seeded[i % seeded.length]!;
      const body = { code: e.code, name: `Perf Renamed ${i}`, email: e.email, legalEntityId: e.legalEntityId, departmentId: e.departmentId, joinedAt: e.joinedAt.toISOString().slice(0, 10), status: "active" };
      const response = await admin.patch(`/api/core-hr/employees/${e.id}`, body);
      if (response.status >= 300 && i === 0) console.log("PATCH employee failed:", response.status, response.text);
      return response.status;
    });
    write["PUT /api/core-hr/employees/:id/emergency-contacts"] = await load(WRITE_REQUESTS, CONCURRENCY, async (i) => {
      const id = employeeIds[(i + 250) % employeeIds.length]!;
      return (await admin.request("PUT", `/api/core-hr/employees/${id}/emergency-contacts`, { body: { items: [{ name: `Contact ${i}`, relationship: "Sibling", phone: "+91 98450 00000" }] } })).status;
    });
    write["POST /api/core-hr/departments"] = await load(WRITE_REQUESTS, CONCURRENCY, async (i) =>
      (await admin.post("/api/core-hr/departments", { name: `Perf Dept ${tenant.marker} ${i}` })).status,
    );
    const errors = Object.values(write).reduce((sum, s) => sum + s.errors, 0);
    results.write = { perEndpoint: write, targetP95Ms: 1500 };
    expect(errors).toBe(0);
  });

  it("measures dashboard-equivalent first content (parallel landing-page API calls)", async () => {
    const landing = ["/api/auth/me", "/api/notifications/unread-count", "/api/notifications", "/api/core-hr/employees?pageSize=25"];
    let errors = 0;
    const samples: number[] = [];
    for (let i = 0; i < 60; i++) {
      const start = performance.now();
      const statuses = await Promise.all(landing.map(async (path) => (await admin.get(path)).status));
      samples.push(performance.now() - start);
      errors += statuses.filter((s) => s < 200 || s >= 300).length;
    }
    results.dashboardEquivalent = { calls: landing, ...stats(samples.slice(10), errors), targetMs: 2000, note: "API side only; excludes Next.js render and browser paint" };
    expect(errors).toBe(0);
  });

  it("ramps concurrent signed-in sessions", async () => {
    const ramp: Record<string, Stats> = {};
    for (const step of SESSION_STEPS) {
      const clients = sessions.slice(0, step).map((session) => createClient(server.baseUrl, session));
      // Every session issues 4 requests (me, unread count, notifications, own record) at once: step × 4 in flight.
      const s = await load(step * 4, step, async (i) => {
        const client = clients[i % clients.length]!;
        const path = ["/api/auth/me", "/api/notifications/unread-count", "/api/notifications", "/api/auth/sessions"][Math.floor(i / clients.length) % 4]!;
        return (await client.get(path)).status;
      });
      ramp[`${step} sessions`] = s;
    }
    results.concurrentSessions = { ramp, designLoad: 1000, note: "Ramp reaches the largest step above, a documented fraction of the 1,000-session design load" };
    expect(Object.values(ramp).reduce((sum, s) => sum + s.errors, 0)).toBe(0);
  });

  it("measures the added cost of row-level security", async () => {
    const query = { take: 50, orderBy: { name: "asc" as const }, select: { id: true, name: true, code: true, legalEntityId: true } };
    const withRls = (): Promise<unknown> => inTenant(tenant.id, () => tenantTransaction((tx) => tx.employee.findMany(query)));
    const withoutRls = (): Promise<unknown> => platformPrisma.$transaction((tx) => tx.employee.findMany({ ...query, where: { tenantId: tenant.id } }));
    const countRls = (): Promise<unknown> => inTenant(tenant.id, () => tenantTransaction((tx) => tx.employee.count()));
    const countPlain = (): Promise<unknown> => platformPrisma.$transaction((tx) => tx.employee.count({ where: { tenantId: tenant.id } }));
    for (let i = 0; i < 30; i++) await Promise.all([withRls(), withoutRls()]); // warm-up
    // Interleave in blocks so drift affects both sides equally.
    const rls: number[] = [];
    const plain: number[] = [];
    const rlsCount: number[] = [];
    const plainCount: number[] = [];
    for (let block = 0; block < MICRO_ITERATIONS / 20; block++) {
      for (let i = 0; i < 10; i++) {
        let start = performance.now();
        await withRls();
        rls.push(performance.now() - start);
        start = performance.now();
        await withoutRls();
        plain.push(performance.now() - start);
        start = performance.now();
        await countRls();
        rlsCount.push(performance.now() - start);
        start = performance.now();
        await countPlain();
        plainCount.push(performance.now() - start);
      }
    }
    const a = stats(rls);
    const b = stats(plain);
    const c = stats(rlsCount);
    const d = stats(plainCount);
    results.rlsOverhead = {
      "list 50 (hrms_app, RLS + set_config)": a,
      "list 50 (hrms_platform, no RLS, explicit tenant filter)": b,
      "count (hrms_app, RLS)": c,
      "count (hrms_platform, no RLS)": d,
      medianDeltaListMs: Math.round((a.p50 - b.p50) * 10) / 10,
      medianDeltaCountMs: Math.round((c.p50 - d.p50) * 10) / 10,
      note: "Each side is one interactive transaction; the RLS side also runs set_config('app.tenant_id'), which is part of the cost every tenant request pays.",
    };
    expect(a.n).toBeGreaterThan(0);
  });

  it("measures per-request role resolution", async () => {
    const userId = adminSession.userId;
    const baseline = await time(MICRO_ITERATIONS, () => inTenant(tenant.id, () => tenantTransaction((tx) => tx.$queryRaw`SELECT 1`)));
    const resolve = await time(MICRO_ITERATIONS, () => inTenant(tenant.id, () => resolveAccess(userId)));
    results.roleResolution = {
      "resolveAccess(userId)": resolve,
      "empty tenant transaction (SELECT 1)": baseline,
      medianAddedMs: Math.round((resolve.p50 - baseline.p50) * 10) / 10,
      note: "resolveAccess runs on every tenant request (spec 25); the difference from an empty tenant transaction is the role-resolution work itself.",
    };
    expect(resolve.n).toBe(MICRO_ITERATIONS);
  });
});
