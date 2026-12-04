import { z } from "zod";
import { calendarDate, optionalText } from "./common.ts";

// Holiday calendars per location (spec 48, LVE-007). Every value is the tenant's own configuration: no calendar,
// holiday, allowance or eligibility is built in.

export const HOLIDAY_CALENDAR_STATUSES = ["draft", "published"] as const;
export type HolidayCalendarStatus = (typeof HOLIDAY_CALENDAR_STATUSES)[number];

/** `mandatory` = a holiday for everyone the calendar applies to; `optional` = a holiday only for whoever picks it. */
export const HOLIDAY_KINDS = ["mandatory", "optional"] as const;
export type HolidayKind = (typeof HOLIDAY_KINDS)[number];

export const HOLIDAY_NAME_MAX = 120;
export const HOLIDAY_NOTE_MAX = 500;
export const HOLIDAY_CALENDAR_NAME_MAX = 120;
/** The most optional holidays a calendar can allow in a year. 0 = none. */
export const OPTIONAL_ALLOWANCE_MAX = 366;

/** A real calendar day as `YYYY-MM-DD` (no time zone: a holiday is a day, not an instant). */
const day = calendarDate;
const calendarYear = z.number({ message: "Enter a year" }).int("Enter a whole year").min(2000, "Choose a year from 2000").max(2100, "Choose a year up to 2100");
const allowance = z
  .number({ message: "Enter how many optional holidays an employee may pick" })
  .int("Enter a whole number")
  .min(0, "The allowance can't be negative")
  .max(OPTIONAL_ALLOWANCE_MAX, `At most ${OPTIONAL_ALLOWANCE_MAX}`);
const calendarName = z.string({ message: "Name the calendar" }).trim().min(1, "Name the calendar").max(HOLIDAY_CALENDAR_NAME_MAX, `At most ${HOLIDAY_CALENDAR_NAME_MAX} characters`);
const holidayName = z.string({ message: "Name the holiday" }).trim().min(1, "Name the holiday").max(HOLIDAY_NAME_MAX, `At most ${HOLIDAY_NAME_MAX} characters`);
const holidayNote = optionalText(HOLIDAY_NOTE_MAX, `At most ${HOLIDAY_NOTE_MAX} characters`);

export const holidayCalendarCreateSchema = z.object({
  name: calendarName,
  year: calendarYear,
  optionalAllowance: allowance.default(0),
});
export type HolidayCalendarCreateInput = z.infer<typeof holidayCalendarCreateSchema>;

export const holidayCalendarUpdateSchema = z
  .object({ name: calendarName.optional(), optionalAllowance: allowance.optional() })
  .refine((input) => input.name !== undefined || input.optionalAllowance !== undefined, { message: "Nothing to change" });
export type HolidayCalendarUpdateInput = z.infer<typeof holidayCalendarUpdateSchema>;

/** Copy a calendar (normally last year's) into a new draft for `year`: same holidays on the same day and month. */
export const holidayCalendarCopySchema = z.object({ name: calendarName, year: calendarYear });
export type HolidayCalendarCopyInput = z.infer<typeof holidayCalendarCopySchema>;

export const holidayCreateSchema = z.object({
  date: day,
  name: holidayName,
  kind: z.enum(HOLIDAY_KINDS, { message: "Choose mandatory or optional" }),
  note: holidayNote,
});
export type HolidayCreateInput = z.infer<typeof holidayCreateSchema>;

export const holidayUpdateSchema = z
  .object({
    date: day.optional(),
    name: holidayName.optional(),
    kind: z.enum(HOLIDAY_KINDS, { message: "Choose mandatory or optional" }).optional(),
    note: holidayNote.optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), { message: "Nothing to change" });
export type HolidayUpdateInput = z.infer<typeof holidayUpdateSchema>;

/** `branchId` null = the company default for branches (and employees without a branch) with no calendar of their own. */
export const holidayAssignmentSchema = z.object({
  branchId: z.string().trim().min(1).max(100).nullable(),
  /** Defaults to 1 January of the calendar's year. */
  effectiveFrom: day.optional(),
  /** Defaults to 31 December of the calendar's year. */
  effectiveTo: day.optional(),
});
export type HolidayAssignmentInput = z.infer<typeof holidayAssignmentSchema>;

/** End an assignment on `effectiveTo` (its last day), or remove it (`null`) if it has never been in force. */
export const holidayAssignmentEndSchema = z.object({ effectiveTo: day.nullable() });
export type HolidayAssignmentEndInput = z.infer<typeof holidayAssignmentEndSchema>;

export const optionalPickRevokeSchema = z.object({
  reason: z.string({ message: "Give a reason the employee will see" }).trim().min(3, "Give a reason the employee will see").max(500),
});
export type OptionalPickRevokeInput = z.infer<typeof optionalPickRevokeSchema>;

// ─── Part 2: request schemas the routes parse, and the response shapes the web app reads ──────────

/** `?year=` on the calendar list and the employee's own calendar. */
export const holidayYearQuerySchema = z.object({
  year: z.coerce.number({ message: "Choose a year" }).int("Choose a year").min(2000, "Choose a year from 2000").max(2100, "Choose a year up to 2100"),
});

/** An employee picks one optional holiday of the calendar that applies to them on its date. */
export const optionalPickSchema = z.object({ holidayId: z.string({ message: "Choose a holiday" }).trim().min(1, "Choose a holiday").max(100) });
export type OptionalPickInput = z.infer<typeof optionalPickSchema>;

/** The CSV columns a holiday import reads (spec 48 via spec 41's parser): `date,name,kind`, optional `note`. */
export const HOLIDAY_IMPORT_HEADERS = ["date", "name", "kind"] as const;
export const HOLIDAY_IMPORT_OPTIONAL_HEADERS = ["note"] as const;
/** A calendar holds one year: a file with more rows than days cannot be right. */
export const HOLIDAY_IMPORT_MAX_ROWS = 366;

/** `?fingerprint=` on confirm: the preview's answer, so a calendar changed since the preview is refused. */
export const holidayImportConfirmQuerySchema = z.object({
  fingerprint: z.string({ message: "Preview the file before confirming" }).regex(/^[A-Za-z0-9_-]{43}$/, "Preview the file before confirming"),
});

export type HolidayView = { id: string; calendarId: string; date: string; name: string; kind: HolidayKind; note: string | null; activePicks: number };
export type HolidayAssignmentView = {
  id: string;
  calendarId: string;
  branchId: string | null;
  branchName: string | null;
  effectiveFrom: string;
  effectiveTo: string;
  active: boolean;
};
export type HolidayCalendarView = {
  id: string;
  name: string;
  year: number;
  optionalAllowance: number;
  status: HolidayCalendarStatus;
  isDefault: boolean;
  copiedFromId: string | null;
  publishedAt: string | null;
  holidays: HolidayView[];
  assignments: HolidayAssignmentView[];
};
export type HolidayCalendarSummary = {
  id: string;
  name: string;
  year: number;
  status: HolidayCalendarStatus;
  optionalAllowance: number;
  mandatoryCount: number;
  optionalCount: number;
  isDefault: boolean;
  branches: { id: string; name: string }[];
};
/** What the year's configuration leaves uncovered, for HR's warnings. Published calendars only. */
export type HolidayCoverage = {
  /** A published company default covers every day of the year. */
  defaultCoversYear: boolean;
  /** Active branches with no published calendar of their own on some day of the year where no default covers either. */
  uncoveredBranches: { id: string; name: string }[];
};
export type HolidayCalendarListResponse = { year: number; items: HolidayCalendarSummary[]; coverage: HolidayCoverage };

export type HolidayImportIssue = { rowNumber: number; column: string; message: string };
export type HolidayImportRow = { rowNumber: number; date: string; name: string; kind: HolidayKind; note: string | null };
export type HolidayImportPreview = {
  calendarId: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  rows: HolidayImportRow[];
  issues: HolidayImportIssue[];
  warnings: string[];
  /** Send back on confirm; a change to the calendar or the file since the preview changes it. */
  fingerprint: string;
};

export type OptionalPickStatus = "active" | "cancelled" | "revoked";
export type OptionalPickView = {
  id: string;
  employeeId: string;
  holidayId: string;
  holidayName: string;
  calendarId: string;
  date: string;
  status: OptionalPickStatus;
  pickedAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
};

export type OptionalEntitlementView = {
  year: number;
  asOf: string;
  calendarId: string | null;
  allowance: number;
  eligible: boolean;
  consumed: number;
  reserved: number;
  remaining: number;
  dateSpecific: boolean;
};

/** One holiday on the employee's own calendar for the year (spec 48 ESS). */
export type MyHolidayDay = {
  holidayId: string;
  calendarId: string;
  date: string;
  name: string;
  kind: HolidayKind;
  note: string | null;
  /** The employee's active pick of this optional holiday, if any. */
  pickId: string | null;
  canPick: boolean;
  canCancel: boolean;
  /** Why the action is unavailable, when it is. */
  unavailableReason: string | null;
};
/** Which calendar applied when, across the year (a transfer switches calendars on its date). */
export type MyCalendarSegment = { calendarId: string | null; calendarName: string | null; source: "branch" | "default" | null; from: string; to: string };
export type MyHolidayCalendar = {
  year: number;
  today: string;
  segments: MyCalendarSegment[];
  holidays: MyHolidayDay[];
  entitlement: OptionalEntitlementView;
  picks: OptionalPickView[];
};
export type UpcomingHoliday = { date: string; name: string; kind: "holiday" | "optional_picked" };
