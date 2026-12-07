import { z } from "zod";
import { calendarDate, optionalId, optionalPhone, optionalText, REASON_MAX_LENGTH } from "./common.ts";

// Core HR employees. Mirrors the Prisma EmployeeStatus enum.
export const EmployeeStatus = {
  Active: "active",
  Exited: "exited",
} as const;

export type EmployeeStatus = (typeof EmployeeStatus)[keyof typeof EmployeeStatus];

const EMPLOYEE_STATUSES = Object.values(EmployeeStatus) as [EmployeeStatus, ...EmployeeStatus[]];

const EMPLOYEE_SORT_KEYS = ["code", "name", "department", "designation", "manager", "joinedAt", "status"] as const;

export type EmployeeSortKey = (typeof EMPLOYEE_SORT_KEYS)[number];

export const EMPLOYEE_PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_EMPLOYEE_PAGE_SIZE = 25;

// "all" is a filter value only — an employee is never stored with it.
export type EmployeeStatusFilter = EmployeeStatus | "all";

// Every key is optional so the same schema parses a hand-edited or stale URL: an unknown value
// falls back to its default instead of failing the whole request.
export const employeeListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value): value is (typeof EMPLOYEE_PAGE_SIZES)[number] => EMPLOYEE_PAGE_SIZES.some((size) => size === value))
    .catch(DEFAULT_EMPLOYEE_PAGE_SIZE),
  sort: z.enum(EMPLOYEE_SORT_KEYS).catch("name"),
  dir: z.enum(["asc", "desc"]).catch("asc"),
  q: z.string().trim().max(100).catch(""),
  departmentId: z.string().trim().min(1).optional().catch(undefined),
  designationId: z.string().trim().min(1).optional().catch(undefined),
  legalEntityId: z.string().trim().min(1).optional().catch(undefined),
  branchId: z.string().trim().min(1).optional().catch(undefined),
  status: z.enum([...EMPLOYEE_STATUSES, "all"]).catch(EmployeeStatus.Active),
  /**
   * Read-only view of the directory on a past or future date (spec 35): department, designation, manager, entity,
   * branch and status as they were in force that day. Absent = today, from the record itself.
   */
  asOf: calendarDate.optional().catch(undefined),
});

export type EmployeeListQuery = z.infer<typeof employeeListQuerySchema>;

const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date of joining")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), {
    message: "Enter a valid date",
  });

/**
 * Sent with a save whose phone or email matched another employee's (EMP-006, spec 34): the first attempt fails with
 * `409 DUPLICATE_SUSPECTED`, and the same save succeeds with `acknowledgeDuplicate: true` and a reason (audited).
 */
export const duplicateAcknowledgementSchema = z.object({
  acknowledgeDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(REASON_MAX_LENGTH, `Reason must be ${REASON_MAX_LENGTH} characters or fewer`),
});

// Create and edit share one shape: the edit form always submits the whole record and the server
// diffs it against the stored one, so there is no separate partial-update schema to drift.
// `code` may be left empty: on create the server generates it from the `employee_id_format` policy (spec 34), and on
// edit an empty code keeps the stored one. A typed code is accepted only where the policy allows manual codes.
export const employeeInputSchema = z.object({
  code: z
    .string()
    .trim()
    .max(30, "Code must be 30 characters or fewer")
    .nullish()
    .transform((value) => (value ? value : null)),
  name: z.string().trim().min(1, "Enter the employee's name").max(200, "Name must be 200 characters or fewer"),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254, "Email must be 254 characters or fewer")
    .nullish()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || z.email().safeParse(value).success, { message: "Enter a valid email address" }),
  phone: optionalPhone,
  joinedAt: isoDate,
  departmentId: optionalId,
  designationId: optionalId,
  legalEntityId: z.string({ message: "Select a legal entity" }).trim().min(1, "Select a legal entity"),
  branchId: optionalId,
  costCentreId: optionalId,
  managerId: optionalId,
  status: z.enum(EMPLOYEE_STATUSES).default(EmployeeStatus.Active),
  ...duplicateAcknowledgementSchema.shape,
});

export type EmployeeInput = z.infer<typeof employeeInputSchema>;
/** What a form holds before parsing — every optional field may still be empty or absent. */
export type EmployeeFormInput = z.input<typeof employeeInputSchema>;

export type EmployeeRef = { id: string; name: string };

/**
 * A reporting manager. `organizationOwner` (decision OWN-9) marks the organization owner kept as the reporting authority
 * through an older tenant's legacy owner record: the owner is not an employee, so there is no profile to open, and
 * `name` is the owner's login name.
 */
export type ManagerRef = EmployeeRef & { organizationOwner?: true };

export type CostCentreRef = { id: string; code: string; name: string };

export type EmployeeListItem = {
  id: string;
  code: string;
  name: string;
  email: string | null;
  phone: string | null;
  /** Calendar date, `YYYY-MM-DD` — stored as UTC midnight and never shifted by a timezone. */
  joinedAt: string;
  status: EmployeeStatus;
  department: EmployeeRef | null;
  designation: EmployeeRef | null;
  legalEntity: EmployeeRef;
  branch: EmployeeRef | null;
  costCentre: CostCentreRef | null;
  manager: ManagerRef | null;
};

export type EmployeeListResponse = {
  items: EmployeeListItem[];
  total: number;
  page: number;
  pageSize: number;
};

export type EmployeeResponse = { item: EmployeeListItem };

/**
 * Legal entities, branches and cost centres as choices. `active: false` rows are included so a filter can
 * still find employees who sit on a deactivated unit; the form only offers inactive ones when already assigned.
 */
export type LegalEntityOption = { id: string; name: string; active: boolean };
export type BranchOption = { id: string; name: string; legalEntityId: string; active: boolean };
export type CostCentreOption = { id: string; code: string; name: string; active: boolean };

/** Choices for the list filters and the employee form. */
export type EmployeeOptionsResponse = {
  departments: EmployeeRef[];
  designations: EmployeeRef[];
  legalEntities: LegalEntityOption[];
  branches: BranchOption[];
  costCentres: CostCentreOption[];
};

/** One changed field of an audit row, already readable: ids resolved to names, dates and enums formatted. */
export type EmployeeAuditChange = { label: string; from: string | null; to: string | null };

export type EmployeeAuditEntry = {
  id: string;
  /** ISO timestamp — display it in the tenant's timezone. */
  createdAt: string;
  action: string;
  /** Display name of whoever made the change. */
  actor: string;
  changes: EmployeeAuditChange[];
};

/** Oldest first. `total` can exceed `items.length` — only the most recent rows are returned. */
export type EmployeeAuditResponse = { items: EmployeeAuditEntry[]; total: number };

export type ManagerOption = { id: string; code: string; name: string };

export type ManagerOptionsResponse = { items: ManagerOption[] };
