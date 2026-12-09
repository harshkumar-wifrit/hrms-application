import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../lib/policy/types/attendance-rules.js";
import { cleanupCreated, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

// Spec 51 verification: per-organisation configuration (shift, timezone, policy, break mode, offline window, web punch) and
// the overnight, effective-dated, owner and individual-permission rules. Every organisation is an isolated test tenant.

type Client = ReturnType<typeof createClient>;
type PunchBody = {
  date: string; provisional: true; nextAction: string; webPunchEnabled: boolean;
  result: { lateMinutes: number; status: string; explanation: { primary: string } };
  punches: { id: string; kind: string; punchedAt: string; reviewFlags: string[] }[];
  live: { activity: string; activityLabel: string; state: string; stateLabel: string; explanation: string; attention: boolean; review: { required: boolean; reasons: string[] } };
};
type ErrorBody = { error: { code: string; message: string } };

// Calendar helpers in an organisation's own zone (Asia/Kolkata = UTC+05:30, America/New_York = UTC-05:00 in December).
const localIso = (day: string, time: string, offset: string) => `${day}T${time}:00${offset}`;
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// The tests run on the real clock, so "today" is today in Asia/Kolkata, where most of these organisations sit.
const TODAY_IST = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const YESTERDAY_IST = addDay(TODAY_IST, -1);

const setupOrganisation = async (opts: {
  timezone: string; startTime: string; endTime: string; config?: Partial<AttendanceRules>;
  version?: { version: number; effectiveFrom: string; effectiveTo?: string; config: Partial<AttendanceRules> }[];
}) => {
  const tenant = await createTenant({ timezone: opts.timezone });
  const hr = (await createUser(tenant, Role.Hr)).user;
  const admin = createClient(serverRef.baseUrl, tokenFor(hr));
  const shift = await admin.post<{ shift: { id: string } }>("/api/shifts", {
    code: "V51", name: `Shift ${opts.startTime}-${opts.endTime}`, kind: "fixed", effectiveFrom: "2024-01-01",
    startTime: opts.startTime, endTime: opts.endTime, scheduledBreakMinutes: 0,
  });
  expect(shift.status, shift.text).toBe(201);
  expect((await admin.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
  const versions = opts.version ?? [{ version: 1, effectiveFrom: "2024-01-01", config: {} }];
  for (const v of versions) {
    await ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType: "attendance_rules", scopeType: "none", scopeId: "", version: v.version,
      effectiveFrom: new Date(`${v.effectiveFrom}T00:00:00Z`),
      effectiveTo: v.effectiveTo ? new Date(`${v.effectiveTo}T00:00:00Z`) : null,
      config: { ...ATTENDANCE_RULES_DEFAULTS, ...opts.config, ...v.config },
      status: v.effectiveTo ? "superseded" : "active", changeReason: "Spec 51 verification", createdBy: hr.id,
    } });
  }
  const employee = (await createUser(tenant, Role.Employee)).user;
  return { tenant, hr, employee, client: createClient(serverRef.baseUrl, tokenFor(employee)) };
};

let serverRef: TestServer;

describe("Spec 51 verification — isolated organisations and rules", { timeout: 240_000 }, () => {
  beforeAll(async () => { serverRef = await startTestServer(); });
  afterAll(async () => { await serverRef?.close(); await cleanupCreated(); });

  it("applies each organisation's own shift, zone and break mode to the provisional result (late by 12 min)", async () => {
    const kolkata = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:30", endTime: "18:30", config: { lateGraceMinutes: 10, breakMode: "tracked", weeklyOffMode: "none", weeklyOffDays: [] } });
    const yesterday = addDay(TODAY_IST, -1);
    const at0942 = localIso(yesterday, "09:42", "+05:30");
    const response = await kolkata.client.post<PunchBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: at0942 });
    expect(response.status, response.text).toBe(201);
    expect(response.body.date).toBe(yesterday);
    // The Spec 50 evaluation is unchanged: 12 minutes late, and an in-only day is a missing check-out.
    expect(response.body.result.lateMinutes).toBe(12);
    expect(response.body.result.explanation.primary).toMatch(/check-out/i);
    // Yesterday's 18:30 shift end has passed and the employee is still clocked in: that, not the late arrival, needs attention.
    expect(response.body.live).toMatchObject({
      activity: "clocked_in", state: "missing_clock_out", stateLabel: "Missing Clock Out", attention: true,
      explanation: "Your shift ended at 06:30 PM. Please clock out, or ask HR to correct your attendance.",
      review: { required: true, reasons: ["A punch was recorded offline. HR will review it."] },
    });
    const row = response.body.punches[0]!;
    expect(row.punchedAt).toBe(new Date(at0942).toISOString());
    expect(row.reviewFlags).toContain("offline_sync");
  });

  it("resolves an overnight shift (22:00-06:00) to the workday it started on, including the punch after midnight", async () => {
    const night = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "22:00", endTime: "06:00", config: { breakMode: "none", maxOfflineHours: 72 } });
    const workday = addDay(TODAY_IST, -2);
    const nextMorning = addDay(workday, 1);
    const inResponse = await night.client.post<PunchBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: localIso(workday, "23:00", "+05:30") });
    expect(inResponse.status, inResponse.text).toBe(201);
    expect(inResponse.body.date).toBe(workday);
    const outResponse = await night.client.post<PunchBody>("/api/attendance/punches", { kind: "out", idempotencyKey: randomUUID(), capturedAt: localIso(nextMorning, "05:00", "+05:30") });
    expect(outResponse.status, outResponse.text).toBe(201);
    expect(outResponse.body.date).toBe(workday);
    expect(outResponse.body.punches.map((p) => p.kind)).toEqual(["in", "out"]);
  });

  it("keeps organisations independent: a web-punch-disabled company is refused while another still punches; breaks follow each company's mode", async () => {
    const allowed = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00", config: { breakMode: "tracked", webPunchEnabled: true } });
    const blocked = await setupOrganisation({ timezone: "America/New_York", startTime: "08:00", endTime: "17:00", config: { breakMode: "none", webPunchEnabled: false } });
    const noBreaks = await setupOrganisation({ timezone: "America/New_York", startTime: "08:00", endTime: "17:00", config: { breakMode: "none", webPunchEnabled: true } });

    const refused = await blocked.client.post<ErrorBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() });
    expect(refused.status).toBe(403);
    // Turning web clock-in off never removes the employee's own history: the view is still returned, and says so.
    const history = await blocked.client.get<{ webPunchEnabled: boolean }>("/api/attendance/me");
    expect(history.status).toBe(200);
    expect(history.body.webPunchEnabled).toBe(false);
    // The light check behind navigation gives the same answer per organisation, without evaluating the day.
    expect((await blocked.client.get("/api/attendance/me/eligibility")).body).toEqual({ available: true, reason: null, webPunchEnabled: false });
    expect((await allowed.client.get("/api/attendance/me/eligibility")).body).toEqual({ available: true, reason: null, webPunchEnabled: true });

    expect((await allowed.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(201);
    expect((await allowed.client.post("/api/attendance/punches", { kind: "break_start", idempotencyKey: randomUUID() })).status).toBe(201);
    const breakRefused = await noBreaks.client.post<ErrorBody>("/api/attendance/punches", { kind: "break_start", idempotencyKey: randomUUID() });
    expect(breakRefused.status).toBe(400);
    expect(breakRefused.body.error.message).toMatch(/break/i);
  });

  it("changing one organisation's policy leaves another organisation's policy and punches untouched", async () => {
    // Company A's policy is changed from today (version 1 closes the day before); company B keeps its single version.
    const a = await setupOrganisation({
      timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00",
      version: [
        { version: 1, effectiveFrom: "2024-01-01", effectiveTo: YESTERDAY_IST, config: { maxOfflineHours: 48 } },
        { version: 2, effectiveFrom: TODAY_IST, config: { webPunchEnabled: false, maxOfflineHours: 1 } },
      ],
    });
    const b = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00", config: { maxOfflineHours: 48 } });
    expect((await a.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(403);
    expect((await b.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(201);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: a.tenant.id } })).toBe(0);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: b.tenant.id } })).toBe(1);
    expect(await ownerPrisma.policyVersion.count({ where: { tenantId: b.tenant.id, policyType: "attendance_rules" } })).toBe(1);
    expect(await ownerPrisma.policyVersion.count({ where: { tenantId: a.tenant.id, policyType: "attendance_rules" } })).toBe(2);
  });

  it("effective-dated policy: a version starting today replaces the earlier version for today's punches", async () => {
    const org = await setupOrganisation({
      timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00",
      version: [
        { version: 1, effectiveFrom: "2024-01-01", effectiveTo: YESTERDAY_IST, config: { breakMode: "tracked" } },
        { version: 2, effectiveFrom: TODAY_IST, config: { breakMode: "none" } },
      ],
    });
    const refused = await org.client.post<ErrorBody>("/api/attendance/punches", { kind: "break_start", idempotencyKey: randomUUID() });
    expect(refused.status).toBe(400);
    const earlier = addDay(TODAY_IST, -1);
    const offline = await org.client.post<PunchBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: localIso(earlier, "09:05", "+05:30") });
    expect(offline.status, offline.text).toBe(201);
  });

  it("the offline window is per organisation: 7 hours old is refused at a 6-hour limit and accepted at 12", async () => {
    const tight = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00", config: { maxOfflineHours: 6 } });
    const loose = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00", config: { maxOfflineHours: 12 } });
    const sevenHoursAgo = new Date(Date.now() - 7 * 3_600_000).toISOString();
    const refused = await tight.client.post<ErrorBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: sevenHoursAgo });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/6 hours/);
    const accepted = await loose.client.post<PunchBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: sevenHoursAgo });
    expect(accepted.status, accepted.text).toBe(201);
    expect(accepted.body.punches[0]!.reviewFlags).toContain("offline_sync");
  });

  it("an idempotency key used by another employee in the same company is a conflict, and writes nothing", async () => {
    const org = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00" });
    const colleague = (await createUser(org.tenant, Role.Employee)).user;
    const colleagueClient = createClient(serverRef.baseUrl, tokenFor(colleague));
    const key = randomUUID();
    expect((await org.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: key })).status).toBe(201);
    const collision = await colleagueClient.post<ErrorBody>("/api/attendance/punches", { kind: "in", idempotencyKey: key });
    expect(collision.status).toBe(409);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: org.tenant.id, idempotencyKey: key } })).toBe(1);
  });

  it("the organisation owner (not an employee) cannot punch", async () => {
    const tenant = await createTenant({ timezone: "Asia/Kolkata" });
    const owner = await createUser(tenant, Role.TenantAdmin, { withEmployee: false });
    await ownerPrisma.tenant.update({ where: { id: tenant.id }, data: { ownerUserId: owner.user.id } });
    const ownerClient = createClient(serverRef.baseUrl, tokenFor(owner.user));
    const response = await ownerClient.post<ErrorBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() });
    expect(response.status).toBe(403);
    expect((await ownerClient.get("/api/attendance/me/eligibility")).status).toBe(403);
  });

  it("an individual Deny on attendance:check-in refuses that employee's punch while the role still exists", async () => {
    const org = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00" });
    expect((await org.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(201);
    await ownerPrisma.userPermissionOverride.create({
      data: { tenantId: org.tenant.id, userId: org.employee.id, permission: "attendance:check-in", effect: "deny", reason: "Spec 51 verification", createdBy: "system" },
    });
    try {
      expect((await org.client.post("/api/attendance/punches", { kind: "out", idempotencyKey: randomUUID() })).status).toBe(403);
      // The Deny applies on the next request, with no cached decision. Clock-in is withdrawn, but the employee's own
      // history (attendance:read at self scope) is not: it stays readable, and navigation still offers it.
      expect((await org.client.get("/api/attendance/me/eligibility")).status).toBe(200);
      expect((await org.client.get("/api/attendance/me")).status).toBe(200);
      expect((await org.client.get("/api/attendance/me/days?from=2000-01-01&to=2000-01-02")).status).toBe(200);
    } finally {
      await ownerPrisma.$executeRaw`UPDATE "UserPermissionOverride" SET "revokedAt" = now(), "revokedBy" = 'system', "revokeReason" = 'verification', "endReason" = 'revoked' WHERE "userId" = ${org.employee.id} AND "revokedAt" IS NULL`;
    }
    expect((await org.client.post("/api/attendance/punches", { kind: "out", idempotencyKey: randomUUID() })).status).toBe(201);
  });

  it("a locked attendance module refuses punches with MODULE_LOCKED", async () => {
    const org = await setupOrganisation({ timezone: "Asia/Kolkata", startTime: "09:00", endTime: "18:00" });
    const stored = await ownerPrisma.tenantModule.findUniqueOrThrow({ where: { tenantId_moduleCode: { tenantId: org.tenant.id, moduleCode: "attendance" } } });
    await ownerPrisma.tenantModule.update({ where: { id: stored.id }, data: { endsAt: new Date(Date.now() - 86_400_000), graceDays: 0, status: "active" } });
    try {
      const response = await org.client.post<ErrorBody>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("MODULE_LOCKED");
    } finally {
      await ownerPrisma.tenantModule.update({ where: { id: stored.id }, data: { endsAt: stored.endsAt, status: "active" } });
    }
  });
});
