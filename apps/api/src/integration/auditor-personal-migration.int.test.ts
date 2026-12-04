// Spec 42 (D3a): the migration that brings existing tenants' Auditor in line with the template. The SQL is the one in
// prisma/migrations/20261203110000_auditor_personal_masked, extracted between its markers and run as the owner, so the
// test exercises the shipped statement rather than a copy of it. A tenant is put back into its pre-migration state first.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createTenant, createUser, type TestTenant } from "../test-support/factories.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const MIGRATION = fileURLToPath(new URL("../../../../prisma/migrations/20261203110000_auditor_personal_masked/migration.sql", import.meta.url));

/** The statement between the migration's markers, exactly as shipped. */
const shippedStatement = (): string => {
  const sql = readFileSync(MIGRATION, "utf8");
  const start = sql.indexOf("-- BEGIN auditor-personal-mask");
  const end = sql.indexOf("-- END auditor-personal-mask");
  if (start < 0 || end < 0) throw new Error("The migration markers are missing");
  return sql.slice(start, end);
};

describe("Spec 42 D3a: existing tenants' Auditor role", { timeout: 90_000 }, () => {
  let tenant: TestTenant;
  let auditorRoleId: string;

  beforeAll(async () => {
    tenant = await createTenant();
    await createUser(tenant, Role.Employee, { templates: ["auditor"] });
    auditorRoleId = (await ownerPrisma.roleDefinition.findFirstOrThrow({ where: { tenantId: tenant.id, code: "auditor", isSystem: true } })).id;
  });

  afterAll(async () => {
    await cleanupCreated();
  });

  const personalGrant = (roleId: string) => ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId, permission: "employee:read-personal" } });

  it("puts the existing system Auditor's personal profile to masked and leaves a custom role alone", async () => {
    // The pre-migration state of an existing tenant: the Auditor held `all`.
    await ownerPrisma.roleGrant.update({ where: { roleId_permission: { roleId: auditorRoleId, permission: "employee:read-personal" } }, data: { scope: "all" } });

    // A custom role cloned from Auditor before this change: an administrator's own choice, which the migration must not touch.
    const custom = await ownerPrisma.roleDefinition.create({
      data: { tenantId: tenant.id, code: `auditor_custom_${tenant.marker}`, name: "Audit (custom)", isSystem: false, basedOn: "auditor" },
    });
    await ownerPrisma.roleGrant.create({ data: { tenantId: tenant.id, roleId: custom.id, permission: "employee:read-personal", scope: "all" } });

    // An unrelated grant on the system Auditor stays as it is.
    const reportView = await ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId: auditorRoleId, permission: "report:view" } });

    await ownerPrisma.$executeRawUnsafe(shippedStatement());

    expect((await personalGrant(auditorRoleId)).scope).toBe("masked");
    expect((await personalGrant(custom.id)).scope).toBe("all");
    expect((await ownerPrisma.roleGrant.findUniqueOrThrow({ where: { id: reportView.id } })).scope).toBe(reportView.scope);
  });

  it("is idempotent: a second run changes nothing", async () => {
    await ownerPrisma.$executeRawUnsafe(shippedStatement());
    expect((await personalGrant(auditorRoleId)).scope).toBe("masked");
  });

  it("reaches every tenant's system Auditor in one run, not only the first", async () => {
    const other = await createTenant();
    await createUser(other, Role.Employee, { templates: ["auditor"] });
    const otherRole = await ownerPrisma.roleDefinition.findFirstOrThrow({ where: { tenantId: other.id, code: "auditor", isSystem: true } });
    await ownerPrisma.roleGrant.update({ where: { roleId_permission: { roleId: otherRole.id, permission: "employee:read-personal" } }, data: { scope: "all" } });

    // The first tenant is already `masked` from the earlier test; this run must fix the other tenant too.
    await ownerPrisma.$executeRawUnsafe(shippedStatement());
    expect((await personalGrant(otherRole.id)).scope).toBe("masked");
  });
});
