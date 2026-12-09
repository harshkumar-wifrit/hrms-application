import type { Access, Permission } from "../../lib/access/rbac.js";
import { resolvedGrant } from "../../lib/access/rbac.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { parseChanges, projectionAsOf, type Projection, type TimelineEvent } from "../core-hr/employment-timeline.js";

type HistoricalScope = { entityId: string; branchId: string | null; departmentId: string | null; managerId: string | null; status: string };
export async function historicalScopeResolver(db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma) {
  const [employees, events, tenant] = await Promise.all([
    db.employee.findMany({ select: { id: true, legalEntityId: true, branchId: true, departmentId: true,
      designationId: true, managerId: true, status: true } }),
    db.employmentEvent.findMany({ select: { id: true, employeeId: true, type: true, effectiveDate: true, changes: true, createdAt: true } }),
    db.tenant.findUnique({ where: { id: getTenantContext()?.tenantId ?? "" }, select: { legacyOwnerEmployeeId: true } }),
  ]);
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  const eventsByEmployee = new Map<string, TimelineEvent[]>();
  for (const event of events) {
    const list = eventsByEmployee.get(event.employeeId) ?? [];
    list.push({ id: event.id, type: event.type, effectiveDate: event.effectiveDate.toISOString().slice(0, 10),
      createdAt: event.createdAt, changes: parseChanges(event.changes) });
    eventsByEmployee.set(event.employeeId, list);
  }
  const cache = new Map<string, HistoricalScope>();
  return (employeeId: string, date: string): HistoricalScope | null => {
    const key = `${employeeId}:${date}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const employee = employeeById.get(employeeId);
    if (!employee || employeeId === tenant?.legacyOwnerEmployeeId) return null;
    const placement = projectionAsOf(eventsByEmployee.get(employeeId) ?? [], date, employee as Projection);
    const scope = { entityId: placement.legalEntityId, branchId: placement.branchId,
      departmentId: placement.departmentId, managerId: placement.managerId, status: placement.status };
    cache.set(key, scope);
    return scope;
  };
}

/** Attendance reads use placement on the attendance date, including the reporting chain on that date. */
export async function canReachHistoricalAttendance(access: Access, permission: Permission, employeeId: string, date: string,
  db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma,
  scopeFor?: (employeeId: string, date: string) => HistoricalScope | null): Promise<boolean> {
  const grant = resolvedGrant(access, permission);
  if (scopeFor ? !scopeFor(employeeId, date) : employeeId === (await db.tenant.findUnique({
    where: { id: getTenantContext()?.tenantId ?? "" }, select: { legacyOwnerEmployeeId: true },
  }))?.legacyOwnerEmployeeId) return false;
  if (grant.scope === "none") return false;
  if (grant.scope === "all") return true;
  if (grant.self && access.employeeId === employeeId) return true;
  const scope = scopeFor ? scopeFor(employeeId, date) : await policyScopeFor(employeeId, date, db);
  if (!scope) return false;
  if (grant.entityIds.includes(scope.entityId) || (scope.branchId && grant.branchIds.includes(scope.branchId)) ||
    (scope.departmentId && grant.departmentIds.includes(scope.departmentId))) return true;
  if (!grant.team || !access.employeeId) return false;
  const visited = new Set<string>([employeeId]);
  let managerId = scope.managerId;
  while (managerId && !visited.has(managerId)) {
    if (managerId === access.employeeId) return true;
    visited.add(managerId);
    managerId = scopeFor ? scopeFor(managerId, date)?.managerId ?? null : (await policyScopeFor(managerId, date, db)).managerId;
  }
  return false;
}
