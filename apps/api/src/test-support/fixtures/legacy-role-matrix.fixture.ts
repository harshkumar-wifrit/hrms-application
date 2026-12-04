// TEST FIXTURE — never imported by application code.
//
// The permission matrix as it was before spec 25, when `rbac.ts` held five hardcoded roles (taken from
// project-overview.md §2.2, transcribed cell by cell). Spec 25 turned the roles into data; this is the
// "before" the spec's first checklist item compares against: for the four tenant roles that existed, the
// new templates must grant exactly these cells, so no existing screen changes behaviour.
import { Role } from "@hrms/shared";

export const LEGACY_PERMISSIONS = [
  "employee:read",
  "employee:write",
  "employee:import",
  "org:manage",
  "attendance:read",
  "attendance:correct",
  "attendance:check-in",
  "leave:apply",
  "leave:approve",
  "leave:policy",
  "device:map-users",
  "report:view",
  "report:export",
  "settings:manage",
] as const;

export type LegacyPermission = (typeof LEGACY_PERMISSIONS)[number];
export type LegacyScope = "all" | "team" | "self" | "none";
export type LegacyTenantRole = typeof Role.TenantAdmin | typeof Role.Hr | typeof Role.Manager | typeof Role.Employee;

export const LEGACY_TENANT_ROLES: readonly LegacyTenantRole[] = [Role.TenantAdmin, Role.Hr, Role.Manager, Role.Employee];

export const LEGACY_MATRIX: Record<LegacyTenantRole, Record<LegacyPermission, LegacyScope>> = {
  [Role.TenantAdmin]: {
    "employee:read": "all",
    "employee:write": "all",
    "employee:import": "all",
    "org:manage": "all",
    "attendance:read": "all",
    "attendance:correct": "all",
    "attendance:check-in": "self",
    "leave:apply": "self",
    "leave:approve": "all",
    "leave:policy": "all",
    "device:map-users": "all",
    "report:view": "all",
    "report:export": "all",
    "settings:manage": "all",
  },
  [Role.Hr]: {
    "employee:read": "all",
    "employee:write": "all",
    "employee:import": "all",
    "org:manage": "all",
    "attendance:read": "all",
    "attendance:correct": "all",
    "attendance:check-in": "self",
    "leave:apply": "self",
    "leave:approve": "all",
    "leave:policy": "all",
    "device:map-users": "all",
    "report:view": "all",
    "report:export": "all",
    "settings:manage": "none",
  },
  [Role.Manager]: {
    "employee:read": "team",
    "employee:write": "none",
    "employee:import": "none",
    "org:manage": "none",
    "attendance:read": "team",
    "attendance:correct": "none",
    "attendance:check-in": "self",
    "leave:apply": "self",
    "leave:approve": "team",
    "leave:policy": "none",
    "device:map-users": "none",
    "report:view": "team",
    "report:export": "team",
    "settings:manage": "none",
  },
  [Role.Employee]: {
    "employee:read": "self",
    "employee:write": "none",
    "employee:import": "none",
    "org:manage": "none",
    "attendance:read": "self",
    "attendance:correct": "none",
    "attendance:check-in": "self",
    "leave:apply": "self",
    "leave:approve": "none",
    "leave:policy": "none",
    "device:map-users": "none",
    "report:view": "none",
    "report:export": "none",
    "settings:manage": "none",
  },
};
