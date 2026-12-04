import { z } from "zod";
import { ModuleCode } from "./enums.ts";
import type { EffectiveModuleStatus, SubStatus, TenantStatus } from "./enums.ts";

const MODULE_CODES = Object.values(ModuleCode) as [ModuleCode, ...ModuleCode[]];

const graceDaysSchema = z.coerce
  .number()
  .int("Grace days must be a whole number")
  .min(0, "Grace days cannot be negative")
  .default(0);

const tenantModuleInputSchema = z
  .object({
    moduleCode: z.enum(MODULE_CODES),
    seatLimit: z.coerce.number().int().positive().nullable().optional(),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    graceDays: graceDaysSchema,
  })
  .refine((module) => module.endsAt > module.startsAt, {
    message: "End date must be after the start date",
    path: ["endsAt"],
  });

export const createTenantSchema = z.object({
  name: z.string().trim().min(2, "Enter the company name").max(200),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Slug is too short")
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, numbers and hyphens only"),
  timezone: z.string().trim().min(1),
  adminName: z.string().trim().min(2, "Enter the admin's name").max(200),
  adminEmail: z.string().trim().toLowerCase().email("Enter a valid email address"),
  modules: z
    .array(tenantModuleInputSchema)
    .min(1, "Enable at least one module")
    .refine((modules) => new Set(modules.map((module) => module.moduleCode)).size === modules.length, {
      message: "Each module can only be enabled once",
    }),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;
export type TenantModuleInput = z.infer<typeof tenantModuleInputSchema>;

// The `GET /api/tenants` response shape for the platform console's tenants list — counts and
// subscription status only, never employee names or other HR content (guardrail: Platform Admin
// sees counts, never content).
export type TenantListItem = {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  employeeCount: number;
  activeModuleCount: number;
  subscriptionStatus: EffectiveModuleStatus | null;
  createdAt: string;
};

export type TenantListResponse = { items: TenantListItem[] };

// Mirrors the Prisma BillingBasis enum.
export const BillingBasis = {
  PerEmployeeMonth: "per_employee_month",
  FlatMonth: "flat_month",
} as const;

export type BillingBasis = (typeof BillingBasis)[keyof typeof BillingBasis];

const BILLING_BASES = Object.values(BillingBasis) as [BillingBasis, ...BillingBasis[]];

// Edit-dialog payload for one module's subscription fields. `status` is deliberately absent: only
// the toggle changes it, and the derived states (expiring/grace/expired) are never stored.
export const updateTenantModuleSchema = z
  .object({
    plan: z.string().trim().max(60).nullable().optional(),
    price: z.coerce.number().min(0, "Price cannot be negative").nullable().optional(),
    billingBasis: z.enum(BILLING_BASES),
    seatLimit: z.coerce
      .number()
      .int("Seat limit must be a whole number")
      .positive("Seat limit must be positive")
      .nullable()
      .optional(),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    graceDays: graceDaysSchema,
  })
  .refine((module) => module.endsAt > module.startsAt, {
    message: "End date must be after the start date",
    path: ["endsAt"],
  });

export type UpdateTenantModuleInput = z.infer<typeof updateTenantModuleSchema>;

export const toggleTenantModuleSchema = z.object({ enabled: z.boolean() });

export type ToggleTenantModuleInput = z.infer<typeof toggleTenantModuleSchema>;

export type TenantModuleDetail = {
  moduleCode: ModuleCode;
  moduleName: string;
  plan: string | null;
  price: number | null;
  billingBasis: BillingBasis;
  seatLimit: number | null;
  seatsUsed: number;
  startsAt: string;
  endsAt: string;
  graceDays: number;
  /** Stored column — "suspended" means switched off by the platform admin. */
  storedStatus: SubStatus;
  /** Derived from dates + stored status via `deriveModuleStatus`; what the tenant actually experiences. */
  effectiveStatus: EffectiveModuleStatus;
  graceDaysLeft: number;
};

// The `GET /api/tenants/:id` response — counts only, never employee names or other HR content.
export type TenantDetail = {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  timezone: string;
  createdAt: string;
  counts: { employees: number; users: number; devices: number; activeModules: number };
  modules: TenantModuleDetail[];
};

export type TenantDetailResponse = { tenant: TenantDetail };
