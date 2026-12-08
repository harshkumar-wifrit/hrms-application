import { z } from "zod";
import { calendarDate, reasonSchema } from "./common.ts";

export const employeeGroupCodeSchema = z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Use letters, numbers, hyphens or underscores");

export const employeeGroupCreateSchema = z.strictObject({
  code: employeeGroupCodeSchema,
  name: z.string().trim().min(1).max(100),
});

export const employeeGroupUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
}).refine((value) => Object.keys(value).length > 0, "Make at least one change");

export const employeeGroupStatusSchema = z.strictObject({ changeReason: reasonSchema });

export const employeeGroupAssignmentSchema = z.strictObject({
  employeeIds: z.array(z.string().trim().min(1).max(100)).min(1).max(1000),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => calendarDate.safeParse(value).success, "Choose a real start date"),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => calendarDate.safeParse(value).success, "Choose a real end date").nullable().optional(),
  changeReason: reasonSchema,
}).refine((value) => !value.effectiveTo || value.effectiveTo >= value.effectiveFrom, { path: ["effectiveTo"], message: "The end date must be on or after the start date" })
  .refine((value) => new Set(value.employeeIds).size === value.employeeIds.length, { path: ["employeeIds"], message: "An employee can appear only once" });

export const employeeGroupMemberEndSchema = z.strictObject({
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => calendarDate.safeParse(value).success, "Choose the date membership ends"),
  changeReason: reasonSchema,
});

export const employeeGroupEmployeeQuerySchema = z.strictObject({
  search: z.string().trim().max(100).optional(),
  departmentId: z.string().trim().max(100).optional(),
  branchId: z.string().trim().max(100).optional(),
  designationId: z.string().trim().max(100).optional(),
  groupId: z.string().trim().max(100).optional(),
});

export type EmployeeGroupCreateInput = z.infer<typeof employeeGroupCreateSchema>;
export type EmployeeGroupUpdateInput = z.infer<typeof employeeGroupUpdateSchema>;
export type EmployeeGroupAssignmentInput = z.infer<typeof employeeGroupAssignmentSchema>;
export type EmployeeGroupMemberEndInput = z.infer<typeof employeeGroupMemberEndSchema>;
export type EmployeeGroupEmployeeQuery = z.infer<typeof employeeGroupEmployeeQuerySchema>;

export type EmployeeGroupItem = {
  id: string;
  code: string;
  name: string;
  status: "active" | "inactive";
  memberCount: number;
  createdAt: string;
};

export type EmployeeGroupMemberItem = {
  membershipId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  departmentName: string | null;
  branchName: string | null;
  designationName: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  state: "current" | "future" | "ended" | "cancelled";
};

export type EmployeeGroupAuditItem = {
  id: string;
  action: string;
  actor: string;
  reason: string | null;
  createdAt: string;
};

export type EmployeeGroupHistoryResponse = {
  memberships: EmployeeGroupMemberItem[];
  audit: EmployeeGroupAuditItem[];
};

export type EmployeeGroupEmployeeOption = {
  id: string;
  code: string;
  name: string;
  departmentId: string | null;
  departmentName: string | null;
  branchId: string | null;
  branchName: string | null;
  designationId: string | null;
  designationName: string | null;
  groupId: string | null;
  groupName: string | null;
};

