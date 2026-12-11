import "dotenv/config";
import bcrypt from "bcrypt";
import { ModuleCode, Role } from "@hrms/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { EmployeeStatus, PrismaClient } from "../apps/api/src/generated/prisma/client.js";
import { SYSTEM_GRANTOR, seedRoleTemplates } from "../apps/api/src/lib/access/role-seed.js";
import { PRIMARY_ROLE_TEMPLATE } from "../apps/api/src/lib/access/role-templates.js";
import { projectionOf, recordJoin } from "../apps/api/src/modules/core-hr/employment-join.js";
import { applySystemAdditions, planSystemDefaults } from "../apps/api/src/modules/tenants/system-defaults.js";

// The seed crosses tenants (creates the platform admin and the demo tenant), so it runs as `hrms_platform`.
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL_PLATFORM });
const prisma = new PrismaClient({ adapter });

const SALT_ROUNDS = 12;
const DEMO_PASSWORD = "Demo@1234"; // seed-only fixture data, not a real credential

async function seedLeaveTypes(tenantId: string) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL (the hrms_app connection) must be set to seed demo leave types");
  const appPrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      for (const item of [
        { code: "CL", name: "Casual Leave", category: "casual", paid: true, unit: "day" },
        { code: "SL", name: "Sick Leave", category: "sick", paid: true, unit: "day" },
        { code: "EL", name: "Earned Leave", category: "earned", paid: true, unit: "day" },
        { code: "UL", name: "Unpaid Leave", category: "unpaid", paid: false, unit: "day" },
      ]) {
        await tx.leaveType.upsert({ where: { tenantId_code: { tenantId, code: item.code } }, create: { tenantId, ...item }, update: {} });
      }
    });
  } finally {
    await appPrisma.$disconnect();
  }
}

const MODULES: { code: ModuleCode; name: string; description: string }[] = [
  { code: ModuleCode.CoreHr, name: "Core HR", description: "Employees, departments, designations" },
  { code: ModuleCode.Attendance, name: "Attendance", description: "Device punches, attendance register" },
  { code: ModuleCode.Ess, name: "Employee Self-Service", description: "Leave requests, employee profile" },
  { code: ModuleCode.Reports, name: "Reports", description: "Cross-module reporting and exports" },
];

const DEPARTMENTS = ["Production", "Quality", "HR & Admin"] as const;

const DESIGNATIONS = ["Line Supervisor", "Machine Operator", "Helper", "QA Analyst", "Admin Executive"] as const;

type SeedEmployee = {
  code: string;
  name: string;
  email: string;
  department: (typeof DEPARTMENTS)[number];
  designation: (typeof DESIGNATIONS)[number];
  managerCode: string | null;
  joinedAt: string;
  status?: EmployeeStatus;
};

const EMPLOYEES: SeedEmployee[] = [
  { code: "ACM-0001", name: "Priya Sharma", email: "priya@acmetextiles.in", department: "HR & Admin", designation: "Admin Executive", managerCode: null, joinedAt: "2019-04-01" },
  { code: "ACM-0002", name: "Neha Kapoor", email: "neha@acmetextiles.in", department: "HR & Admin", designation: "Admin Executive", managerCode: "ACM-0001", joinedAt: "2020-06-15" },
  { code: "ACM-0019", name: "Vikram Singh", email: "vikram@acmetextiles.in", department: "HR & Admin", designation: "Admin Executive", managerCode: "ACM-0001", joinedAt: "2021-01-10", status: EmployeeStatus.exited },
  { code: "ACM-0010", name: "Rahul Verma", email: "rahul@acmetextiles.in", department: "Production", designation: "Line Supervisor", managerCode: "ACM-0001", joinedAt: "2018-09-01" },
  { code: "ACM-0142", name: "Arjun Mehta", email: "arjun@acmetextiles.in", department: "Production", designation: "Line Supervisor", managerCode: "ACM-0010", joinedAt: "2020-02-20" },
  { code: "ACM-0201", name: "Sanjay Kumar", email: "sanjay@acmetextiles.in", department: "Production", designation: "Machine Operator", managerCode: "ACM-0142", joinedAt: "2021-07-05" },
  { code: "ACM-0248", name: "Pooja Nair", email: "pooja@acmetextiles.in", department: "Production", designation: "Helper", managerCode: "ACM-0142", joinedAt: "2022-03-18" },
  { code: "ACM-0210", name: "Ramesh Yadav", email: "ramesh@acmetextiles.in", department: "Production", designation: "Machine Operator", managerCode: "ACM-0142", joinedAt: "2021-11-01" },
  { code: "ACM-0215", name: "Suresh Pillai", email: "suresh@acmetextiles.in", department: "Production", designation: "Helper", managerCode: "ACM-0010", joinedAt: "2022-05-12" },
  { code: "ACM-0220", name: "Deepak Joshi", email: "deepak@acmetextiles.in", department: "Production", designation: "Machine Operator", managerCode: "ACM-0010", joinedAt: "2020-10-09" },
  { code: "ACM-0225", name: "Anita Desai", email: "anita@acmetextiles.in", department: "Production", designation: "Helper", managerCode: "ACM-0142", joinedAt: "2023-01-23" },
  { code: "ACM-0087", name: "Kavya Iyer", email: "kavya@acmetextiles.in", department: "Quality", designation: "QA Analyst", managerCode: "ACM-0010", joinedAt: "2019-08-14" },
  { code: "ACM-0090", name: "Rohit Malhotra", email: "rohit@acmetextiles.in", department: "Quality", designation: "QA Analyst", managerCode: "ACM-0087", joinedAt: "2021-04-02" },
  { code: "ACM-0095", name: "Sneha Reddy", email: "sneha@acmetextiles.in", department: "Quality", designation: "QA Analyst", managerCode: "ACM-0087", joinedAt: "2022-09-27" },
  { code: "ACM-0100", name: "Farah Sheikh", email: "farah@acmetextiles.in", department: "Quality", designation: "QA Analyst", managerCode: "ACM-0010", joinedAt: "2023-06-30" },
];

const TENANT_USERS: { role: Role; employeeCode: string }[] = [
  { role: Role.TenantAdmin, employeeCode: "ACM-0001" },
  { role: Role.Hr, employeeCode: "ACM-0002" },
  { role: Role.Manager, employeeCode: "ACM-0010" },
  { role: Role.Employee, employeeCode: "ACM-0201" },
];

async function seedPlatformAdmin() {
  const email = process.env.SEED_PLATFORM_ADMIN_EMAIL;
  const password = process.env.SEED_PLATFORM_ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error("SEED_PLATFORM_ADMIN_EMAIL and SEED_PLATFORM_ADMIN_PASSWORD must be set to seed the platform_admin user");
  }
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  // tenantId is null for platform_admin, and Postgres does not treat two NULLs as
  // duplicates under a unique index — upsert on the compound key can't detect
  // an existing row, so look it up manually to stay idempotent.
  // An existing platform admin keeps the email and password it has: re-running the seed (`npm run db:seed`, documented as
  // idempotent) must never reset a sign-in. SEED_PLATFORM_ADMIN_* only create the account the first time.
  const existing = await prisma.user.findFirst({ where: { tenantId: null, role: Role.PlatformAdmin } });
  if (!existing) {
    await prisma.user.create({ data: { tenantId: null, email, password: passwordHash, role: Role.PlatformAdmin, status: "active" } });
  }
}

async function seedModules() {
  for (const mod of MODULES) {
    await prisma.module.upsert({
      where: { code: mod.code },
      update: { name: mod.name, description: mod.description },
      create: mod,
    });
  }
}

async function seedTenant() {
  return prisma.tenant.upsert({
    where: { slug: "acme-textiles" },
    update: {},
    create: { name: "Acme Textiles", slug: "acme-textiles", timezone: "Asia/Kolkata" },
  });
}

async function seedTenantModules(tenantId: string) {
  const startsAt = new Date();
  const endsAt = new Date(startsAt);
  endsAt.setFullYear(endsAt.getFullYear() + 1);

  for (const mod of MODULES) {
    await prisma.tenantModule.upsert({
      where: { tenantId_moduleCode: { tenantId, moduleCode: mod.code } },
      update: { status: "active", seatLimit: 300 },
      create: { tenantId, moduleCode: mod.code, seatLimit: 300, startsAt, endsAt, status: "active" },
    });
  }
}

async function seedDepartments(tenantId: string) {
  const map = new Map<string, string>();
  for (const name of DEPARTMENTS) {
    const department = await prisma.department.upsert({
      where: { tenantId_name: { tenantId, name } },
      update: {},
      create: { tenantId, name },
    });
    map.set(name, department.id);
  }
  return map;
}

async function seedDesignations(tenantId: string) {
  const map = new Map<string, string>();
  for (const name of DESIGNATIONS) {
    const designation = await prisma.designation.upsert({
      where: { tenantId_name: { tenantId, name } },
      update: {},
      create: { tenantId, name },
    });
    map.set(name, designation.id);
  }
  return map;
}

// Every employee needs a legal entity (spec 24), so the demo tenant gets one named after the company.
async function seedLegalEntity(tenantId: string, name: string) {
  return prisma.legalEntity.upsert({
    where: { tenantId_name: { tenantId, name } },
    update: {},
    create: { tenantId, name },
  });
}

async function seedEmployees(
  tenantId: string,
  legalEntityId: string,
  departmentIds: Map<string, string>,
  designationIds: Map<string, string>,
) {
  const employeeIds = new Map<string, string>();

  for (const emp of EMPLOYEES) {
    const employee = await prisma.employee.upsert({
      where: { tenantId_code: { tenantId, code: emp.code } },
      update: {
        name: emp.name,
        email: emp.email,
        departmentId: departmentIds.get(emp.department),
        designationId: designationIds.get(emp.designation),
        status: emp.status ?? EmployeeStatus.active,
      },
      create: {
        tenantId,
        legalEntityId,
        code: emp.code,
        name: emp.name,
        email: emp.email,
        joinedAt: new Date(emp.joinedAt),
        departmentId: departmentIds.get(emp.department),
        designationId: designationIds.get(emp.designation),
        status: emp.status ?? EmployeeStatus.active,
      },
    });
    employeeIds.set(emp.code, employee.id);
  }

  // Second pass: managerId references another employee, so it's set only
  // once every employee in this batch already exists.
  for (const emp of EMPLOYEES) {
    if (!emp.managerCode) continue;
    await prisma.employee.update({
      where: { id: employeeIds.get(emp.code) },
      data: { managerId: employeeIds.get(emp.managerCode) },
    });
  }

  return employeeIds;
}

// Spec 35: an employee's history starts with a join event and, with a manager, a primary reporting line — team
// scope reads the lines. Written once per employee (an employee with any event already has their history), so a
// re-run never doubles them; the tenant's daily schedule for future-dated events likewise.
async function seedEmploymentHistory(tenantId: string, timezone: string, employeeIds: Map<string, string>) {
  for (const employeeId of employeeIds.values()) {
    const hasHistory = await prisma.employmentEvent.findFirst({ where: { employeeId }, select: { id: true } });
    if (hasHistory) continue;
    const employee = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
    await recordJoin(prisma, {
      tenantId,
      employeeId,
      joinedAt: employee.joinedAt.toISOString().slice(0, 10),
      values: projectionOf(employee),
      actorUserId: SYSTEM_GRANTOR,
    });
  }

}

// Section 10 (tenant consistency): the demo tenant receives the same system infrastructure as a newly created company —
// every job schedule, the document types, the starter policy drafts and the resignation chain — from the shared
// definitions (modules/tenants/system-defaults.ts). Only what is missing is added, so a re-run changes nothing. Runs after
// the seeded admin exists: that admin is the draft author and the audit actor.
async function seedSystemDefaults(tenantId: string) {
  const admin = await prisma.user.findFirstOrThrow({ where: { tenantId, role: Role.TenantAdmin }, select: { id: true } });
  await prisma.$transaction(async (tx) => {
    const plan = await planSystemDefaults(tx, tenantId);
    await applySystemAdditions(tx, tenantId, plan.additions, { draftAuthorUserId: admin.id, actorUserId: admin.id, catchUp: false });
  });
}

async function seedTenantUsers(tenantId: string, employeeIds: Map<string, string>) {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, SALT_ROUNDS);

  for (const user of TENANT_USERS) {
    const employeeId = employeeIds.get(user.employeeCode);
    const seedEmployee = EMPLOYEES.find((emp) => emp.code === user.employeeCode);
    if (!employeeId || !seedEmployee) {
      throw new Error(`No seeded employee found for code ${user.employeeCode}`);
    }

    // `email` is unique across tenants, ignoring case (spec 31), so there is no compound key to upsert on.
    const existing = await prisma.user.findFirst({
      where: { tenantId, email: { equals: seedEmployee.email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: { role: user.role, employeeId, status: "active" } });
    } else {
      await prisma.user.create({
        data: { tenantId, email: seedEmployee.email, password: passwordHash, role: user.role, employeeId, status: "active" },
      });
    }
  }
}

// The 13 role templates for the demo tenant, and one UserRole per demo login (spec 25). Re-running the
// seed must not overwrite a tenant's edits, so the templates are only copied if they are not there yet.
async function seedRoles(tenantId: string) {
  const existing = await prisma.roleDefinition.findMany({ where: { tenantId }, select: { id: true, code: true } });
  const roleIds = existing.length > 0 ? new Map(existing.map((role) => [role.code, role.id])) : await seedRoleTemplates(prisma, tenantId);

  for (const seedUser of TENANT_USERS) {
    const seedEmployee = EMPLOYEES.find((emp) => emp.code === seedUser.employeeCode);
    const user = seedEmployee
      ? await prisma.user.findFirst({
          where: { tenantId, email: { equals: seedEmployee.email, mode: "insensitive" } },
          select: { id: true },
        })
      : null;
    const roleId = roleIds.get(PRIMARY_ROLE_TEMPLATE[seedUser.role as keyof typeof PRIMARY_ROLE_TEMPLATE]);
    if (!user || !roleId) throw new Error(`No user or role to seed for ${seedUser.employeeCode}`);

    const held = await prisma.userRole.findFirst({ where: { userId: user.id, roleId }, select: { id: true } });
    if (!held) await prisma.userRole.create({ data: { tenantId, userId: user.id, roleId, grantedBy: SYSTEM_GRANTOR } });
  }
}

// Decision OWN-1: the demo company's OWNER — its initial Super Admin, a login with no employee record. Priya (ACM-0001)
// stays a Super Admin who is also an employee: a delegated administrator, not the owner. The owner is only recorded when
// the tenant has none yet, so re-running the seed never moves ownership.
const DEMO_OWNER = { name: "Rajiv Bansal", email: "owner@acmetextiles.in" };

async function seedOwner(tenantId: string) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { ownerUserId: true } });
  if (tenant.ownerUserId) return;
  const existing = await prisma.user.findFirst({ where: { email: { equals: DEMO_OWNER.email, mode: "insensitive" } }, select: { id: true } });
  const owner = existing ?? (await prisma.user.create({
    data: { tenantId, name: DEMO_OWNER.name, email: DEMO_OWNER.email, password: await bcrypt.hash(DEMO_PASSWORD, SALT_ROUNDS), role: Role.TenantAdmin, employeeId: null, status: "active" },
    select: { id: true },
  }));
  const superAdmin = await prisma.roleDefinition.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: PRIMARY_ROLE_TEMPLATE[Role.TenantAdmin] } }, select: { id: true } });
  const held = await prisma.userRole.findFirst({ where: { userId: owner.id, roleId: superAdmin.id }, select: { id: true } });
  if (!held) await prisma.userRole.create({ data: { tenantId, userId: owner.id, roleId: superAdmin.id, grantedBy: SYSTEM_GRANTOR } });
  await prisma.tenant.update({ where: { id: tenantId }, data: { ownerUserId: owner.id } });
}

/**
 * The demo company's one shift (spec 49): an identity plus its first version. Idempotent; a seeded shift is never edited.
 * Written as `hrms_app` inside one transaction that first sets `app.tenant_id` (what `tenantTransaction` does), because
 * the platform role only reads the shift tables (migration 20261208100000); row-level security checks every row.
 */
async function seedShift(tenantId: string) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL (the hrms_app connection) must be set to seed the demo shift");
  const appPrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      await seedShiftRows(tx, tenantId);
    });
  } finally {
    await appPrisma.$disconnect();
  }
}

async function seedShiftRows(db: Pick<PrismaClient, "shift" | "shiftVersion">, tenantId: string) {
  const shift = await db.shift.upsert({
    where: { tenantId_name: { tenantId, name: "General" } },
    update: {},
    create: { tenantId, code: "GENERAL", name: "General", kind: "fixed", createdBy: "seed" },
  });
  const existing = await db.shiftVersion.count({ where: { tenantId, shiftId: shift.id } });
  if (existing === 0) {
    await db.shiftVersion.create({
      data: {
        tenantId,
        shiftId: shift.id,
        effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
        startTime: "09:00",
        endTime: "18:00",
        crossesMidnight: false,
        graceInMinutes: 15,
        halfDayMinutes: 240,
        createdBy: "seed",
      },
    });
  }
}

// Demo data (a tenant whose users share a known password) is created only against a local database, or when
// SEED_DEMO_DATA=true is set on purpose. Anything else gets the platform admin and the module catalogue only.
// Decided by the database host, not NODE_ENV, because `prisma db seed` may run with NODE_ENV unset.
// Never in production, whatever SEED_DEMO_DATA says: the demo users (the demo owner included) share a known password.
const demoDataAllowed = (): boolean => {
  if (process.env.NODE_ENV === "production") {
    if (process.env.SEED_DEMO_DATA === "true") throw new Error("SEED_DEMO_DATA=true is not allowed when NODE_ENV=production: demo users share a known password.");
    return false;
  }
  if (process.env.SEED_DEMO_DATA === "true") return true;
  if (process.env.SEED_DEMO_DATA === "false") return false;
  try {
    const host = new URL(process.env.DATABASE_URL_PLATFORM ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
};

async function main() {
  await seedPlatformAdmin();
  await seedModules();

  if (!demoDataAllowed()) {
    console.log("[seed] Not a local database: demo tenant and demo users skipped (set SEED_DEMO_DATA=true to force).");
    return;
  }

  const tenant = await seedTenant();
  await seedTenantModules(tenant.id);

  const departmentIds = await seedDepartments(tenant.id);
  const designationIds = await seedDesignations(tenant.id);
  const legalEntity = await seedLegalEntity(tenant.id, tenant.name);
  const employeeIds = await seedEmployees(tenant.id, legalEntity.id, departmentIds, designationIds);
  await seedEmploymentHistory(tenant.id, tenant.timezone, employeeIds);
  await seedTenantUsers(tenant.id, employeeIds);
  await seedRoles(tenant.id);
  await seedOwner(tenant.id);
  await seedSystemDefaults(tenant.id);
  await seedShift(tenant.id);
  await seedLeaveTypes(tenant.id);

  console.log("Seed complete.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
