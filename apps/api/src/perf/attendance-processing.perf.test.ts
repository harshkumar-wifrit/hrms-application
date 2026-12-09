import { randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";
import { runAttendanceProcess } from "../modules/attendance/processing-job.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

// Specs 53 and 56 baseline: one isolated tenant with ATTENDANCE_PERF_EMPLOYEES employees (default 500) and a punch pair on
// every weekday of March 2025. Measures full-month processing, the pre-lock checklist, the lock itself and register reads.
// Local embedded Postgres, app role under RLS, one worker. Results go to .perf-results/spec53-56-attendance.json.

const employees = Number(process.env.ATTENDANCE_PERF_EMPLOYEES ?? "500");
const FROM = "2025-03-01";
const TO = "2025-03-31";
const percentile = (sorted: number[], fraction: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
const timed = async <T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> => {
  const start = performance.now();
  const value = await fn();
  return { ms: performance.now() - start, value };
};

describe("Specs 53-56 attendance processing and lock baseline", { timeout: 3_600_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it(`processes and locks a month for ${employees} employees`, async () => {
    const tenant = await createTenant({ timezone: "Asia/Kolkata" });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const client = createClient(server.baseUrl, tokenFor(hr));
    const shift = await client.post<{ shift: { id: string } }>("/api/shifts", {
      code: "PERF56", name: "General 09:30-18:30", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:30", endTime: "18:30", scheduledBreakMinutes: 0,
    });
    expect(shift.status, shift.text).toBe(201);
    expect((await client.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
    for (const [policyType, config] of [["attendance_rules", ATTENDANCE_RULES_DEFAULTS], ["attendance_period", ATTENDANCE_PERIOD_DEFAULTS]] as const) {
      await ownerPrisma.policyVersion.create({ data: { tenantId: tenant.id, policyType, scopeType: "none", scopeId: "", version: 1,
        effectiveFrom: new Date("2024-01-01T00:00:00Z"), config, status: "active", changeReason: "Attendance baseline", createdBy: hr.id } });
    }

    const seeding = await timed(async () => {
      const ids: string[] = [];
      for (let i = 0; i < employees; i++) ids.push((await createEmployee(tenant)).id);
      const punches = [];
      for (const employeeId of ids) {
        for (let day = 1; day <= 31; day++) {
          const date = `2025-03-${String(day).padStart(2, "0")}`;
          const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
          if (weekday === 0 || weekday === 6) continue;
          // 09:35 and 18:40 IST.
          punches.push({ tenantId: tenant.id, employeeId, source: "web" as const, direction: "in" as const, idempotencyKey: randomUUID(), punchedAt: new Date(`${date}T04:05:00Z`) });
          punches.push({ tenantId: tenant.id, employeeId, source: "web" as const, direction: "out" as const, idempotencyKey: randomUUID(), punchedAt: new Date(`${date}T13:10:00Z`) });
        }
      }
      for (let i = 0; i < punches.length; i += 5000) await ownerPrisma.punchLog.createMany({ data: punches.slice(i, i + 5000) });
      return punches.length;
    });

    const processing = await timed(() => inTenant(tenant.id, () => runAttendanceProcess({ from: FROM, to: TO, reason: "reprocess", actorUserId: hr.id })));
    const days = await ownerPrisma.attendanceDay.count({ where: { tenantId: tenant.id, date: { gte: new Date(`${FROM}T00:00:00Z`), lte: new Date(`${TO}T00:00:00Z`) } } });

    const checklist = await timed(() => client.get<{ counts: { unprocessed: number } }>(`/api/attendance/lock/checklist?legalEntityId=${tenant.legalEntityId}&onDate=2025-03-15`));
    expect(checklist.value.status, checklist.value.text).toBe(200);
    expect(checklist.value.body.counts.unprocessed).toBe(0);

    const lock = await timed(() => client.post<{ finalizedDays: number }>("/api/attendance/lock", { legalEntityId: tenant.legalEntityId, onDate: "2025-03-15",
      acknowledgeUnreviewed: true, acknowledgePendingRequests: true, acknowledgePendingLeave: true, acknowledgeAbsences: true, acknowledgePinned: true, reason: "Baseline" }));
    const outDir = resolve(process.cwd(), ".perf-results");
    mkdirSync(outDir, { recursive: true });
    // Recorded before the lock assertion, so a failing lock still leaves its timings behind.
    writeFileSync(resolve(outDir, "spec53-56-attendance-partial.json"), `${JSON.stringify({ employees, punches: seeding.value, employeeDays: days,
      seedingSeconds: seeding.ms / 1000, processingSeconds: processing.ms / 1000, checklistSeconds: checklist.ms / 1000,
      lockSeconds: lock.ms / 1000, lockStatus: lock.value.status }, null, 2)}
`);
    expect(lock.value.status, lock.value.text).toBe(201);

    const registerLatencies: number[] = [];
    for (let page = 1; page <= 10; page++) {
      const response = await timed(() => client.get(`/api/attendance/days?from=${FROM}&to=${TO}&page=${page}`));
      expect(response.value.status, response.value.text).toBe(200);
      registerLatencies.push(response.ms);
    }
    registerLatencies.sort((a, b) => a - b);

    const results = {
      employees, punches: seeding.value, employeeDays: days, seedingSeconds: seeding.ms / 1000,
      processingSeconds: processing.ms / 1000, processingMsPerEmployeeDay: processing.ms / Math.max(1, days),
      checklistSeconds: checklist.ms / 1000, lockSeconds: lock.ms / 1000, finalizedDays: lock.value.body.finalizedDays,
      registerPageP50Ms: percentile(registerLatencies, 0.5), registerPageP95Ms: percentile(registerLatencies, 0.95),
    };
    writeFileSync(resolve(outDir, "spec53-56-attendance.json"), `${JSON.stringify(results, null, 2)}\n`);
    console.log("Specs 53-56 attendance baseline:", results);
    // Every employee-day of the month (including the HR user's) is processed and frozen by the lock.
    expect(days).toBeGreaterThanOrEqual(employees * 31);
    expect(lock.value.body.finalizedDays).toBe(days);
  });
});
