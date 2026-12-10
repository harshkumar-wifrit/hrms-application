import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../lib/policy/types/attendance-rules.js";
import { ATTENDANCE_PROCESS_JOB, runAttendanceProcess } from "../modules/attendance/processing-job.js";
import { catchUpAttendance, type CatchUpLimits, type CatchUpResult } from "../modules/attendance/process-days.js";
import { runMissedScheduleRecovery, minuteKey } from "../jobs/scheduler.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

// Permanent attendance recovery: the history is read in bounded windows, a run that stops early leaves a continuation, and
// every eligible employee-day that no run reached is recovered however old. A missed nightly slot is queued on restart.
// These tests use the real Postgres database; nothing here reads or writes a tenant other than the ones they create.

let server: TestServer;
const IST = "Asia/Kolkata";
const todayIst = () => new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(new Date());
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** Runs catch-up slices until the history is exhausted, following each continuation cursor. */
const drain = async (tenantId: string, limits?: CatchUpLimits): Promise<{ runs: number; total: CatchUpResult }> => {
  let cursor: string | undefined;
  let runs = 0;
  const total: CatchUpResult = { processed: 0, changed: 0, skipped: 0, blocked: 0, blockedSample: [], candidates: 0, windows: 0, coverageStart: null, nextCursor: null };
  do {
    const part = await inTenant(tenantId, () => catchUpAttendance(new Date(), undefined, cursor, limits));
    runs += 1;
    total.processed += part.processed; total.changed += part.changed; total.skipped += part.skipped; total.blocked += part.blocked;
    total.candidates += part.candidates; total.windows += part.windows; total.coverageStart = part.coverageStart;
    // A slice that neither processes anything nor moves the cursor would loop forever: fail it at once.
    if (part.processed === 0 && part.nextCursor !== null && part.nextCursor === cursor) throw new Error(`catch-up made no progress at ${cursor}`);
    cursor = part.nextCursor ?? undefined;
    if (runs > 500) throw new Error("catch-up did not finish within 500 slices");
  } while (cursor);
  return { runs, total };
};

const setupOrganisation = async () => {
  const tenant = await createTenant({ timezone: IST });
  const hr = (await createUser(tenant, Role.Hr)).user;
  const hrClient = createClient(server.baseUrl, tokenFor(hr));
  const shift = await hrClient.post<{ shift: { id: string } }>("/api/shifts", {
    code: "PRM", name: "General 09:30-18:30", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:30", endTime: "18:30", scheduledBreakMinutes: 0,
  });
  expect(shift.status, shift.text).toBe(201);
  expect((await hrClient.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
  const publish = (policyType: string, config: object) => ownerPrisma.policyVersion.create({ data: {
    tenantId: tenant.id, policyType, scopeType: "none", scopeId: "", version: 1, effectiveFrom: new Date("2024-01-01T00:00:00Z"),
    config, status: "active", changeReason: "Permanent catch-up verification", createdBy: hr.id,
  } });
  await publish("attendance_rules", { ...ATTENDANCE_RULES_DEFAULTS, maxOfflineHours: 200 } as AttendanceRules);
  await publish("attendance_period", ATTENDANCE_PERIOD_DEFAULTS);
  return { tenant, hr };
};

const employeeOn = async (tenant: TestTenant, joinedAt = "2024-01-01T00:00:00Z") => {
  const employee = await createEmployee(tenant, {});
  await ownerPrisma.employee.update({ where: { id: employee.id }, data: { joinedAt: new Date(joinedAt) } });
  return employee.id;
};

const punchOn = (tenantId: string, employeeId: string, day: string) => ownerPrisma.punchLog.create({ data: { id: randomUUID(), tenantId, source: "web",
  employeeId, direction: "in", punchedAt: new Date(`${day}T04:15:00Z`), capturedAt: new Date(`${day}T04:15:00Z`), idempotencyKey: randomUUID(),
  reviewFlags: [], clientMeta: {}, replayResponse: {}, receivedAt: new Date() } });

/** The attendance processing schedule for a tenant: the tenant defaults create it; a test that needs it creates the same row. */
const attendanceSchedule = async (tenantId: string) => {
  const existing = await ownerPrisma.jobSchedule.findFirst({ where: { tenantId, type: ATTENDANCE_PROCESS_JOB } });
  if (existing) return existing;
  return ownerPrisma.jobSchedule.create({ data: { tenantId, type: ATTENDANCE_PROCESS_JOB, cron: "0 2 * * *", timezone: IST, enabled: true } });
};

const processedDays = async (tenantId: string, employeeId: string) =>
  (await ownerPrisma.attendanceDay.findMany({ where: { tenantId, employeeId }, select: { date: true } })).map((row) => dayKey(row.date));

describe("Permanent attendance catch-up", { timeout: 600_000 }, () => {
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("recovers a punch day older than 62 days and older than the 31-day lookback in one unbounded-history pass", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant);
    const old = addDay(todayIst(), -100);
    await punchOn(org.tenant.id, employeeId, old);

    await drain(org.tenant.id);
    expect(await processedDays(org.tenant.id, employeeId)).toContain(old);
  });

  it("follows continuation cursors across many small slices and reaches every eligible gap, with bounded slices", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant);
    const gaps = [addDay(todayIst(), -3), addDay(todayIst(), -40), addDay(todayIst(), -75), addDay(todayIst(), -130)];
    for (const day of gaps) await punchOn(org.tenant.id, employeeId, day);

    // Small slices force many continuations: each slice reads at most 2 windows of 10 days and processes at most 40 employee-days.
    const limits: CatchUpLimits = { windowDays: 10, windowsPerRun: 2, pairsPerRun: 40 };
    const { runs, total } = await drain(org.tenant.id, limits);
    expect(runs).toBeGreaterThan(5);
    expect(total.processed).toBeLessThanOrEqual(total.candidates);
    const processed = await processedDays(org.tenant.id, employeeId);
    for (const day of gaps) expect(processed).toContain(day);
  });

  it("a repeated run finds no candidates and changes nothing", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant);
    await punchOn(org.tenant.id, employeeId, addDay(todayIst(), -50));
    await drain(org.tenant.id);
    const before = await ownerPrisma.attendanceDay.findMany({ where: { tenantId: org.tenant.id }, select: { id: true, inputsHash: true, computedAt: true } });

    const again = await drain(org.tenant.id);
    expect(again.total.candidates).toBe(0);
    expect(again.total.changed).toBe(0);
    const after = await ownerPrisma.attendanceDay.findMany({ where: { tenantId: org.tenant.id }, select: { id: true, inputsHash: true, computedAt: true } });
    expect(after.map((row) => [row.id, row.inputsHash, row.computedAt?.getTime()])).toEqual(before.map((row) => [row.id, row.inputsHash, row.computedAt?.getTime()]));
  });

  it("never reads days before the earliest attendance policy coverage", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant, "2023-06-01T00:00:00Z");
    await punchOn(org.tenant.id, employeeId, "2023-12-20");

    const result = await inTenant(org.tenant.id, () => catchUpAttendance());
    expect(result.coverageStart).toBe("2024-01-01");
    expect(await processedDays(org.tenant.id, employeeId)).not.toContain("2023-12-20");
  });

  it("respects the employee's join date: a punch before joining is not recovered", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant, addDay(todayIst(), -20) + "T00:00:00Z");
    const beforeJoin = addDay(todayIst(), -60);
    await punchOn(org.tenant.id, employeeId, beforeJoin);
    await drain(org.tenant.id);
    expect(await processedDays(org.tenant.id, employeeId)).not.toContain(beforeJoin);
  });

  it("queues a continuation job when a run stops early, and the continuation is queued once", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant);
    await punchOn(org.tenant.id, employeeId, addDay(todayIst(), -30));
    const limits: CatchUpLimits = { windowDays: 5, windowsPerRun: 1, pairsPerRun: 1000 };

    const outcome = await inTenant(org.tenant.id, () => runAttendanceProcess({ actorUserId: undefined }, limits));
    expect(outcome.catchUp?.nextCursor).toEqual(expect.any(String));
    const jobs = await ownerPrisma.job.findMany({ where: { tenantId: org.tenant.id, type: ATTENDANCE_PROCESS_JOB } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toMatchObject({ catchUpCursor: outcome.catchUp!.nextCursor });
    expect(jobs[0]!.idempotencyKey).toContain(":catch-up:");
  });

  it("with no attendance policy published, the catch-up reads nothing and reports no coverage", async () => {
    const tenant = await createTenant({ timezone: IST });
    const result = await inTenant(tenant.id, () => catchUpAttendance());
    expect(result.coverageStart).toBeNull();
    expect(result.candidates).toBe(0);
    expect(result.nextCursor).toBeNull();
  });

  it("cross-tenant isolation: one tenant's catch-up never writes another tenant's days", async () => {
    const a = await setupOrganisation();
    const b = await setupOrganisation();
    const employeeA = await employeeOn(a.tenant);
    const employeeB = await employeeOn(b.tenant);
    const day = addDay(todayIst(), -45);
    await punchOn(a.tenant.id, employeeA, day);
    await drain(a.tenant.id);
    expect(await processedDays(a.tenant.id, employeeA)).toContain(day);
    expect(await processedDays(b.tenant.id, employeeB)).toEqual([]);
  });

  it("missed schedule: a worker that was down past the nightly slot queues one recovery job on the next check, once", async () => {
    const org = await setupOrganisation();
    const schedule = await attendanceSchedule(org.tenant.id);
    // The last recorded run was four days ago: every nightly slot since then was missed.
    const now = new Date();
    await ownerPrisma.jobSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: new Date(now.getTime() - 4 * 86_400_000) } });

    const first = await runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now);
    const ours = await ownerPrisma.job.findMany({ where: { tenantId: org.tenant.id, type: ATTENDANCE_PROCESS_JOB, idempotencyKey: { contains: ":recovery:" } } });
    expect(ours).toHaveLength(1);
    expect(first.recovered).toBeGreaterThanOrEqual(1);

    // The recorded slot moved forward, so the same check queues nothing new (no duplicate, even on another worker).
    const updated = await ownerPrisma.jobSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(updated.lastRunAt!.getTime()).toBeGreaterThan(now.getTime() - 2 * 86_400_000);
    await runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now);
    expect(await ownerPrisma.job.count({ where: { tenantId: org.tenant.id, type: ATTENDANCE_PROCESS_JOB, idempotencyKey: { contains: ":recovery:" } } })).toBe(1);
    // Keys are namespaced by tenant inside enqueue(), so one tenant's slot can never collide with another's.
    expect(ours[0]!.idempotencyKey).toBe(`${org.tenant.id}:${ATTENDANCE_PROCESS_JOB}:recovery:${minuteKey(updated.lastRunAt!)}`);
  });

  it("a schedule that is current (last slot recorded) is not treated as missed", async () => {
    const org = await setupOrganisation();
    const schedule = await attendanceSchedule(org.tenant.id);
    const now = new Date();
    // Recorded as run at the most recent 02:00 IST slot that the regular tick would have handled.
    await ownerPrisma.jobSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: now } });
    await runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now);
    expect(await ownerPrisma.job.count({ where: { tenantId: org.tenant.id, type: ATTENDANCE_PROCESS_JOB, idempotencyKey: { contains: ":recovery:" } } })).toBe(0);
  });
  it("a day inside a locked attendance period is never written by the catch-up", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant);
    const day = addDay(todayIst(), -50);
    await punchOn(org.tenant.id, employeeId, day);
    await ownerPrisma.periodLock.create({ data: { id: randomUUID(), tenantId: org.tenant.id, kind: "attendance", lockedBy: org.hr.id,
      periodStart: new Date(`${addDay(day, -3)}T00:00:00Z`), periodEnd: new Date(`${addDay(day, 3)}T00:00:00Z`) } });

    const result = await inTenant(org.tenant.id, () => catchUpAttendance(new Date()));
    expect(result.candidates).toBeGreaterThan(0);
    expect(await processedDays(org.tenant.id, employeeId)).not.toContain(day);
  });

  it("a pinned correction is never overwritten by a later catch-up, even when its punches change", async () => {
    const org = await setupOrganisation();
    const employeeId = await employeeOn(org.tenant);
    const day = addDay(todayIst(), -60);
    await punchOn(org.tenant.id, employeeId, day);
    await drain(org.tenant.id);
    // An HR correction pins the day: the sentinel value must survive; a later punch changes the inputs, which must not apply.
    await ownerPrisma.attendanceDay.updateMany({ where: { tenantId: org.tenant.id, employeeId, date: new Date(`${day}T00:00:00Z`) },
      data: { isCorrected: true, workedMinutes: 999 } });
    await ownerPrisma.punchLog.create({ data: { id: randomUUID(), tenantId: org.tenant.id, source: "web", employeeId, direction: "out",
      punchedAt: new Date(`${day}T12:15:00Z`), capturedAt: new Date(`${day}T12:15:00Z`), idempotencyKey: randomUUID(), reviewFlags: [],
      clientMeta: {}, replayResponse: {}, receivedAt: new Date() } });

    await drain(org.tenant.id);
    const pinned = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { tenantId: org.tenant.id, employeeId, date: new Date(`${day}T00:00:00Z`) } });
    expect(pinned.isCorrected).toBe(true);
    expect(pinned.workedMinutes).toBe(999);
  });

  it("two workers checking the same missed slot at once queue exactly one recovery job", async () => {
    const org = await setupOrganisation();
    const schedule = await attendanceSchedule(org.tenant.id);
    const now = new Date();
    await ownerPrisma.jobSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: new Date(now.getTime() - 3 * 86_400_000) } });

    await Promise.all([runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now), runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now), runMissedScheduleRecovery([ATTENDANCE_PROCESS_JOB], now)]);
    expect(await ownerPrisma.job.count({ where: { tenantId: org.tenant.id, type: ATTENDANCE_PROCESS_JOB, idempotencyKey: { contains: ":recovery:" } } })).toBe(1);
  });
});
