import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ModuleCode, Role, createTenantSchema } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../lib/policy/types/attendance-rules.js";
import {
  AUTO_CLOCK_OUT_JOB, autoClockOutCoverageStart, autoClockOutPayload, runAutoClockOutJob, runAutoClockOuts, type AutoClockOutLimits,
} from "../modules/attendance/auto-clock-out.js";
import { submitPunch, type PunchKind } from "../modules/attendance/punch-service.js";
import { reconcileTenant } from "../modules/tenants/system-reconcile.js";
import { createTenant as provisionTenant } from "../modules/tenants/service.js";
import { registerJobHandlers } from "../jobs/handlers.js";
import { cleanupCreated, createEmployee, createPlatformAdmin, createTenant, createUser, deleteTenants, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

// Automatic clock-out recovery (no permanent look-back limit) and the registration of its schedule for new and existing
// companies. Company zone UTC; every instant is explicit. "Now" is 2026-11-30 12:00 UTC.

const NOW = new Date("2026-11-30T12:00:00Z");
const at = (iso: string) => new Date(iso);

let server: TestServer;

/** A company with the 09:00–18:00 shift and attendance rules saved on `savedAt` (the version's createdAt). */
const organisation = async (rules: Partial<AttendanceRules> | null, savedAt = at("2026-11-01T00:00:00Z")) => {
  const tenant = await createTenant({ timezone: "UTC" });
  const hr = (await createUser(tenant, Role.Hr)).user;
  const hrClient = createClient(server.baseUrl, tokenFor(hr));
  const created = await hrClient.post<{ shift: { id: string } }>("/api/shifts", {
    code: "REC", name: "Recovery Shift", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 0 });
  expect(created.status, created.text).toBe(201);
  expect((await hrClient.request("PUT", "/api/shifts/defaults", { body: { shiftId: created.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
  const config: Record<string, unknown> = { ...ATTENDANCE_RULES_DEFAULTS, weeklyOffMode: "none", weeklyOffDays: [], maxOfflineHours: 720, ...(rules ?? {}) };
  if (rules === null) { delete config.earlyClockInMinutes; delete config.autoClockOutMinutes; }
  for (const [policyType, value] of [["attendance_rules", config], ["attendance_period", ATTENDANCE_PERIOD_DEFAULTS]] as const) {
    await ownerPrisma.policyVersion.create({ data: { tenantId: tenant.id, policyType, scopeType: "none", scopeId: "", version: 1, createdAt: savedAt,
      effectiveFrom: new Date("2024-01-01T00:00:00Z"), config: value as object, status: "active", changeReason: "Recovery test", createdBy: hr.id } });
  }
  return { tenant, hr };
};

const TIMED = { earlyClockInMinutes: 60, autoClockOutMinutes: 60 } as const; // deadline = shift end 18:00 + 1 h = 19:00

const employee = async (tenant: TestTenant) => (await createEmployee(tenant, {})).id;

const punch = (tenant: TestTenant, employeeId: string, kind: PunchKind, when: string, receipt?: string) =>
  inTenant(tenant.id, () => submitPunch(employeeId, { kind, idempotencyKey: randomUUID(), ...(receipt ? { capturedAt: when } : {}) }, at(receipt ?? when), "vitest"));

const systemOuts = (tenantId: string, employeeIds: string[]) =>
  ownerPrisma.punchLog.findMany({ where: { tenantId, employeeId: { in: employeeIds }, source: "system" }, orderBy: { punchedAt: "asc" } });

const jobsOf = (tenantId: string) => ownerPrisma.job.findMany({ where: { tenantId, type: AUTO_CLOCK_OUT_JOB }, orderBy: { createdAt: "asc" } });

describe("automatic clock-out: recovery without a look-back limit", { timeout: 300_000 }, () => {
  beforeAll(async () => { registerJobHandlers(); server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("closes sessions older than the recent window — a 22-day-old one and an offline Clock In synced 18 days late — through the daily sweep", async () => {
    const { tenant } = await organisation(TIMED);
    const old = await employee(tenant);
    const late = await employee(tenant);
    await punch(tenant, old, "in", "2026-11-08T08:30:00Z");
    // Captured on the 12th inside the window, received only now: accepted (offline limit 720 h) with the deadline of the 12th.
    await punch(tenant, late, "in", "2026-11-12T08:30:00Z", NOW.toISOString());
    const lateIn = await ownerPrisma.punchLog.findFirstOrThrow({ where: { tenantId: tenant.id, employeeId: late } });
    expect(lateIn.reviewFlags).toContain("offline_sync");
    expect((lateIn.clientMeta as { autoClockOutAt: string }).autoClockOutAt).toBe("2026-11-12T19:00:00.000Z");

    // The frequent pass reads the last 8 days only: neither is reached by it.
    expect(await inTenant(tenant.id, () => runAutoClockOuts(NOW))).toMatchObject({ due: 0, closed: 0, nextCursor: null });

    // The scheduled run queues the day's sweep once, however often it runs (overlapping workers, a restart the same day).
    for (let run = 0; run < 3; run += 1) expect(await inTenant(tenant.id, () => runAutoClockOutJob({}, NOW))).toMatchObject({ mode: "scheduled", sweepQueued: true });
    const sweeps = (await jobsOf(tenant.id)).filter((job) => (job.payload as { sweep?: boolean }).sweep);
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0]!.idempotencyKey).toBe(`${tenant.id}:${AUTO_CLOCK_OUT_JOB}:sweep:2026-11-30`);

    // Running the queued sweep (its payload as stored, validated as the worker does) closes both at their recorded deadlines.
    const payload = autoClockOutPayload.parse(sweeps[0]!.payload);
    expect(await inTenant(tenant.id, () => runAutoClockOutJob(payload, NOW))).toMatchObject({ mode: "sweep", closed: 2, nextCursor: null });
    const outs = await systemOuts(tenant.id, [old, late]);
    expect(outs.map((row) => [row.employeeId, row.punchedAt.toISOString()])).toEqual([[old, "2026-11-08T19:00:00.000Z"], [late, "2026-11-12T19:00:00.000Z"]]);
    expect(outs.every((row) => row.reviewFlags.includes("auto_clock_out") && row.receivedAt.getTime() === NOW.getTime())).toBe(true);
    // Original punches are untouched; a repeated sweep closes nothing more.
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, direction: "in" } })).toBe(2);
    expect(await inTenant(tenant.id, () => runAutoClockOutJob(payload, at("2026-11-30T13:00:00Z")))).toMatchObject({ closed: 0 });

    // The next day's first run queues that day's sweep.
    await inTenant(tenant.id, () => runAutoClockOutJob({}, at("2026-12-01T00:05:00Z")));
    expect((await jobsOf(tenant.id)).filter((job) => (job.payload as { sweep?: boolean }).sweep)).toHaveLength(2);
  });

  it("a backlog larger than one batch, led by sessions that are always skipped, is worked through by queued continuations", async () => {
    const { tenant, hr } = await organisation(TIMED);
    const lockedIds = await Promise.all(Array.from({ length: 3 }, () => employee(tenant)));
    const openIds = await Promise.all(Array.from({ length: 5 }, () => employee(tenant)));
    for (const id of lockedIds) await punch(tenant, id, "in", "2026-11-24T08:30:00Z");
    for (const id of openIds) await punch(tenant, id, "in", "2026-11-25T08:30:00Z");
    await ownerPrisma.periodLock.create({ data: { tenantId: tenant.id, kind: "attendance", periodStart: new Date("2026-11-24T00:00:00Z"),
      periodEnd: new Date("2026-11-24T00:00:00Z"), lockedBy: hr.id } });

    // A batch of 2: the old design (oldest first, no cursor) would re-read the same locked sessions on every run forever.
    const limits: AutoClockOutLimits = { batch: 2, sliceDays: 8, slicesPerRun: 8, timeBudgetMs: 60_000 };
    const first = await inTenant(tenant.id, () => runAutoClockOutJob({}, NOW, limits));
    expect(first).toMatchObject({ due: 2, closed: 0, skipped: { locked: 2 } });
    expect(first.nextCursor).not.toBeNull();

    const done = new Set<string>();
    let closed = 0; let locked = 2; let continuations = 0;
    for (;;) {
      const next = (await jobsOf(tenant.id)).find((job) => !done.has(job.id) && (job.payload as { after?: unknown }).after);
      if (!next) break;
      done.add(next.id); continuations += 1;
      expect(continuations).toBeLessThan(10);
      const result = await inTenant(tenant.id, () => runAutoClockOutJob(autoClockOutPayload.parse(next.payload), NOW, limits));
      closed += result.closed; locked += result.skipped.locked ?? 0;
    }
    expect({ closed, locked, continuations }).toEqual({ closed: 5, locked: 3, continuations: 4 });
    expect((await systemOuts(tenant.id, openIds)).map((row) => row.employeeId).sort()).toEqual([...openIds].sort());
    expect(await systemOuts(tenant.id, lockedIds)).toEqual([]);
  });

  it("concurrent workers (scheduled runs and a sweep at once) close each session once; another company is untouched", async () => {
    const { tenant, hr } = await organisation(TIMED);
    const other = await organisation(TIMED);
    const ids = await Promise.all(Array.from({ length: 6 }, () => employee(tenant)));
    const outsider = await employee(other.tenant);
    for (const id of ids) await punch(tenant, id, "in", "2026-11-27T08:30:00Z");
    await punch(other.tenant, outsider, "in", "2026-11-27T08:30:00Z");

    const results = await Promise.all([
      inTenant(tenant.id, () => runAutoClockOutJob({}, NOW)),
      inTenant(tenant.id, () => runAutoClockOutJob({}, NOW)),
      inTenant(tenant.id, () => runAutoClockOutJob({ sweep: true, until: NOW.toISOString(), chain: "race" }, NOW)),
    ]);
    expect(results.reduce((sum, result) => sum + result.closed, 0)).toBe(6);
    const outs = await systemOuts(tenant.id, ids);
    expect(outs).toHaveLength(6);
    expect(new Set(outs.map((row) => row.employeeId)).size).toBe(6);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "attendance.auto_clock_out" } })).toBe(6);
    expect(await ownerPrisma.notification.count({ where: { userId: hr.id, type: "ATTENDANCE-AUTO-CLOCK-OUT" } })).toBe(6);
    expect(await systemOuts(other.tenant.id, [outsider])).toEqual([]);
  });

  it("an offline Clock Out captured before the deadline but synced after the closure is refused with a reason the device keeps it for", async () => {
    const { tenant } = await organisation(TIMED);
    const id = await employee(tenant);
    await punch(tenant, id, "in", "2026-11-28T08:30:00Z");
    expect(await inTenant(tenant.id, () => runAutoClockOuts(at("2026-11-28T19:10:00Z")))).toMatchObject({ closed: 1 });
    // Captured at 18:40 (before the 19:00 deadline), received at 19:30: the session is already closed by the system.
    const refused = await punch(tenant, id, "out", "2026-11-28T18:40:00Z", "2026-11-28T19:30:00Z").then(() => null, (error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, details: { reason: "auto_clocked_out" } });
    // One completion only (the system's); the employee's time was not appended as a second Clock Out.
    expect((await ownerPrisma.punchLog.findMany({ where: { tenantId: tenant.id, employeeId: id }, orderBy: { punchedAt: "asc" } })).map((row) => [row.direction, row.source]))
      .toEqual([["in", "web"], ["out", "system"]]);
    // A repeated Clock In while clocked in is a confirmed duplicate, also by reason.
    const other = await employee(tenant);
    await punch(tenant, other, "in", "2026-11-29T08:30:00Z");
    expect(await punch(tenant, other, "in", "2026-11-29T08:40:00Z").then(() => null, (error: unknown) => error)).toMatchObject({ status: 409, details: { reason: "already_clocked_in" } });
  });

  it("reviewers come from effective access: a custom role and an individual Allow are notified, an individual Deny is not", async () => {
    const { tenant } = await organisation(TIMED);
    const id = await employee(tenant);
    // A custom (non-template) role holding attendance:approve at company reach.
    const desk = (await createUser(tenant, Role.Employee)).user;
    const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: tenant.id, code: `att_desk_${tenant.marker}`, name: "Attendance desk", isSystem: false } });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: role.id, permission: "attendance:approve", scope: "all" } });
    await ownerPrisma.userRole.create({ data: { tenantId: tenant.id, userId: desk.id, roleId: role.id, grantedBy: "system" } });
    // An individual Allow of attendance:correct (company reach) on an ordinary employee account.
    const allowed = (await createUser(tenant, Role.Employee)).user;
    await ownerPrisma.userPermissionOverride.create({ data: { tenantId: tenant.id, userId: allowed.id, permission: "attendance:correct", effect: "allow", scope: "all", reason: "Recovery test", createdBy: "system" } });
    // A Super Admin (corrects, does not approve) with an individual Deny of attendance:correct: no longer a reviewer.
    const denied = (await createUser(tenant, Role.TenantAdmin)).user;
    await ownerPrisma.userPermissionOverride.create({ data: { tenantId: tenant.id, userId: denied.id, permission: "attendance:correct", effect: "deny", reason: "Recovery test", createdBy: "system" } });

    await punch(tenant, id, "in", "2026-11-28T08:30:00Z");
    expect(await inTenant(tenant.id, () => runAutoClockOuts(at("2026-11-28T19:10:00Z")))).toMatchObject({ closed: 1 });
    const notices = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, type: "ATTENDANCE-AUTO-CLOCK-OUT", userId: { in: [desk.id, allowed.id, denied.id] } } });
    const linkOf = (userId: string) => notices.filter((notice) => notice.userId === userId).map((notice) => notice.link);
    expect(linkOf(desk.id)).toEqual([expect.stringContaining("/attendance/review?flag=auto_clock_out")]);
    expect(linkOf(allowed.id)).toEqual([expect.stringContaining("/attendance?view=daily")]);
    expect(linkOf(denied.id)).toEqual([]);
  });

  it("a company that never configured Automatic Clock Out has no coverage: the sweep reads nothing and closes nothing", async () => {
    const { tenant } = await organisation(null);
    const id = await employee(tenant);
    await punch(tenant, id, "in", "2026-11-10T02:00:00Z");
    expect(await inTenant(tenant.id, () => autoClockOutCoverageStart())).toBeNull();
    expect(await inTenant(tenant.id, () => runAutoClockOutJob({ sweep: true, until: NOW.toISOString(), chain: "legacy" }, NOW))).toMatchObject({ slices: 0, closed: 0 });
    expect(await systemOuts(tenant.id, [id])).toEqual([]);
  });

  it("the coverage start is the later of two days before the first effective date and 31 days before the version was saved", async () => {
    const { tenant } = await organisation(TIMED, at("2026-11-01T00:00:00Z"));
    expect((await inTenant(tenant.id, () => autoClockOutCoverageStart()))?.toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });
});

describe("automatic clock-out schedule: new and existing companies", { timeout: 120_000 }, () => {
  const provisioned: string[] = [];
  afterAll(async () => { await deleteTenants(provisioned); await cleanupCreated(); });

  const migrationSql = readFileSync(fileURLToPath(new URL("../../../../prisma/migrations/20261216110000_attendance_auto_clock_out_schedule/migration.sql", import.meta.url)), "utf8");
  /** The migration's own statement, narrowed to the given companies so the shared test database is not touched elsewhere. */
  const runMigrationFor = async (tenantIds: string[]) => {
    const statement = migrationSql.replace(/^\s*--.*$/gm, "").trim().replace(/;\s*$/, "");
    const narrowed = statement.replace(`FROM "Tenant" t\nWHERE NOT EXISTS`, `FROM "Tenant" t\nWHERE t."id" IN (${tenantIds.map((id) => `'${id}'`).join(", ")}) AND NOT EXISTS`);
    expect(narrowed).not.toBe(statement);
    await ownerPrisma.$executeRawUnsafe(narrowed);
  };
  const schedulesOf = (tenantId: string) => ownerPrisma.jobSchedule.findMany({ where: { tenantId, type: AUTO_CLOCK_OUT_JOB }, select: { cron: true, timezone: true, enabled: true } });

  it("a newly provisioned company has the schedule from the shared definition", async () => {
    const operator = await createPlatformAdmin();
    const input = createTenantSchema.parse({ name: "Auto Clock Out Co", slug: `aco-${Date.now()}`, timezone: "Asia/Kolkata", adminName: "ACO Admin",
      adminEmail: `aco-${Date.now()}@example.test`, modules: [{ moduleCode: "attendance", startsAt: "2026-01-01", endsAt: "2027-12-31", graceDays: 0 }] });
    const created = await provisionTenant(input, operator.id);
    provisioned.push(created.id);
    expect(await schedulesOf(created.id)).toEqual([{ cron: "*/5 * * * *", timezone: "Asia/Kolkata", enabled: true }]);
  });

  it("the migration adds it to existing companies that lack it, preserves a customised or disabled one, and is idempotent", async () => {
    const missing = await createTenant({ timezone: "Europe/London" });
    const customised = await createTenant({ timezone: "UTC" });
    const disabled = await createTenant({ timezone: "UTC" });
    const unsubscribed = await createTenant({ timezone: "UTC", modules: [ModuleCode.CoreHr] });
    await ownerPrisma.jobSchedule.create({ data: { tenantId: customised.id, type: AUTO_CLOCK_OUT_JOB, cron: "*/15 * * * *", timezone: "UTC" } });
    await ownerPrisma.jobSchedule.create({ data: { tenantId: disabled.id, type: AUTO_CLOCK_OUT_JOB, cron: "*/5 * * * *", timezone: "UTC", enabled: false } });
    const modulesBefore = await ownerPrisma.tenantModule.findMany({ where: { tenantId: unsubscribed.id }, orderBy: { moduleCode: "asc" } });

    // Dry-run reconciliation of one company reports the same missing schedule, from the same definition.
    expect((await reconcileTenant(missing.id, { apply: false })).additions).toEqual(expect.arrayContaining([{ area: "job_schedule", key: AUTO_CLOCK_OUT_JOB }]));
    expect((await reconcileTenant(disabled.id, { apply: false })).reviews).toEqual(expect.arrayContaining([expect.objectContaining({ key: AUTO_CLOCK_OUT_JOB })]));

    const ids = [missing.id, customised.id, disabled.id, unsubscribed.id];
    await runMigrationFor(ids);
    await runMigrationFor(ids); // a second run (or a later reconciliation) adds nothing
    expect(await schedulesOf(missing.id)).toEqual([{ cron: "*/5 * * * *", timezone: "Europe/London", enabled: true }]);
    expect(await schedulesOf(customised.id)).toEqual([{ cron: "*/15 * * * *", timezone: "UTC", enabled: true }]);
    expect(await schedulesOf(disabled.id)).toEqual([{ cron: "*/5 * * * *", timezone: "UTC", enabled: false }]);
    // A company without attendance gets the row too (the worker skips the job while the module is not usable); its
    // subscriptions are not touched.
    expect(await schedulesOf(unsubscribed.id)).toHaveLength(1);
    expect(await ownerPrisma.tenantModule.findMany({ where: { tenantId: unsubscribed.id }, orderBy: { moduleCode: "asc" } })).toEqual(modulesBefore);
    // After the migration, reconciliation finds nothing missing for this job.
    expect((await reconcileTenant(missing.id, { apply: false })).additions.map((addition) => addition.key)).not.toContain(AUTO_CLOCK_OUT_JOB);
  });
});
