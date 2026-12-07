import type { Role } from "@hrms/shared";
import { AppError } from "../errors.js";
import { PRIMARY_ROLE_TEMPLATE, type PrimaryRole, type RoleTemplateCode } from "./role-templates.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

type Tx = Pick<TenantTransactionClient, "roleDefinition" | "userRole">;

export const isPrimaryRole = (role: string): role is PrimaryRole => role in PRIMARY_ROLE_TEMPLATE;

const templateRoleId = async (tx: Tx, tenantId: string, code: RoleTemplateCode, options: { mustBeActive: boolean }): Promise<string> => {
  // The scoped client adds the tenant, so this can only ever find the caller's own copy of the template.
  const role = await tx.roleDefinition.findUnique({ where: { tenantId_code: { tenantId, code } }, select: { id: true, name: true, status: true } });
  // Not an AppError: a tenant without its copied templates is a broken tenant, which should surface as a 500.
  if (!role) throw new Error(`Tenant ${tenantId} is missing its "${code}" role definition`);
  // A deactivated template gives nothing, so handing it out would leave the person with no access and no hint why.
  if (options.mustBeActive && role.status !== "active") {
    throw new AppError(409, "CONFLICT", `The ${role.name} role is deactivated. Reactivate it under Roles & permissions first.`);
  }
  return role.id;
};

/**
 * The live grants of the template a primary role maps to — what giving or taking that role really gives or takes in
 * this tenant, read from its `RoleGrant` rows rather than assumed from the role's name (fix 09). Empty if the tenant
 * is missing the template; `swapPrimaryRole` refuses that case on its own.
 */
export const primaryRoleGrants = async (tx: Pick<Tx, "roleDefinition">, tenantId: string, role: PrimaryRole): Promise<{ permission: string; scope: string }[]> => {
  const row = await tx.roleDefinition.findUnique({
    where: { tenantId_code: { tenantId, code: PRIMARY_ROLE_TEMPLATE[role] } },
    select: { grants: { select: { permission: true, scope: true } } },
  });
  return row?.grants ?? [];
};

/**
 * Keeps `UserRole` in step with the primary role (the "Main role" in Manage roles, and the role chosen at
 * invite). The old primary role's template is taken away — only the untargeted assignment of it, so a
 * department-head role the user also holds survives — and the new one given. A deactivated template cannot
 * be given. `User.role` itself carries no authority; this is what changes what the user may do.
 */
export const swapPrimaryRole = async (
  tx: Tx,
  input: { tenantId: string; userId: string; from: Role | null; to: Role; grantedBy: string },
): Promise<void> => {
  if (!isPrimaryRole(input.to)) throw new AppError(400, "VALIDATION_ERROR", "Choose a role", "role");
  const toRoleId = await templateRoleId(tx, input.tenantId, PRIMARY_ROLE_TEMPLATE[input.to], { mustBeActive: true });

  if (input.from && isPrimaryRole(input.from)) {
    const fromRoleId = await templateRoleId(tx, input.tenantId, PRIMARY_ROLE_TEMPLATE[input.from], { mustBeActive: false });
    await tx.userRole.deleteMany({
      where: { userId: input.userId, roleId: fromRoleId, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null },
    });
  }

  const alreadyHeld = await tx.userRole.findFirst({
    where: { userId: input.userId, roleId: toRoleId, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null },
    select: { id: true },
  });
  if (!alreadyHeld) {
    await tx.userRole.create({
      data: { tenantId: input.tenantId, userId: input.userId, roleId: toRoleId, grantedBy: input.grantedBy },
    });
  }
};
