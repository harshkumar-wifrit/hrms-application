// Spec 48 part 1 (LVE-007, PRD §13, §6.6 input, PLT-007, §14): holiday calendars per location against real Postgres —
// resolution through history, optional picks and their allowance, transfers, concurrency, locks, the holiday.changed
// hook, tenant isolation, the permission back-fill and the audit trail. Services are called directly (part 2 adds the
// routes). Every group has its own tenant: eligibility and locks are tenant-wide, so groups must not share one.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, employmentEventInputSchema, holidayCalendarCreateSchema, policyDraftSchema } from "@hrms/shared";
import { registerJobHandlers } from "../jobs/handlers.js";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { AppError } from "../lib/errors.js";
import { tenantPrisma } from "../lib/tenant-scope.js";
import { recordEmploymentEvent } from "../modules/core-hr/employment-history-service.js";
import {
  addHoliday,
  assignCalendar,
  copyCalendar,
  createCalendar,
  endAssignment,
  getCalendar,
  publishCalendar,
  removeHoliday,
  updateCalendar,
  updateHoliday,
} from "../modules/holidays/calendar-service.js";
import { deliverHolidayChanged, onHolidayChanged, type HolidayChangedEvent, type HolidayChangedPayload } from "../modules/holidays/holiday-events.js";
import { holidayFor, holidaysBetween, type HolidayDb } from "../modules/holidays/holiday-resolution.js";
import {
  cancelOptionalHoliday,
  getOptionalEntitlement,
  pickOptionalHoliday,
  revokeOptionalPick,
  type EmployeeSelfContext,
  type HolidayAdminContext,
} from "../modules/holidays/optional-picks.js";
import { createDraft, publishDraft } from "../modules/settings/policy-service.js";
import { accessWith } from "../test-support/access.js";
import { cleanupCreated, createEmployee, createTenant, createUser, type TestTenant } from "../test-support/factories.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const ZONE = "Asia/Kolkata";
const TODAY = todayInTimeZone(ZONE);
const THIS_YEAR = Number(TODAY.slice(0, 4));
/** A whole year in the future, so every date in it can be picked and cancelled. */
const Y = THIS_YEAR + 1;
const d = (monthDay: string, year = Y): string => `${year}-${monthDay}`;

/** The refusal a call ends with, or null if it succeeded. */
const failure = async (run: () => Promise<unknown>): Promise<AppError | Error | null> => {
  try {
    await run();
    return null;
  } catch (err) {
    return err as AppError | Error;
  }
};
const statusOf = (err: unknown): number | undefined => (err instanceof AppError ? err.status : undefined);

type World = {
  tenant: TestTenant;
  hrUserId: string;
  admin: HolidayAdminContext;
  run: <T>(fn: () => Promise<T> | T) => Promise<T>;
  branch: (name: string, legalEntityId?: string) => Promise<string>;
  person: (overrides?: { branchId?: string | null; departmentId?: string | null; designationId?: string | null }) => Promise<EmployeeSelfContext>;
  calendar: (name: string, opts?: { year?: number; allowance?: number; branchId?: string | null; publish?: boolean; from?: string; to?: string }) => Promise<string>;
  holiday: (calendarId: string, date: string, name: string, kind?: "mandatory" | "optional") => Promise<string>;
  jobs: () => Promise<HolidayChangedPayload[]>;
};

const world = async (): Promise<World> => {
  const tenant = await createTenant({ timezone: ZONE });
  const { user: hr } = await createUser(tenant, Role.Hr);
  const admin: HolidayAdminContext = { tenantId: tenant.id, actorUserId: hr.id, access: accessWith({ "holiday:manage": "all" }, { userId: hr.id }) };
  const run = <T>(fn: () => Promise<T> | T) => inTenant(tenant.id, fn);
  const w: World = {
    tenant,
    hrUserId: hr.id,
    admin,
    run,
    branch: async (name, legalEntityId = tenant.legalEntityId) =>
      (await ownerPrisma.branch.create({ data: { tenantId: tenant.id, legalEntityId, name: `${name} ${tenant.marker}` } })).id,
    person: async (overrides = {}) => {
      const employee = await createEmployee(tenant, overrides);
      const { user } = await createUser(tenant, Role.Employee, { employee });
      return { tenantId: tenant.id, actorUserId: user.id, employeeId: employee.id };
    },
    calendar: async (name, opts = {}) => {
      const year = opts.year ?? Y;
      const created = await run(() => createCalendar(admin, holidayCalendarCreateSchema.parse({ name, year, optionalAllowance: opts.allowance ?? 0 })));
      if (opts.branchId !== undefined) {
        await run(() => assignCalendar(admin, created.id, { branchId: opts.branchId!, effectiveFrom: opts.from, effectiveTo: opts.to }));
      }
      if (opts.publish ?? true) await run(() => publishCalendar(admin, created.id));
      return created.id;
    },
    holiday: async (calendarId, date, name, kind = "mandatory") => (await run(() => addHoliday(admin, calendarId, { date, name, kind, note: null }))).id,
    jobs: async () =>
      (await ownerPrisma.job.findMany({ where: { tenantId: tenant.id, type: "holiday.changed" }, orderBy: { createdAt: "asc" } })).map(
        (job) => job.payload as unknown as HolidayChangedPayload,
      ),
  };
  return w;
};

// As the API and the worker do at start-up: `holiday.changed` is a registered job type.
beforeAll(() => {
  registerJobHandlers();
});

afterAll(async () => {
  await cleanupCreated();
});

// ─── Calendars and resolution ─────────────────────────────────────────────────────────────────────

describe("Spec 48: calendars, publication and resolution", { timeout: 300_000 }, () => {
  let w: World;
  let blr: string;
  let noida: string;
  beforeAll(async () => {
    w = await world();
    blr = await w.branch("Bengaluru");
    noida = await w.branch("Noida");
  });

  it("a draft calendar affects nobody; publishing makes it apply (multiple calendars per tenant and year)", async () => {
    const emp = await w.person({ branchId: blr });
    const draft = await w.calendar("Bengaluru", { branchId: blr, publish: false });
    await w.holiday(draft, d("01-26"), "Republic Day");
    await w.calendar("Spare list", { publish: false });
    expect((await w.run(() => holidayFor(emp.employeeId, d("01-26")))).kind).toBe("none");
    expect((await w.run(() => holidayFor(emp.employeeId, d("01-26")))).calendarId).toBeNull();
    expect(await w.jobs()).toEqual([]); // draft-only edits publish nothing

    await w.run(() => publishCalendar(w.admin, draft));
    const answer = await w.run(() => holidayFor(emp.employeeId, d("01-26")));
    expect(answer).toMatchObject({ kind: "holiday", name: "Republic Day", calendarId: draft, calendarSource: "branch" });
    expect((await w.run(() => holidayFor(emp.employeeId, d("01-27")))).kind).toBe("none");
    expect(await ownerPrisma.holidayCalendar.count({ where: { tenantId: w.tenant.id, year: Y } })).toBe(2);
  });

  it("a branch with no calendar uses the company default — a fallback, never an extra source", async () => {
    const defaultCal = await w.calendar("Company default", { branchId: null });
    await w.holiday(defaultCal, d("03-08"), "Default-only day");
    const inNoida = await w.person({ branchId: noida });
    const noBranch = await w.person({ branchId: null });
    const inBlr = await w.person({ branchId: blr });
    expect(await w.run(() => holidayFor(inNoida.employeeId, d("03-08")))).toMatchObject({ kind: "holiday", name: "Default-only day", calendarSource: "default" });
    expect(await w.run(() => holidayFor(noBranch.employeeId, d("03-08")))).toMatchObject({ kind: "holiday", calendarSource: "default" });
    // Bengaluru has its own calendar: the default's holidays never reach it.
    expect(await w.run(() => holidayFor(inBlr.employeeId, d("03-08")))).toMatchObject({ kind: "none", calendarSource: "branch" });
  });

  it("answers 'no calendar' (not a working day) when nothing is configured for the date", async () => {
    const emp = await w.person({ branchId: noida });
    const answer = await w.run(() => holidayFor(emp.employeeId, d("06-01", Y + 3)));
    expect(answer).toEqual({ date: d("06-01", Y + 3), kind: "none", name: null, holidayId: null, calendarId: null, calendarSource: null });
  });

  it("refuses a second company default and a second calendar for one branch on the same days", async () => {
    const second = await w.calendar("Another default", { branchId: null, publish: false });
    const refused = await failure(() => w.run(() => publishCalendar(w.admin, second)));
    expect(statusOf(refused)).toBe(409);
    expect(refused?.message).toMatch(/company default already has "Company default"/i);
    expect((await ownerPrisma.holidayCalendar.findUniqueOrThrow({ where: { id: second } })).status).toBe("draft");

    const rival = await w.calendar("Rival Bengaluru", { publish: true });
    const clash = await failure(() => w.run(() => assignCalendar(w.admin, rival, { branchId: blr, effectiveFrom: d("06-01"), effectiveTo: d("06-30") })));
    expect(statusOf(clash)).toBe(409);
    expect(clash?.message).toMatch(/already has "Bengaluru"/);
  });

  it("validates holiday dates, the calendar year, duplicates and the allowance", async () => {
    const cal = await w.calendar("Validation", { publish: false });
    expect(statusOf(await failure(() => w.run(() => addHoliday(w.admin, cal, { date: d("01-01", Y + 1), name: "Wrong year", kind: "mandatory", note: null }))))).toBe(400);
    expect(statusOf(await failure(() => w.run(() => addHoliday(w.admin, cal, { date: d("02-30"), name: "Impossible", kind: "mandatory", note: null }))))).toBe(400);
    await w.holiday(cal, d("10-02"), "Gandhi Jayanti");
    const duplicate = await failure(() => w.holiday(cal, d("10-02"), "Second name"));
    expect(statusOf(duplicate)).toBe(409);
    // The database keeps its own rules whatever the service is given: no negative allowance, no date outside the year.
    expect(await failure(() => w.run(() => updateCalendar(w.admin, cal, { optionalAllowance: -1 })))).not.toBeNull();
    expect(await failure(() => ownerPrisma.holiday.create({
      data: { tenantId: w.tenant.id, calendarId: cal, date: new Date(`${d("01-01", Y + 1)}T00:00:00Z`), name: "Backstop", kind: "mandatory", createdBy: "test" },
    }))).not.toBeNull();
    const zero = await w.run(() => updateCalendar(w.admin, cal, { optionalAllowance: 0 }));
    expect(zero.optionalAllowance).toBe(0);
  });

  it("copies a calendar into the next year as an editable draft, skipping a 29 February it cannot place", async () => {
    // Find a leap year ahead so the copy target is a common year.
    const leap = [Y, Y + 1, Y + 2, Y + 3].find((year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0)!;
    const source = await w.calendar("Leap source", { year: leap, allowance: 3, publish: false });
    await w.holiday(source, d("02-29", leap), "Leap day");
    await w.holiday(source, d("08-15", leap), "Independence Day");
    const copy = await w.run(() => copyCalendar(w.admin, source, { name: "Leap source copy", year: leap + 1 }));
    expect(copy.calendar).toMatchObject({ status: "draft", year: leap + 1, optionalAllowance: 3, copiedFromId: source });
    expect(copy.calendar.holidays.map((h) => h.date)).toEqual([d("08-15", leap + 1)]);
    expect(copy.skipped).toEqual([{ date: d("02-29", leap), name: "Leap day" }]);
  });

  it("holidaysBetween resolves a whole year with a fixed number of queries, across year boundaries", async () => {
    const emp = await w.person({ branchId: blr });
    let calls = 0;
    const count = <T extends object>(delegate: T): T =>
      new Proxy(delegate, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver) as unknown;
          return typeof value === "function" ? (...args: unknown[]) => { calls += 1; return (value as (...a: unknown[]) => unknown).apply(target, args); } : value;
        },
      });
    const db = {
      tenant: count(tenantPrisma.tenant), employee: count(tenantPrisma.employee), employmentEvent: count(tenantPrisma.employmentEvent),
      holidayCalendarAssignment: count(tenantPrisma.holidayCalendarAssignment), holiday: count(tenantPrisma.holiday),
      holidayCalendar: count(tenantPrisma.holidayCalendar), employeeOptionalHoliday: count(tenantPrisma.employeeOptionalHoliday),
      policyVersion: count(tenantPrisma.policyVersion),
    } as unknown as HolidayDb;
    const week = await w.run(() => holidaysBetween(emp.employeeId, d("01-20"), d("01-26"), db));
    const weekCalls = calls;
    calls = 0;
    const span = await w.run(() => holidaysBetween(emp.employeeId, d("12-01", Y - 1), d("12-31"), db));
    expect(calls).toBe(weekCalls);
    expect(calls).toBeLessThanOrEqual(6);
    expect(week.at(-1)).toMatchObject({ date: d("01-26"), kind: "holiday" });
    expect(span).toHaveLength(31 + (((Y % 4 === 0 && Y % 100 !== 0) || Y % 400 === 0) ? 366 : 365));
    expect(span.find((a) => a.date === d("01-26"))?.kind).toBe("holiday");
    expect(span.find((a) => a.date === d("12-15", Y - 1))?.calendarId).toBeNull();
    expect(statusOf(await failure(() => w.run(() => holidaysBetween(emp.employeeId, d("01-01"), d("01-01", Y + 3)))))).toBe(400);
    expect(statusOf(await failure(() => w.run(() => holidaysBetween(emp.employeeId, d("01-02"), d("01-01")))))).toBe(400);
  });
});

// ─── History: transfers and changing assignments ──────────────────────────────────────────────────

describe("Spec 48: historical placement and assignments", { timeout: 300_000 }, () => {
  let w: World;
  let blr: string;
  let pune: string;
  beforeAll(async () => {
    w = await world();
    blr = await w.branch("Bengaluru");
    pune = await w.branch("Pune");
    const blrCal = await w.calendar("Bengaluru", { branchId: blr });
    const puneCal = await w.calendar("Pune", { branchId: pune });
    await w.holiday(blrCal, d("08-14"), "Bengaluru day");
    await w.holiday(blrCal, d("08-16"), "Bengaluru later day");
    await w.holiday(puneCal, d("08-15"), "Independence Day");
    await w.holiday(puneCal, d("08-16"), "Pune day");
    await w.holiday(blrCal, d("08-15"), "Bengaluru Independence Day");
  });

  it("an employee transferred to Pune effective 15 Aug gets Bengaluru's holidays before and Pune's from that date", async () => {
    const emp = await w.person({ branchId: blr });
    const hrAccess = accessWith({ "employee:write": "all", "employee:read": "all" }, { userId: w.hrUserId });
    await w.run(() =>
      recordEmploymentEvent(
        emp.employeeId,
        employmentEventInputSchema.parse({ type: "transfer", effectiveDate: d("08-15"), reason: "Moved to Pune", changes: { branchId: pune } }),
        { tenantId: w.tenant.id, actorUserId: w.hrUserId, access: hrAccess },
      ),
    );
    const on = async (date: string) => w.run(() => holidayFor(emp.employeeId, date));
    expect(await on(d("08-14"))).toMatchObject({ kind: "holiday", name: "Bengaluru day" });
    expect(await on(d("08-15"))).toMatchObject({ kind: "holiday", name: "Independence Day" });
    expect(await on(d("08-16"))).toMatchObject({ kind: "holiday", name: "Pune day" });
    const range = await w.run(() => holidaysBetween(emp.employeeId, d("08-13"), d("08-17")));
    expect(range.map((a) => a.name)).toEqual([null, "Bengaluru day", "Independence Day", "Pune day", null]);
    // A colleague who stays in Bengaluru is unaffected.
    const stayer = await w.person({ branchId: blr });
    expect((await w.run(() => holidayFor(stayer.employeeId, d("08-15")))).name).toBe("Bengaluru Independence Day");
  });

  it("a branch whose calendar changes mid-year keeps Calendar A for the earlier dates", async () => {
    const mysore = await w.branch("Mysore");
    const a = await w.calendar("Mysore A", { branchId: mysore, from: d("01-01"), to: d("06-30") });
    const b = await w.calendar("Mysore B", { branchId: mysore, from: d("07-01"), to: d("12-31") });
    await w.holiday(a, d("03-01"), "A in March");
    await w.holiday(a, d("09-01"), "A in September");
    await w.holiday(b, d("03-01"), "B in March");
    await w.holiday(b, d("09-01"), "B in September");
    const emp = await w.person({ branchId: mysore });
    expect((await w.run(() => holidayFor(emp.employeeId, d("03-01")))).name).toBe("A in March");
    expect((await w.run(() => holidayFor(emp.employeeId, d("09-01")))).name).toBe("B in September");
  });

  it("a replaced company default keeps answering for the days it covered", async () => {
    const d1 = await w.calendar("Default H1", { branchId: null, from: d("01-01"), to: d("12-31") });
    await w.holiday(d1, d("02-02"), "H1 default day");
    await w.holiday(d1, d("10-10"), "H1 late day");
    const assignment = (await w.run(() => getCalendar(w.admin, d1))).assignments[0]!;
    await w.run(() => endAssignment(w.admin, assignment.id, { effectiveTo: d("06-30") }));
    const d2 = await w.calendar("Default H2", { branchId: null, from: d("07-01"), to: d("12-31") });
    await w.holiday(d2, d("10-10"), "H2 default day");
    const emp = await w.person({ branchId: null });
    expect((await w.run(() => holidayFor(emp.employeeId, d("02-02")))).name).toBe("H1 default day");
    expect((await w.run(() => holidayFor(emp.employeeId, d("10-10")))).name).toBe("H2 default day");
    // The ended assignment keeps its row: history stays.
    expect((await ownerPrisma.holidayCalendarAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).effectiveTo.toISOString().slice(0, 10)).toBe(d("06-30"));
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: w.tenant.id, action: "holiday.default.changed" } })).toBeGreaterThanOrEqual(3);
  });
});

// ─── Optional holidays ────────────────────────────────────────────────────────────────────────────

describe("Spec 48: optional holidays — picking, cancelling and the allowance", { timeout: 300_000 }, () => {
  let w: World;
  let branch: string;
  let cal: string;
  let opt: string[];
  let mandatory: string;
  beforeAll(async () => {
    w = await world();
    branch = await w.branch("Plant");
    cal = await w.calendar("Plant", { branchId: branch, allowance: 2 });
    opt = [];
    for (const [md, name] of [["03-10", "RH one"], ["04-10", "RH two"], ["05-10", "RH three"], ["06-10", "RH four"]] as const) {
      opt.push(await w.holiday(cal, d(md), name, "optional"));
    }
    mandatory = await w.holiday(cal, d("01-26"), "Republic Day");
  });

  it("allowance 2: two picks succeed, the third is refused naming the allowance; a cancel frees a pick; a cancelled date can be picked again", async () => {
    const emp = await w.person({ branchId: branch });
    const first = await w.run(() => pickOptionalHoliday(emp, opt[0]!));
    await w.run(() => pickOptionalHoliday(emp, opt[1]!));
    const third = await failure(() => w.run(() => pickOptionalHoliday(emp, opt[2]!)));
    expect(statusOf(third)).toBe(409);
    expect(third?.message).toMatch(/all 2 optional holidays allowed for/);
    expect((await w.run(() => holidayFor(emp.employeeId, d("03-10"))))).toMatchObject({ kind: "optional_picked", name: "RH one" });
    expect((await w.run(() => holidayFor(emp.employeeId, d("05-10")))).kind).toBe("none");

    await w.run(() => cancelOptionalHoliday(emp, first.id));
    expect((await w.run(() => holidayFor(emp.employeeId, d("03-10")))).kind).toBe("none");
    const replacement = await w.run(() => pickOptionalHoliday(emp, opt[2]!));
    await w.run(() => cancelOptionalHoliday(emp, replacement.id));
    const again = await w.run(() => pickOptionalHoliday(emp, opt[0]!));
    expect(again.status).toBe("active");
    const history = await ownerPrisma.employeeOptionalHoliday.findMany({ where: { employeeId: emp.employeeId }, orderBy: { pickedAt: "asc" } });
    expect(history.map((p) => p.status)).toEqual(["cancelled", "active", "cancelled", "active"]);
    const entitlement = await w.run(() => getOptionalEntitlement(emp.employeeId, Y));
    expect(entitlement).toMatchObject({ allowance: 2, eligible: true, consumed: 0, reserved: 2, remaining: 0 });
  });

  it("refuses a mandatory holiday, a duplicate, a draft calendar's holiday and another branch's calendar", async () => {
    const emp = await w.person({ branchId: branch });
    expect(statusOf(await failure(() => w.run(() => pickOptionalHoliday(emp, mandatory))))).toBe(400);
    await w.run(() => pickOptionalHoliday(emp, opt[3]!));
    expect(statusOf(await failure(() => w.run(() => pickOptionalHoliday(emp, opt[3]!))))).toBe(409);

    const draft = await w.calendar("Draft optional", { publish: false });
    const draftHoliday = await w.holiday(draft, d("07-07"), "Draft RH", "optional");
    expect(statusOf(await failure(() => w.run(() => pickOptionalHoliday(emp, draftHoliday))))).toBe(404);

    const elsewhere = await w.branch("Elsewhere");
    const otherCal = await w.calendar("Elsewhere", { branchId: elsewhere, allowance: 5 });
    const otherHoliday = await w.holiday(otherCal, d("07-08"), "Elsewhere RH", "optional");
    const refused = await failure(() => w.run(() => pickOptionalHoliday(emp, otherHoliday)));
    expect(statusOf(refused)).toBe(400);
    expect(refused?.message).toMatch(/not in the holiday calendar that applies to you/);
  });

  it("a zero allowance means no entitlement", async () => {
    const zeroBranch = await w.branch("Zero");
    const zeroCal = await w.calendar("Zero", { branchId: zeroBranch, allowance: 0 });
    const holiday = await w.holiday(zeroCal, d("09-09"), "Zero RH", "optional");
    const emp = await w.person({ branchId: zeroBranch });
    expect(statusOf(await failure(() => w.run(() => pickOptionalHoliday(emp, holiday))))).toBe(409);
    expect((await w.run(() => getOptionalEntitlement(emp.employeeId, Y))).remaining).toBe(0);
  });

  it("today and past days cannot be picked or cancelled; a consumed pick stays a holiday", async () => {
    const yesterday = addDaysToIso(TODAY, -1);
    const current = await w.calendar("This year", { year: THIS_YEAR, branchId: branch, allowance: 5 });
    const todayHoliday = await w.holiday(current, TODAY, "Today RH", "optional");
    const emp = await w.person({ branchId: branch });
    const refused = await failure(() => w.run(() => pickOptionalHoliday(emp, todayHoliday)));
    expect(statusOf(refused)).toBe(400);
    expect(refused?.message).toMatch(/only before its date/);

    // Picks made earlier (inserted as they would have been) are consumed today: no cancelling, still a holiday.
    const consumedToday = await ownerPrisma.employeeOptionalHoliday.create({
      data: { tenantId: w.tenant.id, employeeId: emp.employeeId, holidayId: todayHoliday, holidayName: "Today RH", calendarId: current, date: new Date(`${TODAY}T00:00:00Z`), pickedBy: emp.actorUserId },
    });
    expect(statusOf(await failure(() => w.run(() => cancelOptionalHoliday(emp, consumedToday.id))))).toBe(400);
    expect((await w.run(() => holidayFor(emp.employeeId, TODAY))).kind).toBe("optional_picked");
    if (yesterday.startsWith(String(THIS_YEAR))) {
      const pastHoliday = await w.run(() => addHoliday(w.admin, current, { date: yesterday, name: "Yesterday RH", kind: "optional", note: null }));
      const past = await ownerPrisma.employeeOptionalHoliday.create({
        data: { tenantId: w.tenant.id, employeeId: emp.employeeId, holidayId: pastHoliday.id, holidayName: "Yesterday RH", calendarId: current, date: new Date(`${yesterday}T00:00:00Z`), pickedBy: emp.actorUserId },
      });
      expect(statusOf(await failure(() => w.run(() => cancelOptionalHoliday(emp, past.id))))).toBe(400);
      // HR cannot take a consumed holiday back either.
      expect(statusOf(await failure(() => w.run(() => revokeOptionalPick(w.admin, past.id, "Administrative shortcut"))))).toBe(409);
      // A holiday that was taken cannot become mandatory (that would rewrite consumption).
      expect(statusOf(await failure(() => w.run(() => updateHoliday(w.admin, pastHoliday.id, { kind: "mandatory" }))))).toBe(409);
    }
  });

  it("another employee cannot cancel someone's pick", async () => {
    const owner = await w.person({ branchId: branch });
    const intruder = await w.person({ branchId: branch });
    const pick = await w.run(() => pickOptionalHoliday(owner, opt[1]!));
    expect(statusOf(await failure(() => w.run(() => cancelOptionalHoliday(intruder, pick.id))))).toBe(404);
  });

  it("a picked holiday cannot be moved or removed until HR revokes the picks; optional → mandatory gives them back", async () => {
    const emp = await w.person({ branchId: branch });
    const special = await w.holiday(cal, d("11-11"), "Special RH", "optional");
    const pick = await w.run(() => pickOptionalHoliday(emp, special));
    expect(statusOf(await failure(() => w.run(() => updateHoliday(w.admin, special, { date: d("11-12") }))))).toBe(409);
    expect(statusOf(await failure(() => w.run(() => removeHoliday(w.admin, special))))).toBe(409);
    // A rename is fine and follows the active pick.
    await w.run(() => updateHoliday(w.admin, special, { name: "Special RH renamed" }));
    expect((await ownerPrisma.employeeOptionalHoliday.findUniqueOrThrow({ where: { id: pick.id } })).holidayName).toBe("Special RH renamed");

    await w.run(() => updateHoliday(w.admin, special, { kind: "mandatory" }));
    const after = await ownerPrisma.employeeOptionalHoliday.findUniqueOrThrow({ where: { id: pick.id } });
    expect(after).toMatchObject({ status: "revoked", cancelReason: "It is now a mandatory holiday for everyone" });
    expect((await w.run(() => holidayFor(emp.employeeId, d("11-11")))).kind).toBe("holiday");
    expect(await ownerPrisma.notification.count({ where: { tenantId: w.tenant.id, userId: emp.actorUserId, type: "HOLIDAY-PICK-REVOKED" } })).toBe(1);
    // With no active picks left it can be removed; the pick history stays.
    await w.run(() => removeHoliday(w.admin, special));
    expect(await ownerPrisma.employeeOptionalHoliday.count({ where: { id: pick.id } })).toBe(1);
  });

  it("lowering the allowance below existing reservations is refused until HR revokes one", async () => {
    const tight = await w.branch("Tight");
    const tightCal = await w.calendar("Tight", { branchId: tight, allowance: 2 });
    const a = await w.holiday(tightCal, d("02-14"), "Tight A", "optional");
    const b = await w.holiday(tightCal, d("02-15"), "Tight B", "optional");
    const emp = await w.person({ branchId: tight });
    await w.run(() => pickOptionalHoliday(emp, a));
    const second = await w.run(() => pickOptionalHoliday(emp, b));
    const refused = await failure(() => w.run(() => updateCalendar(w.admin, tightCal, { optionalAllowance: 1 })));
    expect(statusOf(refused)).toBe(409);
    expect((refused as AppError).details?.picks).toHaveLength(1);
    expect((await ownerPrisma.holidayCalendar.findUniqueOrThrow({ where: { id: tightCal } })).optionalAllowance).toBe(2);
    await w.run(() => revokeOptionalPick(w.admin, second.id, "Allowance reduced by policy"));
    await w.run(() => updateCalendar(w.admin, tightCal, { optionalAllowance: 1 }));
    expect((await ownerPrisma.holidayCalendar.findUniqueOrThrow({ where: { id: tightCal } })).optionalAllowance).toBe(1);
  });
});

// ─── Eligibility and transfers ────────────────────────────────────────────────────────────────────

describe("Spec 48: eligibility and transfers", { timeout: 300_000 }, () => {
  let w: World;
  let small: string; // allowance 2
  let large: string; // allowance 4
  let smallCal: string;
  let largeCal: string;
  const hrAccess = () => accessWith({ "employee:write": "all", "employee:read": "all", "policy:configure": "all" }, { userId: w.hrUserId });
  const transfer = (employeeId: string, branchId: string, date: string) =>
    w.run(() =>
      recordEmploymentEvent(
        employeeId,
        employmentEventInputSchema.parse({ type: "transfer", effectiveDate: date, reason: "Transfer", changes: { branchId } }),
        { tenantId: w.tenant.id, actorUserId: w.hrUserId, access: hrAccess() },
      ),
    );
  const optionals = async (calendarId: string, prefix: string, dates: string[]) => {
    const ids: string[] = [];
    for (const [i, date] of dates.entries()) ids.push(await w.holiday(calendarId, date, `${prefix} ${i + 1}`, "optional"));
    return ids;
  };
  let smallDays: string[];
  let largeDays: string[];
  beforeAll(async () => {
    w = await world();
    small = await w.branch("Small");
    large = await w.branch("Large");
    smallCal = await w.calendar("Small", { branchId: small, allowance: 2 });
    largeCal = await w.calendar("Large", { branchId: large, allowance: 4 });
    smallDays = await optionals(smallCal, "Small RH", [d("02-01"), d("02-02"), d("09-01"), d("09-02"), d("09-03")]);
    largeDays = await optionals(largeCal, "Large RH", [d("02-03"), d("02-04"), d("02-05"), d("09-04"), d("09-05"), d("09-06"), d("09-07")]);
  });

  it("a higher allowance after a transfer: 2 → 4 with 1 used leaves 3, and the year never resets", async () => {
    const emp = await w.person({ branchId: small });
    await w.run(() => pickOptionalHoliday(emp, smallDays[0]!)); // 1 Feb, on the small calendar
    await transfer(emp.employeeId, large, d("06-01"));
    for (const id of largeDays.slice(3, 6)) await w.run(() => pickOptionalHoliday(emp, id)); // three September picks
    const fifth = await failure(() => w.run(() => pickOptionalHoliday(emp, largeDays[6]!)));
    expect(statusOf(fifth)).toBe(409);
    expect(fifth?.message).toMatch(/all 4/);
    // The February pick predates the transfer and stays valid.
    expect((await w.run(() => holidayFor(emp.employeeId, d("02-01")))).kind).toBe("optional_picked");
  });

  it("a lower allowance after a transfer: 4 → 2 with 3 used leaves none, and nothing earlier is undone", async () => {
    const emp = await w.person({ branchId: large });
    for (const id of largeDays.slice(0, 3)) await w.run(() => pickOptionalHoliday(emp, id)); // 3–5 Feb
    await transfer(emp.employeeId, small, d("06-01"));
    expect(statusOf(await failure(() => w.run(() => pickOptionalHoliday(emp, smallDays[2]!))))).toBe(409);
    expect(await ownerPrisma.employeeOptionalHoliday.count({ where: { employeeId: emp.employeeId, status: "active" } })).toBe(3);
  });

  it("a transfer revokes a future pick on the calendar that no longer applies — explicit, audited, notified", async () => {
    const emp = await w.person({ branchId: large });
    const pick = await w.run(() => pickOptionalHoliday(emp, largeDays[3]!)); // 4 Sep, large calendar
    const jobsBefore = (await w.jobs()).length;
    await transfer(emp.employeeId, small, d("08-01"));
    const after = await ownerPrisma.employeeOptionalHoliday.findUniqueOrThrow({ where: { id: pick.id } });
    expect(after.status).toBe("revoked");
    expect(after.cancelReason).toMatch(/different holiday calendar/);
    expect((await w.run(() => holidayFor(emp.employeeId, d("09-04")))).kind).toBe("none");
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: w.tenant.id, action: "holiday.optional.revoked", recordId: pick.id } })).toBe(1);
    expect(await ownerPrisma.notification.count({ where: { userId: emp.actorUserId, type: "HOLIDAY-PICK-REVOKED" } })).toBe(1);
    const revokedEvent = (await w.jobs()).slice(jobsBefore).find((job) => job.changeType === "optional_revoked");
    expect(revokedEvent).toMatchObject({ employeeIds: [emp.employeeId], dates: [d("09-04")] });
    // The allowance came back: the small calendar's September day can be picked.
    await w.run(() => pickOptionalHoliday(emp, smallDays[3]!));
  });

  it("a new calendar year has its own consumption", async () => {
    const emp = await w.person({ branchId: small });
    await w.run(() => pickOptionalHoliday(emp, smallDays[0]!));
    await w.run(() => pickOptionalHoliday(emp, smallDays[1]!));
    const next = await w.calendar("Small next year", { year: Y + 1, branchId: small, allowance: 1 });
    const nextDay = await w.holiday(next, d("02-01", Y + 1), "Next year RH", "optional");
    await w.run(() => pickOptionalHoliday(emp, nextDay));
    expect((await w.run(() => getOptionalEntitlement(emp.employeeId, Y + 1)))).toMatchObject({ allowance: 1, reserved: 1, remaining: 0 });
  });

  it("restricted eligibility (department or designation, effective-dated, per branch) — and an eligibility change revokes future picks", async () => {
    const restricted = await w.branch("Restricted");
    const restrictedCal = await w.calendar("Restricted", { branchId: restricted, allowance: 2 });
    const [rh1, rh2] = await optionals(restrictedCal, "Restricted RH", [d("10-01"), d("10-02")]);
    const production = await ownerPrisma.department.create({ data: { tenantId: w.tenant.id, name: `Production ${w.tenant.marker}` } });
    const office = await ownerPrisma.department.create({ data: { tenantId: w.tenant.id, name: `Office ${w.tenant.marker}` } });
    const insider = await w.person({ branchId: restricted, departmentId: production.id });
    const outsider = await w.person({ branchId: restricted, departmentId: office.id });
    const elsewhere = await w.person({ branchId: small, departmentId: office.id });

    const policyCtx = { tenantId: w.tenant.id, actorUserId: w.hrUserId };
    const draft = await w.run(() =>
      createDraft("optional_holiday_eligibility", policyDraftSchema.parse({
        scopeType: "branch", scopeId: restricted, effectiveFrom: d("01-01"), changeReason: "Only production staff get RH",
        config: { schemaVersion: 1, eligible: "selected", departmentIds: [production.id], designationIds: [] },
      }), policyCtx),
    );
    await w.run(() => publishDraft(draft.id, policyCtx));

    await w.run(() => pickOptionalHoliday(insider, rh1!));
    const refused = await failure(() => w.run(() => pickOptionalHoliday(outsider, rh2!)));
    expect(statusOf(refused)).toBe(403);
    expect((await w.run(() => getOptionalEntitlement(outsider.employeeId, Y))).eligible).toBe(false);
    // The branch-scoped rule does not reach another branch (default: everyone eligible).
    await w.run(() => pickOptionalHoliday(elsewhere, smallDays[4]!));

    // Narrow it from 1 Sep to designations only: the insider's October pick is revoked by the publish itself.
    const engineer = await ownerPrisma.designation.create({ data: { tenantId: w.tenant.id, name: `Engineer ${w.tenant.marker}` } });
    const next = await w.run(() =>
      createDraft("optional_holiday_eligibility", policyDraftSchema.parse({
        scopeType: "branch", scopeId: restricted, effectiveFrom: d("09-01"), changeReason: "Engineers only from September",
        config: { schemaVersion: 1, eligible: "selected", departmentIds: [], designationIds: [engineer.id] },
      }), policyCtx),
    );
    await w.run(() => publishDraft(next.id, policyCtx));
    const insiderPick = await ownerPrisma.employeeOptionalHoliday.findFirstOrThrow({ where: { employeeId: insider.employeeId } });
    expect(insiderPick).toMatchObject({ status: "revoked" });
    expect(insiderPick.cancelReason).toMatch(/Not eligible/);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: w.tenant.id, action: "holiday.eligibility.changed" } })).toBe(2);
    expect((await w.jobs()).some((job) => job.changeType === "eligibility_changed" && job.branchIds?.[0] === restricted)).toBe(true);
  });

  it("refuses an eligibility rule naming another tenant's department", async () => {
    const other = await createTenant();
    const foreignDept = await ownerPrisma.department.create({ data: { tenantId: other.id, name: `Foreign ${other.marker}` } });
    const refused = await failure(() =>
      w.run(() =>
        createDraft("optional_holiday_eligibility", policyDraftSchema.parse({
          scopeType: "none", scopeId: null, effectiveFrom: d("01-01"), changeReason: "Cross-tenant reference",
          config: { schemaVersion: 1, eligible: "selected", departmentIds: [foreignDept.id], designationIds: [] },
        }), { tenantId: w.tenant.id, actorUserId: w.hrUserId }),
      ),
    );
    expect(statusOf(refused)).toBe(400);
    expect((refused as AppError).field).toBe("config.departmentIds");
  });
});

// ─── Concurrency ──────────────────────────────────────────────────────────────────────────────────

describe("Spec 48: concurrency", { timeout: 300_000 }, () => {
  let w: World;
  let branch: string;
  let cal: string;
  let days: string[];
  beforeAll(async () => {
    w = await world();
    branch = await w.branch("Race");
    cal = await w.calendar("Race", { branchId: branch, allowance: 1 });
    days = [];
    for (const md of ["04-01", "04-02", "04-03", "04-04"]) days.push(await w.holiday(cal, d(md), `Race ${md}`, "optional"));
  });

  const activeOf = (employeeId: string) => ownerPrisma.employeeOptionalHoliday.count({ where: { employeeId, status: "active" } });

  it("two requests competing for the last pick: exactly one wins", async () => {
    const emp = await w.person({ branchId: branch });
    const results = await Promise.allSettled([w.run(() => pickOptionalHoliday(emp, days[0]!)), w.run(() => pickOptionalHoliday(emp, days[1]!))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(statusOf((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toBe(409);
    expect(await activeOf(emp.employeeId)).toBe(1);
  });

  it("the same pick submitted twice at once: exactly one is recorded", async () => {
    const emp = await w.person({ branchId: branch });
    const results = await Promise.allSettled([w.run(() => pickOptionalHoliday(emp, days[2]!)), w.run(() => pickOptionalHoliday(emp, days[2]!))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await activeOf(emp.employeeId)).toBe(1);
  });

  it("a cancellation racing a new pick never exceeds the allowance", async () => {
    const emp = await w.person({ branchId: branch });
    const held = await w.run(() => pickOptionalHoliday(emp, days[0]!));
    await Promise.allSettled([w.run(() => cancelOptionalHoliday(emp, held.id)), w.run(() => pickOptionalHoliday(emp, days[3]!))]);
    expect(await activeOf(emp.employeeId)).toBeLessThanOrEqual(1);
  });

  it("an allowance cut racing a pick never leaves more picks than the allowance", async () => {
    const roomy = await w.branch("Roomy");
    const roomyCal = await w.calendar("Roomy", { branchId: roomy, allowance: 2 });
    const a = await w.holiday(roomyCal, d("05-01"), "Roomy A", "optional");
    const b = await w.holiday(roomyCal, d("05-02"), "Roomy B", "optional");
    const emp = await w.person({ branchId: roomy });
    await w.run(() => pickOptionalHoliday(emp, a));
    await Promise.allSettled([w.run(() => updateCalendar(w.admin, roomyCal, { optionalAllowance: 1 })), w.run(() => pickOptionalHoliday(emp, b))]);
    const allowance = (await ownerPrisma.holidayCalendar.findUniqueOrThrow({ where: { id: roomyCal } })).optionalAllowance;
    expect(await activeOf(emp.employeeId)).toBeLessThanOrEqual(allowance);
  });

  it("two company defaults published at once: exactly one wins", async () => {
    const first = await w.calendar("Default one", { branchId: null, publish: false });
    const second = await w.calendar("Default two", { branchId: null, publish: false });
    const results = await Promise.allSettled([w.run(() => publishCalendar(w.admin, first)), w.run(() => publishCalendar(w.admin, second))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await ownerPrisma.holidayCalendarAssignment.count({ where: { tenantId: w.tenant.id, branchId: null, active: true } })).toBe(1);
  });

  it("two calendars assigned to one branch at once: exactly one wins", async () => {
    const target = await w.branch("Contested");
    const one = await w.calendar("Contested one", { publish: true });
    const two = await w.calendar("Contested two", { publish: true });
    const results = await Promise.allSettled([
      w.run(() => assignCalendar(w.admin, one, { branchId: target })),
      w.run(() => assignCalendar(w.admin, two, { branchId: target })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await ownerPrisma.holidayCalendarAssignment.count({ where: { branchId: target, active: true } })).toBe(1);
  });
});

// ─── Locked periods ───────────────────────────────────────────────────────────────────────────────

describe("Spec 48: locked attendance periods (PLT-007)", { timeout: 300_000 }, () => {
  let w: World;
  let branch: string;
  let cal: string;
  let movable: string;
  let inside: string;
  beforeAll(async () => {
    w = await world();
    branch = await w.branch("Locked");
    cal = await w.calendar("Locked", { branchId: branch, allowance: 2 });
    inside = await w.holiday(cal, d("01-20"), "Inside the lock");
    movable = await w.holiday(cal, d("02-12"), "Movable");
    // Spec 56 writes locks; until then a row inserted directly is the lock (the spec's own test method).
    await ownerPrisma.periodLock.create({
      data: { tenantId: w.tenant.id, legalEntityId: w.tenant.legalEntityId, kind: "attendance", periodStart: new Date(`${d("01-01")}T00:00:00Z`), periodEnd: new Date(`${d("01-31")}T00:00:00Z`), lockedBy: w.hrUserId },
    });
  });

  it("adding a holiday inside the lock is refused naming the period, and publishes nothing", async () => {
    const jobsBefore = (await w.jobs()).length;
    const refused = await failure(() => w.holiday(cal, d("01-15"), "Too late"));
    expect(statusOf(refused)).toBe(409);
    expect(refused?.message).toMatch(/attendance period 1 Jan \d{4} – 31 Jan \d{4}, which is locked/);
    expect((refused as AppError).details?.lockedPeriod).toMatchObject({ periodStart: d("01-01"), periodEnd: d("01-31") });
    expect(await ownerPrisma.holiday.count({ where: { calendarId: cal, date: new Date(`${d("01-15")}T00:00:00Z`) } })).toBe(0);
    expect((await w.jobs()).length).toBe(jobsBefore);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: w.tenant.id, action: "holiday.created", diff: { path: ["name", "to"], equals: "Too late" } } })).toBe(0);
  });

  it("moving out of, into, or removing inside the lock is refused; an unrelated open date stays editable", async () => {
    expect(statusOf(await failure(() => w.run(() => updateHoliday(w.admin, inside, { date: d("02-20") }))))).toBe(409);
    expect(statusOf(await failure(() => w.run(() => updateHoliday(w.admin, movable, { date: d("01-25") }))))).toBe(409);
    expect(statusOf(await failure(() => w.run(() => removeHoliday(w.admin, inside))))).toBe(409);
    expect(statusOf(await failure(() => w.run(() => updateHoliday(w.admin, inside, { kind: "optional" }))))).toBe(409);
    // A new name changes nobody's day, so it is allowed even inside the lock.
    await w.run(() => updateHoliday(w.admin, inside, { name: "Renamed inside the lock" }));
    await w.run(() => updateHoliday(w.admin, movable, { date: d("02-13") }));
    await w.holiday(cal, d("03-05"), "Open date");
  });

  it("publication, assignment and default changes reaching into the lock are refused; drafts are free", async () => {
    const draft = await w.calendar("Draft in lock", { publish: false });
    await w.holiday(draft, d("01-10"), "Draft edit on a locked date"); // a draft affects nobody
    await w.run(() => assignCalendar(w.admin, draft, { branchId: null }));
    const refused = await failure(() => w.run(() => publishCalendar(w.admin, draft)));
    expect(statusOf(refused)).toBe(409);
    expect(refused?.message).toMatch(/locked/);

    const other = await w.branch("Other");
    const published = await w.calendar("Published", { publish: true });
    expect(statusOf(await failure(() => w.run(() => assignCalendar(w.admin, published, { branchId: other }))))).toBe(409);
    await w.run(() => assignCalendar(w.admin, published, { branchId: other, effectiveFrom: d("02-01") }));
    const assignment = (await ownerPrisma.holidayCalendarAssignment.findMany({ where: { calendarId: cal } }))[0]!;
    expect(statusOf(await failure(() => w.run(() => endAssignment(w.admin, assignment.id, { effectiveTo: d("01-15") }))))).toBe(409);
    await w.run(() => endAssignment(w.admin, assignment.id, { effectiveTo: d("11-30") }));
  });

  it("a lock on another legal entity does not block this one", async () => {
    const entity = await ownerPrisma.legalEntity.create({ data: { tenantId: w.tenant.id, name: `Second entity ${w.tenant.marker}` } });
    const far = await w.branch("Far", entity.id);
    const farCal = await w.calendar("Far", { branchId: far, from: d("02-01"), to: d("12-31") });
    await ownerPrisma.periodLock.create({
      data: { tenantId: w.tenant.id, legalEntityId: entity.id, kind: "attendance", periodStart: new Date(`${d("06-01")}T00:00:00Z`), periodEnd: new Date(`${d("06-30")}T00:00:00Z`), lockedBy: w.hrUserId },
    });
    // The first entity's January lock and the far entity's June lock: each blocks only its own employees' dates.
    await w.holiday(farCal, d("02-20"), "Far open");
    expect(statusOf(await failure(() => w.holiday(farCal, d("06-10"), "Far locked")))).toBe(409);
    await w.holiday(cal, d("06-10"), "Near June");
  });
});

// ─── holiday.changed ──────────────────────────────────────────────────────────────────────────────

describe("Spec 48: the holiday.changed hook", { timeout: 300_000 }, () => {
  let w: World;
  let branch: string;
  let cal: string;
  beforeAll(async () => {
    w = await world();
    branch = await w.branch("Events");
    cal = await w.calendar("Events", { branchId: branch, allowance: 1 });
  });

  it("a change on an open date publishes holiday.changed with the tenant, dates and branches; a rolled-back one publishes nothing", async () => {
    const before = (await w.jobs()).length;
    await w.holiday(cal, d("04-14"), "Event day");
    const job = await ownerPrisma.job.findFirstOrThrow({ where: { tenantId: w.tenant.id, type: "holiday.changed" }, orderBy: { createdAt: "desc" } });
    expect(job.tenantId).toBe(w.tenant.id);
    expect(job.payload).toMatchObject({ calendarId: cal, changeType: "holiday_added", dates: [d("04-14")], branchIds: [branch], employeeIds: [] });
    expect((await w.jobs()).length).toBe(before + 1);

    // A duplicate date fails inside the transaction: no event.
    await failure(() => w.holiday(cal, d("04-14"), "Duplicate"));
    expect((await w.jobs()).length).toBe(before + 1);
  });

  it("a pick and its cancellation publish the employee's change", async () => {
    const holiday = await w.holiday(cal, d("04-15"), "Pickable", "optional");
    const emp = await w.person({ branchId: branch });
    const pick = await w.run(() => pickOptionalHoliday(emp, holiday));
    await w.run(() => cancelOptionalHoliday(emp, pick.id));
    const jobs = await w.jobs();
    expect(jobs.find((j) => j.changeType === "optional_picked")).toMatchObject({ employeeIds: [emp.employeeId], dates: [d("04-15")] });
    expect(jobs.find((j) => j.changeType === "optional_cancelled")).toMatchObject({ employeeIds: [emp.employeeId], dates: [d("04-15")] });
  });

  it("delivers to registered listeners in the job's tenant", async () => {
    const seen: HolidayChangedEvent[] = [];
    const stop = onHolidayChanged(async (event) => { seen.push(event); });
    const payload = (await w.jobs())[0]!;
    await w.run(() => deliverHolidayChanged(payload));
    stop();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.tenantId).toBe(w.tenant.id);
  });
});

// ─── Isolation, permissions, back-fill, audit ─────────────────────────────────────────────────────

describe("Spec 48: tenant isolation, permissions and audit", { timeout: 300_000 }, () => {
  let a: World;
  let b: World;
  let bCalendar: string;
  let bHoliday: string;
  let bBranch: string;
  let bEmployee: EmployeeSelfContext;
  beforeAll(async () => {
    a = await world();
    b = await world();
    bBranch = await b.branch("B branch");
    bCalendar = await b.calendar("B calendar", { branchId: bBranch, allowance: 2 });
    bHoliday = await b.holiday(bCalendar, d("05-05"), "B holiday", "optional");
    bEmployee = await b.person({ branchId: bBranch });
  });

  it("another tenant's calendar, holiday, branch and employee are not found", async () => {
    expect(statusOf(await failure(() => a.run(() => getCalendar(a.admin, bCalendar))))).toBe(404);
    expect(statusOf(await failure(() => a.run(() => addHoliday(a.admin, bCalendar, { date: d("05-06"), name: "Intrusion", kind: "mandatory", note: null }))))).toBe(404);
    expect(statusOf(await failure(() => a.run(() => updateHoliday(a.admin, bHoliday, { name: "Hijacked" }))))).toBe(404);
    expect(statusOf(await failure(() => a.run(() => removeHoliday(a.admin, bHoliday))))).toBe(404);
    expect(statusOf(await failure(() => a.run(() => publishCalendar(a.admin, bCalendar))))).toBe(404);
    const aCal = await a.calendar("A calendar", { publish: false });
    const branchRefused = await failure(() => a.run(() => assignCalendar(a.admin, aCal, { branchId: bBranch })));
    expect(statusOf(branchRefused)).toBe(400);
    expect(statusOf(await failure(() => a.run(() => holidayFor(bEmployee.employeeId, d("05-05")))))).toBe(404);
    expect(statusOf(await failure(() => a.run(() => getOptionalEntitlement(bEmployee.employeeId, Y))))).toBe(404);
    const aEmployee = await a.person();
    expect(statusOf(await failure(() => a.run(() => pickOptionalHoliday(aEmployee, bHoliday))))).toBe(404);
    expect((await ownerPrisma.holiday.findUniqueOrThrow({ where: { id: bHoliday } })).name).toBe("B holiday");
  });

  it("the database refuses rows pointing across tenants (composite foreign keys)", async () => {
    expect(await failure(() => ownerPrisma.holiday.create({
      data: { tenantId: a.tenant.id, calendarId: bCalendar, date: new Date(`${d("05-07")}T00:00:00Z`), name: "Cross", kind: "mandatory", createdBy: "test" },
    }))).not.toBeNull();
    const aCal = await a.calendar("A cross", { publish: false });
    expect(await failure(() => ownerPrisma.holidayCalendarAssignment.create({
      data: { tenantId: a.tenant.id, calendarId: aCal, branchId: bBranch, effectiveFrom: new Date(`${d("01-01")}T00:00:00Z`), effectiveTo: new Date(`${d("12-31")}T00:00:00Z`), createdBy: "test" },
    }))).not.toBeNull();
    expect(await failure(() => ownerPrisma.employeeOptionalHoliday.create({
      data: { tenantId: a.tenant.id, employeeId: bEmployee.employeeId, holidayId: bHoliday, holidayName: "x", calendarId: aCal, date: new Date(`${d("05-05")}T00:00:00Z`), pickedBy: "test" },
    }))).not.toBeNull();
  });

  it("the runtime role can never delete a pick or a calendar, and a published calendar cannot be unpublished", async () => {
    const rows = await ownerPrisma.$queryRaw<{ t: string; del: boolean }[]>`
      SELECT t, has_table_privilege('hrms_app', format('%I', t), 'DELETE') AS del
      FROM unnest(ARRAY['EmployeeOptionalHoliday', 'HolidayCalendar', 'Holiday', 'HolidayCalendarAssignment']) AS t`;
    expect(Object.fromEntries(rows.map((r) => [r.t, r.del]))).toEqual({ EmployeeOptionalHoliday: false, HolidayCalendar: false, Holiday: true, HolidayCalendarAssignment: true });
    expect(await failure(() => ownerPrisma.holidayCalendar.update({ where: { id: bCalendar }, data: { status: "draft" } }))).not.toBeNull();
    expect(await failure(() => ownerPrisma.holidayCalendar.update({ where: { id: bCalendar }, data: { year: Y + 1 } }))).not.toBeNull();
    const rls = await ownerPrisma.$queryRaw<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relname IN ('HolidayCalendar', 'Holiday', 'HolidayCalendarAssignment', 'EmployeeOptionalHoliday') ORDER BY relname`;
    expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
    expect(rls).toHaveLength(4);
  });

  it("without holiday:manage the services answer 403", async () => {
    const noGrant: HolidayAdminContext = { ...a.admin, access: accessWith({ "policy:configure": "all" }, { userId: a.hrUserId }) };
    expect(statusOf(await failure(() => a.run(() => createCalendar(noGrant, { name: "Nope", year: Y, optionalAllowance: 0 }))))).toBe(403);
    const aCal = await a.calendar("A guarded", { publish: false });
    expect(statusOf(await failure(() => a.run(() => publishCalendar(noGrant, aCal))))).toBe(403);
    expect(statusOf(await failure(() => a.run(() => getCalendar(noGrant, aCal))))).toBe(403);
  });

  it("the templates grant holiday:manage to Super Admin and HR Admin only; the back-fill adds it where missing and nowhere else", async () => {
    const grants = await ownerPrisma.roleGrant.findMany({ where: { tenantId: a.tenant.id, permission: "holiday:manage" }, include: { role: { select: { code: true } } } });
    expect(grants.map((g) => g.role.code).sort()).toEqual(["hr_admin", "super_admin"]);

    // Simulate a tenant created before spec 48: its HR Admin lacks the key; a cloned custom role must stay untouched.
    const hrAdminRole = a.tenant.roleIds.hr_admin;
    await ownerPrisma.roleGrant.deleteMany({ where: { roleId: hrAdminRole, permission: "holiday:manage" } });
    const clone = await ownerPrisma.roleDefinition.create({ data: { tenantId: a.tenant.id, code: `hr_custom_${a.tenant.marker}`, name: "HR custom", isSystem: false, basedOn: "hr_admin" } });
    const here = path.dirname(fileURLToPath(import.meta.url));
    const migration = readFileSync(path.resolve(here, "../../../../prisma/migrations/20261205100000_holiday_calendars/migration.sql"), "utf8");
    const backfill = migration.slice(migration.indexOf('INSERT INTO "RoleGrant"'));
    await ownerPrisma.$executeRawUnsafe(backfill);
    await ownerPrisma.$executeRawUnsafe(backfill); // idempotent
    expect(await ownerPrisma.roleGrant.count({ where: { roleId: hrAdminRole, permission: "holiday:manage" } })).toBe(1);
    expect(await ownerPrisma.roleGrant.count({ where: { roleId: clone.id, permission: "holiday:manage" } })).toBe(0);
    expect(await ownerPrisma.roleGrant.count({ where: { roleId: a.tenant.roleIds.employee, permission: "holiday:manage" } })).toBe(0);
  });

  it("every holiday change is audited with the actor, in the tenant", async () => {
    const actions = (await ownerPrisma.auditLog.findMany({ where: { tenantId: b.tenant.id, action: { startsWith: "holiday." } }, select: { action: true, actorUserId: true } }));
    expect(new Set(actions.map((row) => row.action))).toEqual(new Set(["holiday.calendar.created", "holiday.branch.assigned", "holiday.calendar.published", "holiday.created"]));
    expect(actions.every((row) => row.actorUserId === b.hrUserId)).toBe(true);
    const pick = await b.run(() => pickOptionalHoliday(bEmployee, bHoliday));
    await b.run(() => cancelOptionalHoliday(bEmployee, pick.id));
    for (const action of ["holiday.optional.picked", "holiday.optional.cancelled"]) {
      expect(await ownerPrisma.auditLog.findFirst({ where: { tenantId: b.tenant.id, action, recordId: pick.id, actorUserId: bEmployee.actorUserId } })).not.toBeNull();
    }
  });
});
