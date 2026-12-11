import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../lib/policy/types/attendance-rules.js";
import { runAttendanceProcess } from "../modules/attendance/processing-job.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

// Provisional history and attendance catch-up (Spec 55 follow-up): a day with saved punches but no processed record is shown
// from the server as in progress / pending processing / processing blocked, and the nightly catch-up processes a past day
// that the two-day window no longer reaches. A repeated run changes nothing, and a day with no policy is reported blocked.

type Client = ReturnType<typeof createClient>;
type MeDays = {
  items: { date: string; status: string }[];
  provisional: { date: string; state: string; stateLabel: string; reason: string | null; punches: { kind: string }[] }[];
};

const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// Pinned to noon IST on 11 Dec 2026. An open session from the day before keeps its legacy attribution margin until the
// next morning, so on the real clock these assertions depended on the hour they ran. Midday keeps every workday unambiguous.
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-11T12:00:00+05:30") });
const TODAY_IST = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
// Three days back: outside the nightly two-day window, inside the catch-up lookback.
const OLDER_IST = addDay(TODAY_IST, -3);

let server: TestServer;

const setupOrganisation = async (rules: Partial<AttendanceRules> = {}, withPolicy = true) => {
  const tenant = await createTenant({ timezone: "Asia/Kolkata" });
  const hr = (await createUser(tenant, Role.Hr)).user;
  const hrClient = createClient(server.baseUrl, tokenFor(hr));
  const shift = await hrClient.post<{ shift: { id: string } }>("/api/shifts", {
    code: "PRV", name: "General 09:30-18:30", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:30", endTime: "18:30", scheduledBreakMinutes: 0,
  });
  expect(shift.status, shift.text).toBe(201);
  expect((await hrClient.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
  if (withPolicy) {
    const publish = (policyType: string, config: object) => ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType, scopeType: "none", scopeId: "", version: 1, effectiveFrom: new Date("2024-01-01T00:00:00Z"),
      config, status: "active", changeReason: "Provisional catch-up verification", createdBy: hr.id,
    } });
    await publish("attendance_rules", { ...ATTENDANCE_RULES_DEFAULTS, maxOfflineHours: 200, ...rules });
    await publish("attendance_period", ATTENDANCE_PERIOD_DEFAULTS);
  }
  return { tenant, hr, hrClient };
};

const employeeIn = async (tenant: TestTenant): Promise<{ client: Client; employeeId: string }> => {
  const employee = await createEmployee(tenant, {});
  const { user } = await createUser(tenant, Role.Employee, { employee });
  return { client: createClient(server.baseUrl, tokenFor(user)), employeeId: employee.id };
};

const mineFor = (client: Client, from: string, to: string) => client.get<MeDays>(`/api/attendance/me/days?from=${from}&to=${to}`);

describe("Attendance provisional history and catch-up", { timeout: 300_000 }, () => {
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { vi.useRealTimers(); await server?.close(); await cleanupCreated(); });

  it("shows saved punches as provisional, recovers the older day through catch-up, and is idempotent", async () => {
    const org = await setupOrganisation();
    const person = await employeeIn(org.tenant);

    // Saved punch on an older day, with no processed record: the history shows it at once, from the server.
    const clockIn = await person.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: `${OLDER_IST}T09:45:00+05:30` });
    expect(clockIn.status, clockIn.text).toBe(201);
    const before = await mineFor(person.client, OLDER_IST, OLDER_IST);
    expect(before.status, before.text).toBe(200);
    expect(before.body.items).toEqual([]);
    expect(before.body.provisional).toHaveLength(1);
    expect(before.body.provisional[0]).toMatchObject({ date: OLDER_IST, state: "pending_processing", stateLabel: "Pending processing", reason: null });
    expect(before.body.provisional[0]!.punches.map((punch) => punch.kind)).toEqual(["in"]);

    // A punch today is in progress, not pending processing.
    const today = await person.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() });
    expect(today.status, today.text).toBe(201);
    const todayView = await mineFor(person.client, TODAY_IST, TODAY_IST);
    expect(todayView.body.provisional[0]).toMatchObject({ date: TODAY_IST, state: "in_progress", stateLabel: "In progress" });

    // The older day is outside the nightly two-day window; the catch-up recovers it.
    await inTenant(org.tenant.id, () => runAttendanceProcess({}));
    const day = await ownerPrisma.attendanceDay.findFirst({ where: { tenantId: org.tenant.id, employeeId: person.employeeId, date: new Date(`${OLDER_IST}T00:00:00Z`) } });
    expect(day, "catch-up should process the older punch day").not.toBeNull();
    const after = await mineFor(person.client, OLDER_IST, OLDER_IST);
    expect(after.body.items.map((item) => item.date)).toEqual([OLDER_IST]);
    expect(after.body.provisional.map((item) => item.date)).not.toContain(OLDER_IST);

    // A second run changes nothing: the processed day is not recomputed.
    await inTenant(org.tenant.id, () => runAttendanceProcess({}));
    const again = await ownerPrisma.attendanceDay.findUniqueOrThrow({ where: { id: day!.id } });
    expect(again.inputsHash).toBe(day!.inputsHash);
    expect(again.computedAt?.getTime()).toBe(day!.computedAt?.getTime());
  });

  it("recovers a missed scheduled workday with no punches through the catch-up", async () => {
    const org = await setupOrganisation();
    const person = await employeeIn(org.tenant);
    // Joined well before the older day, so the scheduled shift is a real workday for them.
    await ownerPrisma.employee.update({ where: { id: person.employeeId }, data: { joinedAt: new Date("2024-01-01T00:00:00Z") } });
    expect(await ownerPrisma.attendanceDay.count({ where: { tenantId: org.tenant.id, employeeId: person.employeeId } })).toBe(0);

    await inTenant(org.tenant.id, () => runAttendanceProcess({}));
    const day = await ownerPrisma.attendanceDay.findFirst({ where: { tenantId: org.tenant.id, employeeId: person.employeeId, date: new Date(`${OLDER_IST}T00:00:00Z`) } });
    expect(day, "a scheduled workday with no punches should be processed by the catch-up").not.toBeNull();
    expect(["missing_punch", "absent"]).toContain(day!.status);
  });

  it("reports a day with punches but no attendance policy as processing blocked, and processing does not fail", async () => {
    const org = await setupOrganisation({}, false);
    const person = await employeeIn(org.tenant);
    // Punches saved directly (the web punch route itself needs a published policy). The day has no policy, so it is blocked.
    await ownerPrisma.punchLog.create({ data: { id: randomUUID(), tenantId: org.tenant.id, source: "web", employeeId: person.employeeId,
      direction: "in", punchedAt: new Date(`${OLDER_IST}T04:15:00Z`), capturedAt: new Date(`${OLDER_IST}T04:15:00Z`),
      idempotencyKey: randomUUID(), reviewFlags: [], clientMeta: {}, replayResponse: {}, receivedAt: new Date() } });

    const view = await mineFor(person.client, OLDER_IST, OLDER_IST);
    expect(view.status, view.text).toBe(200);
    expect(view.body.provisional).toHaveLength(1);
    expect(view.body.provisional[0]).toMatchObject({ date: OLDER_IST, state: "processing_blocked", stateLabel: "Processing blocked" });
    expect(view.body.provisional[0]!.reason).toEqual(expect.any(String));

    // The run completes; the blocked day writes nothing and is counted, not thrown.
    await inTenant(org.tenant.id, () => runAttendanceProcess({}));
    expect(await ownerPrisma.attendanceDay.count({ where: { tenantId: org.tenant.id, employeeId: person.employeeId } })).toBe(0);
  });
});
