import type {
  EmployeeGroupAssignmentInput,
  EmployeeGroupCreateInput,
  EmployeeGroupEmployeeOption,
  EmployeeGroupEmployeeQuery,
  EmployeeGroupHistoryResponse,
  EmployeeGroupItem,
  EmployeeGroupMemberEndInput,
  EmployeeGroupMemberItem,
  EmployeeGroupUpdateInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit } from "../../lib/audit.js";
import { addDaysToIso, dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { displayName } from "../settings/user-service.js";
import { parseChanges, projectionAsOf, type Projection, type TimelineEvent } from "../core-hr/employment-timeline.js";

type Context = { tenantId: string; actorUserId: string };
type GroupDb = Pick<TenantTransactionClient, "tenant" | "employee" | "employeeGroup" | "employeeGroupMembership" | "employmentEvent" | "auditLog" | "user">;
type PolicyScopeDb = Pick<TenantTransactionClient, "employee" | "employeeGroupMembership" | "employmentEvent">;
type GroupRecord = Awaited<ReturnType<GroupDb["employeeGroup"]["findUnique"]>>;

const missingGroup = (): AppError => new AppError(404, "NOT_FOUND", "Employee group not found");
const missingMembership = (): AppError => new AppError(404, "NOT_FOUND", "Group membership not found");
const badField = (field: string, message: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);
const conflict = (message: string): AppError => new AppError(409, "CONFLICT", message);

const currentDay = async (db: Pick<GroupDb, "tenant">, tenantId: string): Promise<string> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  return todayInTimeZone(tenant?.timezone ?? "UTC");
};

const overlaps = (from: string, to: string | null, otherFrom: string, otherTo: string | null): boolean =>
  (to === null || otherFrom <= to) && (otherTo === null || otherTo >= from);

const isExclusionViolation = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const cause = error.cause as { originalCode?: unknown } | null | undefined;
  return cause?.originalCode === "23P01" || /EmployeeGroupMembership_no_overlap/.test(error.message);
};

const translateWriteError = (error: unknown): never => {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw conflict("A group with that code already exists, or this employee already has an overlapping group membership.");
  }
  if (isExclusionViolation(error)) throw conflict("One or more employees already have a policy group on part of that date range.");
  throw error;
};

const rowToGroup = (row: NonNullable<GroupRecord>, memberCount: number): EmployeeGroupItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  status: row.status as "active" | "inactive",
  memberCount,
  createdAt: row.createdAt.toISOString(),
});

export const listGroups = async (ctx: Context): Promise<EmployeeGroupItem[]> => {
  const [today, groups] = await Promise.all([
    currentDay(tenantPrisma, ctx.tenantId),
    tenantPrisma.employeeGroup.findMany({ orderBy: [{ name: "asc" }, { code: "asc" }] }),
  ]);
  const ids = groups.map((group) => group.id);
  const memberships = ids.length
    ? await tenantPrisma.employeeGroupMembership.findMany({
        where: { groupId: { in: ids }, cancelledAt: null, effectiveFrom: { lte: dateOfIso(today) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dateOfIso(today) } }] },
        select: { groupId: true },
      })
    : [];
  const countByGroup = new Map<string, number>();
  for (const membership of memberships) countByGroup.set(membership.groupId, (countByGroup.get(membership.groupId) ?? 0) + 1);
  return groups.map((group) => rowToGroup(group, countByGroup.get(group.id) ?? 0));
};

export const createGroup = async (ctx: Context, input: EmployeeGroupCreateInput): Promise<EmployeeGroupItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const row = await tx.employeeGroup.create({ data: { tenantId: ctx.tenantId, code: input.code.toUpperCase(), name: input.name, createdBy: ctx.actorUserId } });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "employee_group.created",
        recordType: "EmployeeGroup",
        recordId: row.id,
        diff: { code: { from: null, to: row.code }, name: { from: null, to: row.name }, status: { from: null, to: "active" } },
      });
      return rowToGroup(row, 0);
    });
  } catch (error) {
    return translateWriteError(error);
  }
};

const getGroup = async (db: Pick<GroupDb, "employeeGroup">, id: string): Promise<NonNullable<GroupRecord>> => {
  const row = await db.employeeGroup.findUnique({ where: { id } });
  if (!row) throw missingGroup();
  return row;
};

export const updateGroup = async (ctx: Context, id: string, input: EmployeeGroupUpdateInput): Promise<EmployeeGroupItem> =>
  tenantTransaction(async (tx) => {
    const before = await getGroup(tx, id);
    if (input.status !== undefined && input.status !== before.status) throw badField("status", "Use the deactivate or reactivate action with a reason");
    const name = input.name ?? before.name;
    if (name === before.name) return rowToGroup(before, 0);
    const updated = await tx.employeeGroup.update({ where: { id }, data: { name, updatedBy: ctx.actorUserId } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee_group.updated",
      recordType: "EmployeeGroup",
      recordId: id,
      diff: { name: { from: before.name, to: updated.name } },
    });
    return rowToGroup(updated, 0);
  });

export const setGroupStatus = async (ctx: Context, id: string, status: "active" | "inactive", reason: string): Promise<EmployeeGroupItem> =>
  tenantTransaction(async (tx) => {
    const before = await getGroup(tx, id);
    if (before.status === status) return rowToGroup(before, 0);
    const updated = await tx.employeeGroup.update({ where: { id }, data: { status, updatedBy: ctx.actorUserId } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: status === "active" ? "employee_group.reactivated" : "employee_group.deactivated",
      recordType: "EmployeeGroup",
      recordId: id,
      diff: { status: { from: before.status, to: status } },
      reason,
    });
    return rowToGroup(updated, 0);
  });

const memberItem = (row: {
  id: string;
  employeeId: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  cancelledAt: Date | null;
  employee: { code: string; name: string; department: { name: string } | null; branch: { name: string } | null; designation: { name: string } | null };
}, today: string): EmployeeGroupMemberItem => {
  const effectiveFrom = isoDateOf(row.effectiveFrom);
  const effectiveTo = row.effectiveTo ? isoDateOf(row.effectiveTo) : null;
  const state = row.cancelledAt ? "cancelled" : effectiveFrom > today ? "future" : effectiveTo !== null && effectiveTo < today ? "ended" : "current";
  return {
    membershipId: row.id,
    employeeId: row.employeeId,
    employeeCode: row.employee.code,
    employeeName: row.employee.name,
    departmentName: row.employee.department?.name ?? null,
    branchName: row.employee.branch?.name ?? null,
    designationName: row.employee.designation?.name ?? null,
    effectiveFrom,
    effectiveTo,
    state,
  };
};

const groupMembershipRows = async (db: Pick<GroupDb, "employeeGroupMembership">, groupId: string) =>
  db.employeeGroupMembership.findMany({
    where: { groupId },
    include: { employee: { select: { code: true, name: true, department: { select: { name: true } }, branch: { select: { name: true } }, designation: { select: { name: true } } } } },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
  });

export const listGroupMembers = async (ctx: Context, id: string): Promise<EmployeeGroupMemberItem[]> => {
  await getGroup(tenantPrisma, id);
  const [today, rows] = await Promise.all([currentDay(tenantPrisma, ctx.tenantId), groupMembershipRows(tenantPrisma, id)]);
  return rows.map((row) => memberItem(row, today)).filter((row) => row.state === "current");
};

export const assignEmployees = async (ctx: Context, groupId: string, input: EmployeeGroupAssignmentInput): Promise<{ assigned: number; transferred: number }> => {
  try {
    return await tenantTransaction(async (tx) => {
      const group = await getGroup(tx, groupId);
      if (group.status !== "active") throw conflict("Reactivate this employee group before adding members.");
      const start = input.effectiveFrom;
      const end = input.effectiveTo ?? null;
      const employees = await tx.employee.findMany({ where: { id: { in: input.employeeIds }, status: "active" }, select: { id: true } });
      if (employees.length !== input.employeeIds.length) throw badField("employeeIds", "One or more employees are inactive or not in your company");
      const tenant = await tx.tenant.findUnique({ where: { id: ctx.tenantId }, select: { legacyOwnerEmployeeId: true } });
      if (tenant?.legacyOwnerEmployeeId && input.employeeIds.includes(tenant.legacyOwnerEmployeeId)) {
        throw badField("employeeIds", "The organization owner's legacy record is outside the workforce");
      }
      const existing = await tx.employeeGroupMembership.findMany({
        where: {
          employeeId: { in: input.employeeIds },
          cancelledAt: null,
          effectiveFrom: { lte: end ? dateOfIso(end) : new Date("9999-12-31T00:00:00.000Z") },
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: dateOfIso(start) } }],
        },
      });
      const existingByEmployee = new Map<string, (typeof existing)[number]>();
      for (const row of existing) {
        if (!overlaps(start, end, isoDateOf(row.effectiveFrom), row.effectiveTo ? isoDateOf(row.effectiveTo) : null)) continue;
        existingByEmployee.set(row.employeeId, row);
      }
      let transferred = 0;
      for (const employeeId of input.employeeIds) {
        const prior = existingByEmployee.get(employeeId);
        if (!prior) continue;
        if (prior.groupId === groupId) throw conflict("An employee is already assigned to this group for part of that date range.");
        const priorStart = isoDateOf(prior.effectiveFrom);
        if (priorStart > start) throw conflict("This date range overlaps a future group assignment. End or transfer that assignment first.");
        if (priorStart === start) {
          await tx.employeeGroupMembership.update({ where: { id: prior.id }, data: { cancelledAt: new Date(), cancelledBy: ctx.actorUserId } });
        } else {
          await tx.employeeGroupMembership.update({ where: { id: prior.id }, data: { effectiveTo: dateOfIso(addDaysToIso(start, -1)) } });
        }
        transferred += 1;
      }
      await tx.employeeGroupMembership.createMany({
        data: input.employeeIds.map((employeeId) => ({
          tenantId: ctx.tenantId,
          employeeId,
          groupId,
          effectiveFrom: dateOfIso(start),
          effectiveTo: end ? dateOfIso(end) : null,
          assignedBy: ctx.actorUserId,
        })),
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: transferred ? "employee_group.members_transferred" : "employee_group.members_assigned",
        recordType: "EmployeeGroup",
        recordId: groupId,
        diff: {
          employeeIds: { from: null, to: input.employeeIds },
          effectiveFrom: { from: null, to: start },
          effectiveTo: { from: null, to: end },
          transferred: { from: null, to: transferred },
        },
        reason: input.changeReason,
      });
      return { assigned: input.employeeIds.length, transferred };
    });
  } catch (error) {
    return translateWriteError(error);
  }
};

export const endMembership = async (ctx: Context, groupId: string, membershipId: string, input: EmployeeGroupMemberEndInput): Promise<void> => {
  await tenantTransaction(async (tx) => {
    await getGroup(tx, groupId);
    const membership = await tx.employeeGroupMembership.findFirst({ where: { id: membershipId, groupId } });
    if (!membership) throw missingMembership();
    if (membership.cancelledAt) throw conflict("This future membership was already cancelled.");
    const endFrom = input.effectiveFrom;
    const membershipStart = isoDateOf(membership.effectiveFrom);
    const previousEnd = membership.effectiveTo ? isoDateOf(membership.effectiveTo) : null;
    const end = endFrom <= membershipStart ? null : addDaysToIso(endFrom, -1);
    if (end !== null && previousEnd !== null && end >= previousEnd) throw conflict("Choose an earlier end date; the membership already ends on that date or earlier.");
    if (end === null) {
      await tx.employeeGroupMembership.update({ where: { id: membershipId }, data: { cancelledAt: new Date(), cancelledBy: ctx.actorUserId } });
    } else {
      await tx.employeeGroupMembership.update({ where: { id: membershipId }, data: { effectiveTo: dateOfIso(end!) } });
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee_group.member_removed",
      recordType: "EmployeeGroupMembership",
      recordId: membershipId,
      diff: { effectiveTo: { from: previousEnd, to: end }, effectiveFrom: { from: null, to: endFrom }, groupId: { from: null, to: groupId } },
      reason: input.changeReason,
    });
  });
};

export const searchEmployees = async (ctx: Context, query: EmployeeGroupEmployeeQuery): Promise<EmployeeGroupEmployeeOption[]> => {
  const today = await currentDay(tenantPrisma, ctx.tenantId);
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { legacyOwnerEmployeeId: true } });
  const employees = await tenantPrisma.employee.findMany({
    where: {
      status: "active",
      ...(tenant?.legacyOwnerEmployeeId ? { id: { not: tenant.legacyOwnerEmployeeId } } : {}),
      ...(query.search ? { OR: [
        { name: { contains: query.search, mode: "insensitive" } },
        { code: { contains: query.search, mode: "insensitive" } },
        { email: { contains: query.search, mode: "insensitive" } },
      ] } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.designationId ? { designationId: query.designationId } : {}),
    },
    select: {
      id: true, code: true, name: true,
      departmentId: true, department: { select: { name: true } },
      branchId: true, branch: { select: { name: true } },
      designationId: true, designation: { select: { name: true } },
    },
    orderBy: [{ name: "asc" }, { code: "asc" }],
    take: 250,
  });
  const memberships = employees.length
    ? await tenantPrisma.employeeGroupMembership.findMany({
        where: {
          employeeId: { in: employees.map((employee) => employee.id) },
          cancelledAt: null,
          effectiveFrom: { lte: dateOfIso(today) },
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: dateOfIso(today) } }],
        },
        include: { group: { select: { id: true, name: true } } },
      })
    : [];
  const membershipByEmployee = new Map(memberships.map((membership) => [membership.employeeId, membership]));
  return employees
    .map((employee): EmployeeGroupEmployeeOption => {
      const membership = membershipByEmployee.get(employee.id);
      return {
        id: employee.id,
        code: employee.code,
        name: employee.name,
        departmentId: employee.departmentId,
        departmentName: employee.department?.name ?? null,
        branchId: employee.branchId,
        branchName: employee.branch?.name ?? null,
        designationId: employee.designationId,
        designationName: employee.designation?.name ?? null,
        groupId: membership?.groupId ?? null,
        groupName: membership?.group.name ?? null,
      };
    })
    .filter((employee) => !query.groupId || employee.groupId === query.groupId);
};

export const groupHistory = async (ctx: Context, id: string): Promise<EmployeeGroupHistoryResponse> => {
  await getGroup(tenantPrisma, id);
  const [today, rows] = await Promise.all([currentDay(tenantPrisma, ctx.tenantId), groupMembershipRows(tenantPrisma, id)]);
  const memberIds = rows.map((row) => row.id);
  const audits = await tenantPrisma.auditLog.findMany({
    where: { recordType: { in: ["EmployeeGroup", "EmployeeGroupMembership"] }, recordId: { in: [id, ...memberIds] } },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, actorUserId: true, action: true, reason: true, createdAt: true },
  });
  const users = audits.length ? await tenantPrisma.user.findMany({ where: { id: { in: audits.map((row) => row.actorUserId) } }, select: { id: true, name: true, email: true, employee: { select: { name: true } } } }) : [];
  const userNames = new Map(users.map((user) => [user.id, displayName(user)]));
  return {
    memberships: rows.map((row) => memberItem(row, today)),
    audit: audits.map((row) => ({ id: row.id, action: row.action, actor: userNames.get(row.actorUserId) ?? "Unknown user", reason: row.reason, createdAt: row.createdAt.toISOString() })),
  };
};

/** Employee placement plus effective-dated group membership for the policy engine. */
export const policyScopeFor = async (
  employeeId: string,
  date: string,
  db: PolicyScopeDb = tenantPrisma,
): Promise<{ entityId: string; branchId: string | null; departmentId: string | null; managerId: string | null; status: string; groupId: string | null }> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("policyScopeFor must run inside a tenant's context");
  const day = dateOfIso(date);
  // Sequential: `db` is often a caller's transaction (leave postings, attendance processing) — one connection, on which
  // pg refuses overlapping queries (deprecated, removed in pg 9).
  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, tenantId: true, legalEntityId: true, branchId: true, departmentId: true, designationId: true, managerId: true, status: true } });
  const events = await db.employmentEvent.findMany({ where: { employeeId }, select: { id: true, type: true, effectiveDate: true, changes: true, createdAt: true } });
  const membership = await db.employeeGroupMembership.findFirst({
    where: { employeeId, cancelledAt: null, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
    orderBy: { effectiveFrom: "desc" },
    select: { groupId: true },
  });
  if (!employee || employee.tenantId !== tenantId) throw new AppError(404, "NOT_FOUND", "Employee not found");
  const projection: Projection = {
    legalEntityId: employee.legalEntityId,
    branchId: employee.branchId,
    departmentId: employee.departmentId,
    designationId: employee.designationId,
    managerId: employee.managerId,
    status: employee.status as Projection["status"],
  };
  const timeline: TimelineEvent[] = events.map((event) => ({
    id: event.id,
    type: event.type,
    effectiveDate: isoDateOf(event.effectiveDate),
    createdAt: event.createdAt,
    changes: parseChanges(event.changes),
  }));
  const placed = projectionAsOf(timeline, date, projection);
  return { entityId: placed.legalEntityId, branchId: placed.branchId, departmentId: placed.departmentId,
    managerId: placed.managerId, status: placed.status, groupId: membership?.groupId ?? null };
};
