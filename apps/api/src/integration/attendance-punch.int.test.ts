import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";
import { cleanupCreated, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

describe("Spec 51 employee punches", { timeout: 120_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { vi.useRealTimers(); await server?.close(); await cleanupCreated(); });

  it("records one immutable punch, replays its first response, and ignores a body employeeId", async () => {
    // Pinned to midday UTC: the next workday's legacy attribution margin (6 h before its shift) opens at 18:00 the evening
    // before, so on the real clock a Clock In after 18:00 legitimately belongs to the next workday and the test would depend
    // on the time of day it ran. Midday keeps the same workday for every punch below.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-11T12:00:00.000Z") });
    const tenant = await createTenant({ timezone: "UTC" });
    const { user, employee } = await createUser(tenant, Role.Employee);
    const other = await createUser(tenant, Role.Employee);
    const unlinked = await createUser(tenant, Role.Employee, { withEmployee: false });
    const unprivileged = await createUser(tenant, Role.Employee, { templates: [] });
    const hr = (await createUser(tenant, Role.Hr)).user;
    const admin = createClient(server.baseUrl, tokenFor(hr));
    const shift = await admin.post<{ shift: { id: string } }>("/api/shifts", {
      code: "PUNCH51", name: "Attendance test", kind: "fixed", effectiveFrom: "2024-01-01",
      startTime: "00:00", endTime: "23:59", scheduledBreakMinutes: 0,
    });
    expect(shift.status, shift.text).toBe(201);
    expect((await admin.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
    const client = createClient(server.baseUrl, tokenFor(user));
    // Before the policy is published neither the day nor the navigation check can be answered positively.
    expect((await client.get("/api/attendance/me/eligibility")).body).toEqual({ available: false, reason: "policy_not_configured", webPunchEnabled: false });
    await ownerPrisma.policyVersion.create({ data: {
      tenantId: tenant.id, policyType: "attendance_rules", scopeType: "none", scopeId: "", version: 1,
      effectiveFrom: new Date("2024-01-01T00:00:00Z"), config: { ...ATTENDANCE_RULES_DEFAULTS, breakMode: "tracked", weeklyOffMode: "none", weeklyOffDays: [] },
      status: "active", changeReason: "Isolated attendance test", createdBy: hr.id,
    } });
    expect((await client.get("/api/attendance/me/eligibility")).body).toEqual({ available: true, reason: null, webPunchEnabled: true });
    const before = await client.get<{ live: { activity: string; stateLabel: string } }>("/api/attendance/me");
    expect(before.body.live).toMatchObject({ activity: "not_clocked_in", stateLabel: "Not Clocked In" });
    expect((await createClient(server.baseUrl, tokenFor(unlinked.user)).post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(403);
    expect((await createClient(server.baseUrl, tokenFor(unprivileged.user)).post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(403);
    const idempotencyKey = randomUUID();
    const first = await client.post<{ punches: { id: string }[]; live: { activity: string; attention: boolean; explanation: string } }>("/api/attendance/punches", { kind: "in", idempotencyKey, employeeId: other.employee!.id });
    expect(first.status, first.text).toBe(201);
    expect(first.body.punches).toHaveLength(1);
    // An open shift (00:00–23:59) in progress: clocked in, not a missing punch.
    expect(first.body.live).toMatchObject({
      activity: "clocked_in", attention: false, explanation: "Shift starts at 12:00 AM with a 10-minute grace period.",
    });
    const replay = await client.post("/api/attendance/punches", { kind: "in", idempotencyKey });
    expect(replay.status, replay.text).toBe(201);
    expect(replay.body).toEqual(first.body);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, employeeId: employee!.id, idempotencyKey } })).toBe(1);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, employeeId: other.employee!.id, idempotencyKey } })).toBe(0);

    const out = await client.post<{ live: { activity: string; state: string } }>("/api/attendance/punches", { kind: "out", idempotencyKey: randomUUID() });
    expect(out.status, out.text).toBe(201);
    expect(out.body.live).toMatchObject({ activity: "clocked_out", state: "day_result" });
    const laterReplay = await client.post("/api/attendance/punches", { kind: "in", idempotencyKey });
    expect(laterReplay.body).toEqual(first.body);
    // One Clock In and one Clock Out per workday: a new Clock In after the day is completed is refused, and nothing is written.
    const again = await client.post<{ error: { message: string } }>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() });
    expect(again.status, again.text).toBe(409);
    expect(again.body.error.message).toMatch(/already completed/);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, employeeId: employee!.id } })).toBe(2);
    // The scenarios below each need a workday with no Clock In yet, so each uses its own employee.
    const freshClient = async () => createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Employee)).user));

    const duplicateKey = randomUUID();
    const duplicateClient = await freshClient();
    const duplicates = await Promise.all(Array.from({ length: 3 }, () => duplicateClient.post("/api/attendance/punches", { kind: "in", idempotencyKey: duplicateKey })));
    expect(duplicates.every((response) => response.status === 201)).toBe(true);
    expect(duplicates[1]!.body).toEqual(duplicates[0]!.body);
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, idempotencyKey: duplicateKey } })).toBe(1);

    const offlineKey = randomUUID();
    const capturedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const offline = await (await freshClient()).post("/api/attendance/punches", { kind: "in", idempotencyKey: offlineKey, capturedAt });
    expect(offline.status, offline.text).toBe(201);
    const offlineRow = await ownerPrisma.punchLog.findFirstOrThrow({ where: { tenantId: tenant.id, idempotencyKey: offlineKey } });
    expect(offlineRow.punchedAt.toISOString()).toBe(capturedAt);
    expect(offlineRow.reviewFlags).toContain("offline_sync");

    const futureKey = randomUUID();
    const future = await (await freshClient()).post("/api/attendance/punches", { kind: "in", idempotencyKey: futureKey, capturedAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(future.status, future.text).toBe(201);
    const futureRow = await ownerPrisma.punchLog.findFirstOrThrow({ where: { tenantId: tenant.id, idempotencyKey: futureKey } });
    expect(futureRow.reviewFlags).toContain("clock_drift");
    expect(Math.abs(futureRow.punchedAt.getTime() - Date.now())).toBeLessThan(60_000);

    const tooOld = await (await freshClient()).post<{ error: { message: string } }>("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID(), capturedAt: new Date(Date.now() - 49 * 3_600_000).toISOString() });
    expect(tooOld.status, tooOld.text).toBe(400);
    expect(tooOld.body.error.message).toMatch(/48 hours.*regularization/i);

    const otherClient = createClient(server.baseUrl, tokenFor(other.user));
    for (const kind of ["in", "break_start", "break_end", "out"] as const) {
      const response = await otherClient.post("/api/attendance/punches", { kind, idempotencyKey: randomUUID() });
      expect(response.status, response.text).toBe(201);
    }
    expect(await ownerPrisma.punchLog.count({ where: { tenantId: tenant.id, employeeId: other.employee!.id, direction: { in: ["break_start", "break_end"] } } })).toBe(2);
    const mobileKey = randomUUID();
    const mobile = await (await freshClient()).post("/api/attendance/punches", { kind: "in", idempotencyKey: mobileKey }, { headers: { "user-agent": "Spec51 iPhone test" } });
    expect(mobile.status, mobile.text).toBe(201);
    expect((await ownerPrisma.punchLog.findFirstOrThrow({ where: { tenantId: tenant.id, idempotencyKey: mobileKey } })).source).toBe("mobile");
  });
});
