import { z } from "zod";

// Core HR master lists: departments and designations are identical in shape, so one set of types
// and one schema serves both.
export const OrgKind = {
  Department: "department",
  Designation: "designation",
} as const;

export type OrgKind = (typeof OrgKind)[keyof typeof OrgKind];

export const orgNameSchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(100, "Name must be 100 characters or fewer"),
});

export type OrgNameInput = z.infer<typeof orgNameSchema>;

/**
 * Feature 47: a department's create/edit body also takes its head — the person a resignation chain's "Department head"
 * step routes to. Omitted: unchanged (create: none). Null: no head. Assigning a head grants no permission.
 */
export const departmentInputSchema = orgNameSchema.extend({
  headEmployeeId: z.string().trim().min(1).max(100).nullable().optional(),
});
export type DepartmentInput = z.infer<typeof departmentInputSchema>;

/** `head` is set for departments only (null when none is assigned); designations never carry it. */
export type OrgItem = { id: string; name: string; employeeCount: number; head?: { id: string; name: string } | null };

export type OrgListResponse = { items: OrgItem[] };
