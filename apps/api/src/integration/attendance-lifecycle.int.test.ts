import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../lib/policy/types/attendance-rules.js";
import { AppError } from "../lib/errors.js";
import { runAutoClockOuts } from "../modules/attendance/auto-clock-out.js";
import { processEmployeeDay } from "../modules/attendance/process-days.js";
import { myAttendance, submitPunch, type PunchKind } from "../modules/attendance/punch-service.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

// Attendance lifecycle: one Clock In and one Clock Out per attendance workday, the configurable Early Clock In and Automatic
// Clock Out, the workday of a night shift, the automatic closure with its review notifications, and the protections around
// it. The punch and closure services are called with explicit instants so every boundary is exact. Company zone: UTC.

const D = "2026-11-10"; // a past workday
const NEXT = "2026-11-11";
const at = (iso: string) => new Date(iso);

let server: TestServer;

type View = { date: string; lifecycle: string; timing: { clockInOpensAt: string | null; autoClockOutAt: string | null }; punches: { kind: string; automatic?: boolean }[];
  live: { activityLabel: string; state: string; stateLabel: string } };

const organisation = async (shift: { start: string; end: string; early?: number | null; auto?: number | null }, rules: Partial<AttendanceRules> | null) => {
  const tenant = await createTenant({ timezone: "UTC" });
  const hr = (await createUser(tenant, Role.Hr)).user;
  const hrClient = createClient(server.baseUrl, tokenFor(hr));
  const created = await hrClient.post<{ shift: { id: string } }>("/api/shifts", {
    code: "LIFE", name: "Lifecycle Shift", kind: "fixed", effectiveFrom: "2024-01-01", startTime: shift.start, endTime: shift.end, scheduledBreakMinutes: 0,
    ...(shift.early !== undefined ? { earlyClockInMinutes: shift.early } : {}), ...(shift.auto !== undefined ? { autoClockOutMinutes: shift.auto } : {}),
  });
  expect(created.status, created.text).toBe(201);
  expect((await hrClient.request("PUT", "/api/shifts/defaults", { body: { shiftId: created.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
  const config: Record<string, unknown> = { ...ATTENDANCE_RULES_DEFAULTS, weeklyOffMode: "none", weeklyOffDays: [], maxOfflineHours: 720, ...(rules ?? {}) };
  if (rules === null) { delete config.earlyClockInMinutes; delete config.autoClockOutMinutes; } // a version published before the settings existed
  for (const [policyType, value] of [["attendance_rules", config], ["attendance_period", ATTENDANCE_PERIOD_DEFAULTS]] as const) {
    await ownerPrisma.policyVersion.create({ data: { tenantId: tenant.id, policyType, scopeType: "none", scopeId: "", version: 1,
      effectiveFrom: new Date("2024-01-01T00:00:00Z"), config: value as object, status: "active", changeReason: "Lifecycle test", createdBy: hr.id } });
  }
  return { tenant, hr, hrClient, shiftId: created.body.shift.id };
};

const employeeOf = async (tenant: TestTenant) => {
  const employee = await createEmployee(tenant, {});
  const { user } = await createUser(tenant, Role.Employee, { employee });
  return { employeeId: employee.id, user };
};

const punch = (tenant: TestTenant, employeeId: string, kind: PunchKind, when: string, idempotencyKey = randomUUID()) =>
  inTenant(tenant.id, () => submitPunch(employeeId, { kind, idempotencyKey }, at(when), "vitest")).then((result) => result.response as unknown as View);

const refusal = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; } catch (error) { if (error instanceof AppError && error.status === 409) return error.message; throw error; }
  throw new Error("expected the punch to be refused");
};

const punchesOf = (tenantId: string, employeeId: string) => ownerPrisma.punchLog.findMany({ where: { tenantId, employeeId }, orderBy: { punchedAt: "asc" } });

describe("Attendance lifecycle", { timeout: 300_000 }, () => {
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("stores the shift's timing overrides, an explicit zero as zero, and an empty value as inherit", async () => {
    const { hrClient } = await organisation({ start: "09:00", end: "18:00", early: 0, auto: 90 }, {});
    const list = await hrClient.get<{ items: { code: string; current: { earlyClockInMinutes: number | null; autoClockOutMinutes: number | null } }[] }>("/api/shifts");
    expect(list.body.items.find((item) => item.code === "LIFE")?.current).toMatchObject({ earlyClockInMinutes: 0, autoClockOutMinutes: 90 });
    const inherit = await hrClient.post<{ shift: { id: string } }>("/api/shifts", { code: "INH", name: "Inherit", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 0 });
    const after = await hrClient.get<{ items: { code: string; current: { earlyClockInMinutes: number | null } }[] }>("/api/shifts");
    expect(inherit.status).toBe(201);
    expect(after.body.items.find((item) => item.code === "INH")?.current.earlyClockInMinutes).toBeNull();
    const invalid = await hrClient.post("/api/shifts", { code: "BAD", name: "Bad", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 0, autoClockOutMinutes: 1441 });
    expect(invalid.status).toBe(400);
  });

  it("night shift 18:00–05:00, Early Clock In 8 h, Automatic Clock Out 4 h: one Clock In and one Clock Out on the start date's workday", async () => {
    const { tenant } = await organisation({ start: "18:00", end: "05:00", early: 480, auto: 240 }, { earlyClockInMinutes: 60, autoClockOutMinutes: 60 });
    const { employeeId } = await employeeOf(tenant);

    expect(await refusal(punch(tenant, employeeId, "in", `${D}T09:59:00Z`))).toMatch(/^Clock In opens at/);
    const clockIn = await punch(tenant, employeeId, "in", `${D}T10:00:00Z`); // exactly the boundary
    expect(clockIn).toMatchObject({ date: D, lifecycle: "clocked_in" });
    expect(clockIn.timing).toMatchObject({ clockInOpensAt: `${D}T10:00:00.000Z`, autoClockOutAt: `${NEXT}T09:00:00.000Z` });
    expect(await refusal(punch(tenant, employeeId, "in", `${D}T11:00:00Z`))).toBe("You are already clocked in.");

    // After midnight: the Clock Out belongs to the workday the shift started on.
    const clockOut = await punch(tenant, employeeId, "out", `${NEXT}T05:10:00Z`);
    expect(clockOut).toMatchObject({ date: D, lifecycle: "completed" });
    expect(clockOut.live).toMatchObject({ activityLabel: "Attendance Completed" });
    expect(await refusal(punch(tenant, employeeId, "out", `${NEXT}T05:20:00Z`))).toMatch(/already clocked out/);
    expect(await refusal(punch(tenant, employeeId, "in", `${NEXT}T06:00:00Z`))).toMatch(/already completed/);

    // The next workday opens at 10:00 on the 11th.
    expect((await punch(tenant, employeeId, "in", `${NEXT}T10:00:00Z`))).toMatchObject({ date: NEXT, lifecycle: "clocked_in" });
    const rows = await punchesOf(tenant.id, employeeId);
    expect(rows.map((row) => [row.direction, (row.clientMeta as { attendanceDate: string }).attendanceDate])).toEqual([["in", D], ["out", D], ["in", NEXT]]);

    // The live view after refresh: the open session of the 11th.
    expect(await inTenant(tenant.id, () => myAttendance(employeeId, at(`${NEXT}T12:00:00Z`)))).toMatchObject({ date: NEXT, lifecycle: "clocked_in" });
  });

  it("company rules apply when the shift leaves the timing empty; Clock Out without Clock In is refused", async () => {
    const { tenant } = await organisation({ start: "09:00", end: "18:00" }, { earlyClockInMinutes: 60, autoClockOutMinutes: 120 });
    const { employeeId } = await employeeOf(tenant);
    expect(await refusal(punch(tenant, employeeId, "out", `${D}T08:30:00Z`))).toMatch(/not clocked in/);
    expect(await refusal(punch(tenant, employeeId, "in", `${D}T07:59:00Z`))).toMatch(/^Clock In opens at/);
    expect(await punch(tenant, employeeId, "in", `${D}T08:00:00Z`)).toMatchObject({ timing: { autoClockOutAt: `${D}T20:00:00.000Z` } });
    expect(await refusal(punch(tenant, employeeId, "out", `${D}T20:00:01Z`))).toMatch(/closed automatically for HR review/);
    expect(await punch(tenant, employeeId, "out", `${D}T20:00:00Z`)).toMatchObject({ lifecycle: "completed" });
  });

  it("concurrent Clock Ins create one punch; repeating one request key returns its first response", async () => {
    const { tenant } = await organisation({ start: "09:00", end: "18:00", early: 120, auto: 240 }, {});
    const { employeeId } = await employeeOf(tenant);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => punch(tenant, employeeId, "in", `${D}T08:30:00Z`)));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected").every((result) => (result as PromiseRejectedResult).reason instanceof AppError)).toBe(true);
    const key = randomUUID();
    const outs = await Promise.all([punch(tenant, employeeId, "out", `${D}T18:00:00Z`, key), punch(tenant, employeeId, "out", `${D}T18:00:00Z`, key)]);
    expect(outs[1]).toEqual(outs[0]);
    const rows = await punchesOf(tenant.id, employeeId);
    expect(rows.map((row) => row.direction)).toEqual(["in", "out"]);
  });

  it("closes an open session at its deadline (recovering after downtime), once, for review, and notifies reviewers and the employee", async () => {
    const { tenant, hr } = await organisation({ start: "18:00", end: "05:00", early: 480, auto: 240 }, {});
    const { employeeId, user } = await employeeOf(tenant);
    const admin = (await createUser(tenant, Role.TenantAdmin)).user; // Super Admin: corrects attendance, does not approve punches
    const twoRoles = (await createUser(tenant, Role.Hr, { templates: ["hr_admin", "hr_executive"] })).user;
    const manager = (await createUser(tenant, Role.Manager)).user; // team reach only: not a company reviewer
    const elsewhere = await createTenant({ timezone: "UTC" });
    const otherHr = (await createUser(elsewhere, Role.Hr)).user;

    await punch(tenant, employeeId, "in", `${D}T17:58:00Z`);
    expect(await inTenant(tenant.id, () => runAutoClockOuts(at(`${NEXT}T08:59:00Z`)))).toMatchObject({ closed: 0 });
    // The worker was down at 09:00; the run at 09:30 closes the session at the deadline, not at the run time.
    expect(await inTenant(tenant.id, () => runAutoClockOuts(at(`${NEXT}T09:30:00Z`)))).toMatchObject({ closed: 1 });
    expect(await inTenant(tenant.id, () => runAutoClockOuts(at(`${NEXT}T09:45:00Z`)))).toMatchObject({ closed: 0 });

    const rows = await punchesOf(tenant.id, employeeId);
    expect(rows).toHaveLength(2);
    const closure = rows[1]!;
    expect(closure).toMatchObject({ source: "system", direction: "out", reviewFlags: ["auto_clock_out"] });
    expect(closure.punchedAt.toISOString()).toBe(`${NEXT}T09:00:00.000Z`);
    expect(closure.receivedAt.toISOString()).toBe(`${NEXT}T09:30:00.000Z`);
    expect(rows[0]!.punchedAt.toISOString()).toBe(`${D}T17:58:00.000Z`); // the Clock In is untouched
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "attendance.auto_clock_out", recordId: closure.id } })).toBe(1);

    const notices = await ownerPrisma.notification.findMany({ where: { type: { in: ["ATTENDANCE-AUTO-CLOCK-OUT", "ATTENDANCE-AUTO-CLOCK-OUT-SELF"] }, userId: { in: [hr.id, admin.id, twoRoles.id, manager.id, user.id, otherHr.id] } } });
    const by = (userId: string) => notices.filter((notice) => notice.userId === userId).map((notice) => notice.type);
    expect(by(hr.id)).toEqual(["ATTENDANCE-AUTO-CLOCK-OUT"]);
    expect(by(twoRoles.id)).toEqual(["ATTENDANCE-AUTO-CLOCK-OUT"]); // two roles, one notice
    expect(by(admin.id)).toEqual(["ATTENDANCE-AUTO-CLOCK-OUT"]);
    expect(by(user.id)).toEqual(["ATTENDANCE-AUTO-CLOCK-OUT-SELF"]);
    expect(by(manager.id)).toEqual([]);
    expect(by(otherHr.id)).toEqual([]); // another company is never told
    const reviewNotice = notices.find((notice) => notice.userId === hr.id)!;
    expect(reviewNotice.title).toBe("Automatic Clock Out — Review Required");
    expect(reviewNotice.link).toContain("/attendance/review?flag=auto_clock_out");
    expect(notices.find((notice) => notice.userId === admin.id)!.link).toContain(`/attendance?view=daily&employeeId=${employeeId}`);

    // The employee sees it; no further punch for that workday.
    const view = await inTenant(tenant.id, () => myAttendance(employeeId, at(`${NEXT}T09:40:00Z`)));
    expect(view).toMatchObject({ date: D, lifecycle: "auto_clocked_out", live: { state: "auto_clock_out", stateLabel: "Pending Review", activityLabel: "Automatically Clocked Out" } });
    expect(await refusal(punch(tenant, employeeId, "out", `${NEXT}T09:40:00Z`))).toMatch(/closed automatically/);

    // Processed, the closure is not working time: a missing clock-out, flagged, with nothing payable from it.
    expect(await inTenant(tenant.id, () => processEmployeeDay(employeeId, D, "reprocess"))).toMatchObject({ changed: true });
    const day = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { tenantId: tenant.id, employeeId, date: new Date(`${D}T00:00:00Z`) } });
    expect(day).toMatchObject({ status: "missing_punch", lastOutAt: null, payableFraction: 0 });
    expect(day.flags).toEqual(expect.arrayContaining(["auto_clock_out", "missing_check_out"]));

    // The review queue lists it for HR.
    const review = await createClient(server.baseUrl, tokenFor(hr)).get<{ items: { id: string; flags: string[] }[] }>("/api/attendance/review?flag=auto_clock_out");
    expect(review.status, review.text).toBe(200);
    expect(review.body.items.map((item) => item.id)).toContain(closure.id);
  });

  it("a manual Clock Out before the deadline leaves nothing to close; racing a manual and an automatic Clock Out completes the session once", async () => {
    const { tenant } = await organisation({ start: "09:00", end: "18:00", early: 60, auto: 60 }, {});
    const first = await employeeOf(tenant);
    await punch(tenant, first.employeeId, "in", `${D}T08:55:00Z`);
    await punch(tenant, first.employeeId, "out", `${D}T18:30:00Z`);
    expect(await inTenant(tenant.id, () => runAutoClockOuts(at(`${D}T20:00:00Z`)))).toMatchObject({ closed: 0 });

    const second = await employeeOf(tenant);
    await punch(tenant, second.employeeId, "in", `${D}T08:55:00Z`);
    await Promise.allSettled([
      punch(tenant, second.employeeId, "out", `${D}T18:59:00Z`),
      inTenant(tenant.id, () => runAutoClockOuts(at(`${D}T19:05:00Z`))),
    ]);
    const outs = (await punchesOf(tenant.id, second.employeeId)).filter((row) => row.direction === "out");
    expect(outs).toHaveLength(1);
  });

  it("a session from a policy without the settings is never closed and Clock In is not restricted; a locked period is not touched", async () => {
    const legacy = await organisation({ start: "09:00", end: "18:00" }, null);
    const { employeeId } = await employeeOf(legacy.tenant);
    expect(await punch(legacy.tenant, employeeId, "in", `${D}T02:00:00Z`)).toMatchObject({ timing: { clockInOpensAt: null, autoClockOutAt: null } });
    expect(await inTenant(legacy.tenant.id, () => runAutoClockOuts(at(`${NEXT}T23:00:00Z`)))).toMatchObject({ due: 0, closed: 0 });

    const locked = await organisation({ start: "09:00", end: "18:00", early: 60, auto: 60 }, {});
    const member = await employeeOf(locked.tenant);
    await punch(locked.tenant, member.employeeId, "in", `${D}T08:30:00Z`);
    await ownerPrisma.periodLock.create({ data: { tenantId: locked.tenant.id, kind: "attendance", periodStart: new Date(`${D}T00:00:00Z`),
      periodEnd: new Date(`${D}T00:00:00Z`), lockedBy: locked.hr.id } });
    expect(await inTenant(locked.tenant.id, () => runAutoClockOuts(at(`${NEXT}T09:00:00Z`)))).toMatchObject({ closed: 0, skipped: { locked: 1 } });
    expect((await punchesOf(locked.tenant.id, member.employeeId)).map((row) => row.direction)).toEqual(["in"]);
  });
});
