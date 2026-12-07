// Spec 49 (ESS, "My shift & roster"): the employee's own read at GET /api/roster/me against real Postgres. Covers: a plain
// employee with no roster permission reads their own assignment; each employee sees only their own shift; a branch/company
// default; a rotation (its name, and two off days in a 5-on/2-off week); a one-day roster change (adjusted, day off); an
// upcoming change only when one is set; the week and month views; a login with no employee record (403); no session (401);
// a malformed date (400); and that no shift code, id or policy version is ever returned.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const ZONE = "Asia/Kolkata";
const TODAY = todayInTimeZone(ZONE);
const S = "/api/shifts";
const R = "/api/roster";
const ME = `${R}/me`;
const H = "/api/holidays";

type MyDay = { date: string; status: string; shift: { name: string; kind: string } | null; timing: { startTime: string; endTime: string; crossesMidnight: boolean } | null; rotationName: string | null; adjusted: boolean; holiday: { kind: string; name: string } | null };
type MyRoster = {
  today: string; view: string; from: string; to: string;
  current: { source: string; kind: string; name: string; rotation: { name: string; cycleDays: number; todayStatus: string } | null; timing: { startTime: string; endTime: string; crossesMidnight: boolean } | null; workingMinutes: number | null; breakMinutes: number | null; effectiveFrom: string; effectiveTo: string | null } | null;
  upcoming: { effectiveFrom: string; kind: string; name: string; timing: unknown } | null;
  days: MyDay[];
};
type ErrorBody = { error: { code: string; message: string } };

const DAY_CODE = "MYDAYX";
const NIGHT_CODE = "MYNIGHTX";
const GENERAL_CODE = "MYGENX";

const shiftBody = (code: string, name: string, overrides: Record<string, unknown> = {}) => ({
  code, name, kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, ...overrides,
});

let server: TestServer;
let tenant: TestTenant;
let hr: ApiClient;
let employeeA: { id: string; client: ApiClient }; // Day shift from 2024
let employeeB: { id: string; client: ApiClient }; // Night shift, open-ended
let employeeC: { id: string; client: ApiClient }; // a rotation, 5 days on and 2 off
let employeeD: { id: string; client: ApiClient }; // nothing assigned: the company default
let employeeE: { id: string; client: ApiClient }; // Day shift until a date, then Night shift
let noRecord: ApiClient;
let rotationName: string;

const employeeLogin = async (name: string) => {
  const employee = await createEmployee(tenant, { name: `${name} ${tenant.marker}` });
  const { user } = await createUser(tenant, Role.Employee, { employee });
  return { id: employee.id, client: createClient(server.baseUrl, tokenFor(user)) };
};

beforeAll(async () => {
  registerJobHandlers();
  server = await startTestServer();
  tenant = await createTenant({ timezone: ZONE });
  const { user: hrUser } = await createUser(tenant, Role.Hr);
  hr = createClient(server.baseUrl, tokenFor(hrUser));

  const day = (await hr.post<{ shift: { id: string } }>(S, shiftBody(DAY_CODE, "Day shift"))).body.shift.id;
  const night = (await hr.post<{ shift: { id: string } }>(S, shiftBody(NIGHT_CODE, "Night shift", { startTime: "22:00", endTime: "06:00", scheduledBreakMinutes: 0 }))).body.shift.id;
  const general = (await hr.post<{ shift: { id: string } }>(S, shiftBody(GENERAL_CODE, "General shift", { startTime: "10:00", endTime: "19:00" }))).body.shift.id;

  rotationName = `Five and two ${tenant.marker}`;
  const rotation = await hr.post<{ id: string }>(`${S}/rotations`, { name: rotationName, anchorDate: "2024-01-01", steps: [{ shiftId: day, days: 5 }, { shiftId: null, days: 2 }] });
  expect(rotation.status, rotation.text).toBe(201);
  expect((await hr.post(`${S}/rotations/${rotation.body.id}/publish`)).status).toBe(200);

  employeeA = await employeeLogin("Aarav");
  employeeB = await employeeLogin("Bina");
  employeeC = await employeeLogin("Chirag");
  employeeD = await employeeLogin("Dev");
  employeeE = await employeeLogin("Esha");
  const { user: bare } = await createUser(tenant, Role.Hr, { withEmployee: false });
  noRecord = createClient(server.baseUrl, tokenFor(bare));

  const assign = async (employeeId: string, body: Record<string, unknown>) => {
    const created = await hr.post(`${R}/assignments`, { employeeId, ...body });
    expect(created.status, created.text).toBe(201);
  };
  await assign(employeeA.id, { shiftId: day, effectiveFrom: "2024-01-01" });
  await assign(employeeB.id, { shiftId: night, effectiveFrom: "2024-01-01" });
  await assign(employeeC.id, { rotationPatternId: rotation.body.id, effectiveFrom: "2024-01-01" });
  await assign(employeeE.id, { shiftId: day, effectiveFrom: "2024-01-01", effectiveTo: addDaysToIso(TODAY, 10) });
  await assign(employeeE.id, { shiftId: night, effectiveFrom: addDaysToIso(TODAY, 11) });

  // The company default covers Dev, who has no assignment (no branch default is set in this tenant).
  expect((await hr.request("PUT", `${S}/defaults`, { body: { shiftId: general, effectiveFrom: "2024-01-01" } })).status).toBe(200);
});

afterAll(async () => {
  await server?.close();
  await cleanupCreated();
});

describe("Spec 49 ESS: my shift and roster", { timeout: 300_000 }, () => {
  it("a plain employee with no roster permission reads their own assigned shift", async () => {
    const res = await employeeA.client.get<MyRoster>(ME);
    expect(res.status, res.text).toBe(200);
    const body = res.body;
    expect(body.today).toBe(TODAY);
    expect(body.view).toBe("week");
    expect(body.current).toMatchObject({
      source: "assignment", kind: "fixed", name: "Day shift", rotation: null,
      timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false },
      workingMinutes: 480, breakMinutes: 60, effectiveFrom: "2024-01-01", effectiveTo: null,
    });
    expect(body.upcoming).toBeNull();
    expect(body.days).toHaveLength(7);
    expect(body.days.every((d) => d.shift?.name === "Day shift")).toBe(true);
  });

  it("returns names and clock times only: no shift code, shift id, version or policy detail", async () => {
    const text = (await employeeA.client.get<unknown>(ME)).text;
    expect(text).not.toContain(DAY_CODE);
    expect(text).not.toContain("shiftId");
    expect(text).not.toContain("versionId");
    expect(text).not.toContain("employeeId");
  });

  it("each employee sees only their own shift", async () => {
    const b = await employeeB.client.get<MyRoster>(ME);
    expect(b.body.current).toMatchObject({ name: "Night shift", timing: { startTime: "22:00", endTime: "06:00", crossesMidnight: true }, breakMinutes: 0, effectiveTo: null });
    expect(JSON.stringify(b.body)).not.toContain("Day shift");
    const a = await employeeA.client.get<MyRoster>(ME);
    expect(JSON.stringify(a.body)).not.toContain("Night shift");
  });

  it("a default applies when nothing is assigned to the employee", async () => {
    const res = await employeeD.client.get<MyRoster>(ME);
    expect(res.body.current).toMatchObject({ source: "default", kind: "fixed", name: "General shift", effectiveFrom: "2024-01-01", effectiveTo: null });
    expect(res.body.days.every((d) => d.shift?.name === "General shift")).toBe(true);
  });

  it("a rotation shows its name and the days of the cycle: two off days in a week of five on and two off", async () => {
    const res = await employeeC.client.get<MyRoster>(ME);
    expect(res.body.current).toMatchObject({ source: "assignment", kind: "rotation", name: rotationName, rotation: { name: rotationName, cycleDays: 7 } });
    expect(res.body.days.filter((d) => d.status === "off")).toHaveLength(2);
    expect(res.body.days.filter((d) => d.status === "scheduled")).toHaveLength(5);
    expect(res.body.days.every((d) => d.rotationName === rotationName)).toBe(true);
  });

  it("an upcoming change appears only when one is already set", async () => {
    const e = await employeeE.client.get<MyRoster>(ME);
    expect(e.body.current).toMatchObject({ name: "Day shift", effectiveTo: addDaysToIso(TODAY, 10) });
    expect(e.body.upcoming).toMatchObject({ effectiveFrom: addDaysToIso(TODAY, 11), kind: "fixed", name: "Night shift" });
    const a = await employeeA.client.get<MyRoster>(ME);
    expect(a.body.upcoming).toBeNull();
  });

  it("a one-day roster change shows as adjusted, and a day off has no shift", async () => {
    const onDate = addDaysToIso(TODAY, 2);
    const created = await hr.post(`${R}/overrides`, { employeeId: employeeA.id, date: onDate, off: true, reason: "Personal day" });
    expect(created.status, created.text).toBe(201);
    const res = await employeeA.client.get<MyRoster>(`${ME}?date=${onDate}`);
    const day = res.body.days.find((d) => d.date === onDate);
    expect(day).toMatchObject({ status: "off", shift: null, adjusted: true });
    const other = res.body.days.find((d) => d.date !== onDate && d.status === "scheduled");
    expect(other?.adjusted).toBe(false);
  });

  it("a published holiday shows on its date and the shift still stands", async () => {
    const created = await hr.post<{ item: { id: string } }>(`${H}/calendars`, { name: `Office calendar ${tenant.marker}`, year: Number(TODAY.slice(0, 4)) });
    expect(created.status, created.text).toBe(201);
    const holiday = await hr.post(`${H}/calendars/${created.body.item.id}/holidays`, { date: TODAY, name: "Office Holiday", kind: "mandatory" });
    expect(holiday.status, holiday.text).toBe(201);
    expect((await hr.post(`${H}/calendars/${created.body.item.id}/assignments`, { branchId: null })).status).toBe(201);
    expect((await hr.post(`${H}/calendars/${created.body.item.id}/publish`)).status).toBe(200);

    const res = await employeeA.client.get<MyRoster>(`${ME}?date=${TODAY}`);
    const day = res.body.days.find((d) => d.date === TODAY);
    expect(day).toMatchObject({ status: "scheduled", shift: { name: "Day shift" }, holiday: { kind: "holiday", name: "Office Holiday" } });
    const other = res.body.days.find((d) => d.date === addDaysToIso(TODAY, 1));
    expect(other?.holiday).toBeNull();
  });

  it("the month view covers the whole calendar month around the date", async () => {
    const res = await employeeA.client.get<MyRoster>(`${ME}?view=month&date=${TODAY}`);
    expect(res.body.view).toBe("month");
    const first = `${TODAY.slice(0, 8)}01`;
    expect(res.body.from).toBe(first);
    expect(res.body.days[0]?.date).toBe(first);
    expect(res.body.days.at(-1)?.date).toBe(res.body.to);
    expect(res.body.days.length).toBe(Number(res.body.to.slice(8)));
  });

  it("refuses a login with no employee record (403) and no session (401)", async () => {
    const bare = await noRecord.get<ErrorBody>(ME);
    expect(bare.status).toBe(403);
    const anonymous = await fetch(`${server.baseUrl}${ME}`);
    expect(anonymous.status).toBe(401);
  });

  it("refuses a malformed date with 400", async () => {
    const res = await employeeA.client.get<ErrorBody>(`${ME}?date=2026-13-45`);
    expect(res.status).toBe(400);
  });
});
