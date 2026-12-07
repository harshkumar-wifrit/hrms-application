// Spec 49, roster redesign: the Assignments view over HTTP against real Postgres. Statuses come from the dates (active,
// upcoming, ended, unassigned); a default shows as a default; a change or an end keeps the earlier record; filters and the
// shift filter apply to the shown shift; a department-scoped HR Executive sees only their department; another tenant's
// people never appear; an employee without `attendance:read` gets 403.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { todayInTimeZone } from "../lib/dates.js";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const ZONE = "Asia/Kolkata";
const TODAY = todayInTimeZone(ZONE);
const NEXT_YEAR = String(Number(TODAY.slice(0, 4)) + 1);
const PAST_FROM = "2020-01-01";
const PAST_TO = "2020-06-30";
const S = "/api/shifts";
const R = "/api/roster";

type Row = {
  employee: { id: string; code: string; name: string; departmentName: string | null };
  canAssign: boolean;
  status: "active" | "upcoming" | "ended" | "unassigned";
  assignment: { id: string; shift: { id: string; code: string; name: string } | null; rotation: { id: string; name: string } | null; effectiveFrom: string; effectiveTo: string | null } | null;
  shown: { kind: "shift" | "rotation" | "default"; id: string | null; code: string | null; name: string; timing: { startTime: string; endTime: string; crossesMidnight: boolean } | null } | null;
};
type Table = { today: string; page: number; pageSize: number; total: number; rows: Row[] };
type Assignment = { id: string; effectiveFrom: string; effectiveTo: string | null; shift: { id: string } | null };
type ErrorBody = { error: { code: string; message: string } };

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
  code, name: `${code} shift`, kind: "fixed", effectiveFrom: "2019-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, ...overrides,
});

const company = async () => {
  const tenant: TestTenant = await createTenant({ timezone: ZONE });
  const { user: hr } = await createUser(tenant, Role.Hr);
  const client: ApiClient = createClient(server.baseUrl, tokenFor(hr));
  const shift = async (code: string, overrides: Record<string, unknown> = {}): Promise<string> => {
    const created = await client.post<{ shift: { id: string } }>(S, shiftBody(code, overrides));
    expect(created.status, created.text).toBe(201);
    return created.body.shift.id;
  };
  const department = async (name: string) => (await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `${name} ${tenant.marker}` } })).id;
  return { tenant, client, shift, department };
};

describe("assignments view", () => {
  it("derives each status from the dates, shows the default as a default, and keeps the earlier record when a shift changes or ends", async () => {
    const c = await company();
    const general = await c.shift("GEN");
    const night = await c.shift("NIGHT", { startTime: "22:00", endTime: "06:00" });
    // A company default: anyone with no assignment works it.
    expect((await c.client.request("PUT", `${S}/defaults`, { body: { shiftId: general, effectiveFrom: "2019-01-01" } })).status).toBe(200);

    const active = await createEmployee(c.tenant, { name: "Active Person" });
    const ended = await createEmployee(c.tenant, { name: "Ended Person" });
    const upcoming = await createEmployee(c.tenant, { name: "Upcoming Person" });
    const unassigned = await createEmployee(c.tenant, { name: "Unassigned Person" });

    expect((await c.client.post(`${R}/assignments`, { employeeId: active.id, shiftId: general, effectiveFrom: PAST_FROM })).status).toBe(201);
    expect((await c.client.post(`${R}/assignments`, { employeeId: ended.id, shiftId: night, effectiveFrom: PAST_FROM, effectiveTo: PAST_TO })).status).toBe(201);
    expect((await c.client.post(`${R}/assignments`, { employeeId: upcoming.id, shiftId: night, effectiveFrom: `${NEXT_YEAR}-03-01` })).status).toBe(201);

    const table = await c.client.get<Table>(`${R}/assignment-table?pageSize=100`);
    expect(table.status).toBe(200);
    const byId = new Map(table.body.rows.map((row) => [row.employee.id, row]));

    const activeRow = byId.get(active.id)!;
    expect(activeRow.status).toBe("active");
    expect(activeRow.assignment).toMatchObject({ effectiveFrom: PAST_FROM, effectiveTo: null });
    expect(activeRow.shown).toMatchObject({ kind: "shift", code: "GEN", name: "GEN shift", timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false } });

    // The ended one keeps its dates; the default applies today, so the shown shift is the default.
    const endedRow = byId.get(ended.id)!;
    expect(endedRow.status).toBe("ended");
    expect(endedRow.assignment).toMatchObject({ effectiveFrom: PAST_FROM, effectiveTo: PAST_TO });
    expect(endedRow.shown).toMatchObject({ kind: "default", code: "GEN" });

    const upcomingRow = byId.get(upcoming.id)!;
    expect(upcomingRow.status).toBe("upcoming");
    expect(upcomingRow.shown).toMatchObject({ kind: "shift", code: "NIGHT", timing: { startTime: "22:00", endTime: "06:00", crossesMidnight: true } });

    const unassignedRow = byId.get(unassigned.id)!;
    expect(unassignedRow.status).toBe("unassigned");
    expect(unassignedRow.assignment).toBeNull();
    expect(unassignedRow.shown).toMatchObject({ kind: "default", code: "GEN" });

    // Changing the active shift closes the open record the day before and keeps it; the new one is open.
    const change = await c.client.post(`${R}/assignments`, { employeeId: active.id, shiftId: night, effectiveFrom: `${NEXT_YEAR}-07-01` });
    expect(change.status, change.text).toBe(201);
    const history = await c.client.get<{ items: Assignment[] }>(`${R}/assignments?employeeId=${active.id}`);
    expect(history.body.items.map((item) => [item.effectiveFrom, item.effectiveTo])).toEqual([[`${NEXT_YEAR}-07-01`, null], [PAST_FROM, `${NEXT_YEAR}-06-30`]]);
    // Until the change date the current shift is still the one in force, so the row keeps it.
    const afterChange = (await c.client.get<Table>(`${R}/assignment-table?pageSize=100`)).body.rows.find((row) => row.employee.id === active.id)!;
    expect(afterChange.status).toBe("active");
    expect(afterChange.assignment?.shift?.id).toBe(general);

    // Ending the open assignment keeps its start and sets the last day.
    const open = history.body.items[0]!;
    const ending = await c.client.post(`${R}/assignments/${open.id}/end`, { endDate: `${NEXT_YEAR}-12-31`, reason: "Project ends" });
    expect(ending.status, ending.text).toBe(200);
    const after = await c.client.get<{ items: Assignment[] }>(`${R}/assignments?employeeId=${active.id}`);
    expect(after.body.items.map((item) => [item.effectiveFrom, item.effectiveTo])).toEqual([
      [`${NEXT_YEAR}-07-01`, `${NEXT_YEAR}-12-31`],
      [PAST_FROM, `${NEXT_YEAR}-06-30`],
    ]);
    // The active record is still the one the row shows; it ends on 30 June, before the ended one's change.
    const rows = (await c.client.get<Table>(`${R}/assignment-table?pageSize=100`)).body.rows;
    expect(rows.find((row) => row.employee.id === active.id)?.assignment?.effectiveTo).toBe(`${NEXT_YEAR}-06-30`);
  });

  it("filters by status and by the shift shown, and bounds the result to the filters", async () => {
    const c = await company();
    const general = await c.shift("FGEN");
    const night = await c.shift("FNIGHT", { startTime: "22:00", endTime: "06:00" });
    const onNight = await createEmployee(c.tenant, { name: "On Night" });
    const onGeneral = await createEmployee(c.tenant, { name: "On General" });
    await c.client.post(`${R}/assignments`, { employeeId: onNight.id, shiftId: night, effectiveFrom: PAST_FROM });
    await c.client.post(`${R}/assignments`, { employeeId: onGeneral.id, shiftId: general, effectiveFrom: PAST_FROM });

    const nightOnly = await c.client.get<Table>(`${R}/assignment-table?shiftId=${night}&pageSize=100`);
    expect(nightOnly.body.rows.map((row) => row.employee.id)).toEqual([onNight.id]);
    const endedOnly = await c.client.get<Table>(`${R}/assignment-table?status=ended&pageSize=100`);
    expect(endedOnly.body.rows).toEqual([]);
    const activeOnly = await c.client.get<Table>(`${R}/assignment-table?status=active&pageSize=100`);
    expect(activeOnly.body.total).toBe(2);
    const bad = await c.client.get<ErrorBody>(`${R}/assignment-table?status=wrong`);
    expect(bad.status).toBe(400);
  });

  it("a department-scoped HR Executive sees only their department; another tenant's people never appear", async () => {
    const c = await company();
    const other = await company();
    const stores = await c.department("Stores");
    const finance = await c.department("Finance");
    const shift = await c.shift("SCOPED");
    const inside = await createEmployee(c.tenant, { departmentId: stores, name: "In Stores" });
    const outside = await createEmployee(c.tenant, { departmentId: finance, name: "In Finance" });
    await createEmployee(other.tenant, { name: "Other Tenant" });
    await c.client.post(`${R}/assignments`, { employeeId: inside.id, shiftId: shift, effectiveFrom: PAST_FROM });

    const { user } = await createUser(c.tenant, Role.Hr, { templates: [] });
    await grantRole(c.tenant, user.id, "hr_executive", { scopeDepartmentId: stores });
    const scoped = createClient(server.baseUrl, tokenFor(user));
    const seen = await scoped.get<Table>(`${R}/assignment-table?pageSize=100`);
    expect(seen.status).toBe(200);
    const ids = seen.body.rows.map((row) => row.employee.id);
    expect(ids).toContain(inside.id);
    expect(ids).not.toContain(outside.id);
    expect(seen.body.rows.every((row) => row.canAssign)).toBe(true);

    const tenantView = await c.client.get<Table>(`${R}/assignment-table?pageSize=100`);
    expect(tenantView.body.rows.some((row) => row.employee.name === "Other Tenant")).toBe(false);
  });

  it("a user with no role gets 403; an employee sees only their own row", async () => {
    const c = await company();
    const { user: nobody } = await createUser(c.tenant, Role.Employee, { templates: [] });
    const refused = await createClient(server.baseUrl, tokenFor(nobody)).get<ErrorBody>(`${R}/assignment-table`);
    expect(refused.status).toBe(403);

    const { user: self, employee } = await createUser(c.tenant, Role.Employee);
    await createEmployee(c.tenant, { name: "Someone Else" });
    const own = await createClient(server.baseUrl, tokenFor(self)).get<Table>(`${R}/assignment-table?pageSize=100`);
    expect(own.status).toBe(200);
    // Nobody else is ever listed to an employee; their own row is listed only if their scope covers it.
    expect(own.body.rows.every((row) => row.employee.id === employee!.id)).toBe(true);
    expect(own.body.rows.some((row) => row.employee.name === "Someone Else")).toBe(false);
  });
});
