// Spec 49 (multi-tenant isolation, PRD AC-01, PLT-007): two independent companies configure the shift module with different
// values, use identical shift codes and rotation names, and must never see or change each other's configuration.
// Covers: shift names/codes, start and end times, breaks (paid and unpaid), grace, fixed / overnight / flexible shifts,
// company and branch defaults, branch timezones (and DST), a rotation, an employee assignment, a one-day roster override,
// a bulk CSV assignment and the audit trail. Cross-tenant reads, writes, assignments and bulk uploads return 404 (or a
// per-row "not found"), and an employee role is refused (403).
// Holiday calendars are not exercised here: they have their own suite (holidays-routes.int.test.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { todayInTimeZone } from "../lib/dates.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestSession, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const ZONE_A = "Asia/Kolkata";
const ZONE_B = "America/New_York";
const Y = Number(todayInTimeZone(ZONE_A).slice(0, 4)) + 1;
const d = (monthDay: string): string => `${Y}-${monthDay}`;
const S = "/api/shifts";
const R = "/api/roster";

type ErrorBody = { error: { code: string; message: string; field?: string } };
type ShiftDetail = { shift: { id: string; code: string; current: { startTime: string; endTime: string; scheduledBreakMinutes: number; breakPaid: boolean } | null }; versions: unknown[] };
type Schedule = { status: string; source: string | null; startAt: string | null; endAt: string | null; shift: { id: string; code: string } | null };
type DefaultRow = { id: string; branchId: string | null; shiftCode: string; effectiveFrom: string; effectiveTo: string | null };
type Preview = { canConfirm: boolean; fingerprint: string; rows: { status: string; employeeCode: string | null; messages: string[] }[] };

let server: TestServer;

beforeAll(async () => {
  registerJobHandlers();
  server = await startTestServer();
});

afterAll(async () => {
  await server?.close();
  await cleanupCreated();
});

type Company = {
  tenant: TestTenant;
  hr: ApiClient;
  session: TestSession;
  shiftIds: Record<string, string>;
  branch: (name: string) => Promise<string>;
  shift: (code: string, body: Record<string, unknown>) => Promise<string>;
  schedule: (employeeId: string, date: string) => Promise<Schedule>;
  audit: (action: string) => Promise<number>;
};

const company = async (timezone: string): Promise<Company> => {
  const tenant = await createTenant({ timezone });
  const { user: hr } = await createUser(tenant, Role.Hr);
  const session = tokenFor(hr);
  const hrClient = createClient(server.baseUrl, session);
  return {
    tenant,
    hr: hrClient,
    session,
    shiftIds: {},
    branch: async (name) => (await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `${name} ${tenant.marker}`, timezone: null } })).id,
    shift: async (code, body) => {
      const created = await hrClient.post<ShiftDetail>(S, { code, name: `${code} ${tenant.marker}`, effectiveFrom: "2024-01-01", ...body });
      expect(created.status, created.text).toBe(201);
      return created.body.shift.id;
    },
    schedule: async (employeeId, date) => (await hrClient.get<Schedule>(`${R}/schedule?employeeId=${employeeId}&date=${date}`)).body,
    audit: (action) => ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action } }),
  };
};

describe("two independent companies (spec 49, AC-01)", { timeout: 300_000 }, () => {
  let a: Company;
  let b: Company;
  let aGeneral: string;
  let bGeneral: string;
  let aNight: string;
  let bFlex: string;
  let aEmployee: Awaited<ReturnType<typeof createEmployee>>;
  let bEmployee: Awaited<ReturnType<typeof createEmployee>>;

  beforeAll(async () => {
    a = await company(ZONE_A);
    b = await company(ZONE_B);
  });

  it("identical shift codes coexist with different names, times, breaks and paid/unpaid breaks", async () => {
    aGeneral = await a.shift("GEN", { kind: "fixed", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, breakPaid: false, graceInMinutes: 10 });
    bGeneral = await b.shift("GEN", { kind: "fixed", startTime: "08:00", endTime: "17:00", scheduledBreakMinutes: 45, breakPaid: true, graceInMinutes: 5 });
    aNight = await a.shift("NIGHT", { kind: "fixed", startTime: "22:00", endTime: "06:00", scheduledBreakMinutes: 30, breakPaid: false });
    bFlex = await b.shift("FLEX", { kind: "flexible", startTime: "08:00", endTime: "20:00", requiredMinutes: 480, scheduledBreakMinutes: 30, breakPaid: true });
    const duplicate = await a.hr.post<ErrorBody>(S, { code: "GEN", name: "Again", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60 });
    expect(duplicate.status).toBe(409);

    const aDetail = await a.hr.get<ShiftDetail>(`${S}/${aGeneral}`);
    const bDetail = await b.hr.get<ShiftDetail>(`${S}/${bGeneral}`);
    expect(aDetail.body.shift.code).toBe("GEN");
    expect(aDetail.body.shift.current).toMatchObject({ startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, breakPaid: false });
    expect(bDetail.body.shift.current).toMatchObject({ startTime: "08:00", endTime: "17:00", scheduledBreakMinutes: 45, breakPaid: true });
    const aList = await a.hr.get<{ items: { code: string }[] }>(S);
    expect(aList.body.items.map((item) => item.code).sort()).toEqual(["GEN", "NIGHT"]);
  });

  it("company defaults are per company: the same code gives each company its own hours and timezone", async () => {
    expect((await a.hr.request("PUT", `${S}/defaults`, { body: { shiftId: aGeneral, effectiveFrom: d("01-01") } })).status).toBe(200);
    expect((await b.hr.request("PUT", `${S}/defaults`, { body: { shiftId: bGeneral, effectiveFrom: d("01-01") } })).status).toBe(200);
    aEmployee = await createEmployee(a.tenant);
    bEmployee = await createEmployee(b.tenant);
    // 09:00 Asia/Kolkata = 03:30Z; 08:00 America/New_York in early March (EST) = 13:00Z.
    const aDay = await a.schedule(aEmployee.id, d("03-03"));
    const bDay = await b.schedule(bEmployee.id, d("03-03"));
    expect(aDay.shift?.code).toBe("GEN");
    expect(aDay.startAt).toBe(`${d("03-03")}T03:30:00.000Z`);
    expect(bDay.shift?.code).toBe("GEN");
    expect(bDay.startAt).toBe(`${d("03-03")}T13:00:00.000Z`);
  });

  it("changing company A's default from a date leaves company B's schedule untouched", async () => {
    expect((await a.hr.request("PUT", `${S}/defaults`, { body: { shiftId: aNight, effectiveFrom: d("06-01") } })).status).toBe(200);
    expect((await a.schedule(aEmployee.id, d("06-02"))).shift?.code).toBe("NIGHT");
    expect((await a.schedule(aEmployee.id, d("05-31"))).shift?.code).toBe("GEN");
    // Still 08:00 in New York in June (EDT = 12:00Z), on B's own unchanged default.
    const bJune = await b.schedule(bEmployee.id, d("06-02"));
    expect(bJune.shift?.code).toBe("GEN");
    expect(bJune.startAt).toBe(`${d("06-02")}T12:00:00.000Z`);
    expect(await b.audit("shift.default.set")).toBe(1);
    expect(await a.audit("shift.default.set")).toBe(2);
  });

  it("branch defaults and branch timezones apply only within their company", async () => {
    const pune = await a.branch("Pune");
    expect((await a.hr.request("PUT", `${S}/branch-timezones/${pune}`, { body: { timezone: "Asia/Dubai", effectiveFrom: d("01-01") } })).status).toBe(200);
    expect((await a.hr.request("PUT", `${S}/defaults`, { body: { branchId: pune, shiftId: aNight, effectiveFrom: d("01-01") } })).status).toBe(200);
    const inPune = await createEmployee(a.tenant, { branchId: pune });
    // NIGHT starts 22:00 Asia/Dubai (UTC+4) = 18:00Z the same day.
    const night = await a.schedule(inPune.id, d("03-03"));
    expect(night.shift?.code).toBe("NIGHT");
    expect(night.source).toBe("default");
    expect(night.startAt).toBe(`${d("03-03")}T18:00:00.000Z`);
    // Company B's employees have no branch of A's, so A's branch default and timezone never reach them.
    expect((await b.schedule(bEmployee.id, d("03-03"))).shift?.code).toBe("GEN");
    const bZones = await b.hr.get<{ items: { id: string; timezone: string | null }[] }>(`${S}/branch-timezones`);
    expect(bZones.body.items.every((zone) => zone.timezone === null)).toBe(true);
  });

  it("flexible shifts and rotations are configured per company, and a rotation name can repeat across companies", async () => {
    const flex = await b.hr.get<ShiftDetail>(`${S}/${bFlex}`);
    expect(flex.body.shift.current).toMatchObject({ startTime: "08:00", endTime: "20:00" });
    const body = { name: "Five two", anchorDate: d("01-04"), steps: [{ shiftId: aGeneral, days: 5 }, { shiftId: null, days: 2 }] };
    const aRotation = await a.hr.post<{ id: string }>(`${S}/rotations`, body);
    expect(aRotation.status, aRotation.text).toBe(201);
    const bRotation = await b.hr.post<{ id: string }>(`${S}/rotations`, { ...body, steps: [{ shiftId: bGeneral, days: 4 }, { shiftId: null, days: 3 }] });
    expect(bRotation.status, bRotation.text).toBe(201);
    expect((await a.hr.get<{ items: { id: string }[] }>(`${S}/rotations`)).body.items.map((item) => item.id)).not.toContain(bRotation.body.id);
    // A's rotation step cannot use B's shift.
    const borrowed = await a.hr.post<ErrorBody>(`${S}/rotations`, { ...body, name: "Borrowed", steps: [{ shiftId: bGeneral, days: 5 }, { shiftId: null, days: 2 }] });
    expect(borrowed.status).toBe(404);
  });

  it("assignments and one-day overrides are per company; cross-company targets are 404", async () => {
    const assigned = await a.hr.post<{ items: { shift: { id: string } | null }[] }>(`${R}/assignments`, { employeeId: aEmployee.id, shiftId: aNight, effectiveFrom: d("02-01") });
    expect(assigned.status, assigned.text).toBe(201);
    const override = await a.hr.post(`${R}/overrides`, { employeeId: aEmployee.id, date: d("03-03"), off: true, reason: "Company A cover" });
    expect(override.status, override.text).toBe(201);
    expect((await a.schedule(aEmployee.id, d("03-03"))).status).toBe("off");
    // B's employee is unaffected by A's assignment and override.
    expect((await b.schedule(bEmployee.id, d("03-03"))).status).toBe("scheduled");

    expect((await a.hr.post<ErrorBody>(`${R}/assignments`, { employeeId: bEmployee.id, shiftId: aNight, effectiveFrom: d("02-01") })).status).toBe(404);
    expect((await a.hr.post<ErrorBody>(`${R}/overrides`, { employeeId: bEmployee.id, date: d("03-03"), off: true, reason: "Not ours" })).status).toBe(404);
    expect((await a.hr.get<ErrorBody>(`${R}/schedule?employeeId=${bEmployee.id}&date=${d("03-03")}`)).status).toBe(404);
    expect((await a.hr.post<ErrorBody>(`${R}/assignments`, { employeeId: aEmployee.id, shiftId: bFlex, effectiveFrom: d("04-01") })).status).toBe(404);
    expect((await b.hr.get<{ items: unknown[] }>(`${R}/overrides?employeeId=${bEmployee.id}&from=${d("03-01")}&to=${d("03-31")}`)).body.items).toHaveLength(0);
  });

  it("cross-company reads and writes of shifts, defaults and branches are 404, and an employee role is refused", async () => {
    expect((await a.hr.get<ErrorBody>(`${S}/${bGeneral}`)).status).toBe(404);
    expect((await a.hr.get<ErrorBody>(`${S}/${bGeneral}/history`)).status).toBe(404);
    expect((await a.hr.post<ErrorBody>(`${S}/${bGeneral}/status`, { status: "inactive" })).status).toBe(404);
    expect((await a.hr.request<ErrorBody>("PUT", `${S}/defaults`, { body: { shiftId: bGeneral, effectiveFrom: d("07-01") } })).status).toBe(404);
    const bDefault = (await b.hr.get<{ items: DefaultRow[] }>(`${S}/defaults`)).body.items[0];
    expect(bDefault).toBeDefined();
    expect((await a.hr.request<ErrorBody>("PATCH", `${S}/defaults/${bDefault?.id}`, { body: { shiftId: aGeneral } })).status).toBe(404);
    expect((await a.hr.request<ErrorBody>("POST", `${S}/defaults/${bDefault?.id}/remove`, { body: { effectiveFrom: d("01-01") } })).status).toBe(404);
    const bBranch = await b.branch("Boston");
    expect((await a.hr.request<ErrorBody>("PUT", `${S}/branch-timezones/${bBranch}`, { body: { timezone: "Europe/Paris", effectiveFrom: d("01-01") } })).status).toBe(404);
    expect((await a.hr.post<ErrorBody>(`${S}/${aGeneral}/versions`, { effectiveFrom: d("08-01"), startTime: "10:00", endTime: "19:00", scheduledBreakMinutes: 60, breakPaid: false, changeReason: "A only" })).status).toBe(201);
    // Company B's GEN is unchanged by A's new version.
    expect((await b.hr.get<ShiftDetail>(`${S}/${bGeneral}`)).body.shift.current).toMatchObject({ startTime: "08:00", endTime: "17:00" });

    const { user: employee } = await createUser(a.tenant, Role.Employee);
    const asEmployee = createClient(server.baseUrl, tokenFor(employee));
    expect((await asEmployee.get(S)).status).toBe(403);
    expect((await asEmployee.request("PUT", `${S}/defaults`, { body: { shiftId: aGeneral, effectiveFrom: d("09-01") } })).status).toBe(403);
    expect((await asEmployee.post(`${R}/assignments`, { employeeId: aEmployee.id, shiftId: aNight, effectiveFrom: d("10-01") })).status).toBe(403);
  });

  it("a bulk CSV upload touches only its own company's employees and shifts", async () => {
    const csv = (rows: string[]) => ["employee_code,shift_code,rotation_name", ...rows].join("\n");
    const query = `effectiveFrom=${d("11-01")}`;
    const preview = await postCsv(a.session, `${R}/bulk/csv/preview?${query}`, csv([`${aEmployee.code},NIGHT,`, `${bEmployee.code},GEN,`, `${aEmployee.code},FLEX,`]));
    expect(preview.status, preview.text).toBe(200);
    const rows = (preview.body as Preview).rows;
    expect(rows[1]?.status).not.toBe("ready");
    expect(rows[1]?.messages.join(" ")).toMatch(/not found|no employee|Employee/i);
    expect(rows[2]?.status).not.toBe("ready");
    expect((preview.body as Preview).canConfirm).toBe(false);

    const onlyOwn = await postCsv(a.session, `${R}/bulk/csv/preview?${query}`, csv([`${aEmployee.code},NIGHT,`]));
    expect(onlyOwn.status).toBe(200);
    expect((onlyOwn.body as Preview).canConfirm).toBe(true);
    const confirm = await postCsv(a.session, `${R}/bulk/csv/confirm?${query}&fingerprint=${encodeURIComponent((onlyOwn.body as Preview).fingerprint)}`, csv([`${aEmployee.code},NIGHT,`]));
    expect(confirm.status, confirm.text).toBe(201);

    // B's employee has nothing from A's upload; B's own shift codes never reached A.
    const bNovember = await b.schedule(bEmployee.id, d("11-03"));
    expect(bNovember.shift?.code).toBe("GEN");
    expect(await ownerPrisma.shiftAssignment.count({ where: { tenantId: b.tenant.id, employeeId: bEmployee.id } })).toBe(0);
    const bFromA = await postCsv(b.session, `${R}/bulk/csv/preview?${query}`, csv([`${aEmployee.code},GEN,`]));
    expect((bFromA.body as Preview).rows[0]?.status).not.toBe("ready");
  });

  it("the audit trail of each company holds only its own changes", async () => {
    const aRows = await ownerPrisma.auditLog.findMany({ where: { tenantId: a.tenant.id }, select: { tenantId: true, recordId: true } });
    const bRows = await ownerPrisma.auditLog.findMany({ where: { tenantId: b.tenant.id }, select: { tenantId: true, recordId: true } });
    expect(aRows.length).toBeGreaterThan(0);
    expect(bRows.length).toBeGreaterThan(0);
    expect(aRows.every((row) => row.tenantId === a.tenant.id)).toBe(true);
    expect(bRows.every((row) => row.tenantId === b.tenant.id)).toBe(true);
    expect(await b.audit("shift.created")).toBe(2);
    expect(await a.audit("shift.created")).toBe(2);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: b.tenant.id, action: "roster.assignment.created" } })).toBe(0);
  });
});

/** POST a CSV body the way the web app does (the header carries the file name). */
const postCsv = async (session: TestSession, path: string, csv: string) => {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method: "POST",
    headers: { cookie: session.cookie, "content-type": "text/csv", "x-file-name": "roster.csv" },
    body: csv,
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown, text };
};
