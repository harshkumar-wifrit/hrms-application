// Spec 48 part 2 (LVE-007, PRD §13, PLT-007, AC-01): the holiday routes over HTTP against real Postgres — the guards
// (holiday:manage → 403, another tenant's ids → 404, an employee's own picks only), the HR workflow end to end with
// an audit row for every mutation, CSV import through spec 41's parser (preview with row/column/reason, nothing saved
// before confirm, stale previews refused), and the employee's own calendar across a transfer. The service-level
// matrix (concurrency, locks per entity, eligibility rules, revalidation) is holidays.int.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, employmentEventInputSchema, policyDraftSchema, type HolidayCalendarListResponse, type HolidayCalendarView, type HolidayImportPreview, type MyHolidayCalendar } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { todayInTimeZone } from "../lib/dates.js";
import { recordEmploymentEvent } from "../modules/core-hr/employment-history-service.js";
import { createDraft, publishDraft } from "../modules/settings/policy-service.js";
import { accessWith } from "../test-support/access.js";
import { cleanupCreated, createEmployee, createTenant, createUser, tokenFor, type TestSession, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const ZONE = "Asia/Kolkata";
const TODAY = todayInTimeZone(ZONE);
const Y = Number(TODAY.slice(0, 4)) + 1;
const d = (monthDay: string, year = Y): string => `${year}-${monthDay}`;
const H = "/api/holidays";

type ErrorBody = { error: { code: string; message: string; field?: string; details?: Record<string, unknown> } };
type Item<T> = { item: T };

let server: TestServer;

beforeAll(async () => {
  registerJobHandlers();
  server = await startTestServer();
});

afterAll(async () => {
  await server?.close();
  await cleanupCreated();
});

/** POST a CSV file the way the web app's `apiUploadCsv` does. */
const postCsv = async (session: TestSession, path: string, csv: string) => {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method: "POST",
    headers: { cookie: session.cookie, "content-type": "text/csv", "x-file-name": "holidays.csv" },
    body: csv,
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown, text };
};

type Company = {
  tenant: TestTenant;
  hr: ApiClient;
  hrSession: TestSession;
  hrUserId: string;
  branch: (name: string) => Promise<string>;
  employee: (overrides?: { branchId?: string | null; departmentId?: string | null }) => Promise<{ employeeId: string; client: ApiClient; userId: string }>;
  audit: (action: string) => Promise<number>;
};

const company = async (): Promise<Company> => {
  const tenant = await createTenant({ timezone: ZONE });
  const { user: hr } = await createUser(tenant, Role.Hr);
  const hrSession = tokenFor(hr);
  return {
    tenant,
    hr: createClient(server.baseUrl, hrSession),
    hrSession,
    hrUserId: hr.id,
    branch: async (name) => (await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `${name} ${tenant.marker}` } })).id,
    employee: async (overrides = {}) => {
      const employee = await createEmployee(tenant, overrides);
      const { user } = await createUser(tenant, Role.Employee, { employee });
      return { employeeId: employee.id, client: createClient(server.baseUrl, tokenFor(user)), userId: user.id };
    },
    audit: (action) => ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action } }),
  };
};

// ─── Guards ──────────────────────────────────────────────────────────────────────────────────────

describe("Spec 48 routes: permissions and tenant isolation", { timeout: 300_000 }, () => {
  let a: Company;
  let b: Company;
  let bCalendar: string;
  let bHoliday: string;
  beforeAll(async () => {
    a = await company();
    b = await company();
    const created = await b.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Other company", year: Y, optionalAllowance: 1 });
    bCalendar = created.body.item.id;
    bHoliday = (await b.hr.post<Item<{ id: string }>>(`${H}/calendars/${bCalendar}/holidays`, { date: d("03-01"), name: "Theirs", kind: "optional" })).body.item.id;
  });

  it("a user without holiday:manage gets 403 on every management route, and can still read their own calendar", async () => {
    const { client } = await a.employee();
    const probes: [string, string, unknown?][] = [
      ["GET", `${H}/options`],
      ["GET", `${H}/calendars?year=${Y}`],
      ["POST", `${H}/calendars`, { name: "Nope", year: Y }],
      ["POST", `${H}/calendars/any/publish`],
      ["POST", `${H}/calendars/any/assignments`, { branchId: null }],
      ["PATCH", `${H}/holidays/any`, { name: "x" }],
      ["POST", `${H}/picks/any/revoke`, { reason: "Nope nope" }],
    ];
    for (const [method, path, body] of probes) {
      const response = await client.request<ErrorBody>(method, path, { body });
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    expect((await client.get(`${H}/me?year=${Y}`)).status).toBe(200);
  });

  it("another tenant's calendar, holiday and pick ids are 404 — never 403, never their data", async () => {
    expect((await a.hr.get(`${H}/calendars/${bCalendar}`)).status).toBe(404);
    expect((await a.hr.patch(`${H}/calendars/${bCalendar}`, { optionalAllowance: 5 })).status).toBe(404);
    expect((await a.hr.post(`${H}/calendars/${bCalendar}/publish`)).status).toBe(404);
    expect((await a.hr.patch(`${H}/holidays/${bHoliday}`, { name: "Mine now" })).status).toBe(404);
    expect((await postCsv(a.hrSession, `${H}/calendars/${bCalendar}/import/preview`, `date,name,kind\n${d("04-01")},X,mandatory\n`)).status).toBe(404);
    const { client } = await a.employee();
    expect((await client.post(`${H}/me/picks`, { holidayId: bHoliday })).status).toBe(404);
    // A client-supplied tenantId is ignored: still tenant A's (empty) list, never B's calendar.
    const list = await a.hr.get<HolidayCalendarListResponse>(`${H}/calendars?year=${Y}&tenantId=${b.tenant.id}`);
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(bCalendar);
    expect((await ownerPrisma.holiday.findUniqueOrThrow({ where: { id: bHoliday } })).name).toBe("Theirs");
  });

  it("assigning another tenant's branch is refused", async () => {
    const own = (await a.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Branch probe", year: Y })).body.item.id;
    const foreignBranch = await b.branch("Theirs");
    const response = await a.hr.post<ErrorBody>(`${H}/calendars/${own}/assignments`, { branchId: foreignBranch });
    expect(response.status).toBe(400);
    expect(await ownerPrisma.holidayCalendarAssignment.count({ where: { calendarId: own } })).toBe(0);
  });

  it("a login with no employee record has no calendar of its own (403)", async () => {
    const { user } = await createUser(a.tenant, Role.Hr, { withEmployee: false });
    expect((await createClient(server.baseUrl, tokenFor(user)).get(`${H}/me?year=${Y}`)).status).toBe(403);
  });
});

// ─── HR workflow, with an audit row per mutation ─────────────────────────────────────────────────

describe("Spec 48 routes: the HR workflow end to end", { timeout: 300_000 }, () => {
  let c: Company;
  let blr: string;
  let pune: string;
  beforeAll(async () => {
    c = await company();
    blr = await c.branch("Bengaluru");
    pune = await c.branch("Pune");
  });

  it("create → holidays → assign → publish → edit → copy, each step audited; drafts change nobody", async () => {
    const created = await c.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Noida Holiday Calendar", year: Y, optionalAllowance: 2 });
    expect(created.status).toBe(201);
    expect(created.body.item).toMatchObject({ status: "draft", optionalAllowance: 2, holidays: [] });
    const id = created.body.item.id;

    const republic = await c.hr.post<Item<{ id: string }>>(`${H}/calendars/${id}/holidays`, { date: d("01-26"), name: "Republic Day", kind: "mandatory", note: "Example holiday" });
    expect(republic.status).toBe(201);
    await c.hr.post(`${H}/calendars/${id}/holidays`, { date: d("10-20"), name: "Festival", kind: "mandatory" });
    const rh = await c.hr.post<Item<{ id: string }>>(`${H}/calendars/${id}/holidays`, { date: d("12-24"), name: "Restricted A", kind: "optional" });
    const spare = await c.hr.post<Item<{ id: string }>>(`${H}/calendars/${id}/holidays`, { date: d("06-01"), name: "Spare", kind: "optional" });
    // Duplicates and wrong years are refused; zero and negative allowances are validated.
    expect((await c.hr.post<ErrorBody>(`${H}/calendars/${id}/holidays`, { date: d("01-26"), name: "Again", kind: "mandatory" })).status).toBe(409);
    expect((await c.hr.post<ErrorBody>(`${H}/calendars/${id}/holidays`, { date: d("01-26", Y + 1), name: "Wrong year", kind: "mandatory" })).status).toBe(400);
    expect((await c.hr.post<ErrorBody>(`${H}/calendars/${id}/holidays`, { date: d("02-30"), name: "Bad", kind: "mandatory" })).status).toBe(400);
    expect((await c.hr.post<ErrorBody>(`${H}/calendars/${id}/holidays`, { date: d("02-03"), name: "Bad kind", kind: "floating" })).status).toBe(400);
    expect((await c.hr.patch<ErrorBody>(`${H}/calendars/${id}`, { optionalAllowance: -1 })).status).toBe(400);

    const assigned = await c.hr.post<Item<{ id: string; branchName: string }>>(`${H}/calendars/${id}/assignments`, { branchId: blr });
    expect(assigned.status).toBe(201);
    expect(assigned.body.item.branchName).toContain("Bengaluru");
    const asDefault = await c.hr.post<Item<{ id: string }>>(`${H}/calendars/${id}/assignments`, { branchId: null });
    expect(asDefault.status).toBe(201);

    // Before publishing, the year has no coverage at all, and nothing was published to listeners.
    let list = await c.hr.get<HolidayCalendarListResponse>(`${H}/calendars?year=${Y}`);
    expect(list.body.coverage.defaultCoversYear).toBe(false);
    expect(list.body.coverage.uncoveredBranches.map((x) => x.id)).toEqual(expect.arrayContaining([blr, pune]));
    expect(await ownerPrisma.job.count({ where: { tenantId: c.tenant.id, type: "holiday.changed" } })).toBe(0);

    expect((await c.hr.post(`${H}/calendars/${id}/publish`)).status).toBe(200);
    list = await c.hr.get<HolidayCalendarListResponse>(`${H}/calendars?year=${Y}`);
    expect(list.body.items[0]).toMatchObject({ id, status: "published", mandatoryCount: 2, optionalCount: 2, optionalAllowance: 2, isDefault: true });
    expect(list.body.items[0]!.branches.map((x) => x.id)).toEqual([blr]);
    expect(list.body.coverage).toEqual({ defaultCoversYear: true, uncoveredBranches: [] });
    expect(await ownerPrisma.job.count({ where: { tenantId: c.tenant.id, type: "holiday.changed" } })).toBeGreaterThan(0);
    // Publishing twice is a conflict, not a silent success.
    expect((await c.hr.post(`${H}/calendars/${id}/publish`)).status).toBe(409);

    expect((await c.hr.patch(`${H}/calendars/${id}`, { name: "Noida Holiday Calendar (rev)" })).status).toBe(200);
    expect((await c.hr.patch(`${H}/holidays/${republic.body.item.id}`, { note: "National holiday" })).status).toBe(200);
    expect((await c.hr.delete(`${H}/holidays/${spare.body.item.id}`)).status).toBe(200);
    // Copy into the next year: a draft, same names/kinds/notes/allowance, no assignments or picks; the source unchanged.
    const employee = await c.employee({ branchId: blr });
    const picked = await employee.client.post<Item<{ id: string }>>(`${H}/me/picks`, { holidayId: rh.body.item.id });
    expect(picked.status).toBe(201);
    const copy = await c.hr.post<{ item: HolidayCalendarView; skipped: unknown[] }>(`${H}/calendars/${id}/copy`, { name: "Noida Holiday Calendar next", year: Y + 1 });
    expect(copy.status).toBe(201);
    expect(copy.body.item).toMatchObject({ status: "draft", year: Y + 1, optionalAllowance: 2, copiedFromId: id, assignments: [] });
    expect(copy.body.item.holidays.map((h) => [h.date, h.name, h.kind, h.note, h.activePicks])).toEqual([
      [d("01-26", Y + 1), "Republic Day", "mandatory", "National holiday", 0],
      [d("10-20", Y + 1), "Festival", "mandatory", null, 0],
      [d("12-24", Y + 1), "Restricted A", "optional", null, 0],
    ]);
    expect(await ownerPrisma.employeeOptionalHoliday.count({ where: { calendarId: copy.body.item.id } })).toBe(0);
    const source = await c.hr.get<Item<HolidayCalendarView>>(`${H}/calendars/${id}`);
    expect(source.body.item).toMatchObject({ status: "published", year: Y });
    expect(source.body.item.holidays.find((h) => h.id === rh.body.item.id)?.activePicks).toBe(1);

    // HR's conflict resolution: the calendar's future picks, then an explicit, reasoned revocation.
    const picks = await c.hr.get<{ items: { id: string; employee: { id: string } }[] }>(`${H}/calendars/${id}/picks`);
    expect(picks.body.items.map((p) => p.employee.id)).toEqual([employee.employeeId]);
    expect((await c.hr.post(`${H}/picks/${picks.body.items[0]!.id}/revoke`, { reason: "The holiday is being moved" })).status).toBe(200);

    // With the reservation cleared, the assignments can end on 30 Nov: they have been in force, so they are ended, not deleted.
    expect((await c.hr.patch(`${H}/assignments/${assigned.body.item.id}`, { effectiveTo: d("11-30") })).status).toBe(200);
    expect((await c.hr.patch(`${H}/assignments/${asDefault.body.item.id}`, { effectiveTo: d("11-30") })).status).toBe(200);

    for (const action of [
      "holiday.calendar.created",
      "holiday.calendar.updated",
      "holiday.calendar.published",
      "holiday.created",
      "holiday.updated",
      "holiday.deleted",
      "holiday.branch.assigned",
      "holiday.branch.unassigned",
      "holiday.default.changed",
      "holiday.optional.picked",
      "holiday.optional.revoked",
    ]) {
      expect(await c.audit(action), action).toBeGreaterThan(0);
    }
    // Two `holiday.calendar.created`: the calendar and its copy.
    expect(await c.audit("holiday.calendar.created")).toBe(2);
  });

  it("copying a 29 February into a year without one lists it for review instead of moving it", async () => {
    const leap = 2028;
    const created = await c.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Leap", year: leap });
    await c.hr.post(`${H}/calendars/${created.body.item.id}/holidays`, { date: "2028-02-29", name: "Leap day", kind: "mandatory" });
    await c.hr.post(`${H}/calendars/${created.body.item.id}/holidays`, { date: "2028-03-01", name: "Next day", kind: "mandatory" });
    const copy = await c.hr.post<{ item: HolidayCalendarView; skipped: { date: string; name: string }[] }>(`${H}/calendars/${created.body.item.id}/copy`, { name: "Leap copy", year: 2029 });
    expect(copy.status).toBe(201);
    expect(copy.body.skipped).toEqual([{ date: "2028-02-29", name: "Leap day" }]);
    expect(copy.body.item.holidays.map((h) => h.date)).toEqual(["2029-03-01"]);
  });
});

// ─── CSV import (spec 41's parser) ───────────────────────────────────────────────────────────────

describe("Spec 48 routes: CSV import", { timeout: 300_000 }, () => {
  let c: Company;
  let draftId: string;
  beforeAll(async () => {
    c = await company();
    draftId = (await c.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Import target", year: Y, optionalAllowance: 2 })).body.item.id;
    await c.hr.post(`${H}/calendars/${draftId}/holidays`, { date: d("08-15"), name: "Existing", kind: "mandatory" });
  });

  it("the preview lists row, column and reason for a bad date, a duplicate and more — and saves nothing", async () => {
    const csv = [
      "date,name,kind,note",
      `${d("01-26")},Republic Day,mandatory,`,
      `${d("02-30")},Bad date,mandatory,`,
      `${d("01-26")},Republic Day again,mandatory,`,
      `${d("03-01", Y + 1)},Wrong year,optional,`,
      `${d("04-01")},,mandatory,`,
      `${d("05-01")},Bad kind,floating,`,
      `${d("08-15")},Clash with existing,optional,`,
      `${d("12-25")},Example Restricted Holiday,Optional,Pick one`,
    ].join("\n");
    const before = await ownerPrisma.holiday.count({ where: { calendarId: draftId } });
    const preview = await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/preview`, csv);
    expect(preview.status).toBe(200);
    const body = preview.body as HolidayImportPreview;
    expect(body).toMatchObject({ totalRows: 8, validRows: 2, invalidRows: 6 });
    expect(body.rows.map((r) => [r.rowNumber, r.date, r.kind, r.note])).toEqual([
      [2, d("01-26"), "mandatory", null],
      [9, d("12-25"), "optional", "Pick one"],
    ]);
    const byRow = Object.fromEntries(body.issues.map((i) => [i.rowNumber, `${i.column}: ${i.message}`]));
    expect(byRow[3]).toMatch(/^date: "[^"]+" is not a valid date\. Use YYYY-MM-DD .* or DD-MM-YYYY/);
    expect(byRow[4]).toMatch(/^date: Duplicate: row 2/);
    expect(byRow[5]).toMatch(new RegExp(`^date: The date must be in ${Y}`));
    expect(byRow[6]).toMatch(/^name: Name the holiday/);
    expect(byRow[7]).toMatch(/^kind: Use "mandatory" or "optional"/);
    expect(byRow[8]).toMatch(/^date: .*already "Existing".*never overwritten/);
    expect(await ownerPrisma.holiday.count({ where: { calendarId: draftId } })).toBe(before);

    // Confirming a file with errors writes nothing either.
    const refused = await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/confirm?fingerprint=${body.fingerprint}`, csv);
    expect(refused.status).toBe(400);
    expect(await ownerPrisma.holiday.count({ where: { calendarId: draftId } })).toBe(before);
  });

  it("refuses an unreadable file: missing columns, unknown columns, nothing but a header", async () => {
    for (const csv of ["date,name\n2027-01-01,X\n", "date,name,kind,colour\n", "date,name,kind\n"]) {
      expect((await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/preview`, csv)).status).toBe(400);
    }
  });

  it("confirm imports every valid row, never publishes a draft, and refuses a stale preview", async () => {
    const csv = `date,name,kind\n${d("01-26")},Republic Day,mandatory\n${d("05-01")},Example Holiday,mandatory\n${d("12-25")},Example Restricted Holiday,optional\n`;
    const preview = (await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/preview`, csv)).body as HolidayImportPreview;
    expect(preview.invalidRows).toBe(0);

    // Someone changes the calendar between preview and confirm: the preview is stale.
    await c.hr.post(`${H}/calendars/${draftId}/holidays`, { date: d("07-04"), name: "Added meanwhile", kind: "mandatory" });
    const stale = await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/confirm?fingerprint=${preview.fingerprint}`, csv);
    expect(stale.status).toBe(409);
    expect(stale.text).toMatch(/changed since the preview/);
    expect(await ownerPrisma.holiday.count({ where: { calendarId: draftId, date: new Date(`${d("01-26")}T00:00:00Z`) } })).toBe(0);
    // A fingerprint that was never issued is refused too.
    expect((await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/confirm?fingerprint=${"A".repeat(43)}`, csv)).status).toBe(409);
    expect((await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/confirm`, csv)).status).toBe(400);

    const fresh = (await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/preview`, csv)).body as HolidayImportPreview;
    const confirmed = await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/confirm?fingerprint=${fresh.fingerprint}`, csv);
    expect(confirmed.status).toBe(200);
    const result = confirmed.body as { imported: number; calendar: HolidayCalendarView };
    expect(result.imported).toBe(3);
    expect(result.calendar.status).toBe("draft");
    expect(result.calendar.holidays.map((h) => h.name)).toEqual(["Republic Day", "Example Holiday", "Added meanwhile", "Existing", "Example Restricted Holiday"]);
    expect(await c.audit("holiday.imported")).toBe(1);
    // A draft-only import publishes no holiday.changed.
    expect(await ownerPrisma.job.count({ where: { tenantId: c.tenant.id, type: "holiday.changed" } })).toBe(0);
    // The same file again: every row now clashes, nothing is overwritten.
    const again = (await postCsv(c.hrSession, `${H}/calendars/${draftId}/import/preview`, csv)).body as HolidayImportPreview;
    expect(again.invalidRows).toBe(3);
  });

  it("on a published calendar, a locked date is a row error; an open-date import publishes holiday.changed", async () => {
    const published = (await c.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Published target", year: Y })).body.item.id;
    await c.hr.post(`${H}/calendars/${published}/assignments`, { branchId: null });
    expect((await c.hr.post(`${H}/calendars/${published}/publish`)).status).toBe(200);
    await ownerPrisma.periodLock.create({
      data: { tenantId: c.tenant.id, legalEntityId: c.tenant.legalEntityId, kind: "attendance", periodStart: new Date(`${d("02-01")}T00:00:00Z`), periodEnd: new Date(`${d("02-28")}T00:00:00Z`), lockedBy: c.hrUserId },
    });
    const jobsBefore = await ownerPrisma.job.count({ where: { tenantId: c.tenant.id, type: "holiday.changed" } });
    const locked = `date,name,kind\n${d("02-10")},Inside lock,mandatory\n${d("03-10")},Open day,mandatory\n`;
    const preview = (await postCsv(c.hrSession, `${H}/calendars/${published}/import/preview`, locked)).body as HolidayImportPreview;
    expect(preview.issues).toEqual([expect.objectContaining({ rowNumber: 2, column: "date", message: expect.stringMatching(/locked/) })]);

    const open = `date,name,kind\n${d("03-10")},Open day,mandatory\n`;
    const ok = (await postCsv(c.hrSession, `${H}/calendars/${published}/import/preview`, open)).body as HolidayImportPreview;
    expect((await postCsv(c.hrSession, `${H}/calendars/${published}/import/confirm?fingerprint=${ok.fingerprint}`, open)).status).toBe(200);
    const jobs = await ownerPrisma.job.findMany({ where: { tenantId: c.tenant.id, type: "holiday.changed" }, orderBy: { createdAt: "asc" } });
    expect(jobs.length).toBe(jobsBefore + 1);
    expect(jobs.at(-1)!.payload).toMatchObject({ calendarId: published, changeType: "holiday_added", dates: [d("03-10")], branchIds: null });
  });

  it("confirm trusts only the re-sent file: a different file under an earlier fingerprint, or a period locked since the preview, imports nothing", async () => {
    const published = (await c.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name: "Revalidated target", year: Y })).body.item.id;
    // From 1 March: the previous test locked February for this entity, and publishing over a locked period is refused.
    const branchId = await c.branch("Revalidated");
    expect((await c.hr.post(`${H}/calendars/${published}/assignments`, { branchId, effectiveFrom: d("03-01") })).status).toBe(201);
    expect((await c.hr.post(`${H}/calendars/${published}/publish`)).status).toBe(200);
    const count = () => ownerPrisma.holiday.count({ where: { calendarId: published } });
    const jobs = () => ownerPrisma.job.count({ where: { tenantId: c.tenant.id, type: "holiday.changed" } });
    const before = { holidays: await count(), jobs: await jobs() };

    // Tampered: the preview was of one clean row; the confirm smuggles a second row under that fingerprint.
    const clean = `date,name,kind\n${d("04-10")},Clean row,mandatory\n`;
    const cleanPreview = (await postCsv(c.hrSession, `${H}/calendars/${published}/import/preview`, clean)).body as HolidayImportPreview;
    expect(cleanPreview.invalidRows).toBe(0);
    const tampered = `${clean}${d("04-11")},Smuggled row,mandatory\n`;
    const refused = await postCsv(c.hrSession, `${H}/calendars/${published}/import/confirm?fingerprint=${cleanPreview.fingerprint}`, tampered);
    expect(refused.status).toBe(409);

    // A period closed after a clean preview: the confirm validates again under the lock and refuses the row.
    const late = `date,name,kind\n${d("06-10")},Late lock,mandatory\n`;
    const latePreview = (await postCsv(c.hrSession, `${H}/calendars/${published}/import/preview`, late)).body as HolidayImportPreview;
    expect(latePreview.invalidRows).toBe(0);
    await ownerPrisma.periodLock.create({
      data: { tenantId: c.tenant.id, legalEntityId: c.tenant.legalEntityId, kind: "attendance", periodStart: new Date(`${d("06-01")}T00:00:00Z`), periodEnd: new Date(`${d("06-30")}T00:00:00Z`), lockedBy: c.hrUserId },
    });
    const lateConfirm = await postCsv(c.hrSession, `${H}/calendars/${published}/import/confirm?fingerprint=${latePreview.fingerprint}`, late);
    expect(lateConfirm.status).toBe(400);
    expect(lateConfirm.text).toMatch(/locked/);

    expect(await count()).toBe(before.holidays);
    expect(await jobs()).toBe(before.jobs);
  });

  it("an employee cannot import", async () => {
    const { user } = await createUser(c.tenant, Role.Employee);
    expect((await postCsv(tokenFor(user), `${H}/calendars/${draftId}/import/preview`, "date,name,kind\n")).status).toBe(403);
  });
});

// ─── The employee's own calendar ─────────────────────────────────────────────────────────────────

describe("Spec 48 routes: ESS calendar, picks and transfers", { timeout: 300_000 }, () => {
  let c: Company;
  let blr: string;
  let pune: string;
  let blrRh: string[];
  beforeAll(async () => {
    c = await company();
    blr = await c.branch("Bengaluru");
    pune = await c.branch("Pune");
    const make = async (name: string, branchId: string | null, holidays: [string, string, "mandatory" | "optional"][], publish = true) => {
      const id = (await c.hr.post<Item<HolidayCalendarView>>(`${H}/calendars`, { name, year: Y, optionalAllowance: 2 })).body.item.id;
      const ids: string[] = [];
      for (const [date, holidayName, kind] of holidays) ids.push((await c.hr.post<Item<{ id: string }>>(`${H}/calendars/${id}/holidays`, { date, name: holidayName, kind })).body.item.id);
      await c.hr.post(`${H}/calendars/${id}/assignments`, { branchId });
      if (publish) expect((await c.hr.post(`${H}/calendars/${id}/publish`)).status).toBe(200);
      return ids;
    };
    blrRh = await make("Bengaluru", blr, [
      [d("01-26"), "Republic Day", "mandatory"],
      [d("08-14"), "Bengaluru day", "mandatory"],
      [d("03-01"), "RH one", "optional"],
      [d("04-01"), "RH two", "optional"],
      [d("05-01"), "RH three", "optional"],
    ]);
    await make("Pune", pune, [[d("08-15"), "Independence Day", "mandatory"], [d("09-01"), "Pune day", "mandatory"]]);
    // A draft default never shows up for anyone.
    await make("Draft default", null, [[d("11-11"), "Draft holiday", "mandatory"]], false);
  });

  it("allowance 2 over HTTP: two picks, the third refused naming the allowance, a cancel restores it", async () => {
    const me = await c.employee({ branchId: blr });
    const view = async () => (await me.client.get<MyHolidayCalendar>(`${H}/me?year=${Y}`)).body;
    let cal = await view();
    expect(cal.holidays.map((h) => h.name)).toEqual(["Republic Day", "RH one", "RH two", "RH three", "Bengaluru day"]);
    expect(cal.holidays.some((h) => h.name === "Draft holiday")).toBe(false);
    expect(cal.entitlement).toMatchObject({ allowance: 2, eligible: true, remaining: 2 });

    const first = await me.client.post<Item<{ id: string }>>(`${H}/me/picks`, { holidayId: blrRh[2] });
    expect(first.status).toBe(201);
    expect((await me.client.post(`${H}/me/picks`, { holidayId: blrRh[3] })).status).toBe(201);
    const third = await me.client.post<ErrorBody>(`${H}/me/picks`, { holidayId: blrRh[4] });
    expect(third.status).toBe(409);
    expect(third.body.error.message).toMatch(/used all 2 optional holidays/);
    cal = await view();
    expect(cal.entitlement).toMatchObject({ reserved: 2, remaining: 0 });
    expect(cal.holidays.find((h) => h.name === "RH three")).toMatchObject({ canPick: false, unavailableReason: expect.stringMatching(/used your 2/) });
    // Picking a mandatory holiday or the same one twice is refused.
    expect((await me.client.post(`${H}/me/picks`, { holidayId: blrRh[0] })).status).toBe(400);
    expect((await me.client.post(`${H}/me/picks`, { holidayId: blrRh[2] })).status).toBe(409);

    expect((await me.client.post(`${H}/me/picks/${first.body.item.id}/cancel`)).status).toBe(200);
    cal = await view();
    expect(cal.entitlement.remaining).toBe(1);
    expect(cal.holidays.find((h) => h.name === "RH one")).toMatchObject({ pickId: null, canPick: true });
    expect((await me.client.post(`${H}/me/picks`, { holidayId: blrRh[4] })).status).toBe(201);
    expect(await c.audit("holiday.optional.cancelled")).toBe(1);

    // Upcoming: mandatory and picked optional holidays from today.
    const upcoming = await me.client.get<{ items: { name: string; kind: string }[] }>(`${H}/me/upcoming?limit=3`);
    expect(upcoming.body.items).toEqual([
      { date: d("01-26"), name: "Republic Day", kind: "holiday" },
      { date: d("04-01"), name: "RH two", kind: "optional_picked" },
      { date: d("05-01"), name: "RH three", kind: "optional_picked" },
    ]);

    // Someone else cannot cancel these picks: 404, as if they did not exist.
    const other = await c.employee({ branchId: blr });
    const myPick = cal.picks.find((p) => p.status === "active")!;
    expect((await other.client.post(`${H}/me/picks/${myPick.id}/cancel`)).status).toBe(404);
  });

  it("a transfer to Pune effective 15 Aug: the year shows Bengaluru's holidays before it and Pune's from it", async () => {
    const me = await c.employee({ branchId: blr });
    await inTenant(c.tenant.id, () =>
      recordEmploymentEvent(
        me.employeeId,
        employmentEventInputSchema.parse({ type: "transfer", effectiveDate: d("08-15"), reason: "Moved to Pune", changes: { branchId: pune } }),
        { tenantId: c.tenant.id, actorUserId: c.hrUserId, access: accessWith({ "employee:write": "all", "employee:read": "all" }, { userId: c.hrUserId }) },
      ),
    );
    const cal = (await me.client.get<MyHolidayCalendar>(`${H}/me?year=${Y}`)).body;
    expect(cal.segments.map((s) => [s.calendarName, s.from, s.to])).toEqual([
      ["Bengaluru", d("01-01"), d("08-14")],
      ["Pune", d("08-15"), d("12-31")],
    ]);
    expect(cal.holidays.map((h) => h.name)).toEqual(["Republic Day", "RH one", "RH two", "RH three", "Bengaluru day", "Independence Day", "Pune day"]);
  });

  it("an employee outside the eligible groups sees mandatory holidays and cannot pick", async () => {
    const eligibleDept = await ownerPrisma.department.create({ data: { tenantId: c.tenant.id, name: `Eligible ${c.tenant.marker}` } });
    const otherDept = await ownerPrisma.department.create({ data: { tenantId: c.tenant.id, name: `Other ${c.tenant.marker}` } });
    const ctx = { tenantId: c.tenant.id, actorUserId: c.hrUserId };
    const draft = await inTenant(c.tenant.id, () =>
      createDraft("optional_holiday_eligibility", policyDraftSchema.parse({
        scopeType: "branch", scopeId: blr, effectiveFrom: TODAY, changeReason: "Restricted holidays for one group",
        config: { schemaVersion: 1, eligible: "selected", departmentIds: [eligibleDept.id], designationIds: [] },
      }), ctx),
    );
    await inTenant(c.tenant.id, () => publishDraft(draft.id, ctx));

    const outsider = await c.employee({ branchId: blr, departmentId: otherDept.id });
    const cal = (await outsider.client.get<MyHolidayCalendar>(`${H}/me?year=${Y}`)).body;
    expect(cal.entitlement).toMatchObject({ eligible: false, remaining: 0 });
    expect(cal.holidays.filter((h) => h.kind === "mandatory").map((h) => h.name)).toEqual(["Republic Day", "Bengaluru day"]);
    expect(cal.holidays.filter((h) => h.kind === "optional").every((h) => !h.canPick && /not eligible/.test(h.unavailableReason ?? ""))).toBe(true);
    expect((await outsider.client.post(`${H}/me/picks`, { holidayId: blrRh[2] })).status).toBe(403);

    const insider = await c.employee({ branchId: blr, departmentId: eligibleDept.id });
    expect((await insider.client.post(`${H}/me/picks`, { holidayId: blrRh[2] })).status).toBe(201);
  });
});
