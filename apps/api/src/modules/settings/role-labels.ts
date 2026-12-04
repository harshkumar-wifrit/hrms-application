import type { UserRoleChip } from "@hrms/shared";
import { ROLE_TEMPLATE_CODES } from "../../lib/access/role-templates.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";

type Targeted = { scopeEntityId: string | null; scopeBranchId: string | null; scopeDepartmentId: string | null };
type Reader = Pick<TenantTransactionClient, "legalEntity" | "branch" | "department">;

const names = (rows: { id: string; name: string }[]): Map<string, string> => new Map(rows.map((row) => [row.id, row.name]));

/**
 * "Department · Production", "Branch · Pune", "Legal entity · Acme Pvt Ltd" for each assignment that is
 * limited to part of the company, keyed by the assignment's id (`null` for a company-wide one). Names come
 * through the tenant-scoped client, so a target from another tenant would simply show as unknown.
 */
export const describeScopes = async (
  rows: readonly (Targeted & { id: string })[],
  reader: Reader = tenantPrisma,
): Promise<Map<string, string | null>> => {
  const ids = (pick: (row: Targeted) => string | null): string[] => [...new Set(rows.map(pick).filter((id): id is string => id !== null))];
  const entityIds = ids((row) => row.scopeEntityId);
  const branchIds = ids((row) => row.scopeBranchId);
  const departmentIds = ids((row) => row.scopeDepartmentId);

  const [entities, branches, departments] = await Promise.all([
    entityIds.length ? reader.legalEntity.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } }) : [],
    branchIds.length ? reader.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } }) : [],
    departmentIds.length ? reader.department.findMany({ where: { id: { in: departmentIds } }, select: { id: true, name: true } }) : [],
  ]);
  const entityNames = names(entities);
  const branchNames = names(branches);
  const departmentNames = names(departments);

  return new Map(
    rows.map((row) => {
      if (row.scopeEntityId) return [row.id, `Legal entity · ${entityNames.get(row.scopeEntityId) ?? "Unknown"}`];
      if (row.scopeBranchId) return [row.id, `Branch · ${branchNames.get(row.scopeBranchId) ?? "Unknown"}`];
      if (row.scopeDepartmentId) return [row.id, `Department · ${departmentNames.get(row.scopeDepartmentId) ?? "Unknown"}`];
      return [row.id, null];
    }),
  );
};

type ChipRow = Targeted & { id: string; userId: string; roleId: string; role: { code: string; name: string } };

const templateOrder = (code: string): number => {
  const index = (ROLE_TEMPLATE_CODES as readonly string[]).indexOf(code);
  return index === -1 ? ROLE_TEMPLATE_CODES.length : index;
};

/** The roles each user holds as chips, templates first in PRD order and then custom roles by name. */
export const buildRoleChips = async (rows: readonly ChipRow[], reader: Reader = tenantPrisma): Promise<Map<string, UserRoleChip[]>> => {
  const scopes = await describeScopes(rows, reader);
  const byUser = new Map<string, UserRoleChip[]>();

  for (const row of rows) {
    const chips = byUser.get(row.userId) ?? [];
    chips.push({ id: row.id, roleId: row.roleId, roleCode: row.role.code, roleName: row.role.name, scope: scopes.get(row.id) ?? null });
    byUser.set(row.userId, chips);
  }
  for (const chips of byUser.values()) {
    chips.sort((a, b) => templateOrder(a.roleCode) - templateOrder(b.roleCode) || a.roleName.localeCompare(b.roleName));
  }
  return byUser;
};
