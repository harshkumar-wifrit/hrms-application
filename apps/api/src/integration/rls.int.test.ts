// Spec 23 / PRD D-3, AC-01: tenant isolation enforced by Postgres. The app under test connects as
// `hrms_app` (row-level security applies) and `hrms_platform` (bypasses it); the owner connection seeds
// and inspects. Raw SQL goes through a real `hrms_app` connection with a hand-written `set_config`, so
// nothing here depends on the Prisma extension being right — which is the point.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { appPrisma, platformPrisma } from "../lib/prisma.js";
import { tenantPrisma, tenantTransaction } from "../lib/tenant-scope.js";
import { cleanupCreated, createTenant, seedAllModels, type SeededRows, type TestTenant } from "../test-support/factories.js";
import { deleteLedgerRows, ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const connect = async (url: string | undefined): Promise<pg.Client> => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
};

/** One transaction as `hrms_app`, rolled back at the end, with `app.tenant_id` set when given. */
const asApp = async <T>(tenantId: string | null, fn: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = await connect(process.env.DATABASE_URL);
  try {
    await client.query("BEGIN");
    if (tenantId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
};

/** The error a statement raises, or null if it succeeded. */
const failureOf = async (client: pg.Client, sql: string, params: unknown[] = []): Promise<{ code?: string; message: string } | null> => {
  // A failed statement aborts the transaction; a savepoint keeps the rest of the test usable.
  await client.query("SAVEPOINT attempt");
  try {
    await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT attempt");
    return null;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT attempt");
    return err as { code?: string; message: string };
  }
};

// Every table hrms_app can read, with the column its policy keys on.
const TENANT_TABLES = [
  "User", "Employee", "Department", "Designation", "LegalEntity", "Branch", "CostCentre", "RoleDefinition", "RoleGrant", "UserRole",
  "FieldGrant", "DeviceUserMap", "PunchLog", "AttendanceDay", "Shift", "LeaveRequest", "LeaveLedgerEntry", "LeaveType", "AuditLog", "TenantModule", "Device", "Invoice",
  "Job", "JobSchedule", "Notification", "NotificationPreference", "NotificationDelivery", "NotificationTemplateOverride",
  "NotificationUserSetting", "NotificationDigest",
  "PolicyVersion", "PeriodLock", "EmployeeGroup", "EmployeeGroupMembership",
  "EmployeeEducation", "BankAccount", "StatutoryIdentifier", "DependentContact", "EmployeeCodeCounter",
  "EmploymentEvent", "ReportingLine",
  "DocumentType", "Document", "DocumentReminder",
  "ApprovalChain", "ApprovalRequest", "ApprovalStep",
  "Delegation",
  "ProfileChange", "Resignation", "ImportBatch", "ImportRow",
  // Spec 46.
  "OnboardingTemplate", "OnboardingTemplateVersion", "EmployeeJoining", "JoiningFormItem", "TaskBundle", "Task",
  // Spec 48.
  "HolidayCalendar", "Holiday", "HolidayCalendarAssignment", "EmployeeOptionalHoliday",
  // Specs 52-56.
  "PunchLocation", "PunchReview", "LocationAcknowledgement", "AttendanceDayRevision", "AttendanceRegularization",
  "PostLockAdjustment", "AttendanceLockDay", "AttendanceErrorReport", "AttendanceNoticeClaim",
  // Spec 78.
  "UserPermissionOverride",
  // Spec 49.
  "ShiftVersion", "RotationPattern", "RotationPatternStep", "ShiftAssignment", "ShiftDefault", "RosterOverride",
] as const;

describe("AC-01 / D-3 database roles", () => {
  it("hrms_app cannot bypass row-level security and hrms_platform can; neither is a superuser or table owner", async () => {
    const roles = await ownerPrisma.$queryRaw<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean }[]>`
      SELECT rolname, rolbypassrls, rolsuper, rolcreaterole FROM pg_roles WHERE rolname IN ('hrms_app', 'hrms_platform')`;
    const byName = Object.fromEntries(roles.map((role) => [role.rolname, role]));
    expect(byName.hrms_app).toMatchObject({ rolbypassrls: false, rolsuper: false, rolcreaterole: false });
    expect(byName.hrms_platform).toMatchObject({ rolbypassrls: true, rolsuper: false, rolcreaterole: false });

    const owned = await ownerPrisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner IN ('hrms_app', 'hrms_platform')`;
    expect(Number(owned[0]!.n)).toBe(0);
  });

  it("the app really connects as hrms_app and the platform client as hrms_platform", async () => {
    const [app] = await appPrisma.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
    const [platform] = await platformPrisma.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
    expect(app!.u).toBe("hrms_app");
    expect(platform!.u).toBe("hrms_platform");
  });

  it("every table with a tenantId has RLS enabled, forced, and a policy for hrms_app", async () => {
    const tables = await ownerPrisma.$queryRaw<{ table_name: string; rls: boolean; forced: boolean; policies: bigint }[]>`
      SELECT c.relname AS table_name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND 'hrms_app' = ANY (p.roles)) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM information_schema.columns col
                    WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenantId')`;
    expect(tables.map((t) => t.table_name).sort()).toEqual([...TENANT_TABLES].sort());
    for (const table of tables) {
      expect(table, `${table.table_name} must have RLS enabled`).toMatchObject({ rls: true, forced: true });
      expect(Number(table.policies), `${table.table_name} needs a policy for hrms_app`).toBeGreaterThanOrEqual(1);
    }
  });

  it("hrms_app holds no privilege on a table that lacks RLS, except the module catalogue", async () => {
    const exposed = await ownerPrisma.$queryRaw<{ table_name: string }[]>`
      SELECT DISTINCT g.table_name
      FROM information_schema.role_table_grants g
      JOIN pg_class c ON c.relname = g.table_name AND c.relkind = 'r'
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = g.table_schema
      WHERE g.grantee = 'hrms_app' AND g.table_schema = 'public' AND NOT c.relrowsecurity`;
    // "Module" is reference data (the four product modules), identical for every tenant.
    expect(exposed.map((row) => row.table_name)).toEqual(["Module"]);
  });

  it("hrms_app cannot reach the migration history, the unknown-serial log, or create objects", async () => {
    await asApp(null, async (client) => {
      for (const table of ['"_prisma_migrations"', '"UnknownSnHandshake"']) {
        const error = await failureOf(client, `SELECT 1 FROM ${table} LIMIT 1`);
        expect(error?.code, table).toBe("42501");
      }
      const ddl = await failureOf(client, "CREATE TABLE public.hrms_app_should_not_exist (id int)");
      expect(ddl?.code).toBe("42501");
    });
  });
});

describe("AC-01 / D-3 row-level security as hrms_app", () => {
  let a: TestTenant;
  let b: TestTenant;
  let rowsA: SeededRows;
  let rowsB: SeededRows;

  beforeAll(async () => {
    a = await createTenant();
    b = await createTenant();
    rowsA = await seedAllModels(a);
    rowsB = await seedAllModels(b);
    // A session for each tenant's user, to cover RefreshToken (which has no tenantId of its own).
    for (const rows of [rowsA, rowsB]) {
      await ownerPrisma.refreshToken.create({
        data: { userId: rows.user.id, tokenHash: `hash-${rows.user.id}`, familyId: `fam-${rows.user.id}`, expiresAt: new Date(Date.now() + 86_400_000) },
      });
    }
    // A platform-scope audit row (tenantId null) and a platform admin, which hrms_app must never see.
    await ownerPrisma.auditLog.create({
      data: { tenantId: null, actorUserId: rowsA.user.id, action: `platform.marker.${a.marker}`, recordType: "Tenant", recordId: a.id },
    });
  });

  afterAll(async () => {
    await cleanupCreated();
    await deleteLedgerRows("AuditLog", (tx) => tx.auditLog.deleteMany({ where: { action: { startsWith: "platform.marker." } } }));
  });

  // 1 — no setting, no rows.
  it("a raw SELECT without set_config returns zero rows from every tenant table", async () => {
    await asApp(null, async (client) => {
      for (const table of [...TENANT_TABLES, "Tenant", "RefreshToken"]) {
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM "${table}"`);
        expect(rows[0].n, `${table} must be empty without app.tenant_id`).toBe(0);
      }
    });
  });

  it("an empty or garbage app.tenant_id also matches nothing — never 'all'", async () => {
    for (const value of ["", "   ", "no-such-tenant"]) {
      await asApp(value, async (client) => {
        const { rows } = await client.query('SELECT count(*)::int AS n FROM "Employee"');
        expect(rows[0].n, JSON.stringify(value)).toBe(0);
      });
    }
  });

  it("the setting lives only for its transaction — the next transaction on the connection starts empty", async () => {
    const client = await connect(process.env.DATABASE_URL);
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a.id]);
      expect((await client.query('SELECT count(*)::int AS n FROM "Employee"')).rows[0].n).toBeGreaterThan(0);
      await client.query("COMMIT");
      // Same session, new statement: set_config(…, true) must have been undone by the COMMIT.
      expect((await client.query('SELECT count(*)::int AS n FROM "Employee"')).rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  // 2 — with a setting, still only that tenant, however the SQL asks.
  it("with the setting at A, A's rows are visible and a WHERE for B's tenantId still returns nothing", async () => {
    await asApp(a.id, async (client) => {
      expect((await client.query('SELECT id FROM "Employee" WHERE id = $1', [rowsA.employee.id])).rowCount).toBe(1);
      expect((await client.query('SELECT id FROM "Employee" WHERE "tenantId" = $1', [b.id])).rowCount).toBe(0);
      expect((await client.query('SELECT id FROM "Employee" WHERE id = $1', [rowsB.employee.id])).rowCount).toBe(0);
      // OR-ing the filter away does not widen it either.
      const all = await client.query('SELECT DISTINCT "tenantId" FROM "Employee" WHERE true OR "tenantId" = $1', [b.id]);
      expect(all.rows).toEqual([{ tenantId: a.id }]);
    });
  });

  it("each tenant table shows only the setting's tenant, and none of B's marker rows", async () => {
    await asApp(a.id, async (client) => {
      for (const table of TENANT_TABLES) {
        const { rows } = await client.query(`SELECT DISTINCT "tenantId" FROM "${table}"`);
        for (const row of rows) expect(row.tenantId, `${table} leaked another tenant`).toBe(a.id);
      }
      expect((await client.query('SELECT id FROM "Tenant"')).rows).toEqual([{ id: a.id }]);
      expect((await client.query('SELECT "userId" FROM "RefreshToken"')).rows).toEqual([{ userId: rowsA.user.id }]);
    });
  });

  it("an UPDATE or DELETE of B's row under A affects 0 rows, for every writable table", async () => {
    await asApp(a.id, async (client) => {
      const targets: [string, string, string][] = [
        ["ImportBatch", "fileName", rowsB.importBatch.id],
        ["ImportRow", "employeeId", rowsB.importRow.id],
        ["Employee", "name", rowsB.employee.id],
        ["Department", "name", rowsB.department.id],
        ["Designation", "name", rowsB.designation.id],
        ["LegalEntity", "name", rowsB.legalEntity.id],
        ["Branch", "name", rowsB.branch.id],
        ["CostCentre", "name", rowsB.costCentre.id],
        ["RoleDefinition", "name", rowsB.role.id],
        ["Shift", "name", rowsB.shift.id],
        ["User", "email", rowsB.user.id],
        ["AttendanceDay", "status", rowsB.attendanceDay.id],
        ["LeaveRequest", "leaveType", rowsB.leaveRequest.id],
        ["LeaveLedgerEntry", "reason", rowsB.leaveLedgerEntry.id],
        ["LeaveType", "name", rowsB.leaveType.id],
        ["DeviceUserMap", "deviceUserId", rowsB.deviceUserMap.id],
        ["PolicyVersion", "changeReason", rowsB.policyVersion.id],
        ["PeriodLock", "lockedBy", rowsB.periodLock.id],
        ["EmployeeEducation", "institution", rowsB.employeeEducation.id],
        ["BankAccount", "holderName", rowsB.bankAccount.id],
        ["StatutoryIdentifier", "last4", rowsB.statutoryIdentifier.id],
        ["DependentContact", "name", rowsB.dependentContact.id],
        ["EmployeeCodeCounter", "series", rowsB.employeeCodeCounter.id],
        ["DocumentType", "name", rowsB.documentType.id],
        ["Document", "filename", rowsB.document.id],
        ["ApprovalChain", "changeReason", rowsB.approvalChain.id],
        ["ApprovalRequest", "sourceId", rowsB.approvalRequest.id],
        ["ApprovalStep", "note", rowsB.approvalStep.id],
        ["Delegation", "reason", rowsB.delegation.id],
      ];
      // Deactivated, never deleted (spec 24): hrms_app holds no DELETE on these, so a DELETE is refused outright
      // rather than matching zero rows. Spec 34: a bank account is replaced, an identifier corrected, a counter only grows.
      // Spec 36: a document is removed with a reason and a type deactivated, never deleted.
      const neverDeleted = new Set([
        "LegalEntity", "Branch", "CostCentre", "RoleDefinition", "PeriodLock", "BankAccount", "StatutoryIdentifier", "EmployeeCodeCounter",
        "DocumentType", "Document",
        // Spec 37: approval history is never deleted.
        "ApprovalRequest", "ApprovalStep",
        "ImportBatch", "ImportRow",
        // Spec 38: a delegation is ended or revoked, never deleted.
        "Delegation",
        // Specs 57-58: a leave type is deactivated, and a ledger entry is append-only (no UPDATE or DELETE grant).
        "LeaveType", "LeaveLedgerEntry",
      ]);
      // Append-only: hrms_app holds no UPDATE on the ledger, so an UPDATE is refused, not matched to zero rows.
      const appendOnly = new Set(["LeaveLedgerEntry"]);
      for (const [table, column, id] of targets) {
        if (appendOnly.has(table)) {
          expect((await failureOf(client, `UPDATE "${table}" SET "${column}" = 'hacked' WHERE id = $1`, [id]))?.code, `UPDATE ${table}`).toBe("42501");
        } else {
          const update = column === "status"
            ? await client.query(`UPDATE "${table}" SET "${column}" = 'absent' WHERE id = $1`, [id])
            : await client.query(`UPDATE "${table}" SET "${column}" = 'hacked' WHERE id = $1`, [id]);
          expect(update.rowCount, `UPDATE ${table}`).toBe(0);
        }
        if (neverDeleted.has(table)) {
          expect((await failureOf(client, `DELETE FROM "${table}" WHERE id = $1`, [id]))?.code, `DELETE ${table}`).toBe("42501");
        } else {
          const del = await client.query(`DELETE FROM "${table}" WHERE id = $1`, [id]);
          expect(del.rowCount, `DELETE ${table}`).toBe(0);
        }
      }
      // A role assignment is only ever created or deleted (spec 25): no UPDATE grant, and B's row is invisible to a DELETE.
      expect((await failureOf(client, 'UPDATE "UserRole" SET "grantedBy" = $1 WHERE id = $2', ["hacked", rowsB.userRole.id]))?.code).toBe("42501");
      expect((await client.query('DELETE FROM "UserRole" WHERE id = $1', [rowsB.userRole.id])).rowCount).toBe(0);
      expect((await client.query('DELETE FROM "RoleGrant" WHERE id = $1', [rowsB.roleGrant.id])).rowCount).toBe(0);
      expect((await client.query("UPDATE \"RoleGrant\" SET scope = 'none' WHERE id = $1", [rowsB.roleGrant.id])).rowCount).toBe(0);
      // A reminder, once sent, is never changed or deleted (spec 36): neither grant exists.
      expect((await failureOf(client, 'UPDATE "DocumentReminder" SET "leadDays" = 1 WHERE id = $1', [rowsB.documentReminder.id]))?.code).toBe("42501");
      expect((await failureOf(client, 'DELETE FROM "DocumentReminder" WHERE id = $1', [rowsB.documentReminder.id]))?.code).toBe("42501");
      expect((await client.query('UPDATE "Tenant" SET name = $1 WHERE id = $2', ["hacked", b.id])).rowCount).toBe(0);
      expect((await client.query('UPDATE "RefreshToken" SET "revokedAt" = now() WHERE "userId" = $1', [rowsB.user.id])).rowCount).toBe(0);
    });

    // And B's rows really are untouched, seen from the owner connection.
    const stillThere = await ownerPrisma.employee.findUnique({ where: { id: rowsB.employee.id } });
    expect(stillThere?.name).toBe(rowsB.employee.name);
    expect((await ownerPrisma.tenant.findUnique({ where: { id: b.id } }))?.name).toBe(b.name);
    expect((await ownerPrisma.refreshToken.findFirst({ where: { userId: rowsB.user.id } }))?.revokedAt).toBeNull();
  });

  it("an UPDATE of A's own row works (the policy narrows, it does not block)", async () => {
    await asApp(a.id, async (client) => {
      expect((await client.query('UPDATE "Department" SET name = $1 WHERE id = $2', ["renamed", rowsA.department.id])).rowCount).toBe(1);
      expect((await client.query('UPDATE "Tenant" SET name = $1 WHERE id = $2', ["renamed", a.id])).rowCount).toBe(1);
    });
  });

  // 3 — WITH CHECK.
  it("an INSERT for tenant B while the setting is A fails the WITH CHECK", async () => {
    await asApp(a.id, async (client) => {
      const insertDepartment = (tenantId: string) =>
        failureOf(client, 'INSERT INTO "Department" (id, "tenantId", name) VALUES ($1, $2, $3)', [`d-${tenantId}-${a.marker}`, tenantId, `Dept ${a.marker} new`]);
      expect((await insertDepartment(b.id))?.message).toMatch(/row-level security/i);
      expect(await insertDepartment(a.id)).toBeNull();
    });
  });

  it("an UPDATE cannot move a row to another tenant (WITH CHECK on the new row)", async () => {
    await asApp(a.id, async (client) => {
      const error = await failureOf(client, 'UPDATE "Department" SET "tenantId" = $1 WHERE id = $2', [b.id, rowsA.department.id]);
      expect(error?.message).toMatch(/row-level security/i);
    });
  });

  it("with no setting at all, an INSERT fails too", async () => {
    await asApp(null, async (client) => {
      const error = await failureOf(client, 'INSERT INTO "Department" (id, "tenantId", name) VALUES ($1, $2, $3)', [`d-none-${a.marker}`, a.id, "x"]);
      expect(error?.message).toMatch(/row-level security/i);
    });
  });

  // 4 — the Prisma extension removed on purpose.
  it("a query through the bare hrms_app client — no extension, no where — still returns nothing for another tenant", async () => {
    // No set_config at all: nothing.
    expect(await appPrisma.employee.findMany()).toEqual([]);
    expect(await appPrisma.employee.findMany({ where: { tenantId: b.id } })).toEqual([]);
    expect(await appPrisma.employee.findUnique({ where: { id: rowsB.employee.id } })).toBeNull();

    // set_config for A, but the query asks for B's rows by id and by tenantId: still nothing.
    const [, byTenant, byId, updated, deleted] = await appPrisma.$transaction([
      appPrisma.$executeRaw`SELECT set_config('app.tenant_id', ${a.id}, true)`,
      appPrisma.employee.findMany({ where: { tenantId: b.id } }),
      appPrisma.employee.findUnique({ where: { id: rowsB.employee.id } }),
      appPrisma.employee.updateMany({ where: { id: rowsB.employee.id }, data: { name: "hacked" } }),
      appPrisma.employee.deleteMany({ where: { id: rowsB.employee.id } }),
    ]);
    expect(byTenant).toEqual([]);
    expect(byId).toBeNull();
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);
    expect((await ownerPrisma.employee.findUnique({ where: { id: rowsB.employee.id } }))?.name).toBe(rowsB.employee.name);
  });

  it("tenantPrisma reads every model through the database wall: Tenant, TenantModule, Device, Invoice show only the caller's rows", async () => {
    const seen = await inTenant(a.id, async () => ({
      tenants: await tenantPrisma.tenant.findMany(),
      modules: await tenantPrisma.tenantModule.findMany(),
      devices: await tenantPrisma.device.findMany(),
      invoices: await tenantPrisma.invoice.findMany(),
      catalogue: await tenantPrisma.module.count(),
    }));
    expect(seen.tenants.map((t) => t.id)).toEqual([a.id]);
    expect(new Set(seen.modules.map((m) => m.tenantId))).toEqual(new Set([a.id]));
    expect(seen.devices.map((d) => d.id)).toEqual([rowsA.device.id]);
    expect(seen.invoices.map((i) => i.id)).toEqual([rowsA.invoice.id]);
    expect(seen.catalogue).toBeGreaterThanOrEqual(4);
  });

  it("another tenant's Tenant row is invisible and unwritable through tenantPrisma (not found, not forbidden)", async () => {
    expect(await inTenant(a.id, () => tenantPrisma.tenant.findUnique({ where: { id: b.id } }))).toBeNull();
    await expect(inTenant(a.id, () => tenantPrisma.tenant.update({ where: { id: b.id }, data: { name: "hacked" } }))).rejects.toMatchObject({ code: "P2025" });
    expect((await ownerPrisma.tenant.findUnique({ where: { id: b.id } }))?.name).toBe(b.name);
  });

  // 5 — append-only ledgers, and read-only platform tables.
  it("hrms_app cannot UPDATE or DELETE append-only ledgers — not even its own rows", async () => {
    await asApp(a.id, async (client) => {
      for (const [table, id] of [["AuditLog", rowsA.auditLog.id], ["PunchLog", rowsA.punchLog.id], ["LeaveLedgerEntry", rowsA.leaveLedgerEntry.id]] as const) {
        expect((await failureOf(client, `UPDATE "${table}" SET "tenantId" = "tenantId" WHERE id = $1`, [id]))?.code, `UPDATE ${table}`).toBe("42501");
        expect((await failureOf(client, `DELETE FROM "${table}" WHERE id = $1`, [id]))?.code, `DELETE ${table}`).toBe("42501");
        expect((await failureOf(client, `TRUNCATE "${table}"`))?.code, `TRUNCATE ${table}`).toBe("42501");
      }
    });
    expect(await ownerPrisma.auditLog.findUnique({ where: { id: rowsA.auditLog.id } })).not.toBeNull();
    expect(await ownerPrisma.punchLog.findUnique({ where: { id: rowsA.punchLog.id } })).not.toBeNull();
  });

  it("hrms_app can append its own audit and punch rows, but not another tenant's or a platform-scope one", async () => {
    await asApp(a.id, async (client) => {
      const insertAudit = (tenantId: string | null) =>
        failureOf(client, 'INSERT INTO "AuditLog" (id, "tenantId", "actorUserId", action, "recordType", "recordId") VALUES ($1, $2, $3, $4, $5, $6)', [
          `al-${Math.random().toString(36).slice(2)}`, tenantId, rowsA.user.id, "test.append", "Employee", rowsA.employee.id,
        ]);
      expect(await insertAudit(a.id)).toBeNull();
      expect((await insertAudit(b.id))?.message).toMatch(/row-level security/i);
      expect((await insertAudit(null))?.message).toMatch(/row-level security/i);
    });
  });

  it("platform-scope audit rows (tenantId NULL) are invisible to hrms_app", async () => {
    await asApp(a.id, async (client) => {
      expect((await client.query('SELECT 1 FROM "AuditLog" WHERE "tenantId" IS NULL')).rowCount).toBe(0);
      expect((await client.query('SELECT 1 FROM "AuditLog" WHERE action LIKE $1', ["platform.marker.%"])).rowCount).toBe(0);
    });
    // ...while they exist.
    expect(await ownerPrisma.auditLog.count({ where: { action: { startsWith: "platform.marker." } } })).toBeGreaterThan(0);
  });

  it("a platform admin's User row (tenantId NULL) is invisible to hrms_app", async () => {
    const admin = await ownerPrisma.user.create({
      data: { tenantId: null, name: "Plat", email: `plat-${a.marker}@platform.test.example`, password: "x", role: "platform_admin", status: "active" },
    });
    try {
      await asApp(a.id, async (client) => {
        expect((await client.query('SELECT 1 FROM "User" WHERE id = $1', [admin.id])).rowCount).toBe(0);
        expect((await client.query('SELECT 1 FROM "User" WHERE role = $1', ["platform_admin"])).rowCount).toBe(0);
      });
    } finally {
      await ownerPrisma.user.delete({ where: { id: admin.id } });
    }
  });

  it("the tables only the platform writes (TenantModule, Device, Invoice) are read-only for hrms_app", async () => {
    await asApp(a.id, async (client) => {
      for (const sql of [
        `UPDATE "TenantModule" SET plan = 'hacked' WHERE "tenantId" = $1`,
        `DELETE FROM "TenantModule" WHERE "tenantId" = $1`,
        `UPDATE "Device" SET label = 'hacked' WHERE "tenantId" = $1`,
        `DELETE FROM "Device" WHERE "tenantId" = $1`,
        `UPDATE "Invoice" SET status = 'paid' WHERE "tenantId" = $1`,
        `DELETE FROM "Invoice" WHERE "tenantId" = $1`,
      ]) {
        expect((await failureOf(client, sql, [a.id]))?.code, sql).toBe("42501");
      }
      const insertInvoice = await failureOf(
        client,
        'INSERT INTO "Invoice" (id, "tenantId", number, "periodFrom", "periodTo", amount) VALUES ($1, $2, $3, now(), now(), 1)',
        [`inv-${a.marker}`, a.id, `INV-X-${a.marker}`],
      );
      expect(insertInvoice?.code).toBe("42501");
    });
  });

  it("through tenantPrisma a write to a platform-owned table is refused by the database", async () => {
    await expect(
      inTenant(a.id, () => tenantPrisma.tenantModule.updateMany({ data: { plan: "hacked" } })),
    ).rejects.toThrow(/permission denied/i);
  });

  // 6 — platform paths keep working through hrms_platform.
  it("hrms_platform sees every tenant (the paths that must cross tenants still can)", async () => {
    const tenants = await platformPrisma.tenant.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(tenants).toHaveLength(2);
    const employees = await platformPrisma.employee.findMany({ where: { tenantId: { in: [a.id, b.id] } } });
    expect(new Set(employees.map((e) => e.tenantId))).toEqual(new Set([a.id, b.id]));
    // Login finds a user by email with no tenant in hand.
    expect((await platformPrisma.user.findFirst({ where: { email: rowsB.user.email } }))?.id).toBe(rowsB.user.id);
    // Tenant users and a device register.
    expect(await platformPrisma.device.findUnique({ where: { id: rowsB.device.id } })).not.toBeNull();
  });

  it("hrms_platform can append a punch for the device's tenant (the /iclock path) and write its own audit rows", async () => {
    const punch = await platformPrisma.punchLog.create({
      data: { tenantId: b.id, deviceId: rowsB.device.id, deviceUserId: `dev-${b.marker}`, punchedAt: new Date() },
    });
    expect(punch.tenantId).toBe(b.id);
    const audit = await platformPrisma.auditLog.create({
      data: { tenantId: null, actorUserId: rowsA.user.id, action: `platform.marker.${b.marker}`, recordType: "Device", recordId: rowsB.device.id },
    });
    expect(audit.tenantId).toBeNull();
  });

  it("hrms_platform keeps the ledgers append-only too: no UPDATE or DELETE on AuditLog or PunchLog", async () => {
    await expect(platformPrisma.auditLog.update({ where: { id: rowsA.auditLog.id }, data: { action: "x" } })).rejects.toThrow(/permission denied/i);
    await expect(platformPrisma.auditLog.deleteMany({ where: { id: rowsA.auditLog.id } })).rejects.toThrow(/permission denied/i);
    await expect(platformPrisma.punchLog.update({ where: { id: rowsA.punchLog.id }, data: { deviceUserId: "x" } })).rejects.toThrow(/permission denied/i);
    await expect(platformPrisma.punchLog.deleteMany({ where: { id: rowsA.punchLog.id } })).rejects.toThrow(/permission denied/i);
  });
});

describe("AC-01 / D-3 tenantTransaction", () => {
  let a: TestTenant;
  let b: TestTenant;
  let rowsA: SeededRows;
  let rowsB: SeededRows;

  beforeAll(async () => {
    a = await createTenant();
    b = await createTenant();
    rowsA = await seedAllModels(a);
    rowsB = await seedAllModels(b);
  });

  afterAll(cleanupCreated);

  it("sets the tenant once for the whole transaction, so even a raw query sees only that tenant", async () => {
    const seen = await inTenant(a.id, () =>
      tenantTransaction(async (tx) => {
        const [{ setting }] = await tx.$queryRaw<{ setting: string }[]>`SELECT current_setting('app.tenant_id', true) AS setting`;
        const employees = await tx.$queryRaw<{ id: string; tenantId: string }[]>`SELECT id, "tenantId" FROM "Employee"`;
        return { setting, tenantIds: new Set(employees.map((e) => e.tenantId)) };
      }),
    );
    expect(seen.setting).toBe(a.id);
    expect(seen.tenantIds).toEqual(new Set([a.id]));
  });

  it("does not leak the setting past the transaction", async () => {
    await inTenant(a.id, () => tenantTransaction(async (tx) => tx.employee.count()));
    const [{ setting }] = await appPrisma.$queryRaw<{ setting: string | null }[]>`SELECT current_setting('app.tenant_id', true) AS setting`;
    expect(setting === null || setting === "").toBe(true);
  });

  it("refuses to open outside a tenant context", async () => {
    await expect(tenantTransaction(async (tx) => tx.employee.count())).rejects.toThrow(/without tenant context/);
  });

  it("still rewrites queries to the tenant (first wall) and cannot reach another tenant's row (second wall)", async () => {
    const result = await inTenant(a.id, () =>
      tenantTransaction(async (tx) => ({
        byId: await tx.employee.findUnique({ where: { id: rowsB.employee.id } }),
        updated: await tx.employee.updateMany({ where: { id: rowsB.employee.id }, data: { name: "hacked" } }),
      })),
    );
    expect(result.byId).toBeNull();
    expect(result.updated.count).toBe(0);
    expect((await ownerPrisma.employee.findUnique({ where: { id: rowsB.employee.id } }))?.name).toBe(rowsB.employee.name);
    void rowsA;
  });

  it("rolls back every write when the callback throws", async () => {
    const name = `rollback-${a.marker}`;
    await expect(
      inTenant(a.id, () =>
        tenantTransaction(async (tx) => {
          await tx.department.create({ data: { tenantId: a.id, name } });
          throw new Error("boom");
        }),
      ),
    ).rejects.toThrow("boom");
    expect(await ownerPrisma.department.count({ where: { tenantId: a.id, name } })).toBe(0);
  });
});
