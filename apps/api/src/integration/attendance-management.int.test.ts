import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_PERIOD_DEFAULTS, ATTENDANCE_RULES_DEFAULTS, type AttendanceRules } from "../lib/policy/types/attendance-rules.js";
import { REGULARIZATION_DEFAULTS } from "../lib/policy/types/regularization.js";
import { runAttendanceProcess } from "../modules/attendance/processing-job.js";
import { DEFAULT_REGULARIZATION_CHAIN } from "../modules/tenants/system-defaults.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type TestServer } from "../test-support/http.js";
import { withFailingAudit } from "../test-support/failing-audit.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

// Specs 52-56 behaviour through the real API and a real Postgres: location consent and the geofence flag (52), punch review
// and processing (53), regularization (54), the register's corrections and error reports (55), and the period lock with its
// frozen baseline, post-lock override and reopen (56). Each describe block is its own isolated tenant. Every audited mutation
// route asserts its action here as a string literal (Spec 42 audit registry).

type Client = ReturnType<typeof createClient>;
type ErrorBody = { error: { code: string; message: string } };

const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// Pinned to noon IST on 11 Dec 2026. An open session from the day before keeps its legacy attribution margin until the
// next morning, so on the real clock these assertions depended on the hour they ran. Midday keeps every workday unambiguous.
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-11T12:00:00+05:30") });
const TODAY_IST = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const YESTERDAY_IST = addDay(TODAY_IST, -1);
const NOTICE = "We record your location only at the moment you punch, only when your company has switched location capture on, and only to compare it with your branch radius.";
// The branch sits in central Bengaluru; "inside" is ~50 m away, "outside" ~5 km away.
const BRANCH = { latitude: 12.9716, longitude: 77.5946 };
const INSIDE = { latitude: 12.9720, longitude: 77.5948, accuracyMeters: 10 };
const OUTSIDE = { latitude: 13.0166, longitude: 77.5946, accuracyMeters: 10 };

let server: TestServer;

const actions = async (tenantId: string) =>
  (await ownerPrisma.auditLog.findMany({ where: { tenantId }, select: { action: true, recordId: true } }));

const setupOrganisation = async (rules: Partial<AttendanceRules> = {}) => {
  const tenant = await createTenant({ timezone: "Asia/Kolkata" });
  const admin = (await createUser(tenant, Role.TenantAdmin)).user;
  const hr = (await createUser(tenant, Role.Hr)).user;
  const adminClient = createClient(server.baseUrl, tokenFor(admin));
  const hrClient = createClient(server.baseUrl, tokenFor(hr));
  const shift = await hrClient.post<{ shift: { id: string } }>("/api/shifts", {
    code: "A56", name: "General 09:30-18:30", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:30", endTime: "18:30", scheduledBreakMinutes: 0,
  });
  expect(shift.status, shift.text).toBe(201);
  expect((await hrClient.request("PUT", "/api/shifts/defaults", { body: { shiftId: shift.body.shift.id, effectiveFrom: "2024-01-01" } })).status).toBe(200);
  const publish = (policyType: string, config: object) => ownerPrisma.policyVersion.create({ data: {
    tenantId: tenant.id, policyType, scopeType: "none", scopeId: "", version: 1, effectiveFrom: new Date("2024-01-01T00:00:00Z"),
    config, status: "active", changeReason: "Specs 52-56 verification", createdBy: hr.id,
  } });
  await publish("attendance_rules", { ...ATTENDANCE_RULES_DEFAULTS, ...rules });
  await publish("attendance_period", ATTENDANCE_PERIOD_DEFAULTS);
  await publish("regularization", { ...REGULARIZATION_DEFAULTS, monthlyCap: 3, allowedKinds: ["missing_in", "missing_out", "wrong_time"], maxDaysBack: 30 });
  // The company default chain every company receives from the system defaults (createTenant / reconciliation).
  await ownerPrisma.approvalChain.create({ data: { tenantId: tenant.id, requestType: DEFAULT_REGULARIZATION_CHAIN.requestType, version: 1,
    status: "active", effectiveFrom: DEFAULT_REGULARIZATION_CHAIN.effectiveFrom, steps: [...DEFAULT_REGULARIZATION_CHAIN.steps],
    changeReason: DEFAULT_REGULARIZATION_CHAIN.changeReason, createdBy: admin.id } });
  return { tenant, admin, hr, adminClient, hrClient };
};

const employeeIn = async (tenant: TestTenant, branchId?: string): Promise<{ client: Client; employeeId: string; userId: string }> => {
  const employee = await createEmployee(tenant, branchId ? { branchId } : {});
  const { user } = await createUser(tenant, Role.Employee, { employee });
  return { client: createClient(server.baseUrl, tokenFor(user)), employeeId: employee.id, userId: user.id };
};

describe("Specs 52-56 attendance management", { timeout: 300_000 }, () => {
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { vi.useRealTimers(); await server?.close(); await cleanupCreated(); });

  describe("Spec 52 — location consent and the geofence flag", () => {
    it("captures location only after consent, flags an out-of-fence punch, and HR reviews it once", async () => {
      const org = await setupOrganisation({ geofenceMode: "flag" });
      const branch = await ownerPrisma.branch.create({ data: { tenantId: org.tenant.id, legalEntityId: org.tenant.legalEntityId,
        name: `Bengaluru ${randomUUID().slice(0, 6)}`, ...BRANCH, geofenceRadiusMeters: 200, maxAccuracyMeters: 100 } });
      const inside = await employeeIn(org.tenant, branch.id);
      const outside = await employeeIn(org.tenant, branch.id);
      const silent = await employeeIn(org.tenant, branch.id);

      // Capture cannot be switched on before a notice exists.
      const early = await org.adminClient.request<ErrorBody>("PATCH", "/api/attendance/location-settings",
        { body: { locationCaptureEnabled: true, punchLocationRetentionDays: 90, missingPunchNoticeAt: "10:00", reason: "Legal review complete" } });
      expect(early.status, early.text).toBe(409);

      const notice = await org.adminClient.post<{ locationNoticeVersion: number }>("/api/attendance/location-notice", { text: NOTICE, reason: "Initial notice" });
      expect(notice.status, notice.text).toBe(200);
      const enable = await org.adminClient.request("PATCH", "/api/attendance/location-settings",
        { body: { locationCaptureEnabled: true, punchLocationRetentionDays: 90, missingPunchNoticeAt: "10:00", reason: "Legal review complete" } });
      expect(enable.status, enable.text).toBe(200);

      const view = await inside.client.get<{ eligible: boolean; needsAcknowledgement: boolean; notice: { version: number } | null }>("/api/attendance/me/location-notice");
      expect(view.status, view.text).toBe(200);
      expect(view.body).toMatchObject({ eligible: true, needsAcknowledgement: true });
      const version = view.body.notice!.version;
      expect((await inside.client.post("/api/attendance/me/location-notice/acknowledge", { version: version + 1 })).status).toBe(409);
      for (const person of [inside, outside]) {
        expect((await person.client.post("/api/attendance/me/location-notice/acknowledge", { version })).status).toBe(200);
      }

      const punch = (person: { client: Client }, location: object, kind: "in" | "out" = "in") =>
        person.client.post<{ punches: { id: string; reviewFlags: string[] }[] }>("/api/attendance/punches", { kind, idempotencyKey: randomUUID(), location });
      const insidePunch = await punch(inside, INSIDE);
      const outsidePunch = await punch(outside, OUTSIDE);
      const silentPunch = await punch(silent, OUTSIDE);
      for (const response of [insidePunch, outsidePunch, silentPunch]) expect(response.status, response.text).toBe(201);
      const insideId = insidePunch.body.punches.at(-1)!.id;
      const outsideId = outsidePunch.body.punches.at(-1)!.id;
      const silentId = silentPunch.body.punches.at(-1)!.id;

      expect(outsidePunch.body.punches.at(-1)!.reviewFlags).toContain("out_of_fence");
      expect(insidePunch.body.punches.at(-1)!.reviewFlags).not.toContain("out_of_fence");
      const stored = await ownerPrisma.punchLocation.findMany({ where: { tenantId: org.tenant.id }, select: { punchId: true, result: true } });
      expect(stored.find((row) => row.punchId === insideId)?.result).toBe("inside");
      expect(stored.find((row) => row.punchId === outsideId)?.result).toBe("outside");
      // No consent, no reading kept — the punch itself still succeeds.
      expect(stored.find((row) => row.punchId === silentId)).toBeUndefined();

      const queue = await org.hrClient.get<{ items: { id: string }[] }>("/api/attendance/review?status=unreviewed");
      expect(queue.status, queue.text).toBe(200);
      expect(queue.body.items.map((item) => item.id)).toContain(outsideId);
      expect((await org.hrClient.post<ErrorBody>(`/api/attendance/review/${insideId}`, { note: "Nothing to review" })).status).toBe(409);
      const first = await org.hrClient.post<{ reviewed: boolean; reviewId: string }>(`/api/attendance/review/${outsideId}`, { note: "Client visit, confirmed with manager" });
      expect(first.status, first.text).toBe(200);
      const again = await org.hrClient.post<{ reviewId: string }>(`/api/attendance/review/${outsideId}`, { note: "Second look" });
      expect(again.body.reviewId).toBe(first.body.reviewId);
      // Concurrent reviews of a fresh flagged punch serialize: one PunchReview row, one audit row.
      // (Its Clock Out: one Clock In per workday, so the second flagged punch of the day is the Clock Out.)
      const racePunch = await punch(outside, OUTSIDE, "out");
      expect(racePunch.status, racePunch.text).toBe(201);
      const raceId = racePunch.body.punches.at(-1)!.id;
      const racing = await Promise.all([1, 2, 3].map(() => org.hrClient.post<{ reviewId: string }>(`/api/attendance/review/${raceId}`, { note: "Race" })));
      expect(racing.map((response) => response.status)).toEqual([200, 200, 200]);
      expect(new Set(racing.map((response) => response.body.reviewId)).size).toBe(1);
      expect(await ownerPrisma.punchReview.count({ where: { punchId: raceId } })).toBe(1);
      // An employee cannot review punches.
      expect((await outside.client.post(`/api/attendance/review/${outsideId}`, { note: "Self review" })).status).toBe(403);

      const written = await actions(org.tenant.id);
      expect(written.filter((row) => row.action === "attendance.punch.review")).toHaveLength(2);
      expect(written.map((row) => row.action)).toEqual(expect.arrayContaining([
        "attendance.location-notice.publish", "attendance.location-settings.update",
      ]));
    });
  });

  describe("Specs 53-55 — processing, error reports, regularization and corrections", () => {
    it("processes a day, takes an error report, runs a regularization to withdrawal, and corrects then unpins the day", async () => {
      const org = await setupOrganisation();
      const person = await employeeIn(org.tenant);
      const other = await employeeIn(org.tenant);

      // The on-demand route queues work for this tenant's employees only.
      const queued = await org.hrClient.post<{ jobId: string }>("/api/attendance/process", { from: YESTERDAY_IST, to: YESTERDAY_IST, employeeIds: [person.employeeId] });
      expect(queued.status, queued.text).toBe(202);
      const unknown = await org.hrClient.post<ErrorBody>("/api/attendance/process", { from: YESTERDAY_IST, to: YESTERDAY_IST, employeeIds: ["not-an-employee"] });
      expect(unknown.status, unknown.text).toBe(404);
      await ownerPrisma.job.delete({ where: { id: queued.body.jobId } });

      await inTenant(org.tenant.id, () => runAttendanceProcess({ from: YESTERDAY_IST, to: YESTERDAY_IST, reason: "reprocess", actorUserId: org.hr.id }));
      const mine = await person.client.get<{ items: { id: string; date: string }[] }>(`/api/attendance/me/days?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}`);
      expect(mine.status, mine.text).toBe(200);
      const dayId = mine.body.items.find((item) => item.date === YESTERDAY_IST)!.id;
      const otherDay = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { employeeId: other.employeeId } });

      // Error report: own day only, one open at a time.
      const report = await person.client.post<{ id: string; status: string }>("/api/attendance/me/error-reports", { dayId, reason: "I was at the client site all day" });
      expect(report.status, report.text).toBe(201);
      expect((await person.client.post("/api/attendance/me/error-reports", { dayId, reason: "Again" })).status).toBe(409);
      expect((await person.client.post("/api/attendance/me/error-reports", { dayId: otherDay.id, reason: "Not mine" })).status).toBe(404);

      // Regularization: submit, refuse a second open request for the date, then withdraw through the approval engine.
      const submitted = await person.client.post<{ id: string; status: string }>("/api/attendance/me/regularizations",
        { date: YESTERDAY_IST, kind: "missing_out", reason: "Forgot to clock out", requestedOutLocal: `${YESTERDAY_IST}T18:30` });
      expect(submitted.status, submitted.text).toBe(201);
      expect(submitted.body.status).toBe("pending");
      const duplicate = await person.client.post<ErrorBody>("/api/attendance/me/regularizations",
        { date: YESTERDAY_IST, kind: "missing_out", reason: "Again", requestedOutLocal: `${YESTERDAY_IST}T18:30` });
      expect(duplicate.status, duplicate.text).toBe(409);
      expect((await other.client.post(`/api/attendance/me/regularizations/${submitted.body.id}/withdraw`, {})).status).toBe(404);
      const withdrawn = await person.client.post(`/api/attendance/me/regularizations/${submitted.body.id}/withdraw`, {});
      expect(withdrawn.status, withdrawn.text).toBe(200);
      expect((await ownerPrisma.attendanceRegularization.findUniqueOrThrow({ where: { id: submitted.body.id } })).status).toBe("withdrawn");

      // Correction pins the day, writes a revision and resolves the open error report.
      const corrected = await org.hrClient.request("PATCH", `/api/attendance/days/${dayId}`,
        { body: { status: "present", firstInLocal: `${YESTERDAY_IST}T09:30`, lastOutLocal: `${YESTERDAY_IST}T18:30`, reason: "Client site confirmed" } });
      expect(corrected.status, corrected.text).toBe(200);
      const pinned = await ownerPrisma.attendanceDay.findUniqueOrThrow({ where: { id: dayId } });
      expect(pinned).toMatchObject({ isCorrected: true, status: "present", payableFraction: 1 });
      expect((await ownerPrisma.attendanceErrorReport.findUniqueOrThrow({ where: { id: report.body.id } })).status).toBe("resolved");
      // An employee cannot correct attendance.
      expect((await person.client.request("PATCH", `/api/attendance/days/${dayId}`, { body: { status: "present", reason: "Self" } })).status).toBe(403);

      const unpinned = await org.hrClient.post(`/api/attendance/days/${dayId}/unpin`, { reason: "Let the punches decide" });
      expect(unpinned.status, unpinned.text).toBe(200);
      expect((await org.hrClient.post<ErrorBody>(`/api/attendance/days/${dayId}/unpin`, { reason: "Twice" })).status).toBe(409);

      // Concurrency: two unpins of one pinned day race; exactly one wins, and exactly one revision and one audit row are written.
      expect((await org.hrClient.request("PATCH", `/api/attendance/days/${dayId}`, { body: { status: "present", reason: "Pin again" } })).status).toBe(200);
      const unpinRevisionsBefore = await ownerPrisma.attendanceDayRevision.count({ where: { dayId, reason: "unpin" } });
      const race = await Promise.all([1, 2].map(() => org.hrClient.post(`/api/attendance/days/${dayId}/unpin`, { reason: "Race" })));
      expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(await ownerPrisma.attendanceDayRevision.count({ where: { dayId, reason: "unpin" } })).toBe(unpinRevisionsBefore + 1);

      const written = (await actions(org.tenant.id)).map((row) => row.action);
      expect(written).toEqual(expect.arrayContaining([
        "attendance.error.report", "attendance.error.resolve", "attendance.regularization.submit", "approval.withdraw",
        "attendance.regularization.withdrawn", "attendance.correct", "attendance.unpin",
      ]));
      expect(written.filter((action) => action === "attendance.unpin")).toHaveLength(2);
    });
  });

  describe("Role parity — own attendance is self-service, never another's", () => {
    it("a Payroll Admin reads only their own history; a regularize grant widened to all still submits for oneself only", async () => {
      const org = await setupOrganisation();
      const payrollEmployee = await createEmployee(org.tenant);
      const payroll = (await createUser(org.tenant, Role.Employee, { employee: payrollEmployee, templates: ["payroll_admin"] })).user;
      const payrollClient = createClient(server.baseUrl, tokenFor(payroll));
      const other = await employeeIn(org.tenant);
      await inTenant(org.tenant.id, () => runAttendanceProcess({ from: YESTERDAY_IST, to: YESTERDAY_IST, reason: "reprocess", actorUserId: org.hr.id }));

      // Payroll Admin holds attendance:read-locked, not attendance:read: their own days, detail and error reports still work.
      const mine = await payrollClient.get<{ items: { id: string; employeeId?: string; date: string }[] }>(`/api/attendance/me/days?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}`);
      expect(mine.status, mine.text).toBe(200);
      const ownDay = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { employeeId: payrollEmployee.id } });
      expect(mine.body.items.map((item) => item.id)).toEqual([ownDay.id]);
      expect((await payrollClient.get(`/api/attendance/days/${ownDay.id}`)).status).toBe(200);
      expect((await payrollClient.get(`/api/attendance/me/error-reports?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}`)).status).toBe(200);
      // ...but never anyone else's, nor the register.
      const otherDay = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { employeeId: other.employeeId } });
      expect((await payrollClient.get(`/api/attendance/days/${otherDay.id}`)).status).toBe(404);
      expect((await payrollClient.get(`/api/attendance/days?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}`)).status).toBe(403);
      expect((await payrollClient.get(`/api/attendance/me/days?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}&employeeId=${other.employeeId}`)).status).toBe(404);

      // A customised HR Admin role holding attendance:regularize at `all` (Acme, 2026-12-09) gains nothing over `self`.
      const hrRole = org.tenant.roleIds.hr_admin;
      await ownerPrisma.roleGrant.updateMany({ where: { roleId: hrRole, permission: "attendance:regularize" }, data: { scope: "all" } });
      const smuggled = await org.hrClient.post<ErrorBody>("/api/attendance/me/regularizations",
        { employeeId: other.employeeId, date: YESTERDAY_IST, kind: "missing_out", reason: "For someone else", requestedOutLocal: `${YESTERDAY_IST}T18:30` });
      expect(smuggled.status, smuggled.text).toBe(400);
      const ownRequest = await other.client.post<{ id: string }>("/api/attendance/me/regularizations",
        { date: YESTERDAY_IST, kind: "missing_out", reason: "Forgot to clock out", requestedOutLocal: `${YESTERDAY_IST}T18:30` });
      expect(ownRequest.status, ownRequest.text).toBe(201);
      expect((await org.hrClient.post(`/api/attendance/me/regularizations/${ownRequest.body.id}/withdraw`, {})).status).toBe(404);
      expect(await ownerPrisma.attendanceRegularization.count({ where: { tenantId: org.tenant.id, employeeId: other.employeeId } })).toBe(1);

      // And the role editor no longer accepts a wider scope for a personal self-service key.
      const widen = await org.adminClient.request<ErrorBody>("PATCH", `/api/settings/roles/${org.tenant.roleIds.employee}/grants`,
        { body: { grants: [{ permission: "attendance:regularize", scope: "all" }], reason: "Parity check" } });
      expect(widen.status, widen.text).toBe(400);
    });
  });

  describe("Live attendance — provisional, scoped, read-only", () => {
    it("shows HR today's raw punches as provisional, writes no attendance day, and refuses an employee", async () => {
      const org = await setupOrganisation();
      const person = await employeeIn(org.tenant);
      const idle = await employeeIn(org.tenant);
      const punch = await person.client.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() });
      expect(punch.status, punch.text).toBeLessThan(300);
      const daysBefore = await ownerPrisma.attendanceDay.count({ where: { tenantId: org.tenant.id } });

      type LiveBody = { provisional: boolean; date: string; total: number; items: { employeeId: string; activity: string; punchCount: number; configured: boolean;
        provisional: boolean; shift: { name: string } | null; clockInAt: string | null; workMinutes: number }[] };
      const live = await org.hrClient.get<LiveBody>("/api/attendance/live");
      expect(live.status, live.text).toBe(200);
      expect(live.body.provisional).toBe(true);
      expect(live.body.date).toBe(TODAY_IST);
      // Rows are paged; the summary counts everyone in reach from today's raw punches.
      expect(live.body).toMatchObject({ total: live.body.items.length, page: 1, pageSize: 50,
        summary: { employees: live.body.items.length, clockedIn: 1, notClockedIn: live.body.items.length - 1 } });
      expect((await org.hrClient.get("/api/attendance/live?page=0")).status).toBe(400);
      // The same reading the employee sees on My Attendance: their shift, clock-in time and the evaluated live state.
      const mineLive = live.body.items.find((item) => item.employeeId === person.employeeId)!;
      expect(mineLive).toMatchObject({ activity: "clocked_in", punchCount: 1, configured: true, provisional: true, shift: { name: "General 09:30-18:30" } });
      expect(mineLive.clockInAt).not.toBeNull();
      expect(live.body.items.find((item) => item.employeeId === idle.employeeId)).toMatchObject({ activity: "not_clocked_in", punchCount: 0 });
      expect(await ownerPrisma.attendanceDay.count({ where: { tenantId: org.tenant.id } })).toBe(daysBefore);

      // An employee reads only their own attendance; the live view of others needs attendance:read beyond self.
      const own = await person.client.get<{ items: { employeeId: string }[] }>("/api/attendance/live");
      expect(own.status, own.text).toBe(200);
      expect(own.body.items.map((item) => item.employeeId)).toEqual([person.employeeId]);
      // Filter choices come from master data even before anything is processed.
      const options = await org.hrClient.get<{ employees: { id: string }[]; legalEntities: { id: string }[] }>(`/api/attendance/filter-options?from=${TODAY_IST}&to=${TODAY_IST}`);
      expect(options.status, options.text).toBe(200);
      expect(options.body.employees.map((item) => item.id)).toEqual(expect.arrayContaining([person.employeeId, idle.employeeId]));
      expect(options.body.legalEntities.map((item) => item.id)).toContain(org.tenant.legalEntityId);
    });
  });

  describe("W-2 end to end — missing punch, manager visibility, regularization, recalculation", () => {
    it("moves one employee's missing clock-out from exception to approved regularization to a recomputed day", async () => {
      const org = await setupOrganisation();
      const managerEmployee = await createEmployee(org.tenant);
      const manager = (await createUser(org.tenant, Role.Manager, { employee: managerEmployee, templates: ["manager"] })).user;
      const managerClient = createClient(server.baseUrl, tokenFor(manager));
      const member = await createEmployee(org.tenant, { managerId: managerEmployee.id });
      const memberUser = (await createUser(org.tenant, Role.Employee, { employee: member })).user;
      const memberClient = createClient(server.baseUrl, tokenFor(memberUser));
      const outsider = await employeeIn(org.tenant);
      // Yesterday: clocked in at 09:35 IST (04:05Z) and never clocked out.
      await ownerPrisma.punchLog.create({ data: { tenantId: org.tenant.id, employeeId: member.id, source: "web", direction: "in",
        punchedAt: new Date(`${YESTERDAY_IST}T04:05:00Z`), idempotencyKey: randomUUID() } });

      // Today, live: the manager sees their team member (and not someone outside the team) as soon as they clock in.
      expect((await memberClient.post("/api/attendance/punches", { kind: "in", idempotencyKey: randomUUID() })).status).toBe(201);
      const live = await managerClient.get<{ items: { employeeId: string; activity: string }[] }>("/api/attendance/live");
      expect(live.status, live.text).toBe(200);
      expect(live.body.items.find((item) => item.employeeId === member.id)?.activity).toBe("clocked_in");
      expect(live.body.items.map((item) => item.employeeId)).not.toContain(outsider.employeeId);

      await inTenant(org.tenant.id, () => runAttendanceProcess({ from: YESTERDAY_IST, to: YESTERDAY_IST, reason: "reprocess", actorUserId: org.hr.id }));
      const day = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { employeeId: member.id, date: new Date(`${YESTERDAY_IST}T00:00:00Z`) } });
      expect(day.status).toBe("missing_punch");

      type Exceptions = { items: { employeeId: string; type: string; owner: string; state: string; nextAction: string; href: string }[] };
      const exceptionsFor = async (client: Client) => {
        const response = await client.get<Exceptions>(`/api/attendance/exceptions?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}`);
        expect(response.status, response.text).toBe(200);
        return response.body.items.filter((item) => item.employeeId === member.id && item.type === "missing_punch");
      };
      expect(await exceptionsFor(managerClient)).toMatchObject([{ owner: "Employee", state: "open", nextAction: "Regularize" }]);

      // NT-07: one morning notice for the missing punch; a rerun sends nothing more.
      const { sendMissingPunchNotices } = await import("../modules/attendance/missing-punch-notice.js");
      const nextMorning = new Date(`${TODAY_IST}T05:00:00Z`);
      expect((await inTenant(org.tenant.id, () => sendMissingPunchNotices(nextMorning))).sent).toBeGreaterThanOrEqual(1);
      expect((await inTenant(org.tenant.id, () => sendMissingPunchNotices(nextMorning))).sent).toBe(0);
      expect(await ownerPrisma.notification.count({ where: { tenantId: org.tenant.id, userId: memberUser.id, type: "NT-07" } })).toBe(1);

      const submitted = await memberClient.post<{ id: string; approvalRequestId: string }>("/api/attendance/me/regularizations",
        { date: YESTERDAY_IST, kind: "missing_out", reason: "Forgot to clock out", requestedOutLocal: `${YESTERDAY_IST}T18:30` });
      expect(submitted.status, submitted.text).toBe(201);
      // Pending: still an exception, now waiting on the approver.
      expect(await exceptionsFor(managerClient)).toMatchObject([{ owner: "Approver", state: "regularization pending" }]);
      // Someone outside the requester's line cannot decide; rejection without a comment is refused.
      const outsiderManager = (await createUser(org.tenant, Role.Manager, { employee: await createEmployee(org.tenant), templates: ["manager"] })).user;
      expect((await createClient(server.baseUrl, tokenFor(outsiderManager)).post(`/api/approvals/${submitted.body.approvalRequestId}/approve`, {})).status).toBeGreaterThanOrEqual(403);
      expect((await managerClient.post(`/api/approvals/${submitted.body.approvalRequestId}/reject`, {})).status).toBe(400);

      const approved = await managerClient.post(`/api/approvals/${submitted.body.approvalRequestId}/approve`, {});
      expect(approved.status, approved.text).toBe(200);
      expect((await ownerPrisma.attendanceRegularization.findUniqueOrThrow({ where: { id: submitted.body.id } })).status).toBe("approved");
      expect(await ownerPrisma.job.count({ where: { tenantId: org.tenant.id, type: "attendance.process", idempotencyKey: { endsWith: `regularization:${submitted.body.id}` } } })).toBe(1);
      // Approved but not yet recalculated: the exception stays, saying what it waits for.
      expect(await exceptionsFor(org.hrClient)).toMatchObject([{ state: "approved, awaiting recalculation" }]);
      // NT-04 tells the requester.
      expect(await ownerPrisma.notification.count({ where: { tenantId: org.tenant.id, userId: memberUser.id, type: "NT-04" } })).toBe(1);

      await inTenant(org.tenant.id, () => runAttendanceProcess({ from: YESTERDAY_IST, to: YESTERDAY_IST, employeeIds: [member.id], reason: "regularization" }));
      const recomputed = await ownerPrisma.attendanceDay.findUniqueOrThrow({ where: { id: day.id } });
      expect(["present", "late"]).toContain(recomputed.status);
      expect(recomputed.flags).toContain("regularization_approved");
      expect(await ownerPrisma.attendanceDayRevision.count({ where: { dayId: day.id, reason: "regularization" } })).toBe(1);
      expect(await exceptionsFor(managerClient)).toEqual([]);
      // The employee and HR see the same recomputed day.
      const own = await memberClient.get<{ items: { id: string; status: string }[] }>(`/api/attendance/me/days?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}`);
      expect(own.body.items.find((item) => item.id === day.id)?.status).toBe(recomputed.status);
      const register = await org.hrClient.get<{ items: { id: string; status: string }[]; timezone: string }>(`/api/attendance/days?from=${YESTERDAY_IST}&to=${YESTERDAY_IST}&employeeId=${member.id}`);
      expect(register.body).toMatchObject({ timezone: "Asia/Kolkata", items: [{ id: day.id, status: recomputed.status }] });
      // A manager cannot correct attendance.
      expect((await managerClient.request("PATCH", `/api/attendance/days/${day.id}`, { body: { status: "present", reason: "Manager" } })).status).toBe(403);
    });

    it("refuses a regularization when the company has no approval chain, with a clear message, and publishes none", async () => {
      const org = await setupOrganisation();
      await ownerPrisma.approvalChain.deleteMany({ where: { tenantId: org.tenant.id, requestType: "regularization" } });
      const person = await employeeIn(org.tenant);
      const refused = await person.client.post<ErrorBody>("/api/attendance/me/regularizations",
        { date: YESTERDAY_IST, kind: "missing_out", reason: "Forgot", requestedOutLocal: `${YESTERDAY_IST}T18:30` });
      expect(refused.status, refused.text).toBe(409);
      expect(refused.body.error.message).toMatch(/No approval chain/);
      expect(await ownerPrisma.approvalChain.count({ where: { tenantId: org.tenant.id, requestType: "regularization" } })).toBe(0);
    });
  });

  describe("Spec 56 — period lock, frozen baseline, override and reopen", () => {
    it("locks a processed period, freezes its baseline, records an override against it, and voids it on reopen", async () => {
      const org = await setupOrganisation();
      const person = await employeeIn(org.tenant);
      const payroll = (await createUser(org.tenant, Role.Employee, { templates: ["payroll_admin"] })).user;
      const payrollClient = createClient(server.baseUrl, tokenFor(payroll));
      await inTenant(org.tenant.id, () => runAttendanceProcess({ from: "2025-03-01", to: "2025-03-31", reason: "reprocess", actorUserId: org.hr.id }));

      const checklist = await org.hrClient.get<{ period: { start: string; end: string }; counts: { unprocessed: number; absences: number } }>(
        `/api/attendance/lock/checklist?legalEntityId=${org.tenant.legalEntityId}&onDate=2025-03-15`);
      expect(checklist.status, checklist.text).toBe(200);
      expect(checklist.body.period).toMatchObject({ start: "2025-03-01", end: "2025-03-31", plannedLockDate: "2025-04-05" });
      expect(checklist.body.counts.unprocessed).toBe(0);

      const acknowledgements = { acknowledgeUnreviewed: true, acknowledgePendingRequests: true, acknowledgePendingLeave: true, acknowledgePinned: true };
      if (checklist.body.counts.absences > 0) {
        const unacknowledged = await org.hrClient.post<ErrorBody>("/api/attendance/lock",
          { legalEntityId: org.tenant.legalEntityId, onDate: "2025-03-15", ...acknowledgements, acknowledgeAbsences: false, reason: "Close March" });
        expect(unacknowledged.status, unacknowledged.text).toBe(409);
      }
      expect((await person.client.post("/api/attendance/lock",
        { legalEntityId: org.tenant.legalEntityId, onDate: "2025-03-15", ...acknowledgements, acknowledgeAbsences: true, reason: "Not mine to lock" })).status).toBe(403);
      const lock = await org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock",
        { legalEntityId: org.tenant.legalEntityId, onDate: "2025-03-15", ...acknowledgements, acknowledgeAbsences: true, reason: "Close March" });
      expect(lock.status, lock.text).toBe(201);
      expect(lock.body.finalizedDays).toBeGreaterThan(0);
      expect(await ownerPrisma.attendanceLockDay.count({ where: { periodLockId: lock.body.id } })).toBe(lock.body.finalizedDays);
      expect((await org.hrClient.post<ErrorBody>("/api/attendance/lock",
        { legalEntityId: org.tenant.legalEntityId, onDate: "2025-03-20", ...acknowledgements, acknowledgeAbsences: true, reason: "Twice" })).status).toBe(409);

      const day = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { employeeId: person.employeeId, date: new Date("2025-03-12T00:00:00Z") } });
      const baseline = await ownerPrisma.attendanceLockDay.findFirstOrThrow({ where: { periodLockId: lock.body.id, attendanceDayId: day.id } });
      // A locked day refuses an ordinary correction; only the lock holder's override changes it.
      expect((await org.hrClient.request<ErrorBody>("PATCH", `/api/attendance/days/${day.id}`, { body: { status: "present", reason: "Too late" } })).status).toBe(409);

      const override = await org.hrClient.post<{ adjustmentId: string }>(`/api/attendance/days/${day.id}/override`,
        { status: "present", payableFraction: 1, reason: "Approved on-duty after lock" });
      expect(override.status, override.text).toBe(200);
      const adjustment = await ownerPrisma.postLockAdjustment.findUniqueOrThrow({ where: { id: override.body.adjustmentId } });
      expect(adjustment).toMatchObject({ status: "queued", beforePayableFraction: baseline.payableFraction, afterPayableFraction: 1,
        payableDelta: 1 - baseline.payableFraction, beforeStatus: baseline.status, afterStatus: "present" });
      // A second override replaces the same adjustment, still measured from the frozen baseline.
      const second = await org.hrClient.post<{ adjustmentId: string }>(`/api/attendance/days/${day.id}/override`,
        { status: "half_day", payableFraction: 0.5, reason: "Half day on-duty" });
      expect(second.body.adjustmentId).toBe(adjustment.id);
      expect((await ownerPrisma.postLockAdjustment.findUniqueOrThrow({ where: { id: adjustment.id } })).payableDelta).toBe(0.5 - baseline.payableFraction);
      expect((await org.hrClient.post<ErrorBody>(`/api/attendance/days/${day.id}/override`,
        { status: "half_day", payableFraction: 0.5, reason: "No change" })).status).toBe(409);

      // Payroll reads the locked view; HR Admin does not hold attendance:read-locked.
      const adjustments = await payrollClient.get<{ items: { id: string }[] }>("/api/attendance/locked/adjustments?from=2025-03-01&to=2025-03-31");
      expect(adjustments.status, adjustments.text).toBe(200);
      expect(adjustments.body.items.map((item) => item.id)).toContain(adjustment.id);
      expect((await org.hrClient.get("/api/attendance/locked/days?from=2025-03-01&to=2025-03-31")).status).toBe(403);

      // The database keeps the baseline append-only and the adjustment's "before" side immutable, whoever asks.
      await expect(ownerPrisma.$executeRaw`UPDATE "AttendanceLockDay" SET "payableFraction" = 1 WHERE "id" = ${baseline.id}`).rejects.toThrow();
      await expect(ownerPrisma.$executeRaw`DELETE FROM "AttendanceLockDay" WHERE "id" = ${baseline.id}`).rejects.toThrow();
      await expect(ownerPrisma.$executeRaw`UPDATE "PostLockAdjustment" SET "beforePayableFraction" = 0.25 WHERE "id" = ${adjustment.id}`).rejects.toThrow();

      const reopened = await org.hrClient.post<{ voidedAdjustments: number }>(`/api/attendance/lock/${lock.body.id}/reopen`, { reason: "Payroll found an error" });
      expect(reopened.status, reopened.text).toBe(200);
      expect(reopened.body.voidedAdjustments).toBe(1);
      expect((await ownerPrisma.postLockAdjustment.findUniqueOrThrow({ where: { id: adjustment.id } })).status).toBe("voided_on_reopen");
      expect((await org.hrClient.post<ErrorBody>(`/api/attendance/lock/${lock.body.id}/reopen`, { reason: "Twice" })).status).toBe(409);
      // A voided adjustment can never be revived.
      await expect(ownerPrisma.$executeRaw`UPDATE "PostLockAdjustment" SET "status" = 'queued' WHERE "id" = ${adjustment.id}`).rejects.toThrow();
      // Reopened: ordinary correction works again and override no longer applies.
      expect((await org.hrClient.request("PATCH", `/api/attendance/days/${day.id}`, { body: { status: "present", reason: "Corrected after reopen" } })).status).toBe(200);
      expect((await org.hrClient.post<ErrorBody>(`/api/attendance/days/${day.id}/override`, { status: "absent", payableFraction: 0, reason: "Not locked" })).status).toBe(409);

      const written = (await actions(org.tenant.id)).map((row) => row.action);
      expect(written).toEqual(expect.arrayContaining(["attendance.period.lock", "attendance.period.override", "attendance.period.reopen"]));
      expect(written.filter((action) => action === "attendance.period.override")).toHaveLength(2);
    });
  });

  // Focused lock-integrity regressions (Spec 56): concurrency, rollback, reopen/relock history and the frozen baseline.
  describe("Spec 56 — lock integrity: concurrency, rollback, reopen and frozen history", () => {
    type Org = Awaited<ReturnType<typeof setupOrganisation>>;
    const MARCH = { from: "2025-03-01", to: "2025-03-31" };
    const lockBody = (org: Org, onDate = "2025-03-15") => ({ legalEntityId: org.tenant.legalEntityId, onDate,
      acknowledgeUnreviewed: true, acknowledgePendingRequests: true, acknowledgePendingLeave: true, acknowledgePinned: true,
      acknowledgeAbsences: true, reason: "Close March" });
    const periodSnapshot = async (tenantId: string, lockId: string) => ({
      lockDays: await ownerPrisma.attendanceLockDay.findMany({ where: { periodLockId: lockId }, orderBy: { id: "asc" } }),
      days: await ownerPrisma.attendanceDay.findMany({ where: { tenantId, date: { gte: new Date(`${MARCH.from}T00:00:00Z`), lte: new Date(`${MARCH.to}T00:00:00Z`) } },
        orderBy: { id: "asc" } }),
      revisions: await ownerPrisma.attendanceDayRevision.count({ where: { tenantId } }),
    });
    const processMarch = (org: Org) => inTenant(org.tenant.id, () => runAttendanceProcess({ ...MARCH, reason: "reprocess", actorUserId: org.hr.id }));

    it("two concurrent lock requests for one period: exactly one lock and one audit row are written, the other is refused", async () => {
      const org = await setupOrganisation();
      await employeeIn(org.tenant);
      await processMarch(org);

      const [first, second] = await Promise.all([
        org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org, "2025-03-15")),
        org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org, "2025-03-20")),
      ]);
      expect([first.status, second.status].sort()).toEqual([201, 409]);
      const created = first.status === 201 ? first : second;

      expect(await ownerPrisma.periodLock.count({ where: { tenantId: org.tenant.id, kind: "attendance", reopenedAt: null } })).toBe(1);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: org.tenant.id, action: "attendance.period.lock" } })).toBe(1);
      expect(await ownerPrisma.attendanceLockDay.count({ where: { periodLockId: created.body.id } })).toBe(created.body.finalizedDays);
    });

    it("a period being processed while it is locked lands either before the frozen baseline or not at all, never after it", async () => {
      const org = await setupOrganisation();
      const person = await employeeIn(org.tenant);
      // Days 1-15 are processed up front; days 16-31 are recomputed concurrently with the lock request.
      await inTenant(org.tenant.id, () => runAttendanceProcess({ from: "2025-03-01", to: "2025-03-15", reason: "reprocess", actorUserId: org.hr.id }));

      const [lock, recompute] = await Promise.all([
        org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org)),
        inTenant(org.tenant.id, () => runAttendanceProcess({ from: "2025-03-16", to: "2025-03-31", reason: "reprocess", actorUserId: org.hr.id })),
      ]);
      expect(recompute).toBeDefined();
      // Unprocessed days refuse the lock; a lock that wins makes the later recomputation a no-op for the locked days.
      expect([201, 409]).toContain(lock.status);
      if (lock.status === 409) {
        expect(await ownerPrisma.periodLock.count({ where: { tenantId: org.tenant.id, kind: "attendance" } })).toBe(0);
        expect(await ownerPrisma.attendanceLockDay.count({ where: { tenantId: org.tenant.id } })).toBe(0);
        return;
      }
      const baselines = await ownerPrisma.attendanceLockDay.findMany({ where: { periodLockId: lock.body.id } });
      expect(baselines.length).toBe(lock.body.finalizedDays);
      for (const baseline of baselines) {
        const day = await ownerPrisma.attendanceDay.findUniqueOrThrow({ where: { id: baseline.attendanceDayId } });
        expect(day.status, `day ${day.id}`).toBe(baseline.status);
        expect(Number(day.payableFraction), `day ${day.id}`).toBe(Number(baseline.payableFraction));
        expect(day.employeeId).toBe(person.employeeId);
      }
    });

    it.each(["on-insert", "at-commit"] as const)("a lock whose audit write fails (%s) rolls back completely and can be retried", async (injection) => {
      const org = await setupOrganisation();
      await employeeIn(org.tenant);
      await processMarch(org);

      let failedStatus = 0;
      await withFailingAudit(org.hr.id, injection, async () => {
        failedStatus = (await org.hrClient.post("/api/attendance/lock", lockBody(org))).status;
      });
      expect(failedStatus).toBeGreaterThanOrEqual(500);
      expect(await ownerPrisma.periodLock.count({ where: { tenantId: org.tenant.id, kind: "attendance" } })).toBe(0);
      expect(await ownerPrisma.attendanceLockDay.count({ where: { tenantId: org.tenant.id } })).toBe(0);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: org.tenant.id, action: "attendance.period.lock" } })).toBe(0);

      const retry = await org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org));
      expect(retry.status, retry.text).toBe(201);
      expect(await ownerPrisma.attendanceLockDay.count({ where: { periodLockId: retry.body.id } })).toBe(retry.body.finalizedDays);
    });

    it("reopen then relock keeps both locks, both frozen baselines and the reopen reason; the first baseline is never altered", async () => {
      const org = await setupOrganisation();
      await employeeIn(org.tenant);
      await processMarch(org);

      const first = await org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org));
      expect(first.status, first.text).toBe(201);
      const firstRowsBefore = await ownerPrisma.attendanceLockDay.findMany({ where: { periodLockId: first.body.id }, orderBy: { id: "asc" } });

      const reopened = await org.hrClient.post<{ voidedAdjustments: number }>(`/api/attendance/lock/${first.body.id}/reopen`, { reason: "Payroll found an error" });
      expect(reopened.status, reopened.text).toBe(200);
      expect((await ownerPrisma.periodLock.findUniqueOrThrow({ where: { id: first.body.id } })).reopenReason).toBe("Payroll found an error");
      expect((await org.hrClient.post<ErrorBody>(`/api/attendance/lock/${first.body.id}/reopen`, { reason: "Twice" })).status).toBe(409);

      const second = await org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org));
      expect(second.status, second.text).toBe(201);
      expect(second.body.id).not.toBe(first.body.id);
      expect(second.body.finalizedDays).toBe(first.body.finalizedDays);

      const view = await org.hrClient.get<{ activeLockId: string | null; history: { id: string; reopenedAt: string | null }[] }>(
        `/api/attendance/lock/checklist?legalEntityId=${org.tenant.legalEntityId}&onDate=2025-03-15`);
      expect(view.status, view.text).toBe(200);
      expect(view.body.activeLockId).toBe(second.body.id);
      expect(view.body.history.map((row) => row.id).sort()).toEqual([first.body.id, second.body.id].sort());
      expect(view.body.history.find((row) => row.id === first.body.id)?.reopenedAt).not.toBeNull();
      expect(view.body.history.find((row) => row.id === second.body.id)?.reopenedAt).toBeNull();

      expect(await ownerPrisma.attendanceLockDay.findMany({ where: { periodLockId: first.body.id }, orderBy: { id: "asc" } })).toEqual(firstRowsBefore);
      expect(await ownerPrisma.attendanceLockDay.count({ where: { periodLockId: second.body.id } })).toBe(second.body.finalizedDays);
      const written = (await actions(org.tenant.id)).map((row) => row.action);
      expect(written.filter((action) => action === "attendance.period.lock")).toHaveLength(2);
      expect(written.filter((action) => action === "attendance.period.reopen")).toHaveLength(1);
    });

    it("after a lock, reprocessing the period and overriding a day change no frozen baseline and no locked day", async () => {
      const org = await setupOrganisation();
      const person = await employeeIn(org.tenant);
      await processMarch(org);
      const lock = await org.hrClient.post<{ id: string; finalizedDays: number }>("/api/attendance/lock", lockBody(org));
      expect(lock.status, lock.text).toBe(201);
      const before = await periodSnapshot(org.tenant.id, lock.body.id);
      expect(before.lockDays.length).toBeGreaterThan(0);

      await processMarch(org);
      const day = await ownerPrisma.attendanceDay.findFirstOrThrow({ where: { employeeId: person.employeeId, date: new Date("2025-03-12T00:00:00Z") } });
      const override = await org.hrClient.post(`/api/attendance/days/${day.id}/override`, { status: "present", payableFraction: 1, reason: "Approved on-duty after lock" });
      expect(override.status, override.text).toBe(200);

      const after = await periodSnapshot(org.tenant.id, lock.body.id);
      expect(after.lockDays).toEqual(before.lockDays);
      expect(after.days.filter((row) => row.id !== day.id)).toEqual(before.days.filter((row) => row.id !== day.id));
      // The override writes exactly its own revision; the reprocess of the locked period wrote none.
      expect(after.revisions).toBe(before.revisions + 1);
      expect(await ownerPrisma.attendanceDayRevision.count({ where: { tenantId: org.tenant.id, dayId: day.id } })).toBeGreaterThan(0);
    });
  });
});
