import { randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";
import { cleanupCreated, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const seconds = Number(process.env.PUNCH_LOAD_SECONDS ?? "600");
const perSecond = 10;
const users = 100;
const percentile = (sorted: number[], fraction: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)] ?? 0;

describe("Spec 51 sustained punch capacity", { timeout: 720_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("sustains ten unique punches each second without loss or duplication", async () => {
    const tenant = await createTenant({ timezone: "UTC" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const admin = createClient(server.baseUrl, tokenFor(hr));
    const shift = await admin.post<{ shift: { id: string } }>("/api/shifts", {
      code: "PERF51", name: "Attendance load", kind: "fixed", effectiveFrom: "2024-01-01",
      startTime: "00:00", endTime: "23:59", scheduledBreakMinutes: 0,
    });
    expect(shift.status, shift.text).toBe(201);
    expect((await admin.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
    await ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType: "attendance_rules", scopeType: "none", scopeId: "", version: 1,
      effectiveFrom: new Date("2024-01-01T00:00:00Z"), config: ATTENDANCE_RULES_DEFAULTS,
      status: "active", changeReason: "Isolated attendance load test", createdBy: hr.id,
    } });
    const clients = [];
    for (let i = 0; i < users; i++) {
      const user = (await createUser(tenant, Role.Employee)).user;
      clients.push(createClient(server.baseUrl, tokenFor(user)));
    }
    const latencies: number[] = [];
    const writeLatencies: number[] = [];
    const keys = new Set<string>();
    let failed = 0;
    const requests: Promise<void>[] = [];
    const started = performance.now();
    for (let tick = 0; tick < seconds; tick++) {
      for (let slot = 0; slot < perSecond; slot++) {
        const index = (tick * perSecond + slot) % users;
        const key = randomUUID(); keys.add(key);
        requests.push((async () => {
          const begin = performance.now();
          const response = await clients[index]!.post("/api/attendance/punches", { kind: Math.floor((tick * perSecond + slot) / users) % 2 === 0 ? "in" : "out", idempotencyKey: key });
          latencies.push(performance.now() - begin);
          const write = /punch-write;dur=([\d.]+)/.exec(response.headers.get("server-timing") ?? "");
          if (write) writeLatencies.push(Number(write[1]));
          if (response.status !== 201) failed++;
        })());
      }
      const wait = started + (tick + 1) * 1000 - performance.now();
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    }
    await Promise.all(requests);
    const elapsedSeconds = (performance.now() - started) / 1000;
    latencies.sort((a, b) => a - b);
    writeLatencies.sort((a, b) => a - b);
    const count = await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, source: "web", idempotencyKey: { in: [...keys] } } });
    const results = { expected: seconds * perSecond, uniqueKeys: keys.size, rows: count, failed, elapsedSeconds, requestsPerSecond: count / elapsedSeconds,
      writeP95Ms: percentile(writeLatencies, 0.95), apiResponseP50Ms: percentile(latencies, 0.5), apiResponseP95Ms: percentile(latencies, 0.95), apiResponseP99Ms: percentile(latencies, 0.99) };
    const outDir = resolve(process.cwd(), ".perf-results");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, "spec51-punch.json"), `${JSON.stringify(results, null, 2)}\n`);
    console.log("Spec 51 punch load:", results);
    expect(failed).toBe(0);
    expect(count).toBe(seconds * perSecond);
    expect(keys.size).toBe(count);
    expect(writeLatencies).toHaveLength(seconds * perSecond);
    expect(results.writeP95Ms).toBeLessThan(1500);
  });
});
