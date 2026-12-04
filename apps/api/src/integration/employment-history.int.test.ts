// Spec 35 — employment history and reporting lines, effective-dated (EMP-002, EMP-007; PRD §6.5, §7 rule 3, §11),
// against a real Postgres: the database's own refusals (overlap, loops, edits of an event), the projection, the daily
// job, locked periods and the manager scope that follows the lines.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type EmployeeListResponse, type EmploymentEventResponse, type EmploymentHistoryResponse } from "@hrms/shared";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { getJobDefinition } from "../jobs/registry.js";
import { registerJobHandlers } from "../jobs/handlers.js";
import { applyDueEvents } from "../modules/core-hr/employment-history-service.js";
import { EMPLOYMENT_EVENTS_JOB_TYPE } from "../modules/core-hr/employment-join.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { withFailingAudit } from "../test-support/failing-audit.js";
import { inTenant } from "../test-support/tenant-context.js";
import {
  cleanupCreated,
  createEmployee,
  createTenant,
  createUser,
  tokenFor,
  type TestTenant,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

const CORE_HR = "/api/core-hr";
const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

describe("EMP-002 / EMP-007 employment history and reporting lines", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let admin: ApiClient;
  let adminUserId: string;
  let today: string;

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient => createClient(server.baseUrl, tokenFor(user));

  const record = (employeeId: string, body: Record<string, unknown>, as: ApiClient = admin) =>
    as.post<EmploymentEventResponse & Partial<ErrorBody>>(`${CORE_HR}/employees/${employeeId}/events`, { reason: "Test change", ...body });

  const listAsOf = async (asOf: string, q: string) =>
    (await admin.get<EmployeeListResponse>(`${CORE_HR}/employees?asOf=${asOf}&status=all&q=${encodeURIComponent(q)}`)).body.items;

  const designation = (name: string) => ownerPrisma.designation.create({ data: { tenantId: tenant.id, name: `${name} ${tenant.marker}` } });

  beforeAll(async () => {
    registerJobHandlers();
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    other = await createTenant();
    const { user } = await createUser(tenant, Role.TenantAdmin);
    adminUserId = user.id;
    admin = client(user);
    today = todayInTimeZone("Asia/Kolkata");
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── 1. Back-fill ─────────────────────────────────────────────────────────────────────────────────
  it("1 — the back-fill gives each employee exactly one join event and one primary line, and changes no visible data", async () => {
    // Employees as they were before spec 35: written straight to the table, with no history.
    const base = { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, joinedAt: day("2023-05-02") };
    const boss = await ownerPrisma.employee.create({ data: { ...base, code: `BF-B-${tenant.marker}`, name: "Backfill Boss" } });
    const report = await ownerPrisma.employee.create({
      data: { ...base, code: `BF-R-${tenant.marker}`, name: "Backfill Report", managerId: boss.id },
    });
    const leaver = await ownerPrisma.employee.create({
      data: { ...base, code: `BF-L-${tenant.marker}`, name: "Backfill Leaver", status: "exited", managerId: boss.id },
    });
    const ids = [boss.id, report.id, leaver.id];
    const before = await ownerPrisma.employee.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } });

    // The migration's own back-fill statements, narrowed to these three employees.
    const migration = readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../prisma/migrations/20261028100000_employment_history/migration.sql"),
      "utf8",
    );
    const backfill = migration.slice(migration.indexOf("-- ───────────── Back-fill"), migration.indexOf("-- ───────────── The daily job"));
    const only = `e."id" IN (${ids.map((id) => `'${id}'`).join(", ")})`;
    const narrowed = backfill
      .replace(`FROM "Employee" e;`, `FROM "Employee" e WHERE ${only};`)
      .replace(`WHERE e."managerId" IS NOT NULL`, `WHERE ${only} AND e."managerId" IS NOT NULL`);
    expect(narrowed).not.toBe(backfill);
    for (const statement of narrowed.split(/;\s*\n/).map((sql) => sql.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await ownerPrisma.$executeRawUnsafe(statement);
    }

    const events = await ownerPrisma.employmentEvent.findMany({ where: { employeeId: { in: ids } } });
    expect(events.map((event) => [event.employeeId, event.type]).sort()).toEqual(ids.map((id) => [id, "join"]).sort());
    expect(events.every((event) => event.effectiveDate.toISOString().startsWith("2023-05-02") && event.appliedAt)).toBe(true);
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: leaver.id, type: "exit" } })).toBe(0);

    const lines = await ownerPrisma.reportingLine.findMany({ where: { employeeId: { in: ids } } });
    expect(lines.map((line) => [line.employeeId, line.managerEmployeeId, line.kind, line.effectiveTo]).sort()).toEqual(
      [
        [report.id, boss.id, "primary", null],
        [leaver.id, boss.id, "primary", null],
      ].sort(),
    );

    expect(await ownerPrisma.employee.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } })).toEqual(before);
    // Read "as of" today, the history says what the record says — the leaver included (exit date unknown, not invented).
    const asOfToday = await listAsOf(today, "Backfill");
    expect(asOfToday.map((item) => [item.name, item.status, item.manager?.id ?? null]).sort()).toEqual(
      [
        ["Backfill Boss", "active", null],
        ["Backfill Leaver", "exited", boss.id],
        ["Backfill Report", "active", boss.id],
      ].sort(),
    );
  });

  // ── 2. As of a date ──────────────────────────────────────────────────────────────────────────────
  it("2 — §6.5: a promotion effective 1 April — as of 31 March the old designation, as of 1 April the new", async () => {
    const [junior, senior] = await Promise.all([designation("Junior"), designation("Senior")]);
    const person = await createEmployee(tenant, { name: `Promoted ${tenant.marker}`, designationId: junior.id });

    const promoted = await record(person.id, { type: "promotion", effectiveDate: "2026-04-01", changes: { designationId: senior.id } });
    expect(promoted.status, promoted.text).toBe(201);
    expect(promoted.body.item).toMatchObject({ type: "promotion", effectiveDate: "2026-04-01", applied: true });

    expect((await listAsOf("2026-03-31", person.name))[0]?.designation?.id).toBe(junior.id);
    expect((await listAsOf("2026-04-01", person.name))[0]?.designation?.id).toBe(senior.id);
    // Today's directory (the projection) shows the promotion, which is in force.
    expect((await admin.get<{ item: { designation: { id: string } } }>(`${CORE_HR}/employees/${person.id}`)).body.item.designation.id).toBe(senior.id);
    // Before joining, the employee is not in the as-of directory at all.
    expect(await listAsOf("2023-12-31", person.name)).toEqual([]);

    // The single-employee read "Change job details" starts from: the same answer for one record.
    const asOf = (date: string) => admin.get<{ item: { designation: { id: string } | null } }>(`${CORE_HR}/employees/${person.id}/as-of?date=${date}`);
    expect((await asOf("2026-03-31")).body.item.designation?.id).toBe(junior.id);
    expect((await asOf("2026-04-01")).body.item.designation?.id).toBe(senior.id);
    expect((await asOf("2023-12-31")).status).toBe(404);
    expect((await asOf("2026-02-31")).status).toBe(400);
    // Six directory reads over HTTP: round-trip bound on a remote test database (Neon), so more than the 30 s default.
  }, 90_000);

  // ── 3. Future-dated events and the daily job ─────────────────────────────────────────────────────
  it("3 — a future-dated event leaves the projection alone until the job runs on its date; running it twice applies it once", async () => {
    const [before, after] = await Promise.all([designation("Before"), designation("After")]);
    const person = await createEmployee(tenant, { designationId: before.id });
    const effective = addDaysToIso(today, 3);

    const future = await record(person.id, { type: "designation_change", effectiveDate: effective, changes: { designationId: after.id } });
    expect(future.status, future.text).toBe(201);
    expect(future.body.item.applied).toBe(false);
    const stored = () => ownerPrisma.employee.findUniqueOrThrow({ where: { id: person.id } });
    expect((await stored()).designationId).toBe(before.id);

    // The job is registered, and runs in the tenant's context.
    expect(getJobDefinition(EMPLOYMENT_EVENTS_JOB_TYPE)).toBeDefined();
    const runOn = (iso: string) => inTenant(tenant.id, () => applyDueEvents(new Date(`${iso}T06:30:00.000Z`)));

    expect(await runOn(addDaysToIso(effective, -1))).toBe(0);
    expect((await stored()).designationId).toBe(before.id);

    expect(await runOn(effective)).toBeGreaterThanOrEqual(1);
    expect((await stored()).designationId).toBe(after.id);
    expect(await ownerPrisma.employmentEvent.findUniqueOrThrow({ where: { id: future.body.item.id } })).toMatchObject({ appliedAt: expect.any(Date) });
    const applied = await ownerPrisma.auditLog.findMany({ where: { recordId: person.id, action: "employee.event_applied" } });
    expect(applied).toHaveLength(1);
    expect(applied[0]!.diff).toMatchObject({ designationId: { from: before.id, to: after.id } });

    // Again: nothing left to do, no second audit row.
    await runOn(effective);
    expect(await ownerPrisma.auditLog.count({ where: { recordId: person.id, action: "employee.event_applied" } })).toBe(1);
  });

  // ── 4. The database's own refusals ───────────────────────────────────────────────────────────────
  describe("4 — §11: the database refuses overlapping primary lines and reporting loops", () => {
    const line = (employeeId: string, managerEmployeeId: string, from: string, to: string | null = null, kind: "primary" | "dotted" = "primary") =>
      ownerPrisma.reportingLine.create({
        data: { tenantId: tenant.id, employeeId, managerEmployeeId, kind, effectiveFrom: day(from), effectiveTo: to ? day(to) : null },
      });
    const failure = async (write: Promise<unknown>): Promise<string> => {
      try {
        await write;
        return "";
      } catch (err) {
        return err instanceof Error ? `${err.message} ${String((err.cause as { originalCode?: string } | undefined)?.originalCode ?? "")}` : String(err);
      }
    };

    it("two primary lines for one employee on the same day are refused; back to back they are fine", async () => {
      const [person, m1, m2] = await Promise.all([createEmployee(tenant), createEmployee(tenant), createEmployee(tenant)]);
      await line(person.id, m1.id, "2025-01-01", "2025-06-30");
      expect(await failure(line(person.id, m2.id, "2025-06-30"))).toMatch(/ReportingLine_primary_no_overlap|23P01/);
      await expect(line(person.id, m2.id, "2025-07-01")).resolves.toBeDefined();
      // A dotted line may sit alongside the primary one.
      await expect(line(person.id, m1.id, "2025-07-01", null, "dotted")).resolves.toBeDefined();
    });

    it("a manager cannot be the employee", async () => {
      const person = await createEmployee(tenant);
      expect(await failure(line(person.id, person.id, "2025-01-01"))).toMatch(/ReportingLine_not_self_check|23514/);
    });

    it("a loop is refused on any date it would exist, direct or longer, but not across dates that never meet", async () => {
      const [a, b, c] = await Promise.all([createEmployee(tenant), createEmployee(tenant), createEmployee(tenant)]);
      await line(a.id, b.id, "2025-01-01", "2025-03-31"); // A reports to B in Q1 only
      // B reports to A from April: never on the same day as A → B, so it is no loop.
      await expect(line(b.id, a.id, "2025-04-01")).resolves.toBeDefined();
      await line(c.id, b.id, "2025-01-01", "2025-12-31"); // C reports to B all year

      // Direct: B → C in February would close B → C → B.
      expect(await failure(line(b.id, c.id, "2025-02-01", "2025-02-28"))).toMatch(/ReportingLine_no_loop/);
      // Longer: A → C for a week of April would close A → C → B → A (B reports to A from April).
      expect(await failure(line(a.id, c.id, "2025-04-15", "2025-04-20"))).toMatch(/ReportingLine_no_loop/);
    });
  });

  // ── 5. Locked periods ────────────────────────────────────────────────────────────────────────────
  it("5 — §6.5 exception: a transfer inside a locked payroll period is refused naming it, or applied from the next open day by HR's choice", async () => {
    const lockedTenant = await createTenant({ timezone: "Asia/Kolkata" });
    const hr = client((await createUser(lockedTenant, Role.TenantAdmin)).user);
    const lock = (kind: "payroll" | "attendance", start: string, end: string) =>
      ownerPrisma.periodLock.create({
        data: { tenantId: lockedTenant.id, kind, periodStart: day(start), periodEnd: day(end), lockedBy: "system" },
      });
    await lock("payroll", "2026-03-01", "2026-03-31");
    await lock("attendance", "2026-04-01", "2026-04-30");
    const dept = await ownerPrisma.department.create({ data: { tenantId: lockedTenant.id, name: `Locked dept ${lockedTenant.marker}` } });
    const person = await createEmployee(lockedTenant);
    const transfer = { type: "transfer", effectiveDate: "2026-03-15", changes: { departmentId: dept.id } };

    const refused = await record(person.id, transfer, hr);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ field: "effectiveDate", message: expect.stringContaining("payroll period 1 Mar 2026 – 31 Mar 2026") });
    expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: person.id, type: "transfer" } })).toBe(0);

    // HR's choice: the change moves past the payroll lock AND the attendance lock that follows it.
    const moved = await record(person.id, { ...transfer, applyFromNextOpenPeriod: true }, hr);
    expect(moved.status, moved.text).toBe(201);
    expect(moved.body.item.effectiveDate).toBe("2026-05-01");
    expect(moved.body.movedFrom).toEqual({
      requestedDate: "2026-03-15",
      lockedPeriod: { kind: "payroll", periodStart: "2026-03-01", periodEnd: "2026-03-31" },
    });
    const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: person.id, action: "employee.event" } });
    expect(audit.diff).toMatchObject({ requestedDate: { to: "2026-03-15" }, effectiveDate: { to: "2026-05-01" }, lockedPeriod: { to: expect.stringContaining("payroll") } });
  });

  // ── 6 and 7. Manager scope follows the live lines; dotted lines grant nothing ────────────────────
  it("6 — §7 rule 3: after a manager change the old manager loses and the new one gains the employee on the next request", async () => {
    const oldBoss = await createUser(tenant, Role.Manager);
    const newBoss = await createUser(tenant, Role.Manager);
    const person = await createEmployee(tenant, { managerId: oldBoss.employee!.id });
    const [asOld, asNew] = [client(oldBoss.user), client(newBoss.user)];
    const open = (as: ApiClient) => as.get(`${CORE_HR}/employees/${person.id}`).then((response) => response.status);

    expect([await open(asOld), await open(asNew)]).toEqual([200, 404]);

    const changed = await record(person.id, { type: "manager_change", effectiveDate: today, changes: { managerId: newBoss.employee!.id } });
    expect(changed.status, changed.text).toBe(201);

    expect([await open(asOld), await open(asNew)]).toEqual([404, 200]);
    // The old line ends yesterday; the new one starts today.
    const lines = await ownerPrisma.reportingLine.findMany({ where: { employeeId: person.id }, orderBy: { effectiveFrom: "asc" } });
    expect(lines.map((line) => [line.managerEmployeeId, line.effectiveTo?.toISOString().slice(0, 10) ?? null])).toEqual([
      [oldBoss.employee!.id, addDaysToIso(today, -1)],
      [newBoss.employee!.id, null],
    ]);
  });

  it("6b — a manager change dated tomorrow moves nobody's access today", async () => {
    const boss = await createUser(tenant, Role.Manager);
    const next = await createUser(tenant, Role.Manager);
    const person = await createEmployee(tenant, { managerId: boss.employee!.id });
    await record(person.id, { type: "manager_change", effectiveDate: addDaysToIso(today, 1), changes: { managerId: next.employee!.id } });

    expect((await client(boss.user).get(`${CORE_HR}/employees/${person.id}`)).status).toBe(200);
    expect((await client(next.user).get(`${CORE_HR}/employees/${person.id}`)).status).toBe(404);
  });

  it("7 — a dotted-line manager gets no access to the employee", async () => {
    const dotted = await createUser(tenant, Role.Manager);
    const person = await createEmployee(tenant);

    const added = await admin.post<{ item: { id: string } }>(`${CORE_HR}/employees/${person.id}/dotted-lines`, {
      managerEmployeeId: dotted.employee!.id,
      effectiveFrom: "2025-01-01",
      reason: "Project lead",
    });
    expect(added.status, added.text).toBe(201);

    const asDotted = client(dotted.user);
    expect((await asDotted.get(`${CORE_HR}/employees/${person.id}`)).status).toBe(404);
    const list = await asDotted.get<EmployeeListResponse>(`${CORE_HR}/employees?status=all&pageSize=100`);
    expect(list.body.items.map((item) => item.id)).not.toContain(person.id);

    // It shows in the history, and can be ended (never extended).
    const history = await admin.get<EmploymentHistoryResponse>(`${CORE_HR}/employees/${person.id}/history`);
    expect(history.body.dottedLines).toEqual([expect.objectContaining({ kind: "dotted", manager: expect.objectContaining({ id: dotted.employee!.id }), effectiveTo: null })]);
    const end = (effectiveTo: string) =>
      admin.post<ErrorBody>(`${CORE_HR}/employees/${person.id}/dotted-lines/${added.body.item.id}/end`, { effectiveTo, reason: "Project over" });
    expect((await end("2025-06-30")).status).toBe(200);
    expect((await end("2025-07-31")).body.error.field).toBe("effectiveTo");
    // The same dotted manager twice at once is refused.
    const twice = await admin.post<ErrorBody>(`${CORE_HR}/employees/${person.id}/dotted-lines`, {
      managerEmployeeId: dotted.employee!.id,
      effectiveFrom: "2025-03-01",
      reason: "Again",
    });
    expect(twice.status).toBe(400);
  });

  it("7b — a reason is HR's note: the employee and their manager see the history without it", async () => {
    const boss = await createUser(tenant, Role.Manager);
    const person = await createEmployee(tenant, { managerId: boss.employee!.id });
    const self = await createUser(tenant, Role.Employee, { employee: person });
    await record(person.id, { type: "confirmation", effectiveDate: "2025-01-01", reason: "Probation extended once for attendance" });

    const reasons = async (as: ApiClient) => {
      const history = await as.get<EmploymentHistoryResponse>(`${CORE_HR}/employees/${person.id}/history`);
      expect(history.status, history.text).toBe(200);
      return history.body.events.map((event) => [event.type, event.reason]);
    };
    // HR (employee:write reaches them) reads it…
    expect(await reasons(admin)).toContainEqual(["confirmation", "Probation extended once for attendance"]);
    // …the manager and the employee see every event, with no reason, and the text is nowhere in the response.
    for (const as of [client(boss.user), client(self.user)]) {
      expect(await reasons(as)).toEqual([
        ["confirmation", null],
        ["join", null],
      ]);
      expect((await as.get(`${CORE_HR}/employees/${person.id}/history`)).text).not.toContain("Probation extended");
    }
  });

  // ── 8. Append-only ───────────────────────────────────────────────────────────────────────────────
  describe("8 — events are never edited or deleted; a correction is a new event", () => {
    it("no route updates or deletes an event", async () => {
      const person = await createEmployee(tenant);
      const event = await ownerPrisma.employmentEvent.findFirstOrThrow({ where: { employeeId: person.id } });
      for (const method of ["PATCH", "PUT", "DELETE"]) {
        const response = await admin.request(method, `${CORE_HR}/employees/${person.id}/events/${event.id}`, { body: {} });
        expect(response.status, method).toBe(404);
      }
      expect(await ownerPrisma.employmentEvent.findUniqueOrThrow({ where: { id: event.id } })).toEqual(event);
    });

    for (const [label, url] of [
      ["hrms_app", () => process.env.DATABASE_URL],
      ["hrms_platform", () => process.env.DATABASE_URL_PLATFORM],
    ] as const) {
      it(`as ${label}, the database refuses changing an event or deleting one; only setting appliedAt once is allowed`, async () => {
        const person = await createEmployee(tenant);
        const event = await ownerPrisma.employmentEvent.findFirstOrThrow({ where: { employeeId: person.id } });
        const db = new pg.Client({ connectionString: url() });
        await db.connect();
        // Each statement runs in its own transaction with the tenant set for it: behind a transaction-mode pooler
        // (Neon) a session-level setting may sit on another backend, and row-level security would hide the row —
        // the UPDATE would then touch nothing and prove nothing. So the row's visibility is asserted first.
        const failureOf = async (sql: string): Promise<string> => {
          await db.query("BEGIN");
          try {
            await db.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.id]);
            const visible = await db.query(`SELECT 1 FROM "EmploymentEvent" WHERE id = $1`, [event.id]);
            expect(visible.rowCount, "the event is visible to the role").toBe(1);
            await db.query(sql);
            return "";
          } catch (err) {
            return (err as Error).message;
          } finally {
            await db.query("ROLLBACK");
          }
        };
        try {
          expect(await failureOf(`UPDATE "EmploymentEvent" SET "reason" = 'rewritten' WHERE id = '${event.id}'`)).toMatch(/cannot be edited/);
          expect(await failureOf(`UPDATE "EmploymentEvent" SET "appliedAt" = now() WHERE id = '${event.id}'`)).toMatch(/cannot be edited/);
          expect(await failureOf(`DELETE FROM "EmploymentEvent" WHERE id = '${event.id}'`)).toMatch(/permission denied/i);
        } finally {
          await db.end();
        }
        expect(await ownerPrisma.employmentEvent.findUniqueOrThrow({ where: { id: event.id } })).toEqual(event);
      });
    }

    it("a correction on the same date is a second event, and the later one is what was in force", async () => {
      const [m1, m2, m3] = await Promise.all([createEmployee(tenant), createEmployee(tenant), createEmployee(tenant)]);
      const person = await createEmployee(tenant, { managerId: m1.id });
      await record(person.id, { type: "manager_change", effectiveDate: "2025-09-01", changes: { managerId: m2.id } });
      const fix = await record(person.id, { type: "manager_change", effectiveDate: "2025-09-01", changes: { managerId: m3.id }, reason: "Wrong manager picked" });
      expect(fix.status, fix.text).toBe(201);

      expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: person.id, type: "manager_change" } })).toBe(2);
      expect((await listAsOf("2025-09-01", person.name))[0]?.manager?.id).toBe(m3.id);
      const lines = await ownerPrisma.reportingLine.findMany({ where: { employeeId: person.id, kind: "primary" }, orderBy: { effectiveFrom: "asc" } });
      expect(lines.map((line) => line.managerEmployeeId)).toEqual([m1.id, m3.id]);

      const history = await admin.get<EmploymentHistoryResponse>(`${CORE_HR}/employees/${person.id}/history`);
      expect(history.body.events.map((event) => event.type)).toEqual(["manager_change", "manager_change", "join"]);
      expect(history.body.events[0]).toMatchObject({ reason: "Wrong manager picked", changes: [expect.objectContaining({ label: "Reporting manager" })] });
    });
  });

  // ── 9. Isolation, audit, rollback ────────────────────────────────────────────────────────────────
  it("9 — another tenant's employee or ids are a 404 / 400; every change writes one audit row, and a failed audit leaves neither", async () => {
    const theirs = await createEmployee(other);
    expect((await record(theirs.id, { type: "confirmation", effectiveDate: "2025-01-01" })).status).toBe(404);
    expect((await admin.get(`${CORE_HR}/employees/${theirs.id}/history`)).status).toBe(404);

    const mine = await createEmployee(tenant);
    const foreignManager = await record(mine.id, { type: "manager_change", effectiveDate: "2025-01-01", changes: { managerId: theirs.id } });
    expect(foreignManager.status).toBe(400);
    expect(await ownerPrisma.reportingLine.count({ where: { managerEmployeeId: theirs.id } })).toBe(0);

    const confirmed = await record(mine.id, { type: "confirmation", effectiveDate: "2025-01-01" });
    expect(confirmed.status).toBe(201);
    expect(await ownerPrisma.auditLog.count({ where: { recordId: mine.id, action: "employee.event", actorUserId: adminUserId } })).toBe(1);

    const events = () => ownerPrisma.employmentEvent.count({ where: { employeeId: mine.id } });
    const before = await events();
    await withFailingAudit(adminUserId, "at-commit", async () => {
      const failed = await record(mine.id, { type: "exit", effectiveDate: "2025-12-31" });
      expect(failed.status).toBe(500);
    });
    expect(await events()).toBe(before);
    expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe("active");
  });
});
