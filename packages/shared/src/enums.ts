export const Role = {
  PlatformAdmin: "platform_admin",
  TenantAdmin: "tenant_admin",
  Hr: "hr",
  Manager: "manager",
  Employee: "employee",
} as const;

export type Role = (typeof Role)[keyof typeof Role];

export const ModuleCode = {
  CoreHr: "core_hr",
  Attendance: "attendance",
  Ess: "ess",
  Reports: "reports",
} as const;

export type ModuleCode = (typeof ModuleCode)[keyof typeof ModuleCode];

export const UserStatus = {
  Active: "active",
  Invited: "invited",
  Disabled: "disabled",
} as const;

export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];

// Tenant lifecycle status (Tenant.status in schema.prisma is a free string, not a DB enum) —
// this is the fixed set the platform console filters and badges against.
export const TenantStatus = {
  Active: "active",
  Trial: "trial",
  Suspended: "suspended",
  Offboarding: "offboarding",
} as const;

export type TenantStatus = (typeof TenantStatus)[keyof typeof TenantStatus];

// Mirrors the Prisma SubStatus enum — TenantModule's subscription status.
export const SubStatus = {
  Active: "active",
  Expiring: "expiring",
  Expired: "expired",
  Suspended: "suspended",
} as const;

export type SubStatus = (typeof SubStatus)[keyof typeof SubStatus];

// Stored `SubStatus` plus the derived-only "grace" — never written to the database.
export type EffectiveModuleStatus = SubStatus | "grace";
