import type { OrgItem, OrgKind } from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { hasOperationallyJoined } from "../../lib/onboarding/joining-access.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";

type OrgContext = { tenantId: string; actorUserId: string };

type OrgRow = { id: string; name: string };

// Department and Designation are structurally identical, but Prisma gives each its own delegate type,
// so a union of them can't be called. This is the one narrow cast that lets one set of functions
// below serve both; the shape is exactly the subset of the delegate API used here.
type OrgDelegate = {
  findMany: (args: { include: { _count: { select: { employees: true } } } }) => Promise<
    (OrgRow & { _count: { employees: number } })[]
  >;
  findUnique: (args: {
    where: { id: string };
    include: { _count: { select: { employees: true } } };
  }) => Promise<(OrgRow & { _count: { employees: number } }) | null>;
  findFirst: (args: {
    where: { name: { equals: string; mode: "insensitive" }; NOT?: { id: string } };
  }) => Promise<OrgRow | null>;
  create: (args: { data: { tenantId: string; name: string } }) => Promise<OrgRow>;
  update: (args: { where: { id: string }; data: { name: string } }) => Promise<OrgRow>;
  delete: (args: { where: { id: string } }) => Promise<OrgRow>;
};

type OrgTransactionClient = {
  department: OrgDelegate;
  designation: OrgDelegate;
};

const KIND_CONFIG: Record<OrgKind, { label: string; recordType: string }> = {
  department: { label: "department", recordType: "Department" },
  designation: { label: "designation", recordType: "Designation" },
};

const COUNT_EMPLOYEES = { _count: { select: { employees: true } } } as const;

const delegateFor = (client: unknown, kind: OrgKind): OrgDelegate =>
  (client as OrgTransactionClient)[kind];

const compareNames = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

const employeesInUseMessage = (kind: OrgKind, count: number): string =>
  `This ${KIND_CONFIG[kind].label} is used by ${count} employee${count === 1 ? "" : "s"} and can't be deleted.`;

// Race-case wording: the foreign-key violation carries no count, so don't invent one.
const employeesInUseRaceMessage = (kind: OrgKind): string =>
  `This ${KIND_CONFIG[kind].label} is used by employees and can't be deleted.`;

const duplicateNameError = (kind: OrgKind): AppError =>
  new AppError(400, "VALIDATION_ERROR", `A ${KIND_CONFIG[kind].label} with this name already exists`);

// Case-insensitive on purpose: "sales" next to "Sales" would be a duplicate to any human reading the
// list, even though the DB's @@unique([tenantId, name]) is case-sensitive. The constraint stays as the
// backstop for the race where two requests pass this check together (see isUniqueViolation below).
const assertNameAvailable = async (
  client: unknown,
  kind: OrgKind,
  name: string,
  excludeId?: string,
): Promise<void> => {
  const clash = await delegateFor(client, kind).findFirst({
    where: { name: { equals: name, mode: "insensitive" }, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
  });
  if (clash) throw duplicateNameError(kind);
};

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

// Employee.departmentId/designationId are ON DELETE RESTRICT, so Postgres raises this when an
// employee was assigned to the row after the count check below had already passed.
const isForeignKeyViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003";

const notFound = (kind: OrgKind): AppError =>
  new AppError(404, "NOT_FOUND", `${KIND_CONFIG[kind].label[0]!.toUpperCase()}${KIND_CONFIG[kind].label.slice(1)} not found`);

type Head = { id: string; name: string } | null;

/**
 * Feature 47: who may head a department — an employee of this tenant (the scoped client returns another tenant's as
 * not found) who has not left and has operationally joined. Being head grants no permission: the approval engine still
 * checks the head's own `approval:act` reach, joining and segregation of duties on every request.
 */
const eligibleHead = async (tx: TenantTransactionClient, tenantId: string, employeeId: string): Promise<{ id: string; name: string }> => {
  const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { id: true, name: true, status: true } });
  if (!employee) throw new AppError(400, "VALIDATION_ERROR", "Choose an employee of this organization as department head", "headEmployeeId");
  if (employee.status === "exited") throw new AppError(400, "VALIDATION_ERROR", `${employee.name} has left and can't head a department`, "headEmployeeId");
  if (!(await hasOperationallyJoined(tx, tenantId, employee.id))) {
    throw new AppError(400, "VALIDATION_ERROR", `${employee.name} has not joined yet and can't head a department`, "headEmployeeId");
  }
  return { id: employee.id, name: employee.name };
};

/** Runs inside the tenant context set up by withTenant — tenantPrisma scopes every query to it. */
export const listOrg = async (kind: OrgKind): Promise<OrgItem[]> => {
  const rows = await delegateFor(tenantPrisma, kind).findMany({ include: COUNT_EMPLOYEES });
  const heads = new Map<string, Head>();
  if (kind === "department") {
    const withHeads = await tenantPrisma.department.findMany({ select: { id: true, head: { select: { id: true, name: true } } } });
    for (const row of withHeads) heads.set(row.id, row.head ?? null);
  }
  return rows
    .map((row) => ({
      id: row.id,
      name: row.name,
      employeeCount: row._count.employees,
      ...(kind === "department" ? { head: heads.get(row.id) ?? null } : {}),
    }))
    .sort(compareNames);
};

export const createOrg = async (kind: OrgKind, name: string, ctx: OrgContext, headEmployeeId?: string | null): Promise<OrgItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      await assertNameAvailable(tx, kind, name);
      const head = kind === "department" && headEmployeeId ? await eligibleHead(tx, ctx.tenantId, headEmployeeId) : null;

      const created = await delegateFor(tx, kind).create({ data: { tenantId: ctx.tenantId, name } });
      if (head) await tx.department.update({ where: { id: created.id }, data: { headEmployeeId: head.id } });
      const diff: AuditDiff = { name: { from: null, to: created.name } };
      if (head) diff.headEmployeeId = { from: null, to: head.id };
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: `${kind}.create`,
        recordType: KIND_CONFIG[kind].recordType,
        recordId: created.id,
        diff,
      });

      return { id: created.id, name: created.name, employeeCount: 0, ...(kind === "department" ? { head } : {}) };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicateNameError(kind);
    throw err;
  }
};

/** Renames, and for a department optionally changes its head (`headEmployeeId`: undefined = unchanged, null = none). */
export const renameOrg = async (kind: OrgKind, id: string, name: string, ctx: OrgContext, headEmployeeId?: string | null): Promise<OrgItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      // tenantPrisma adds tenantId to this lookup, so another tenant's id resolves to null → 404.
      const current = await delegateFor(tx, kind).findUnique({ where: { id }, include: COUNT_EMPLOYEES });
      if (!current) throw notFound(kind);
      const isDepartment = kind === "department";
      const currentHead: Head = isDepartment
        ? ((await tx.department.findUnique({ where: { id }, select: { head: { select: { id: true, name: true } } } }))?.head ?? null)
        : null;
      const headChanges = isDepartment && headEmployeeId !== undefined && headEmployeeId !== (currentHead?.id ?? null);
      const headPart = (head: Head) => (isDepartment ? { head } : {});

      // Unchanged name (and head) is a no-op: no write, no audit row.
      if (current.name === name && !headChanges) {
        return { id: current.id, name: current.name, employeeCount: current._count.employees, ...headPart(currentHead) };
      }

      const diff: AuditDiff = {};
      let updated: OrgRow = current;
      if (current.name !== name) {
        await assertNameAvailable(tx, kind, name, id);
        updated = await delegateFor(tx, kind).update({ where: { id }, data: { name } });
        diff.name = { from: current.name, to: updated.name };
      }
      let head = currentHead;
      if (headChanges) {
        head = headEmployeeId ? await eligibleHead(tx, ctx.tenantId, headEmployeeId) : null;
        await tx.department.update({ where: { id }, data: { headEmployeeId: head?.id ?? null } });
        diff.headEmployeeId = { from: currentHead?.id ?? null, to: head?.id ?? null };
      }
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: `${kind}.update`,
        recordType: KIND_CONFIG[kind].recordType,
        recordId: id,
        diff,
      });

      return { id: updated.id, name: updated.name, employeeCount: current._count.employees, ...headPart(head) };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicateNameError(kind);
    throw err;
  }
};

/**
 * Refuses while any employee references the row. The count check gives the friendly message; the
 * guarantee itself is the database's: Employee.departmentId/designationId are ON DELETE RESTRICT,
 * so an assignment that commits between the count and the delete makes the delete fail (P2003 →
 * the same 409) instead of silently nulling that employee's reference.
 */
export const deleteOrg = async (kind: OrgKind, id: string, ctx: OrgContext): Promise<void> => {
  try {
    await deleteOrgInTransaction(kind, id, ctx);
  } catch (err) {
    if (isForeignKeyViolation(err)) throw new AppError(409, "CONFLICT", employeesInUseRaceMessage(kind));
    throw err;
  }
};

const deleteOrgInTransaction = async (kind: OrgKind, id: string, ctx: OrgContext): Promise<void> => {
  await tenantTransaction(async (tx) => {
    const current = await delegateFor(tx, kind).findUnique({ where: { id }, include: COUNT_EMPLOYEES });
    if (!current) throw notFound(kind);

    if (current._count.employees > 0) {
      throw new AppError(409, "CONFLICT", employeesInUseMessage(kind, current._count.employees));
    }
    // Feature 47: published approval-chain versions are never deleted, so a department with its own resignation
    // workflow history keeps that history — and therefore cannot be deleted itself.
    if (kind === "department" && (await tx.approvalChain.count({ where: { departmentId: id } })) > 0) {
      throw new AppError(409, "CONFLICT", "This department has its own resignation approval workflow (or its history) and can't be deleted.");
    }

    await delegateFor(tx, kind).delete({ where: { id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: `${kind}.delete`,
      recordType: KIND_CONFIG[kind].recordType,
      recordId: id,
      diff: { name: { from: current.name, to: null } },
    });
  });
};
