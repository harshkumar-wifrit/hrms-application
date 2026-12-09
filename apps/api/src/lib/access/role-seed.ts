import { MANDATORY_MFA_ROLE_CODES } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { ROLE_TEMPLATES, type RoleTemplateCode } from "./role-templates.js";

/** Who `UserRole.grantedBy` names when no person assigned the role (seeded tenants, the migration backfill). */
export const SYSTEM_GRANTOR = "system";

type SeedClient = Pick<Prisma.TransactionClient, "roleDefinition" | "roleGrant">;

/**
 * Copies the 13 templates into a tenant as `RoleDefinition` + `RoleGrant` rows (`isSystem`), and returns
 * each template's new role id by code. Called when a tenant is created and by the seed; the `role_model`
 * migration did the same, in SQL, for tenants that already existed. The caller supplies the client: a
 * platform transaction for tenant creation, so the roles and the first admin's `UserRole` land together.
 *
 * Not idempotent — a tenant that already has them gets a unique-constraint error, which is the point:
 * silently re-copying would overwrite a tenant's edits.
 */
export const seedRoleTemplates = async (client: SeedClient, tenantId: string): Promise<Map<RoleTemplateCode, string>> => {
  const ids = new Map<RoleTemplateCode, string>();

  for (const template of ROLE_TEMPLATES) {
    ids.set(template.code, await copyRoleTemplate(client, tenantId, template));
  }

  return ids;
};

/**
 * Copies ONE template into a tenant and returns the new role's id. The single place a template becomes rows: used by
 * `seedRoleTemplates` (new tenants, the seed) and by tenant reconciliation for a template the tenant lacks entirely.
 * Never used to repair an existing role's grants (see modules/tenants/system-defaults.ts).
 */
export const copyRoleTemplate = async (client: SeedClient, tenantId: string, template: (typeof ROLE_TEMPLATES)[number]): Promise<string> => {
  const role = await client.roleDefinition.create({
    data: { tenantId, code: template.code, name: template.name, isSystem: true, requiresMfa: MANDATORY_MFA_ROLE_CODES.includes(template.code) },
    select: { id: true },
  });
  await client.roleGrant.createMany({
    data: template.grants.map((grant) => ({ tenantId, roleId: role.id, permission: grant.permission, scope: grant.scope })),
  });
  return role.id;
};
