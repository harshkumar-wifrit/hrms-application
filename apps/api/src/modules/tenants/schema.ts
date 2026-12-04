import { z } from "zod";
import { TenantStatus } from "@hrms/shared";

export { createTenantSchema, toggleTenantModuleSchema, updateTenantModuleSchema } from "@hrms/shared";
export type { CreateTenantInput } from "@hrms/shared";

const TENANT_STATUS_VALUES = Object.values(TenantStatus) as [TenantStatus, ...TenantStatus[]];

export const listTenantsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  status: z.enum(TENANT_STATUS_VALUES).optional(),
});

export type ListTenantsQuery = z.infer<typeof listTenantsQuerySchema>;
