// Spec 49 follow-up (default shifts): set, change, correct, remove and history, over HTTP against real Postgres.
// Covers: a scheduled default can be corrected; a started default cannot; removing a scheduled change reopens the default it
// closed; removing a branch default falls back to the company default; removing the company default gives "no schedule";
// removal from a date keeps earlier days; only the latest default in a scope can be removed; every change is audited and
// listed in the history; another company's default is 404; an employee is 403; the database itself refuses to delete a
// started default or change its shift (the trigger applies to every role).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { todayInTimeZone } from "../lib/dates.js";
import { addIsoDays } from "../modules/shifts/zoned-time.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const ZONE = "Asia/Kolkata";
const TODAY = todayInTimeZone(ZONE);
const TOMORROW = addIsoDays(TODAY, 1);
const Y = Number(TODAY.slice(0, 4)) + 1;
const d = (monthDay: string): string => `${Y}-${monthDay}`;
const S = "/api/shifts";
const R = "/api/roster";

type ErrorBody = { error: { code: string; message: string; field?: string } };
type DefaultRow = { id: string; branchId: string | null; branchName: string | null; shiftId: string; shiftCode: string; effectiveFrom: string; effectiveTo: string | null; current: boolean };
type DefaultList = { items: DefaultRow[] };
type HistoryItem = { action: string; actorUserId: string; recordId: string; diff: Record<string, unknown> | null };
type Schedule = { status: string; source: string | null; shift: { code: string } | null };

let server: TestServer;

beforeAll(async () => {
  registerJobHandlers();
  server = await startTestServer();
});

afterAll(async () => {
  await server?.close();
  await cleanupCreated();
});

const shiftBody = (code: string) => ({ code, name: `${code} shift`, kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60 });

type Company = {
  tenant: TestTenant;
  hr: ApiClient;
  shift: (code: string) => Promise<string>;
  branch: (name: string) => Promise<string>;
  defaults: () => Promise<DefaultRow[]>;
  find: (branchId: string | null, effectiveFrom: string) => Promise<DefaultRow>;
  audit: (action: string) => Promise<number>;
};

const company = async (): Promise<Company> => {
  const tenant = await createTenant({ timezone: ZONE });
  const { user: hr } = await createUser(tenant, Role.Hr);
  const hrClient = createClient(server.baseUrl, tokenFor(hr));
  const defaults = async () => (await hrClient.get<DefaultList>(`${S}/defaults`)).body.items;
  return {
    tenant,
    hr: hrClient,
    shift: async (code) => {
      const created = await hrClient.post<{ shift: { id: string } }>(S, shiftBody(code));
      expect(created.status, created.text).toBe(201);
      return created.body.shift.id;
    },
    branch: async (name) => (await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `${name} ${tenant.marker}`, timezone: null } })).id,
    defaults,
    find: async (branchId, effectiveFrom) => {
      const row = (await defaults()).find((item) => item.branchId === branchId && item.effectiveFrom === effectiveFrom);
      if (!row) throw new Error(`no default from ${effectiveFrom}`);
      return row;
    },
    audit: (action) => ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action } }),
  };
};

const setDefault = (c: Company, body: Record<string, unknown>) => c.hr.request<DefaultList | ErrorBody>("PUT", `${S}/defaults`, { body });
const correct = (c: Company, id: string, shiftId: string) => c.hr.request<DefaultList | ErrorBody>("PATCH", `${S}/defaults/${id}`, { body: { shiftId } });
const remove = (c: Company, id: string, effectiveFrom: string) => c.hr.request<DefaultList | ErrorBody>("POST", `${S}/defaults/${id}/remove`, { body: { effectiveFrom } });
const scheduleOf = async (c: Company, employeeId: string, date: string) =>
  (await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employeeId}&date=${date}`)).body;

describe("default shifts: correct, remove, history (spec 49 follow-up)", () => {
  it("a scheduled default can be corrected to another shift; a started or ended one cannot", async () => {
    const c = await company();
    const shiftA = await c.shift("DCA");
    const shiftB = await c.shift("DCB");
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: d("01-01") })).status).toBe(200);
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: d("06-01") })).status).toBe(200);
    const january = await c.find(null, d("01-01"));
    const june = await c.find(null, d("06-01"));
    expect(january.effectiveTo).toBe(d("05-31"));

    const ended = await correct(c, january.id, shiftB);
    expect(ended.status).toBe(409);
    expect((ended.body as ErrorBody).error.message).toMatch(/ended/);

    const same = await correct(c, june.id, shiftA);
    expect(same.status).toBe(409);
    const missing = await correct(c, june.id, "does-not-exist");
    expect(missing.status).toBe(404);

    const fixed = await correct(c, june.id, shiftB);
    expect(fixed.status, fixed.text).toBe(200);
    const after = await c.find(null, d("06-01"));
    expect(after.shiftCode).toBe("DCB");
    expect(after.effectiveFrom).toBe(d("06-01"));
    expect(after.effectiveTo).toBeNull();
    expect(await c.audit("shift.default.corrected")).toBe(1);
  });

  it("a default that has started cannot be corrected or removed before it applies, but can be removed from tomorrow", async () => {
    const c = await company();
    const shiftA = await c.shift("TDA");
    const shiftB = await c.shift("TDB");
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: TODAY })).status).toBe(200);
    const today = await c.find(null, TODAY);
    expect((await correct(c, today.id, shiftB)).status).toBe(409);
    expect((await remove(c, today.id, TODAY)).status).toBe(409);
    expect((await remove(c, today.id, addIsoDays(TODAY, -1))).status).toBe(409);

    const employee = await createEmployee(c.tenant);
    expect((await scheduleOf(c, employee.id, TODAY)).shift?.code).toBe("TDA");
    expect((await remove(c, today.id, TOMORROW)).status).toBe(200);
    const ended = await c.find(null, TODAY);
    expect(ended.effectiveTo).toBe(TODAY);
    // Today keeps the default that applied to it; tomorrow has none.
    expect((await scheduleOf(c, employee.id, TODAY)).shift?.code).toBe("TDA");
    expect((await scheduleOf(c, employee.id, TOMORROW)).status).toBe("missing");
  });

  it("cancelling a scheduled change reopens the default it closed; the cancelled one is gone and audited", async () => {
    const c = await company();
    const shiftA = await c.shift("CNA");
    const shiftB = await c.shift("CNB");
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: d("01-01") })).status).toBe(200);
    expect((await setDefault(c, { shiftId: shiftB, effectiveFrom: d("06-01") })).status).toBe(200);
    expect((await c.find(null, d("01-01"))).effectiveTo).toBe(d("05-31"));

    const scheduled = await c.find(null, d("06-01"));
    const cancelled = await remove(c, scheduled.id, d("06-01"));
    expect(cancelled.status, cancelled.text).toBe(200);
    const rows = await c.defaults();
    expect(rows.map((row) => row.effectiveFrom)).toEqual([d("01-01")]);
    expect(rows[0]?.effectiveTo).toBeNull();
    expect(await c.audit("shift.default.cancelled")).toBe(1);
    expect((await remove(c, scheduled.id, d("06-01"))).status).toBe(404);
  });

  it("removing a branch default falls back to the company default; removing the company default gives no schedule", async () => {
    const c = await company();
    const companyShift = await c.shift("FBC");
    const branchShift = await c.shift("FBB");
    const branch = await c.branch("Pune");
    expect((await setDefault(c, { shiftId: companyShift, effectiveFrom: d("01-01") })).status).toBe(200);
    expect((await setDefault(c, { branchId: branch, shiftId: branchShift, effectiveFrom: d("01-01") })).status).toBe(200);
    const inBranch = await createEmployee(c.tenant, { branchId: branch });
    const elsewhere = await createEmployee(c.tenant);
    expect((await scheduleOf(c, inBranch.id, d("03-01"))).shift?.code).toBe("FBB");

    const branchDefault = await c.find(branch, d("01-01"));
    expect((await remove(c, branchDefault.id, d("01-01"))).status).toBe(200);
    expect((await scheduleOf(c, inBranch.id, d("03-01"))).shift?.code).toBe("FBC");

    const companyDefault = await c.find(null, d("01-01"));
    expect((await remove(c, companyDefault.id, d("01-01"))).status).toBe(200);
    const none = await scheduleOf(c, elsewhere.id, d("03-01"));
    expect(none.status).toBe("missing");
    expect(none.shift).toBeNull();
    expect(none.source).toBeNull();
    expect((await scheduleOf(c, inBranch.id, d("03-01"))).status).toBe("missing");
  });

  it("removal from a date keeps the earlier days on the old default; only the latest default in a scope can be removed", async () => {
    const c = await company();
    const shiftA = await c.shift("LTA");
    const shiftB = await c.shift("LTB");
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: d("01-01") })).status).toBe(200);
    expect((await setDefault(c, { shiftId: shiftB, effectiveFrom: d("06-01") })).status).toBe(200);
    const first = await c.find(null, d("01-01"));
    const blocked = await remove(c, first.id, d("01-01"));
    expect(blocked.status).toBe(409);
    // Setting the June default already closed the January one, so it has ended and cannot be removed again.
    expect((blocked.body as ErrorBody).error.message).toMatch(/already ended/);

    const june = await c.find(null, d("06-01"));
    const before = await remove(c, june.id, d("02-01"));
    expect(before.status).toBe(409);
    expect((await remove(c, june.id, d("06-01"))).status).toBe(200);

    const removed = await remove(c, first.id, d("04-01"));
    expect(removed.status, removed.text).toBe(200);
    const employee = await createEmployee(c.tenant);
    expect((await scheduleOf(c, employee.id, d("03-31"))).shift?.code).toBe("LTA");
    expect((await scheduleOf(c, employee.id, d("04-01"))).status).toBe("missing");
    expect((await c.find(null, d("01-01"))).effectiveTo).toBe(d("03-31"));
    expect(await c.audit("shift.default.removed")).toBe(1);
  });

  it("every change is in the history, newest first, with who made it and the before and after values", async () => {
    const c = await company();
    const shiftA = await c.shift("HSA");
    const shiftB = await c.shift("HSB");
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: d("01-01") })).status).toBe(200);
    const row = await c.find(null, d("01-01"));
    expect((await setDefault(c, { shiftId: shiftB, effectiveFrom: d("06-01") })).status).toBe(200);
    expect((await correct(c, (await c.find(null, d("06-01"))).id, shiftA)).status).toBe(200);
    expect((await remove(c, (await c.find(null, d("06-01"))).id, d("06-01"))).status).toBe(200);
    expect((await remove(c, row.id, d("04-01"))).status).toBe(200);

    const history = await c.hr.get<{ items: HistoryItem[] }>(`${S}/defaults/history`);
    expect(history.status).toBe(200);
    const actions = history.body.items.map((item) => item.action);
    expect(actions).toEqual(["shift.default.removed", "shift.default.cancelled", "shift.default.corrected", "shift.default.set", "shift.default.set"]);
    const removed = history.body.items.find((item) => item.action === "shift.default.removed");
    expect(removed?.diff?.effectiveTo).toEqual({ from: null, to: d("03-31") });
    expect(removed?.actorUserId).toBeTruthy();
  });

  it("another company's default cannot be corrected or removed (404), and an employee without shift:manage is refused (403)", async () => {
    const mine = await company();
    const theirs = await company();
    const shift = await theirs.shift("XTA");
    expect((await setDefault(theirs, { shiftId: shift, effectiveFrom: d("01-01") })).status).toBe(200);
    const foreign = await theirs.find(null, d("01-01"));
    const otherShift = await mine.shift("XTB");

    expect((await correct(mine, foreign.id, otherShift)).status).toBe(404);
    expect((await remove(mine, foreign.id, d("01-01"))).status).toBe(404);
    expect((await mine.defaults()).length).toBe(0);
    expect((await theirs.defaults()).length).toBe(1);

    const { user: employee } = await createUser(mine.tenant, Role.Employee);
    const asEmployee = createClient(server.baseUrl, tokenFor(employee));
    expect((await asEmployee.request("PATCH", `${S}/defaults/${foreign.id}`, { body: { shiftId: otherShift } })).status).toBe(403);
    expect((await asEmployee.request("POST", `${S}/defaults/${foreign.id}/remove`, { body: { effectiveFrom: d("01-01") } })).status).toBe(403);
    expect((await asEmployee.get(`${S}/defaults/history`)).status).toBe(403);
  });

  it("the database refuses to delete a started default or change its shift, for every role including the owner", async () => {
    const c = await company();
    const shiftA = await c.shift("DBA");
    const shiftB = await c.shift("DBB");
    expect((await setDefault(c, { shiftId: shiftA, effectiveFrom: TODAY })).status).toBe(200);
    const started = await c.find(null, TODAY);
    await expect(ownerPrisma.shiftDefault.delete({ where: { id: started.id } })).rejects.toThrow(/ShiftDefault_immutable/);
    await expect(ownerPrisma.shiftDefault.update({ where: { id: started.id }, data: { shiftId: shiftB } })).rejects.toThrow(/ShiftDefault_immutable/);
    await expect(ownerPrisma.shiftDefault.update({ where: { id: started.id }, data: { effectiveFrom: new Date(`${d("01-01")}T00:00:00.000Z`) } })).rejects.toThrow(/ShiftDefault_immutable/);

    expect((await setDefault(c, { shiftId: shiftB, effectiveFrom: d("06-01") })).status).toBe(200);
    const scheduled = await c.find(null, d("06-01"));
    await expect(ownerPrisma.shiftDefault.delete({ where: { id: scheduled.id } })).resolves.toBeDefined();
  });
});
