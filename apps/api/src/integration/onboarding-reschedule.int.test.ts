// Spec 46 §7 — rescheduling a pending or confirmed-but-not-yet-due joining (decision 46-21). Real Postgres, real app.
// The same employee, user and login survive; the authoritative date is the latest RECORDED join event; open tasks move
// with the joining; completed tasks keep their dates; a joined person is refused.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type JoinerDetailResponse } from "@hrms/shared";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const LONG_TEST_MS = 180_000;
const ONBOARDING = "/api/onboarding";
const iso = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

describe("spec 46 §7 — rescheduling a joining date", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;
  let hr: ApiClient;
  let otherHr: ApiClient;
  let employeeClient: ApiClient;
  let managerEmployeeId: string;
  let hrUserId: string;

  const client = (user: { id: string; tenantId: string | null; role: Role }) => createClient(server.baseUrl, tokenFor(user));
  const reschedule = (employeeId: string, joiningDate: string, reason = "Notice period extended", as: ApiClient = hr) =>
    as.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${employeeId}/reschedule`, { joiningDate, reason });

  const addEmployee = async (name: string, joinedAt: string): Promise<string> => {
    const response = await hr.post<{ item: { id: string } }>("/api/core-hr/employees", {
      name,
      email: `${name.toLowerCase().replaceAll(" ", ".")}.${tenant.marker}@test.example`,
      joinedAt,
      legalEntityId: tenant.legalEntityId,
      managerId: managerEmployeeId,
    });
    expect(response.status, response.text).toBe(201);
    return response.body.item.id;
  };
  const latestJoin = (employeeId: string) =>
    ownerPrisma.employmentEvent.findFirstOrThrow({ where: { employeeId, type: "join" }, orderBy: [{ createdAt: "desc" }, { effectiveDate: "desc" }] });
  const openTasks = (employeeId: string) => ownerPrisma.task.findMany({ where: { tenantId: tenant.id, subjectEmployeeId: employeeId, status: "open" } });

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ timezone: "UTC" });
    other = await createTenant({ timezone: "UTC" });
    today = todayInTimeZone("UTC");
    const hrUser = (await createUser(tenant, Role.Hr)).user;
    hrUserId = hrUser.id;
    hr = client(hrUser);
    managerEmployeeId = (await createUser(tenant, Role.Manager)).employee!.id;
    employeeClient = client((await createUser(tenant, Role.Employee)).user);
    otherHr = client((await createUser(other, Role.Hr)).user);
  }, LONG_TEST_MS);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("a pending joiner moves later: same employee, user and login; the join event, joinedAt and open tasks move; one notice each", async () => {
    const id = await addEmployee("Move Later", addDaysToIso(today, 10));
    const employee = await ownerPrisma.employee.findUniqueOrThrow({ where: { id } });
    const { user } = await createUser(tenant, Role.Employee, { employee });
    const loginBefore = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(iso((await openTasks(id))[0]!.dueDate)).toBe(addDaysToIso(today, 10));

    const response = await reschedule(id, addDaysToIso(today, 20));
    expect(response.status, response.text).toBe(200);
    expect(response.body.joiner.joiningDate).toBe(addDaysToIso(today, 20));

    // Same employee, same login and email.
    expect(await ownerPrisma.employee.count({ where: { id } })).toBe(1);
    const loginAfter = await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(loginAfter.email).toBe(loginBefore.email);
    expect(loginAfter.status).toBe(loginBefore.status);
    expect(await ownerPrisma.user.count({ where: { employeeId: id } })).toBe(1);
    // The authoritative date and the column agree; the join history keeps the original event.
    expect(iso((await latestJoin(id)).effectiveDate)).toBe(addDaysToIso(today, 20));
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id } })).joinedAt.toISOString().slice(0, 10)).toBe(addDaysToIso(today, 20));
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: id, type: "join" } })).toBe(2);
    // Every open task moved with the joining.
    for (const row of await openTasks(id)) expect(iso(row.dueDate)).toBe(addDaysToIso(today, 20));
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "joining.reschedule", recordId: id } })).toBe(1);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, type: "NT-19-RESCHEDULED", userId: user.id } })).toBe(1);

    // The joiner stays on the joining form until the new date, with the new date shown.
    const joinerApi = client(user);
    expect((await joinerApi.get<{ user: { joining?: { state: string; joiningDate: string } } }>("/api/auth/me")).body.user.joining).toEqual({
      state: "pre_joining",
      joiningDate: addDaysToIso(today, 20),
    });
  });

  it("moving to an EARLIER date is read as the new date, not the old later join event (decision 46-21)", async () => {
    const id = await addEmployee("Move Earlier", addDaysToIso(today, 15));
    expect((await reschedule(id, addDaysToIso(today, 25))).status).toBe(200);
    const earlier = await reschedule(id, addDaysToIso(today, 6));
    expect(earlier.status, earlier.text).toBe(200);
    expect(earlier.body.joiner.joiningDate).toBe(addDaysToIso(today, 6));
    expect(iso((await latestJoin(id)).effectiveDate)).toBe(addDaysToIso(today, 6));
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id } })).joinedAt.toISOString().slice(0, 10)).toBe(addDaysToIso(today, 6));
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: id, type: "join" } })).toBe(3);
    for (const row of await openTasks(id)) expect(iso(row.dueDate)).toBe(addDaysToIso(today, 6));
  });

  it("a confirmed joining moves: open tasks shift by the same days, reminders re-arm, completed tasks keep their dates", async () => {
    const id = await addEmployee("Move Confirmed", addDaysToIso(today, 10));
    expect((await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${id}/confirm`)).status).toBe(200);
    const tasks = await openTasks(id);
    expect(tasks.length).toBeGreaterThan(1);
    const [done, ...open] = tasks;
    await ownerPrisma.task.update({ where: { id: done!.id }, data: { status: "done", completedBy: hrUserId, completedAt: new Date() } });
    await ownerPrisma.task.update({ where: { id: open[0]!.id }, data: { reminderSentAt: new Date() } });

    const response = await reschedule(id, addDaysToIso(today, 15));
    expect(response.status, response.text).toBe(200);
    expect(response.body.joiner.status).toBe("confirmed");
    expect(iso((await ownerPrisma.task.findUniqueOrThrow({ where: { id: done!.id } })).dueDate)).toBe(addDaysToIso(today, 10));
    expect((await ownerPrisma.task.findUniqueOrThrow({ where: { id: done!.id } })).status).toBe("done");
    for (const row of open) {
      const after = await ownerPrisma.task.findUniqueOrThrow({ where: { id: row.id } });
      expect(iso(after.dueDate)).toBe(addDaysToIso(iso(row.dueDate)!, 5));
      expect(after.reminderSentAt).toBeNull();
    }
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "joining.reschedule", recordId: id } })).toBe(1);
  });

  it("refuses: the same date, a date not after today, a cancelled joining, a joined person, earlier history, another tenant, and no employee:write", async () => {
    const id = await addEmployee("Refused Moves", addDaysToIso(today, 12));
    const sameDate = await reschedule(id, addDaysToIso(today, 12));
    expect(sameDate.status).toBe(409);
    const notAfterToday = await reschedule(id, today);
    expect(notAfterToday.status).toBe(400);
    expect((notAfterToday.body as unknown as ErrorBody).error.field).toBe("joiningDate");

    // Earlier history: a transfer dated before the new joining date.
    await ownerPrisma.employmentEvent.create({
      data: { tenantId: tenant.id, employeeId: id, type: "transfer", effectiveDate: new Date(`${addDaysToIso(today, 3)}T00:00:00Z`), changes: {}, createdBy: "system", appliedAt: new Date() },
    });
    const history = await reschedule(id, addDaysToIso(today, 8));
    expect(history.status).toBe(409);
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: id, type: "join" } })).toBe(1);

    // Another tenant's HR cannot reach this joining at all.
    expect((await reschedule(id, addDaysToIso(today, 20), "Notice period extended", otherHr)).status).toBe(404);
    // An employee holds no onboarding:manage.
    expect((await reschedule(id, addDaysToIso(today, 20), "Notice period extended", employeeClient)).status).toBe(403);

    // Cancelled.
    const gone = await addEmployee("Cancelled First", addDaysToIso(today, 9));
    expect((await hr.post(`${ONBOARDING}/joiners/${gone}/cancel`, { reason: "Declined offer" })).status).toBe(200);
    const cancelled = await reschedule(gone, addDaysToIso(today, 20));
    expect(cancelled.status).toBe(409);
  });

  it("a joining whose date has come and that HR confirmed is a joined person: refused, and nothing changes", async () => {
    const id = await addEmployee("Already Joined", addDaysToIso(today, -2));
    await ownerPrisma.employeeJoining.create({ data: { tenantId: tenant.id, employeeId: id, status: "confirmed", createdBy: "system", confirmedBy: hrUserId, confirmedAt: new Date() } });
    const response = await reschedule(id, addDaysToIso(today, 20));
    expect(response.status, response.text).toBe(409);
    expect((response.body as unknown as ErrorBody).error.message).toMatch(/has joined/);
    expect(iso((await latestJoin(id)).effectiveDate)).toBe(addDaysToIso(today, -2));
  });
});
