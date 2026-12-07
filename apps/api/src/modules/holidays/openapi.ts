// Holiday calendars per location (spec 48). Request bodies are the shared Zod schemas the routes parse, so the
// document cannot drift from the runtime contract; the samples live in `openapi/samples/holidays.ts`.
import { z } from "zod";
import {
  holidayAssignmentEndSchema,
  holidayAssignmentSchema,
  holidayCalendarCopySchema,
  holidayCalendarCreateSchema,
  holidayCalendarUpdateSchema,
  holidayCreateSchema,
  holidayImportConfirmQuerySchema,
  holidayUpdateSchema,
  holidayYearQuerySchema,
  optionalPickRevokeSchema,
  optionalPickSchema,
} from "@hrms/shared";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, okBody, row } from "../../openapi/common.js";

const manage = { kind: "tenant", module: "attendance", permission: "holiday:manage" } as const;
const session = { kind: "tenant-session" } as const;
const day = z.string().meta({ format: "date", examples: ["2027-01-26"] });
const kind = z.enum(["mandatory", "optional"]);
const status = z.enum(["draft", "published"]);
const ref = row({ id: z.string(), name: z.string() });

const holiday = row({ id: z.string(), calendarId: z.string(), date: day, name: z.string(), kind, note: z.string().nullable(), activePicks: z.number().int() });
const assignment = row({
  id: z.string(), calendarId: z.string(), branchId: z.string().nullable(), branchName: z.string().nullable(),
  effectiveFrom: day, effectiveTo: day, active: z.boolean(),
});
const calendar = row({
  id: z.string(), name: z.string(), year: z.number().int(), optionalAllowance: z.number().int(), status, isDefault: z.boolean(),
  copiedFromId: z.string().nullable(), publishedAt: isoTimestamp.nullable(), holidays: z.array(holiday), assignments: z.array(assignment),
});
const summary = row({
  id: z.string(), name: z.string(), year: z.number().int(), status, optionalAllowance: z.number().int(),
  mandatoryCount: z.number().int(), optionalCount: z.number().int(), isDefault: z.boolean(), branches: z.array(ref),
});
const list = z.object({
  year: z.number().int(),
  items: z.array(summary),
  coverage: row({ defaultCoversYear: z.boolean(), uncoveredBranches: z.array(ref) }),
});
const options = z.object({
  today: day,
  branches: z.array(row({ id: z.string(), name: z.string(), code: z.string().nullable(), status: z.string(), legalEntityName: z.string() })),
  departments: z.array(ref),
  designations: z.array(ref),
});
const pick = row({
  id: z.string(), employeeId: z.string(), holidayId: z.string(), holidayName: z.string(), calendarId: z.string(), date: day,
  status: z.enum(["active", "cancelled", "revoked"]), pickedAt: isoTimestamp, cancelledAt: isoTimestamp.nullable(), cancelReason: z.string().nullable(),
});
const futurePick = row({ id: z.string(), date: day, holidayId: z.string(), holidayName: z.string(), employee: row({ id: z.string(), name: z.string(), code: z.string().nullable() }) });
const importIssue = row({ rowNumber: z.number().int(), column: z.string(), message: z.string() });
const preview = z.object({
  calendarId: z.string(), totalRows: z.number().int(), validRows: z.number().int(), invalidRows: z.number().int(),
  rows: z.array(row({ rowNumber: z.number().int(), date: day, name: z.string(), kind, note: z.string().nullable() })),
  issues: z.array(importIssue), warnings: z.array(z.string()), fingerprint: z.string(),
});
const entitlement = row({
  year: z.number().int(), asOf: day, calendarId: z.string().nullable(), allowance: z.number().int(), eligible: z.boolean(),
  consumed: z.number().int(), reserved: z.number().int(), remaining: z.number().int(), dateSpecific: z.boolean(),
});
const myCalendar = z.object({
  year: z.number().int(),
  today: day,
  segments: z.array(row({ calendarId: z.string().nullable(), calendarName: z.string().nullable(), source: z.enum(["branch", "default"]).nullable(), from: day, to: day })),
  holidays: z.array(row({
    holidayId: z.string(), calendarId: z.string(), date: day, name: z.string(), kind, note: z.string().nullable(), pickId: z.string().nullable(),
    canPick: z.boolean(), canCancel: z.boolean(), unavailableReason: z.string().nullable(),
  })),
  entitlement,
  picks: z.array(pick),
});
const csv = "date,name,kind\n2027-01-26,Republic Day,mandatory\n2027-05-01,Example Holiday,mandatory\n2027-12-25,Example Restricted Holiday,optional\n";
const calendarId = { id: "Holiday calendar ID" };

const LOCKS = "Changing a published calendar on a date inside a locked attendance period is refused with 409, naming the period (PLT-007).";

// ─── HR administration ───────────────────────────────────────────────────────────────────────────

describeRoute({ method: "get", path: "/api/holidays/options", operationId: "holidays.options", summary: "Choices for the Holidays screen", tag: "holidays", guard: manage,
  description: "The tenant's branches (for assignments), departments and designations (for optional-holiday eligibility) and today on the tenant's clock.",
  responses: { 200: { description: "Options.", schema: options } } });
describeRoute({ method: "get", path: "/api/holidays/import-template", operationId: "holidays.importTemplate", summary: "Download a holiday import template", tag: "holidays", guard: manage,
  description: "`kind=blank` (default): the header row `date,name,kind,note` only, for entering the company's holidays. `kind=sample`: the same header with illustrative fixed-date rows dated in the year (Republic Day, Independence Day, Gandhi Jayanti, Christmas); the application labels these as examples. The file has no comment or instruction lines; instructions are shown in the application. UTF-8 with a byte-order mark. File names `holiday-calendar-template-<year>.csv` and `holiday-calendar-sample-<year>.csv`. Writes nothing.",
  request: { query: holidayYearQuerySchema.extend({ kind: z.enum(["blank", "sample"]).default("blank") }) },
  responses: { 200: { description: "The template (`Content-Disposition: attachment`).", schema: z.string(), contentType: "text/csv" } }, errors: [400] });
describeRoute({ method: "get", path: "/api/holidays/calendars", operationId: "holidays.listCalendars", summary: "Holiday calendars for a year", tag: "holidays", guard: manage,
  description: "Every calendar of the year with its counts and branches, and what the published ones leave uncovered (no company default all year, branches with no calendar).",
  request: { query: holidayYearQuerySchema }, responses: { 200: { description: "The year's calendars.", schema: list } }, errors: [400] });
describeRoute({ method: "post", path: "/api/holidays/calendars", operationId: "holidays.createCalendar", summary: "Create a draft calendar", tag: "holidays", guard: manage,
  description: "A new DRAFT: it affects nobody until it is published. Audited `holiday.calendar.created`.",
  request: { body: holidayCalendarCreateSchema, example: { name: "Noida Holiday Calendar 2027", year: 2027, optionalAllowance: 2 } },
  responses: { 201: { description: "The draft.", schema: itemOf(calendar) } }, errors: [409] });
describeRoute({ method: "get", path: "/api/holidays/calendars/:id", operationId: "holidays.getCalendar", summary: "One calendar", tag: "holidays", guard: manage,
  request: { params: calendarId }, responses: { 200: { description: "The calendar with its holidays and assignments.", schema: itemOf(calendar) } } });
describeRoute({ method: "get", path: "/api/holidays/calendars/:id/export", operationId: "holidays.exportCalendar", summary: "Export a calendar's holidays as CSV", tag: "holidays", guard: manage,
  description: "Every holiday of the calendar, draft or published, sorted by date, in the import's columns (`date,name,kind,note`), so the file imports into another calendar of the same year unchanged. Employees' optional-holiday picks are never included. A calendar with no holidays exports the header row only. UTF-8 with a byte-order mark; a name or note starting with `=`, `+`, `-`, `@`, tab or CR is written with a leading apostrophe so a spreadsheet treats it as text. The import keeps every value exactly as given, so that apostrophe is read back as part of the value. File name `holiday-calendar-<name>-<year>.csv`. Another tenant's calendar is 404.",
  request: { params: calendarId },
  responses: { 200: { description: "The holidays (`Content-Disposition: attachment`).", schema: z.string(), contentType: "text/csv" } } });
describeRoute({ method: "patch", path: "/api/holidays/calendars/:id", operationId: "holidays.updateCalendar", summary: "Rename a calendar or change its allowance", tag: "holidays", guard: manage,
  description: "On a published calendar a lower allowance that would strand employees' future picks is refused (409) until HR revokes them. Audited `holiday.calendar.updated`.",
  request: { params: calendarId, body: holidayCalendarUpdateSchema, example: { optionalAllowance: 2 } },
  responses: { 200: { description: "The calendar.", schema: itemOf(calendar) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/holidays/calendars/:id/publish", operationId: "holidays.publishCalendar", summary: "Publish a draft calendar", tag: "holidays", guard: manage,
  description: `Refused (409) while an assignment would give a branch, or the company default, two calendars on one day, or would leave future picks invalid. ${LOCKS} Audited \`holiday.calendar.published\`; publishes \`holiday.changed\`.`,
  request: { params: calendarId }, responses: { 200: { description: "Published.", schema: itemOf(calendar) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/holidays/calendars/:id/copy", operationId: "holidays.copyCalendar", summary: "Copy a calendar into another year", tag: "holidays", guard: manage,
  description: "A new DRAFT with the source's holidays on the same day and month (proposed dates, editable before publishing — movable festivals must be checked) and its allowance. Assignments, picks and consumption are never copied; the source is unchanged. A 29 February with no counterpart is skipped and listed in `skipped`, never moved. Audited `holiday.calendar.created` with `copiedFrom`.",
  request: { params: { id: "The calendar to copy from" }, body: holidayCalendarCopySchema, example: { name: "Noida Holiday Calendar 2028", year: 2028 } },
  responses: { 201: { description: "The new draft, and the holidays that could not be copied.", schema: z.object({ item: calendar, skipped: z.array(row({ date: day, name: z.string() })) }) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/holidays/calendars/:id/holidays", operationId: "holidays.addHoliday", summary: "Add a holiday", tag: "holidays", guard: manage,
  description: `The date must be in the calendar's year and free in this calendar. ${LOCKS} Audited \`holiday.created\`; on a published calendar publishes \`holiday.changed\`.`,
  request: { params: calendarId, body: holidayCreateSchema, example: { date: "2027-01-26", name: "Republic Day", kind: "mandatory", note: "Example holiday" } },
  responses: { 201: { description: "The holiday.", schema: itemOf(holiday) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/holidays/calendars/:id/assignments", operationId: "holidays.assignCalendar", summary: "Assign a calendar to a branch, or as the company default", tag: "holidays", guard: manage,
  description: `\`branchId\` null makes it the company default — the fallback for branches with no calendar of their own, never an extra source. The range defaults to the whole year. On a published calendar it takes effect at once and is checked like a publish. ${LOCKS} Audited \`holiday.branch.assigned\` or \`holiday.default.changed\`.`,
  request: { params: calendarId, body: holidayAssignmentSchema, example: { branchId: null } },
  responses: { 201: { description: "The assignment.", schema: itemOf(assignment) } }, errors: [409] });
describeRoute({ method: "get", path: "/api/holidays/calendars/:id/picks", operationId: "holidays.listFuturePicks", summary: "Future optional-holiday picks of a calendar", tag: "holidays", guard: manage,
  description: "Active picks dated after today (at most 500) — the reservations HR may need to revoke before a change.",
  request: { params: calendarId }, responses: { 200: { description: "Picks.", schema: itemsOf(futurePick) } } });
describeRoute({ method: "post", path: "/api/holidays/calendars/:id/import/preview", operationId: "holidays.previewImport", summary: "Preview a holiday CSV", tag: "holidays", guard: manage,
  description: "Columns `date,name,kind` and optionally `note` (the same columns as the template and the export; dates as YYYY-MM-DD, DD-MM-YYYY or DD/MM/YYYY, normalised to YYYY-MM-DD; values stored exactly as given); at most 366 rows, 5 MB, UTF-8 or Windows-1252 (spec 41's parser). Lists each invalid row with its column and reason — bad dates, wrong year, missing names, unknown kinds, duplicates, dates the calendar already has, locked dates. Writes nothing. Send the `fingerprint` back to confirm.",
  request: { params: calendarId, contentType: "text/csv", body: z.string(), example: csv },
  responses: { 200: { description: "The preview.", schema: preview } }, errors: [413] });
describeRoute({ method: "post", path: "/api/holidays/calendars/:id/import/confirm", operationId: "holidays.confirmImport", summary: "Import a previewed holiday CSV", tag: "holidays", guard: manage,
  description: "Send the same file and the preview's fingerprint. Validated again under the calendar's lock: all rows or none. 409 when the calendar or the file changed since the preview; 400 (with `details.issues`) when a row is invalid. Never overwrites a holiday or publishes a draft. Audited `holiday.created` per row and `holiday.imported`.",
  request: { params: calendarId, query: holidayImportConfirmQuerySchema, contentType: "text/csv", body: z.string(), example: csv },
  responses: { 200: { description: "Imported.", schema: z.object({ imported: z.number().int(), calendar }) } }, errors: [409, 413] });
describeRoute({ method: "patch", path: "/api/holidays/holidays/:id", operationId: "holidays.updateHoliday", summary: "Edit a holiday", tag: "holidays", guard: manage,
  description: `A holiday employees picked cannot be moved until their picks are revoked; optional → mandatory gives the picks back itself. ${LOCKS} Audited \`holiday.updated\`.`,
  request: { params: { id: "Holiday ID" }, body: holidayUpdateSchema, example: { name: "Republic Day", note: "Example holiday" } },
  responses: { 200: { description: "The holiday.", schema: itemOf(holiday) } }, errors: [409] });
describeRoute({ method: "delete", path: "/api/holidays/holidays/:id", operationId: "holidays.removeHoliday", summary: "Remove a holiday", tag: "holidays", guard: manage,
  description: `Refused while employees have picked it. ${LOCKS} Audited \`holiday.deleted\`.`,
  request: { params: { id: "Holiday ID" } }, responses: { 200: { description: "Removed.", schema: okBody } }, errors: [409] });
describeRoute({ method: "patch", path: "/api/holidays/assignments/:id", operationId: "holidays.endAssignment", summary: "End or remove an assignment", tag: "holidays", guard: manage,
  description: `\`effectiveTo\` a date ends it on that day; null removes it, which only an assignment never in force may be (history stays resolvable). ${LOCKS} Audited \`holiday.branch.unassigned\` or \`holiday.default.changed\`.`,
  request: { params: { id: "Assignment ID" }, body: holidayAssignmentEndSchema, example: { effectiveTo: "2027-08-14" } },
  responses: { 200: { description: "The assignment, or null when removed.", schema: z.object({ item: assignment.nullable() }) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/holidays/picks/:id/revoke", operationId: "holidays.revokePick", summary: "Revoke an employee's future pick", tag: "holidays", guard: manage,
  description: "The explicit way to clear a reservation a change would invalidate. Only a pick dated after today; the employee is notified with the reason. Audited `holiday.optional.revoked`.",
  request: { params: { id: "Pick ID" }, body: optionalPickRevokeSchema, example: { reason: "The holiday moved to another date" } },
  responses: { 200: { description: "The revoked pick.", schema: itemOf(pick) } }, errors: [409] });

// ─── The employee's own calendar ─────────────────────────────────────────────────────────────────

describeRoute({ method: "get", path: "/api/holidays/me", operationId: "holidays.myCalendar", summary: "My holiday calendar for a year", tag: "holidays", guard: session,
  description: "The caller's own holidays, date by date from the calendar that applied to them ON EACH DATE (a transfer switches calendars on its date), their picks, entitlement, and what they may pick or cancel. Draft calendars never appear. 403 for a login with no employee record.",
  request: { query: holidayYearQuerySchema }, responses: { 200: { description: "My calendar.", schema: myCalendar } }, errors: [400] });
describeRoute({ method: "get", path: "/api/holidays/me/upcoming", operationId: "holidays.myUpcoming", summary: "My next holidays", tag: "holidays", guard: session,
  request: { query: z.object({ limit: z.coerce.number().int().min(1).max(20).optional() }) },
  responses: { 200: { description: "Mandatory holidays and the optional ones I picked, from today.", schema: itemsOf(row({ date: day, name: z.string(), kind: z.enum(["holiday", "optional_picked"]) })) } }, errors: [400] });
describeRoute({ method: "post", path: "/api/holidays/me/picks", operationId: "holidays.pick", summary: "Pick an optional holiday", tag: "holidays", guard: session,
  description: "No approval: a valid pick is in force at once. Only strictly before the date, from the calendar that applies to me on that date, when I am eligible on that date and have a pick left in that calendar year (consumption counts across branches and never resets on a transfer). Audited `holiday.optional.picked`.",
  request: { body: optionalPickSchema }, responses: { 201: { description: "The pick.", schema: itemOf(pick) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/holidays/me/picks/:id/cancel", operationId: "holidays.cancelPick", summary: "Cancel my optional-holiday pick", tag: "holidays", guard: session,
  description: "Only my own pick, strictly before its date (another employee's pick is 404). Frees the pick for the year. Audited `holiday.optional.cancelled`.",
  request: { params: { id: "Pick ID" } }, responses: { 200: { description: "The cancelled pick.", schema: itemOf(pick) } }, errors: [409] });
