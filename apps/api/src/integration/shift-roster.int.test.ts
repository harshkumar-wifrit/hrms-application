// Spec 49 (ATT-003, PRD §6.6, §11 shift_roster, PLT-007, AC-01): the shift master and roster over HTTP against real
// Postgres — the guards (shift:manage / roster:assign / attendance:read, department scope, an individual Deny, another
// tenant's ids → 404), the HR workflow end to end with an audit row for every mutation, bulk assignment by filter (40
// employees of one branch) and by CSV (preview, nothing written before confirm, stale previews refused), locked periods,
// concurrent assignment, the database's own rules (no overlapping versions / assignments, published rows immutable, row-level
// security), the schedule answer across timezones and overnight shifts, and the `roster.changed` event.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { todayInTimeZone } from "../lib/dates.js";
import { tenantPrisma } from "../lib/tenant-scope.js";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor, type TestSession, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const ZONE = "Asia/Kolkata";
const TODAY = todayInTimeZone(ZONE);
const Y = Number(TODAY.slice(0, 4)) + 1;
const d = (monthDay: string, year = Y): string => `${year}-${monthDay}`;
const S = "/api/shifts";
const R = "/api/roster";

type ErrorBody = { error: { code: string; message: string; field?: string; details?: Record<string, unknown> } };
type ShiftDetail = { shift: { id: string; code: string; status: string; current: unknown; versionCount: number }; versions: { id: string; effectiveFrom: string; effectiveTo: string | null }[] };
type Rotation = { id: string; status: string; cycleDays: number };
type Assignment = { id: string; effectiveFrom: string; effectiveTo: string | null; shift: { id: string } | null; batchId: string | null };
type Override = { id: string; date: string; off: boolean; shift: { id: string } | null };
type Preview = { total: number; canConfirm: boolean; fingerprint: string; counts: Record<string, number>; rows: { status: string; messages: string[]; employeeCode: string | null }[] };
type Schedule = { status: string; source: string | null; zone: string; zoneSource: string; startAt: string | null; endAt: string | null; shift: { code: string } | null; holiday: unknown };

let server: TestServer;

beforeAll(async () => {
  registerJobHandlers();
  server = await startTestServer();
});

afterAll(async () => {
  await server?.close();
  await cleanupCreated();
});

const shiftBody = (code: string, overrides: Record<string, unknown> = {}) => ({
  code, name: `${code} shift`, kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, ...overrides,
});

type Company = {
  tenant: TestTenant;
  hr: ApiClient;
  hrSession: TestSession;
  hrUserId: string;
  branch: (name: string, timezone?: string | null) => Promise<string>;
  department: (name: string) => Promise<string>;
  audit: (action: string) => Promise<number>;
  shift: (code: string, overrides?: Record<string, unknown>) => Promise<string>;
};

const company = async (): Promise<Company> => {
  const tenant = await createTenant({ timezone: ZONE });
  const { user: hr } = await createUser(tenant, Role.Hr);
  const hrSession = tokenFor(hr);
  const hrClient = createClient(server.baseUrl, hrSession);
  return {
    tenant,
    hr: hrClient,
    hrSession,
    hrUserId: hr.id,
    branch: async (name, timezone = null) =>
      (await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `${name} ${tenant.marker}`, timezone } })).id,
    department: async (name) => (await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `${name} ${tenant.marker}` } })).id,
    audit: (action) => ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action } }),
    shift: async (code, overrides = {}) => {
      const created = await hrClient.post<ShiftDetail>(S, shiftBody(code, overrides));
      expect(created.status, created.text).toBe(201);
      return created.body.shift.id;
    },
  };
};

/** POST a CSV file the way the web app's `apiUploadCsv` does. */
const postCsv = async (session: TestSession, path: string, csv: string) => {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method: "POST",
    headers: { cookie: session.cookie, "content-type": "text/csv", "x-file-name": "roster.csv" },
    body: csv,
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown, text };
};

// ─── Guards ──────────────────────────────────────────────────────────────────────────────────────

describe("Spec 49 routes: permissions and tenant isolation", { timeout: 300_000 }, () => {
  let a: Company;
  let b: Company;
  let bShift: string;
  beforeAll(async () => {
    a = await company();
    b = await company();
    bShift = await b.shift("THEIRS");
  });

  it("an employee gets 403 on the shift master and on every roster change", async () => {
    const { user } = await createUser(a.tenant, Role.Employee);
    const client = createClient(server.baseUrl, tokenFor(user));
    const probes: [string, string, unknown?][] = [
      ["GET", S],
      ["POST", S, shiftBody("NOPE")],
      ["PUT", `${S}/defaults`, { shiftId: "any", effectiveFrom: d("01-01") }],
      ["POST", `${R}/assignments`, { employeeId: "any", shiftId: "any", effectiveFrom: d("01-01") }],
      ["POST", `${R}/overrides`, { employeeId: "any", date: d("01-01"), off: true, reason: "Nope" }],
      ["POST", `${R}/bulk/filter/preview`, { filter: { branchId: "any" }, shiftId: "any", effectiveFrom: d("01-01") }],
    ];
    for (const [method, path, body] of probes) {
      const response = await client.request<ErrorBody>(method, path, { body });
      expect(response.status, `${method} ${path}`).toBe(403);
    }
  });

  it("a manager reads the roster (team scope) but cannot change it", async () => {
    const { user } = await createUser(a.tenant, Role.Manager);
    const client = createClient(server.baseUrl, tokenFor(user));
    expect((await client.get(`${R}?date=${d("01-06")}`)).status).toBe(200);
    expect((await client.get(S)).status).toBe(403);
    const employee = await createEmployee(a.tenant);
    const assign = await client.post<ErrorBody>(`${R}/assignments`, { employeeId: employee.id, shiftId: "any", effectiveFrom: d("01-01") });
    expect(assign.status).toBe(403);
  });

  it("another tenant's shift, employee and rows are 404, never 403", async () => {
    expect((await a.hr.get(`${S}/${bShift}`)).status).toBe(404);
    expect((await a.hr.post(`${S}/${bShift}/versions`, { effectiveFrom: d("02-01"), startTime: "10:00", endTime: "19:00" })).status).toBe(404);
    const bEmployee = await createEmployee(b.tenant);
    expect((await a.hr.get(`${R}/schedule?employeeId=${bEmployee.id}&date=${d("01-06")}`)).status).toBe(404);
    expect((await a.hr.get(`${R}/assignments?employeeId=${bEmployee.id}`)).status).toBe(404);
    const aShift = await a.shift("MINE");
    expect((await a.hr.post(`${R}/assignments`, { employeeId: bEmployee.id, shiftId: aShift, effectiveFrom: d("01-01") })).status).toBe(404);
    const aEmployee = await createEmployee(a.tenant);
    expect((await a.hr.post(`${R}/assignments`, { employeeId: aEmployee.id, shiftId: bShift, effectiveFrom: d("01-01") })).status).toBe(404);
    expect(await ownerPrisma.shiftAssignment.count({ where: { tenantId: b.tenant.id } })).toBe(0);
  });

  it("an HR Executive scoped to one department assigns there, and gets 404 for anyone else", async () => {
    const shift = await a.shift("SCOPE");
    const mine = await a.department("Stores");
    const other = await a.department("Finance");
    const { user } = await createUser(a.tenant, Role.Hr, { templates: [] });
    await grantRole(a.tenant, user.id, "hr_executive", { scopeDepartmentId: mine });
    const client = createClient(server.baseUrl, tokenFor(user));
    const inside = await createEmployee(a.tenant, { departmentId: mine });
    const outside = await createEmployee(a.tenant, { departmentId: other });
    const ok = await client.post(`${R}/assignments`, { employeeId: inside.id, shiftId: shift, effectiveFrom: d("01-01") });
    expect(ok.status, ok.text).toBe(201);
    const refused = await client.post<ErrorBody>(`${R}/assignments`, { employeeId: outside.id, shiftId: shift, effectiveFrom: d("01-01") });
    expect(refused.status).toBe(404);
    // The roster shows only the department, and nobody outside it.
    const roster = await client.get<{ rows: { employee: { id: string } }[] }>(`${R}?date=${d("01-06")}&pageSize=100`);
    const ids = roster.body.rows.map((row) => row.employee.id);
    expect(ids).toContain(inside.id);
    expect(ids).not.toContain(outside.id);
  });

  it("an individual Deny of roster:assign removes it from an HR Admin (spec 78)", async () => {
    const shift = await a.shift("DENY");
    const { user } = await createUser(a.tenant, Role.Hr);
    await ownerPrisma.userPermissionOverride.create({
      data: { tenantId: a.tenant.id, userId: user.id, permission: "roster:assign", effect: "deny", reason: "Spec 49 probe", createdBy: "system" },
    });
    const client = createClient(server.baseUrl, tokenFor(user));
    const employee = await createEmployee(a.tenant);
    expect((await client.post(`${R}/assignments`, { employeeId: employee.id, shiftId: shift, effectiveFrom: d("01-01") })).status).toBe(403);
    expect((await client.get(S)).status).toBe(200);
  });
});

// ─── The HR workflow, with an audit row for each change ──────────────────────────────────────────

describe("Spec 49 routes: shifts, versions, rotations, defaults, assignments and one-day changes", { timeout: 300_000 }, () => {
  let c: Company;
  beforeAll(async () => {
    c = await company();
  });

  it("creates a shift, publishes a new version (closing the old one the day before) and refuses an earlier one", async () => {
    const id = await c.shift("GEN");
    expect(await c.audit("shift.created")).toBe(1);
    const published = await c.hr.post<ShiftDetail>(`${S}/${id}/versions`, { effectiveFrom: d("04-01"), startTime: "09:30", endTime: "18:30", changeReason: "Later hours" });
    expect(published.status, published.text).toBe(201);
    const [next, first] = published.body.versions;
    expect(next?.effectiveFrom).toBe(d("04-01"));
    expect(first?.effectiveTo).toBe(d("03-31"));
    expect(await c.audit("shift.version.published")).toBe(1);
    const earlier = await c.hr.post<ErrorBody>(`${S}/${id}/versions`, { effectiveFrom: d("02-01"), startTime: "10:00", endTime: "19:00" });
    expect(earlier.status).toBe(409);
    const history = await c.hr.get<{ items: unknown[] }>(`${S}/${id}/history`);
    expect(history.body.items).toHaveLength(2);
    const duplicate = await c.hr.post<ErrorBody>(S, shiftBody("gen"));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.field).toBe("code");
  });

  it("validates timings: a flexible shift needs its hours, and an overnight shift is recognised", async () => {
    const flexible = await c.hr.post<ErrorBody>(S, shiftBody("FLEX", { kind: "flexible", startTime: "08:00", endTime: "20:00" }));
    expect(flexible.status).toBe(400);
    const night = await c.hr.post<ShiftDetail & { shift: { current: { crossesMidnight: boolean } | null } }>(S, shiftBody("NIGHT", { startTime: "22:00", endTime: "06:00", scheduledBreakMinutes: 30 }));
    expect(night.status, night.text).toBe(201);
    expect(night.body.shift.current?.crossesMidnight).toBe(true);
  });

  it("rotations: a draft is edited and published, a published one is immutable, a draft can be deleted", async () => {
    const shift = await c.shift("ROT");
    const body = { name: `Five two ${c.tenant.marker}`, anchorDate: d("01-04"), steps: [{ shiftId: shift, days: 5 }, { shiftId: null, days: 2 }] };
    const created = await c.hr.post<Rotation>(`${S}/rotations`, body);
    expect(created.status, created.text).toBe(201);
    expect(created.body.cycleDays).toBe(7);
    const updated = await c.hr.patch<Rotation>(`${S}/rotations/${created.body.id}`, { ...body, steps: [{ shiftId: shift, days: 4 }, { shiftId: null, days: 3 }] });
    expect(updated.status, updated.text).toBe(200);
    const published = await c.hr.post<Rotation>(`${S}/rotations/${created.body.id}/publish`);
    expect(published.body.status).toBe("published");
    expect((await c.hr.patch<ErrorBody>(`${S}/rotations/${created.body.id}`, body)).status).toBe(409);
    expect((await c.hr.delete<ErrorBody>(`${S}/rotations/${created.body.id}`)).status).toBe(409);
    const draft = await c.hr.post<Rotation>(`${S}/rotations`, { ...body, name: `Draft ${c.tenant.marker}` });
    expect((await c.hr.delete(`${S}/rotations/${draft.body.id}`)).status).toBe(204);
    for (const action of ["rotation.created", "rotation.updated", "rotation.published", "rotation.deleted"]) {
      expect(await c.audit(action), action).toBeGreaterThan(0);
    }
  });

  it("defaults: a branch default wins over the company default; a new default closes the previous one", async () => {
    const general = await c.shift("DEFC");
    const branchShift = await c.shift("DEFB");
    const branch = await c.branch("Pune");
    expect((await c.hr.request("PUT", `${S}/defaults`, { body: { shiftId: general, effectiveFrom: "2024-01-01" } })).status).toBe(200);
    expect((await c.hr.request("PUT", `${S}/defaults`, { body: { branchId: branch, shiftId: branchShift, effectiveFrom: "2024-01-01" } })).status).toBe(200);
    expect(await c.audit("shift.default.set")).toBe(2);
    const inBranch = await createEmployee(c.tenant, { branchId: branch });
    const elsewhere = await createEmployee(c.tenant);
    const a = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${inBranch.id}&date=${d("01-06")}`);
    expect(a.body.shift?.code).toBe("DEFB");
    expect(a.body.source).toBe("default");
    const b = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${elsewhere.id}&date=${d("01-06")}`);
    expect(b.body.shift?.code).toBe("DEFC");
    // A later company default closes the first the day before; the earlier day keeps the old one.
    expect((await c.hr.request("PUT", `${S}/defaults`, { body: { shiftId: branchShift, effectiveFrom: d("06-01") } })).status).toBe(200);
    const before = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${elsewhere.id}&date=${d("05-31")}`);
    const after = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${elsewhere.id}&date=${d("06-01")}`);
    expect(before.body.shift?.code).toBe("DEFC");
    expect(after.body.shift?.code).toBe("DEFB");
    const same = await c.hr.request<ErrorBody>("PUT", `${S}/defaults`, { body: { shiftId: general, effectiveFrom: d("06-01") } });
    expect(same.status).toBe(409);
  });

  it("assignments: a new one closes the open one the day before, overlaps are refused, end and cancel are audited", async () => {
    const first = await c.shift("ASG1");
    const second = await c.shift("ASG2");
    const employee = await createEmployee(c.tenant);
    const created = await c.hr.post<{ items: Assignment[] }>(`${R}/assignments`, { employeeId: employee.id, shiftId: first, effectiveFrom: d("01-01") });
    expect(created.status, created.text).toBe(201);
    const moved = await c.hr.post<{ items: Assignment[] }>(`${R}/assignments`, { employeeId: employee.id, shiftId: second, effectiveFrom: d("03-01") });
    expect(moved.status, moved.text).toBe(201);
    const old = moved.body.items.find((item) => item.shift?.id === first);
    expect(old?.effectiveTo).toBe(d("02-28"));
    // Starting on the same day as an existing one is a conflict, never an overwrite.
    const clash = await c.hr.post<ErrorBody>(`${R}/assignments`, { employeeId: employee.id, shiftId: first, effectiveFrom: d("03-01") });
    expect(clash.status).toBe(409);
    const open = moved.body.items.find((item) => item.shift?.id === second)!;
    const ended = await c.hr.post<{ items: Assignment[] }>(`${R}/assignments/${open.id}/end`, { endDate: d("06-30") });
    expect(ended.status, ended.text).toBe(200);
    const future = await c.hr.post<{ items: Assignment[] }>(`${R}/assignments`, { employeeId: employee.id, shiftId: first, effectiveFrom: d("08-01") });
    const toCancel = future.body.items.find((item) => item.effectiveFrom === d("08-01"))!;
    expect((await c.hr.delete(`${R}/assignments/${toCancel.id}`)).status).toBe(200);
    expect(await c.audit("roster.assignment.created")).toBeGreaterThanOrEqual(3);
    expect(await c.audit("roster.assignment.ended")).toBe(1);
    expect(await c.audit("roster.assignment.cancelled")).toBe(1);
    const schedule = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("02-15")}`);
    expect(schedule.body.shift?.code).toBe("ASG1");
    expect(schedule.body.source).toBe("assignment");
  });

  it("two concurrent assignments for the same person and day: one succeeds, the other is refused", async () => {
    const shift = await c.shift("RACE");
    const employee = await createEmployee(c.tenant);
    const body = { employeeId: employee.id, shiftId: shift, effectiveFrom: d("01-01") };
    const results = await Promise.all([c.hr.post(`${R}/assignments`, body), c.hr.post(`${R}/assignments`, body)]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: employee.id } })).toBe(1);
  });

  it("one-day changes win over the assignment, one per day, and are audited with the reason", async () => {
    const shift = await c.shift("OVR");
    const other = await c.shift("OVR2");
    const employee = await createEmployee(c.tenant);
    await c.hr.post(`${R}/assignments`, { employeeId: employee.id, shiftId: shift, effectiveFrom: d("01-01") });
    const created = await c.hr.post<Override>(`${R}/overrides`, { employeeId: employee.id, date: d("01-07"), shiftId: other, reason: "Cover" });
    expect(created.status, created.text).toBe(201);
    const twice = await c.hr.post<ErrorBody>(`${R}/overrides`, { employeeId: employee.id, date: d("01-07"), off: true, reason: "Again" });
    expect(twice.status).toBe(409);
    const day = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("01-07")}`);
    expect(day.body.shift?.code).toBe("OVR2");
    expect(day.body.source).toBe("override");
    const updated = await c.hr.patch<Override>(`${R}/overrides/${created.body.id}`, { off: true, reason: "Day off instead" });
    expect(updated.body.off).toBe(true);
    const off = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("01-07")}`);
    expect(off.body.status).toBe("off");
    expect((await c.hr.delete(`${R}/overrides/${created.body.id}`)).status).toBe(204);
    for (const action of ["roster.override.created", "roster.override.updated", "roster.override.deleted"]) {
      expect(await c.audit(action), action).toBe(1);
    }
    const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { tenantId: c.tenant.id, action: "roster.override.created" } });
    expect(audit.reason).toBe("Cover");
  });

  it("a shift in use cannot be deactivated; an unused one can, and is audited", async () => {
    const used = await c.shift("USED");
    const employee = await createEmployee(c.tenant);
    await c.hr.post(`${R}/assignments`, { employeeId: employee.id, shiftId: used, effectiveFrom: d("01-01") });
    const refused = await c.hr.post<ErrorBody>(`${S}/${used}/status`, { status: "inactive" });
    expect(refused.status).toBe(409);
    const unused = await c.shift("UNUSED");
    const done = await c.hr.post<ShiftDetail>(`${S}/${unused}/status`, { status: "inactive" });
    expect(done.status, done.text).toBe(200);
    expect(done.body.shift.status).toBe("inactive");
    expect(await c.audit("shift.deactivated")).toBe(1);
    expect((await c.hr.post(`${S}/${unused}/status`, { status: "active" })).status).toBe(200);
    expect(await c.audit("shift.activated")).toBe(1);
  });

  it("a change inside a locked attendance period is refused, naming the period", async () => {
    const shift = await c.shift("LOCK");
    const employee = await createEmployee(c.tenant);
    await ownerPrisma.periodLock.create({
      data: { tenantId: c.tenant.id, legalEntityId: c.tenant.legalEntityId, kind: "attendance", periodStart: new Date(`${d("09-01")}T00:00:00.000Z`), periodEnd: new Date(`${d("09-30")}T00:00:00.000Z`), lockedBy: c.hrUserId },
    });
    const override = await c.hr.post<ErrorBody>(`${R}/overrides`, { employeeId: employee.id, date: d("09-10"), off: true, reason: "Locked" });
    expect(override.status).toBe(409);
    expect(override.body.error.message).toContain("locked");
    expect(override.body.error.message).toContain(String(Y));
    const assignment = await c.hr.post<ErrorBody>(`${R}/assignments`, { employeeId: employee.id, shiftId: shift, effectiveFrom: d("09-15") });
    expect(assignment.status).toBe(409);
    expect((await c.hr.post(`${R}/overrides`, { employeeId: employee.id, date: d("10-10"), off: true, reason: "Open" })).status).toBe(201);
  });
});

// ─── Bulk assignment ─────────────────────────────────────────────────────────────────────────────

describe("Spec 49 routes: bulk assignment by filter and by CSV", { timeout: 300_000 }, () => {
  let c: Company;
  beforeAll(async () => {
    c = await company();
  });

  it("assigns a shift to 40 employees of one branch in one batch, after a preview", async () => {
    const shift = await c.shift("PUNE");
    const pune = await c.branch("Pune");
    for (let index = 0; index < 40; index += 1) await createEmployee(c.tenant, { branchId: pune });
    const outsider = await createEmployee(c.tenant);
    const request = { filter: { branchId: pune }, shiftId: shift, effectiveFrom: d("01-04"), reason: "Pune moves to one shift" };
    const preview = await c.hr.post<Preview>(`${R}/bulk/filter/preview`, request);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.total).toBe(40);
    expect(preview.body.canConfirm).toBe(true);
    expect(await ownerPrisma.shiftAssignment.count({ where: { tenantId: c.tenant.id } })).toBe(0);
    const confirmed = await c.hr.post<{ batchId: string; applied: number }>(`${R}/bulk/filter/confirm`, { ...request, fingerprint: preview.body.fingerprint });
    expect(confirmed.status, confirmed.text).toBe(201);
    expect(confirmed.body.applied).toBe(40);
    expect(await ownerPrisma.shiftAssignment.count({ where: { tenantId: c.tenant.id, batchId: confirmed.body.batchId } })).toBe(40);
    expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: outsider.id } })).toBe(0);
    expect(await c.audit("roster.assignment.bulk")).toBe(1);
  });

  it("refuses a stale preview", async () => {
    const shift = await c.shift("STALE");
    const branch = await c.branch("Stale");
    const people = [await createEmployee(c.tenant, { branchId: branch }), await createEmployee(c.tenant, { branchId: branch })];
    const request = { filter: { branchId: branch }, shiftId: shift, effectiveFrom: d("02-01") };
    const preview = await c.hr.post<Preview>(`${R}/bulk/filter/preview`, request);
    await c.hr.post(`${R}/assignments`, { employeeId: people[0]!.id, shiftId: shift, effectiveFrom: d("01-15") });
    const stale = await c.hr.post<ErrorBody>(`${R}/bulk/filter/confirm`, { ...request, fingerprint: preview.body.fingerprint });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details?.stale).toBe(true);
  });

  it("previews a CSV with row errors, writes nothing, and applies it once fixed", async () => {
    await c.shift("CSVA");
    const people = [await createEmployee(c.tenant), await createEmployee(c.tenant)];
    const codes = await ownerPrisma.employee.findMany({ where: { id: { in: people.map((p) => p.id) } }, select: { code: true } });
    const bad = `employee_code,shift_code,rotation_name\n${codes[0]!.code},CSVA,\n${codes[1]!.code},NOPE,\nE-MISSING,CSVA,\n`;
    const preview = await postCsv(c.hrSession, `${R}/bulk/csv/preview?effectiveFrom=${d("03-01")}`, bad);
    expect(preview.status, preview.text).toBe(200);
    const body = preview.body as Preview;
    expect(body.canConfirm).toBe(false);
    expect(body.counts.error).toBe(2);
    const refused = await postCsv(c.hrSession, `${R}/bulk/csv/confirm?effectiveFrom=${d("03-01")}&fingerprint=${body.fingerprint}`, bad);
    expect(refused.status).toBe(409);
    expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: { in: people.map((p) => p.id) } } })).toBe(0);

    const good = `employee_code,shift_code,rotation_name\n${codes[0]!.code},CSVA,\n${codes[1]!.code},CSVA,\n`;
    const okPreview = (await postCsv(c.hrSession, `${R}/bulk/csv/preview?effectiveFrom=${d("03-01")}`, good)).body as Preview;
    expect(okPreview.canConfirm).toBe(true);
    const applied = await postCsv(c.hrSession, `${R}/bulk/csv/confirm?effectiveFrom=${d("03-01")}&fingerprint=${okPreview.fingerprint}`, good);
    expect(applied.status, applied.text).toBe(201);
    expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: { in: people.map((p) => p.id) } } })).toBe(2);
    const template = await fetch(`${server.baseUrl}${R}/bulk/template`, { headers: { cookie: c.hrSession.cookie } });
    expect(template.status).toBe(200);
    expect(await template.text()).toContain("employee_code,shift_code,rotation_name");
  });
});

// ─── The schedule answer, timezones and the change event ─────────────────────────────────────────

describe("Spec 49: the schedule answer", { timeout: 300_000 }, () => {
  let c: Company;
  beforeAll(async () => {
    c = await company();
  });

  it("an overnight shift in Kolkata runs 22:00 to 06:00 the next day, in UTC", async () => {
    const night = await c.shift("NGT", { startTime: "22:00", endTime: "06:00", scheduledBreakMinutes: 30 });
    const employee = await createEmployee(c.tenant);
    await c.hr.post(`${R}/assignments`, { employeeId: employee.id, shiftId: night, effectiveFrom: d("01-01") });
    const day = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("01-06")}`);
    expect(day.body.zone).toBe("Asia/Kolkata");
    expect(day.body.zoneSource).toBe("tenant");
    expect(day.body.startAt).toBe(`${d("01-06")}T16:30:00.000Z`);
    expect(day.body.endAt).toBe(`${d("01-07")}T00:30:00.000Z`);
  });

  it("a branch timezone applies to its employees (Dubai, UTC+4)", async () => {
    const shift = await c.shift("DXB");
    const dubai = await c.branch("Dubai", "Asia/Dubai");
    const employee = await createEmployee(c.tenant, { branchId: dubai });
    await c.hr.post(`${R}/assignments`, { employeeId: employee.id, shiftId: shift, effectiveFrom: d("01-01") });
    const day = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("01-06")}`);
    expect(day.body.zone).toBe("Asia/Dubai");
    expect(day.body.zoneSource).toBe("branch");
    expect(day.body.startAt).toBe(`${d("01-06")}T05:00:00.000Z`);
  });

  it("a branch timezone set from a date applies from then on; earlier days keep the zone they had; it is never backdated", async () => {
    const shift = await c.shift("TZ");
    const branch = await c.branch("Moving");
    const employee = await createEmployee(c.tenant, { branchId: branch });
    await c.hr.post(`${R}/assignments`, { employeeId: employee.id, shiftId: shift, effectiveFrom: "2024-01-01" });
    const backdated = await c.hr.request<ErrorBody>("PUT", `${S}/branch-timezones/${branch}`, { body: { timezone: "Asia/Dubai", effectiveFrom: "2024-06-01" } });
    expect(backdated.status).toBe(400);
    const unknown = await c.hr.request<ErrorBody>("PUT", `${S}/branch-timezones/${branch}`, { body: { timezone: "Mars/Olympus", effectiveFrom: d("03-01") } });
    expect(unknown.status).toBe(400);
    const set = await c.hr.request<{ timezone: string; timezoneFrom: string; history: { timezone: string | null; to: string }[] }>("PUT", `${S}/branch-timezones/${branch}`, { body: { timezone: "Asia/Dubai", effectiveFrom: d("03-01") } });
    expect(set.status, set.text).toBe(200);
    expect(set.body.timezoneFrom).toBe(d("03-01"));
    expect(set.body.history.at(-1)).toMatchObject({ timezone: null, to: d("02-28") });
    expect(await c.audit("branch.timezone.set")).toBe(1);
    const before = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("02-27")}`);
    const after = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("03-02")}`);
    expect(before.body.zone).toBe("Asia/Kolkata");
    expect(before.body.startAt).toBe(`${d("02-27")}T03:30:00.000Z`);
    expect(after.body.zone).toBe("Asia/Dubai");
    expect(after.body.startAt).toBe(`${d("03-02")}T05:00:00.000Z`);
    const listed = await c.hr.get<{ tenantTimezone: string; items: { id: string; timezone: string | null }[] }>(`${S}/branch-timezones`);
    expect(listed.body.tenantTimezone).toBe(ZONE);
    expect(listed.body.items.find((item) => item.id === branch)?.timezone).toBe("Asia/Dubai");
  });

  it("daylight saving: 09:00 in London is 09:00 UTC before the clocks go forward and 08:00 UTC after", async () => {
    const shift = await c.shift("LON");
    const london = await c.branch("London", "Europe/London");
    const employee = await createEmployee(c.tenant, { branchId: london });
    await c.hr.post(`${R}/assignments`, { employeeId: employee.id, shiftId: shift, effectiveFrom: "2024-01-01" });
    // The last Sunday of March: the clocks go forward at 01:00 UTC.
    const lastSunday = (() => {
      const date = new Date(Date.UTC(Y, 2, 31));
      date.setUTCDate(31 - date.getUTCDay());
      return date.toISOString().slice(0, 10);
    })();
    const friday = new Date(Date.parse(`${lastSunday}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
    const tuesday = new Date(Date.parse(`${lastSunday}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
    const winter = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${friday}`);
    const summer = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${tuesday}`);
    expect(winter.body.startAt).toBe(`${friday}T09:00:00.000Z`);
    expect(summer.body.startAt).toBe(`${tuesday}T08:00:00.000Z`);
  });

  it("someone with nothing scheduled is reported as missing, never as a working day", async () => {
    const employee = await createEmployee(c.tenant);
    const day = await c.hr.get<Schedule>(`${R}/schedule?employeeId=${employee.id}&date=${d("01-06")}`);
    expect(day.body.status).toBe("missing");
    const roster = await c.hr.get<{ weeklyOff: string; from: string; to: string }>(`${R}?date=${d("01-07")}`);
    expect(roster.body.weeklyOff).toBe("not_configured");
    expect(roster.body.to > roster.body.from).toBe(true);
  });

  it("a change on today is published as roster.changed; a future one is not", async () => {
    // A company of its own: the tests above assign from past dates, which (rightly) publish events of their own.
    const own = await company();
    const shift = await own.shift("EVT");
    const employee = await createEmployee(own.tenant);
    await own.hr.post(`${R}/overrides`, { employeeId: employee.id, date: d("02-02"), shiftId: shift, reason: "Future" });
    expect(await ownerPrisma.job.count({ where: { tenantId: own.tenant.id, type: "roster.changed" } })).toBe(0);
    const today = await own.hr.post(`${R}/overrides`, { employeeId: employee.id, date: TODAY, shiftId: shift, reason: "Today" });
    expect(today.status, today.text).toBe(201);
    const jobs = await ownerPrisma.job.findMany({ where: { tenantId: own.tenant.id, type: "roster.changed" }, select: { payload: true } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({ changeType: "override_changed", from: TODAY, to: TODAY, employeeIds: [employee.id] });
  });
});

// ─── The database's own rules ────────────────────────────────────────────────────────────────────

describe("Spec 49: database constraints and row-level security", { timeout: 300_000 }, () => {
  let c: Company;
  let other: Company;
  let shiftId: string;
  beforeAll(async () => {
    c = await company();
    other = await company();
    shiftId = await c.shift("DB");
    await other.shift("DBOTHER");
  });

  it("two versions of one shift cannot overlap", async () => {
    await expect(
      ownerPrisma.shiftVersion.create({ data: { tenantId: c.tenant.id, shiftId, effectiveFrom: new Date("2025-01-01T00:00:00.000Z"), startTime: "10:00", endTime: "19:00", crossesMidnight: false, createdBy: "test" } }),
    ).rejects.toThrow();
  });

  it("a published version's timing cannot be edited, and a version cannot be deleted", async () => {
    const version = await ownerPrisma.shiftVersion.findFirstOrThrow({ where: { shiftId } });
    await expect(ownerPrisma.shiftVersion.update({ where: { id: version.id }, data: { startTime: "07:00" } })).rejects.toThrow();
    await expect(ownerPrisma.shiftVersion.delete({ where: { id: version.id } })).rejects.toThrow();
  });

  it("two assignments of one employee cannot overlap, and an assignment names one shift or one rotation", async () => {
    const employee = await createEmployee(c.tenant);
    await ownerPrisma.shiftAssignment.create({ data: { tenantId: c.tenant.id, employeeId: employee.id, shiftId, effectiveFrom: new Date(`${d("01-01")}T00:00:00.000Z`), createdBy: "test" } });
    await expect(
      ownerPrisma.shiftAssignment.create({ data: { tenantId: c.tenant.id, employeeId: employee.id, shiftId, effectiveFrom: new Date(`${d("06-01")}T00:00:00.000Z`), createdBy: "test" } }),
    ).rejects.toThrow();
    const other = await createEmployee(c.tenant);
    await expect(
      ownerPrisma.shiftAssignment.create({ data: { tenantId: c.tenant.id, employeeId: other.id, effectiveFrom: new Date(`${d("01-01")}T00:00:00.000Z`), createdBy: "test" } }),
    ).rejects.toThrow();
  });

  it("a one-day change is either a shift or a day off, with a reason", async () => {
    const employee = await createEmployee(c.tenant);
    await expect(
      ownerPrisma.rosterOverride.create({ data: { tenantId: c.tenant.id, employeeId: employee.id, date: new Date(`${d("01-05")}T00:00:00.000Z`), shiftId, isOff: true, reason: "Both", createdBy: "test" } }),
    ).rejects.toThrow();
    await expect(
      ownerPrisma.rosterOverride.create({ data: { tenantId: c.tenant.id, employeeId: employee.id, date: new Date(`${d("01-05")}T00:00:00.000Z`), isOff: true, reason: " ", createdBy: "test" } }),
    ).rejects.toThrow();
  });

  it("row-level security: tenant A's context sees only tenant A's shifts", async () => {
    const visible = await inTenant(c.tenant.id, () => tenantPrisma.shift.findMany({ select: { tenantId: true } }));
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.every((row) => row.tenantId === c.tenant.id)).toBe(true);
    const versions = await inTenant(c.tenant.id, () => tenantPrisma.shiftVersion.findMany({ select: { tenantId: true } }));
    expect(versions.every((row) => row.tenantId === c.tenant.id)).toBe(true);
  });
});
