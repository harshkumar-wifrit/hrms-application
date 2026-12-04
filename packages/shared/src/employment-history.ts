import { z } from "zod";
import { calendarDate, reasonSchema } from "./common.ts";
import type { EmployeeAuditChange, EmployeeListItem, EmployeeRef } from "./employees.ts";

// Employment history and reporting lines (spec 35, EMP-002/EMP-007). Mirrors the Prisma EmploymentEventType enum.
export const EMPLOYMENT_EVENT_TYPES = [
  "join",
  "transfer",
  "promotion",
  "confirmation",
  "designation_change",
  "manager_change",
  "exit",
  "rejoin",
] as const;

export type EmploymentEventType = (typeof EMPLOYMENT_EVENT_TYPES)[number];

export const EMPLOYMENT_EVENT_LABELS: Record<EmploymentEventType, string> = {
  join: "Joined",
  transfer: "Transfer",
  promotion: "Promotion",
  confirmation: "Confirmation",
  designation_change: "Designation change",
  manager_change: "Manager change",
  exit: "Exit",
  rejoin: "Rejoined",
};

/** What "Change job details" may record. A join is recorded only when the employee is created. */
export const RECORDABLE_EVENT_TYPES = [
  "transfer",
  "promotion",
  "designation_change",
  "manager_change",
  "confirmation",
  "exit",
  "rejoin",
] as const satisfies readonly EmploymentEventType[];

export type RecordableEventType = (typeof RECORDABLE_EVENT_TYPES)[number];

/** The job fields an event can change. Together with `status`, these are the projection kept on the employee. */
export const JOB_FIELDS = ["legalEntityId", "branchId", "departmentId", "designationId", "managerId"] as const;

export type JobField = (typeof JOB_FIELDS)[number];

/** The field each type must change (any one of them, for a transfer). Confirmation, exit and rejoin change no job field. */
const REQUIRED_FIELDS: Record<RecordableEventType, readonly JobField[] | null> = {
  transfer: ["legalEntityId", "branchId", "departmentId"],
  promotion: ["designationId"],
  designation_change: ["designationId"],
  manager_change: ["managerId"],
  confirmation: null,
  exit: null,
  rejoin: null,
};

/** Which job fields the form offers for a type. */
export const EVENT_TYPE_FIELDS: Record<RecordableEventType, readonly JobField[]> = {
  transfer: ["legalEntityId", "branchId", "departmentId", "managerId"],
  promotion: ["designationId", "departmentId", "managerId"],
  designation_change: ["designationId"],
  manager_change: ["managerId"],
  confirmation: [],
  exit: [],
  rejoin: [],
};

const dateField = (missing: string) =>
  z
    .string({ message: missing })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, missing)
    .refine((value) => calendarDate.safeParse(value).success, { message: "Enter a valid date" });

const nullableId = z
  .string()
  .trim()
  .nullable()
  .transform((value) => (value ? value : null));

/**
 * A key present in `changes` is a field being changed (null = cleared); an absent key stays as it is. The server drops
 * a "change" to the value already in force on that date, and refuses the event if nothing is left to change.
 */
export const employmentEventInputSchema = z
  .object({
    type: z.enum(RECORDABLE_EVENT_TYPES, { message: "Choose what kind of change this is" }),
    effectiveDate: dateField("Enter the date the change takes effect"),
    reason: reasonSchema,
    changes: z
      .object({
        legalEntityId: z.string().trim().min(1, "Select a legal entity").optional(),
        branchId: nullableId.optional(),
        departmentId: nullableId.optional(),
        designationId: nullableId.optional(),
        managerId: nullableId.optional(),
      })
      .default({}),
    /** HR's choice for a date inside a locked period (PRD §6.5): move the change to the first open day instead of refusing it. */
    applyFromNextOpenPeriod: z.boolean().optional().default(false),
  })
  .superRefine((input, ctx) => {
    const offered = EVENT_TYPE_FIELDS[input.type];
    for (const field of JOB_FIELDS) {
      if (input.changes[field] !== undefined && !offered.includes(field)) {
        ctx.addIssue({ code: "custom", path: ["changes", field], message: `A ${input.type.replace("_", " ")} does not change this` });
      }
    }
    const required = REQUIRED_FIELDS[input.type];
    if (required && !required.some((field) => input.changes[field] !== undefined)) {
      ctx.addIssue({ code: "custom", path: ["changes", required[0]!], message: "Choose what changes" });
    }
  });

export type EmploymentEventInput = z.infer<typeof employmentEventInputSchema>;
export type EmploymentEventFormInput = z.input<typeof employmentEventInputSchema>;

/** `GET /employees/:id/as-of?date=` — the employee as they stood on a date. */
export const employeeAsOfQuerySchema = z.object({ date: dateField("Enter a date") });

export const dottedLineInputSchema = z.object({
  managerEmployeeId: z.string({ message: "Select a manager" }).trim().min(1, "Select a manager"),
  effectiveFrom: dateField("Enter the date the dotted line starts"),
  reason: reasonSchema,
});

export type DottedLineInput = z.infer<typeof dottedLineInputSchema>;

export const dottedLineEndSchema = z.object({
  /** The last day the dotted line is in force. */
  effectiveTo: dateField("Enter the last day of the dotted line"),
  reason: reasonSchema,
});

export type DottedLineEndInput = z.infer<typeof dottedLineEndSchema>;

export type EmploymentEventItem = {
  id: string;
  type: EmploymentEventType;
  /** `YYYY-MM-DD`, in the tenant's calendar. */
  effectiveDate: string;
  /** Ids already resolved to names. */
  changes: EmployeeAuditChange[];
  /** Null when absent, and for a viewer who may not record job changes for this employee (an HR note, not theirs to read). */
  reason: string | null;
  /** Display name of whoever recorded it ("System" for the back-fill). */
  recordedBy: string;
  /** ISO timestamp — display it in the tenant's timezone. */
  recordedAt: string;
  /** False until the event's date arrives and the daily job applies it. */
  applied: boolean;
};

export type ReportingLineItem = {
  id: string;
  kind: "primary" | "dotted";
  manager: EmployeeRef;
  effectiveFrom: string;
  /** Last day in force (inclusive); null = open-ended. */
  effectiveTo: string | null;
};

/** Newest event first; dotted lines current and past, newest first. */
export type EmploymentHistoryResponse = { events: EmploymentEventItem[]; dottedLines: ReportingLineItem[] };

/** A change that fell inside a locked period and was moved to the first open day, by HR's choice. */
export type MovedFromLockedPeriod = {
  requestedDate: string;
  lockedPeriod: { kind: "attendance" | "payroll"; periodStart: string; periodEnd: string };
};

export type EmploymentEventResponse = { item: EmploymentEventItem; movedFrom: MovedFromLockedPeriod | null };

export type ReportingLineResponse = { item: ReportingLineItem };

/** The record's directory fields as they were in force on the date asked for. */
export type EmployeeAsOfResponse = { item: EmployeeListItem };
