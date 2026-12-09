import { z } from "zod";
import { optionalText } from "./common.ts";
import type { EmployeeRef } from "./employees.ts";

// ─────────── Organization structure (spec 24) ───────────

// Mirrors the Prisma OrgUnitStatus enum. Legal entities, branches and cost centres are deactivated, never deleted.
export const OrgUnitStatus = {
  Active: "active",
  Inactive: "inactive",
} as const;

export type OrgUnitStatus = (typeof OrgUnitStatus)[keyof typeof OrgUnitStatus];

export const OrgUnitKind = {
  LegalEntity: "legal-entity",
  Branch: "branch",
  CostCentre: "cost-centre",
} as const;

export type OrgUnitKind = (typeof OrgUnitKind)[keyof typeof OrgUnitKind];

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const orgUnitName = z.string().trim().min(1, "Enter a name").max(100, "Name must be 100 characters or fewer");

export const legalEntityInputSchema = z.object({
  name: orgUnitName,
  legalName: optionalText(200, "Legal name must be 200 characters or fewer"),
  fiscalYearStartMonth: z
    .number({ message: "Choose a month" })
    .int("Choose a month")
    .min(1, "Choose a month")
    .max(12, "Choose a month"),
});

export type LegalEntityInput = z.infer<typeof legalEntityInputSchema>;
export type LegalEntityFormInput = z.input<typeof legalEntityInputSchema>;

/** A branch's legal entity is chosen when it is created and never changed afterwards (employees hang off the pair). */
export const branchEditSchema = z.object({
  name: orgUnitName,
  code: optionalText(30, "Code must be 30 characters or fewer"),
  address: optionalText(500, "Address must be 500 characters or fewer"),
  latitude: z.number().finite().min(-90).max(90).nullable().default(null),
  longitude: z.number().finite().min(-180).max(180).nullable().default(null),
  geofenceRadiusMeters: z.number().finite().positive().max(100000).nullable().default(null),
  maxAccuracyMeters: z.number().finite().positive().max(100000).default(100),
}).refine((value) => (value.latitude === null) === (value.longitude === null), {
  path: ["latitude"], message: "Enter both latitude and longitude, or leave both blank",
}).refine((value) => value.latitude === null || value.geofenceRadiusMeters !== null, {
  path: ["geofenceRadiusMeters"], message: "Enter a radius for a configured branch location",
});

export const branchCreateSchema = branchEditSchema.safeExtend({
  legalEntityId: z.string({ message: "Choose a legal entity" }).trim().min(1, "Choose a legal entity"),
});

export type BranchEditInput = z.infer<typeof branchEditSchema>;
export type BranchCreateInput = z.infer<typeof branchCreateSchema>;
export type BranchFormInput = z.input<typeof branchCreateSchema>;

export const costCentreInputSchema = z.object({
  code: z.string().trim().min(1, "Enter a code").max(30, "Code must be 30 characters or fewer"),
  name: orgUnitName,
});

export type CostCentreInput = z.infer<typeof costCentreInputSchema>;
export type CostCentreFormInput = z.input<typeof costCentreInputSchema>;

/** `employeeCount` is active employees only — the number that blocks a deactivation. */
export type LegalEntityItem = {
  id: string;
  name: string;
  legalName: string | null;
  fiscalYearStartMonth: number;
  status: OrgUnitStatus;
  employeeCount: number;
};

export type BranchItem = {
  id: string;
  name: string;
  code: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
  maxAccuracyMeters: number;
  status: OrgUnitStatus;
  legalEntity: EmployeeRef;
  employeeCount: number;
};

export type CostCentreItem = {
  id: string;
  code: string;
  name: string;
  status: OrgUnitStatus;
  employeeCount: number;
};

export type LegalEntityListResponse = { items: LegalEntityItem[] };
export type BranchListResponse = { items: BranchItem[] };
export type CostCentreListResponse = { items: CostCentreItem[] };
