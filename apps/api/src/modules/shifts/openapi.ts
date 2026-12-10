// Shift master and roster (spec 49). Request bodies are the schemas the routes and services parse, so the document cannot
// drift from the runtime contract; the response samples live in `openapi/samples/shifts.ts`.
import { z } from "zod";
import { SHIFT_KINDS, SHIFT_STATUSES, rotationPatternSchema, shiftCreateSchema, shiftStatusSchema, shiftVersionSchema } from "@hrms/shared";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemsOf, row } from "../../openapi/common.js";
import { createBody as assignmentCreateBody, endBody as assignmentEndBody } from "./assignment-service.js";
import { bulkTemplateCsv, filterRequest } from "./bulk-assignment.js";
import { branchTimezoneBody } from "./branch-timezone-service.js";
import { defaultCorrectBody, defaultRemoveBody, defaultSetBody } from "./default-service.js";
import { overrideCreateBody, overrideUpdateBody } from "./override-service.js";
import { assignmentTableQuerySchema, bulkCsvQuerySchema, myRosterQuerySchema, rosterQuerySchema } from "./routes.js";

const manage = { kind: "tenant", module: "attendance", permission: "shift:manage" } as const;
const read = { kind: "tenant", module: "attendance", permission: "attendance:read" } as const;
const assign = { kind: "tenant", module: "attendance", permission: "roster:assign" } as const;

const day = z.string().meta({ format: "date", examples: ["2027-01-04"] });
const time = z.string().meta({ examples: ["09:00"] });
const int = z.number().int();
const ref = row({ id: z.string(), code: z.string(), name: z.string() });

const hours = row({ crossesMidnight: z.boolean(), scheduledMinutes: int, breakMinutes: int, netWorkingMinutes: int, paidScheduledMinutes: int });
const version = row({
  id: z.string(), effectiveFrom: day, effectiveTo: day.nullable(), startTime: time, endTime: time, crossesMidnight: z.boolean(),
  scheduledBreakMinutes: int, breakPaid: z.boolean(), breakStart: time.nullable(), breakEnd: time.nullable(), requiredMinutes: int.nullable(),
  coreStart: time.nullable(), coreEnd: time.nullable(), graceInMinutes: int.nullable(), graceOutMinutes: int.nullable(),
  halfDayMinutes: int.nullable(), fullDayMinutes: int.nullable(),
  earlyClockInMinutes: int.nullable().meta({ description: "Minutes before the shift start from which Clock In is accepted. Null inherits the attendance rules; 0 = not before the start." }),
  autoClockOutMinutes: int.nullable().meta({ description: "Minutes after the shift end at which an open session is closed automatically for review. Null inherits; 0 = at the shift end." }),
  changeReason: z.string().nullable(), createdBy: z.string(), createdAt: isoTimestamp, hours,
});
const shiftItem = row({
  id: z.string(), code: z.string(), name: z.string(), kind: z.enum(SHIFT_KINDS), status: z.enum(SHIFT_STATUSES),
  current: version.nullable(), upcoming: version.nullable(), versionCount: int,
  usage: row({ assignments: int, defaults: int, rosterOverrides: int }),
});
const shiftDetail = z.object({ shift: shiftItem, versions: z.array(version) });
const rotation = row({
  id: z.string(), name: z.string(), anchorDate: day, status: z.enum(["draft", "published"]), cycleDays: int,
  steps: z.array(row({ position: int, shiftId: z.string().nullable(), shiftCode: z.string().nullable(), shiftName: z.string().nullable(), days: int })),
  assignments: int, publishedAt: isoTimestamp.nullable(), createdBy: z.string(),
});
const defaultItem = row({
  id: z.string(), branchId: z.string().nullable(), branchName: z.string().nullable(), shiftId: z.string(), shiftCode: z.string(), shiftName: z.string(),
  effectiveFrom: day, effectiveTo: day.nullable(), current: z.boolean(),
});
const assignment = row({
  id: z.string(), shift: ref.nullable(), rotation: row({ id: z.string(), name: z.string() }).nullable(), effectiveFrom: day, effectiveTo: day.nullable(),
  reason: z.string().nullable(), batchId: z.string().nullable(), createdBy: z.string(), createdAt: isoTimestamp, cancellable: z.boolean(),
});
const override = row({
  id: z.string(), employeeId: z.string(), date: day, shift: ref.nullable(), off: z.boolean(), reason: z.string(),
  createdBy: z.string(), createdAt: isoTimestamp, updatedBy: z.string().nullable(), updatedAt: isoTimestamp,
});
const rowStatus = z.enum(["ready", "warning", "conflict", "error"]);
const preview = z.object({
  effectiveFrom: day, effectiveTo: day.nullable(), total: int,
  counts: row({ ready: int, warning: int, conflict: int, error: int }), canConfirm: z.boolean(), fingerprint: z.string(),
  rows: z.array(row({
    rowNumber: int.nullable(), employeeId: z.string().nullable(), employeeCode: z.string().nullable(), employeeName: z.string().nullable(),
    currentLabel: z.string(), proposedLabel: z.string().nullable(), closesAssignmentIds: z.array(z.string()), status: rowStatus, messages: z.array(z.string()),
  })),
});
const confirmed = z.object({ batchId: z.string(), applied: int });
const scheduleStatus = z.enum(["scheduled", "off", "missing"]);
const missingReason = z.enum(["no_schedule", "no_version"]).nullable();
const source = z.enum(["override", "assignment", "default"]).nullable();
const holidayKind = z.enum(["holiday", "optional_picked", "none"]);
const rosterPage = z.object({
  view: z.enum(["week", "month"]), from: day, to: day, today: day, weeklyOff: z.literal("not_configured"),
  page: int, pageSize: int, total: int,
  rows: z.array(row({
    employee: row({ id: z.string(), code: z.string(), name: z.string(), departmentName: z.string().nullable(), branchName: z.string().nullable() }),
    canAssign: z.boolean(),
    days: z.array(row({
      date: day, status: scheduleStatus, missingReason, source, shift: ref.nullable(), startAt: isoTimestamp.nullable(), endAt: isoTimestamp.nullable(),
      overrideId: z.string().nullable(), holiday: row({ kind: holidayKind, name: z.string().nullable() }).nullable(),
    })),
  })),
});
const timingWindow = row({ startTime: time, endTime: time, crossesMidnight: z.boolean() });
const assignmentTablePage = z.object({
  today: day, page: int, pageSize: int, total: int,
  rows: z.array(row({
    employee: row({ id: z.string(), code: z.string(), name: z.string(), departmentName: z.string().nullable(), branchName: z.string().nullable() }),
    canAssign: z.boolean(),
    status: z.enum(["active", "upcoming", "ended", "unassigned"]),
    assignment: row({ id: z.string(), shift: ref.nullable(), rotation: row({ id: z.string(), name: z.string() }).nullable(), effectiveFrom: day, effectiveTo: day.nullable() }).nullable(),
    shown: row({ kind: z.enum(["shift", "rotation", "default"]), id: z.string().nullable(), code: z.string().nullable(), name: z.string(), timing: timingWindow.nullable() }).nullable(),
  })),
});
const threshold = int.nullable();
const schedule = row({
  employeeId: z.string(), date: day, status: scheduleStatus, missingReason, source, overrideId: z.string().nullable(), assignmentId: z.string().nullable(),
  rotation: row({ patternId: z.string(), patternName: z.string(), position: int, dayInCycle: int, cycleDays: int }).nullable(),
  shift: row({ id: z.string(), code: z.string(), name: z.string(), kind: z.enum(SHIFT_KINDS), status: z.enum(SHIFT_STATUSES) }).nullable(),
  shiftVersionId: z.string().nullable(), zone: z.string(), zoneSource: z.enum(["branch", "tenant"]),
  timing: row({ startTime: time, endTime: time, crossesMidnight: z.boolean() }).nullable(),
  startAt: isoTimestamp.nullable(), endAt: isoTimestamp.nullable(),
  flexible: row({ windowStartAt: isoTimestamp, windowEndAt: isoTimestamp, requiredMinutes: int, coreStartAt: isoTimestamp.nullable(), coreEndAt: isoTimestamp.nullable() }).nullable(),
  hours: hours.nullable(),
  thresholds: row({ graceInMinutes: threshold, graceOutMinutes: threshold, halfDayMinutes: threshold, fullDayMinutes: threshold, inheritedFields: z.array(z.string()) }),
  punchWindow: row({ earlyClockInMinutes: int.nullable(), autoClockOutMinutes: int.nullable() }),
  holiday: row({ date: day, kind: holidayKind, name: z.string().nullable(), holidayId: z.string().nullable(), calendarId: z.string().nullable(), calendarSource: z.enum(["branch", "default"]).nullable() }).nullable(),
});

const shiftId = { id: "Shift ID" };
const rotationId = { id: "Rotation pattern ID" };
const LOCKS = "A change on a date inside a locked attendance period is refused with 409, naming the period (PLT-007).";
const EVENT = "A change that touches today or an earlier day publishes `roster.changed` for attendance recomputation (spec 53, not built yet).";
const csv = "employee_code,shift_code,rotation_name\nEMP-0014,GENERAL,\nEMP-0002,,Example 5-on 2-off\n";

// ─── Shifts and versions ─────────────────────────────────────────────────────────────────────────

describeRoute({ method: "get", path: "/api/shifts", operationId: "shifts.list", summary: "Shifts", tag: "shifts", guard: manage,
  description: "Every shift with the version in force today, the next published version, and what still uses it. Filter by code or name (`q`), kind and status.",
  request: { query: z.object({ q: z.string().optional(), kind: z.enum(SHIFT_KINDS).optional(), status: z.enum(SHIFT_STATUSES).optional() }) },
  responses: { 200: { description: "Shifts.", schema: itemsOf(shiftItem) } }, errors: [400] });
describeRoute({ method: "post", path: "/api/shifts", operationId: "shifts.create", summary: "Create a shift", tag: "shifts", guard: manage,
  description: "A shift and its first version, effective from a date. An end time before the start time is an overnight shift (it belongs to its start date). A flexible shift has a window, the minutes to work inside it, and an optional core block. Code and name are unique in the tenant. Audited `shift.created`.",
  request: { body: shiftCreateSchema, example: { code: "GENERAL", name: "General Shift", kind: "fixed", effectiveFrom: "2027-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, breakPaid: false, graceInMinutes: 15 } },
  responses: { 201: { description: "The shift and its versions.", schema: shiftDetail } }, errors: [409] });
describeRoute({ method: "get", path: "/api/shifts/:id", operationId: "shifts.get", summary: "One shift", tag: "shifts", guard: manage,
  request: { params: shiftId }, responses: { 200: { description: "The shift and its versions, newest first.", schema: shiftDetail } } });
describeRoute({ method: "post", path: "/api/shifts/:id/versions", operationId: "shifts.publishVersion", summary: "Publish a new version of a shift", tag: "shifts", guard: manage,
  description: `A published version is never edited: a change is a new version from a date after the current one starts, and the current one is closed the day before. Past days keep the timing that applied to them. ${LOCKS} Audited \`shift.version.published\`. ${EVENT}`,
  request: { params: shiftId, body: shiftVersionSchema, example: { effectiveFrom: "2027-04-01", startTime: "09:30", endTime: "18:30", scheduledBreakMinutes: 60, breakPaid: false, changeReason: "Office hours move 30 minutes later" } },
  responses: { 201: { description: "The shift and its versions.", schema: shiftDetail } }, errors: [409] });
describeRoute({ method: "get", path: "/api/shifts/:id/history", operationId: "shifts.history", summary: "A shift's versions", tag: "shifts", guard: manage,
  request: { params: shiftId }, responses: { 200: { description: "Versions, newest first.", schema: itemsOf(version) } } });
describeRoute({ method: "post", path: "/api/shifts/:id/status", operationId: "shifts.setStatus", summary: "Activate or deactivate a shift", tag: "shifts", guard: manage,
  description: "A shift is never deleted. Deactivating is refused (409) while an assignment, a default, a rotation step or a one-day change still uses it from today onward; the message counts them. Audited `shift.activated` or `shift.deactivated`.",
  request: { params: shiftId, body: shiftStatusSchema, example: { status: "inactive" } },
  responses: { 200: { description: "The shift and its versions.", schema: shiftDetail } }, errors: [409] });

// ─── Rotation patterns ───────────────────────────────────────────────────────────────────────────

describeRoute({ method: "get", path: "/api/shifts/rotations", operationId: "rotations.list", summary: "Rotation patterns", tag: "shifts", guard: manage,
  responses: { 200: { description: "Patterns with their steps and cycle length.", schema: itemsOf(rotation) } } });
describeRoute({ method: "post", path: "/api/shifts/rotations", operationId: "rotations.create", summary: "Create a draft rotation pattern", tag: "shifts", guard: manage,
  description: "An ordered cycle of steps from an anchor date; a step with `shiftId: null` is a day off. Day 1 of the cycle is the anchor date, and the cycle repeats forwards and backwards. A draft can be edited; it is used only once published. Audited `rotation.created`.",
  request: { body: rotationPatternSchema, example: { name: "Example 5-on 2-off", anchorDate: "2027-01-04", steps: [{ shiftId: "Shift ID", days: 5 }, { shiftId: null, days: 2 }] } },
  responses: { 201: { description: "The draft.", schema: rotation } }, errors: [409] });
describeRoute({ method: "get", path: "/api/shifts/rotations/:id", operationId: "rotations.get", summary: "One rotation pattern", tag: "shifts", guard: manage,
  request: { params: rotationId }, responses: { 200: { description: "The pattern.", schema: rotation } } });
describeRoute({ method: "patch", path: "/api/shifts/rotations/:id", operationId: "rotations.update", summary: "Edit a draft rotation pattern", tag: "shifts", guard: manage,
  description: "Replaces the name, anchor date and steps of a DRAFT. A published pattern is refused (409): create a new one instead. Audited `rotation.updated`.",
  request: { params: rotationId, body: rotationPatternSchema, example: { name: "Example 5-on 2-off", anchorDate: "2027-01-04", steps: [{ shiftId: "Shift ID", days: 5 }, { shiftId: null, days: 2 }] } },
  responses: { 200: { description: "The draft.", schema: rotation } }, errors: [409] });
describeRoute({ method: "post", path: "/api/shifts/rotations/:id/publish", operationId: "rotations.publish", summary: "Publish a rotation pattern", tag: "shifts", guard: manage,
  description: "Needs at least one step, and every step's shift active. A published pattern never changes (a database trigger), so the schedules it produced stay as they were. Audited `rotation.published`.",
  request: { params: rotationId }, responses: { 200: { description: "The published pattern.", schema: rotation } }, errors: [409] });
describeRoute({ method: "delete", path: "/api/shifts/rotations/:id", operationId: "rotations.deleteDraft", summary: "Delete a draft rotation pattern", tag: "shifts", guard: manage,
  description: "Only a draft. A published pattern is kept for the history of the people on it (409). Audited `rotation.deleted`.",
  request: { params: rotationId }, responses: { 204: { description: "Deleted." } }, errors: [409] });

// ─── Default shifts ──────────────────────────────────────────────────────────────────────────────

describeRoute({ method: "get", path: "/api/shifts/defaults", operationId: "shiftDefaults.list", summary: "Default shifts", tag: "shifts", guard: manage,
  description: "The company default (`branchId: null`) and each branch's own, with their dates. A default applies to employees with no assignment and no one-day change; a branch default wins over the company default.",
  responses: { 200: { description: "Defaults, newest first.", schema: itemsOf(defaultItem) } } });
describeRoute({ method: "put", path: "/api/shifts/defaults", operationId: "shiftDefaults.set", summary: "Set a default shift from a date", tag: "shifts", guard: manage,
  description: `Omit \`branchId\` for the company default. The shift must be active and have a version on that date. The default before it is closed the day before, so past days keep theirs; a default already starting on or after the date is refused (409). ${LOCKS} Audited \`shift.default.set\`. ${EVENT}`,
  request: { body: defaultSetBody, example: { branchId: null, shiftId: "Shift ID", effectiveFrom: "2027-01-01" } },
  responses: { 200: { description: "All defaults after the change.", schema: itemsOf(defaultItem) } }, errors: [409] });
describeRoute({ method: "get", path: "/api/shifts/defaults/history", operationId: "shiftDefaults.history", summary: "Default shift history", tag: "shifts", guard: manage,
  description: "Every change made to default shifts (set, corrected, removed, cancelled), newest first, with who made it and the before/after values.",
  responses: { 200: { description: "Audit rows for default shifts, newest first.", schema: itemsOf(row({ id: z.string(), action: z.string(), at: isoTimestamp, actorUserId: z.string(), recordId: z.string(), diff: z.record(z.string(), z.unknown()).nullable() })) } } });
describeRoute({ method: "patch", path: "/api/shifts/defaults/:id", operationId: "shiftDefaults.correct", summary: "Correct a default that has not started", tag: "shifts", guard: manage,
  description: `Changes only the shift of a default that starts more than two days from today. A default already in force is history: set a new default from a later date instead. ${LOCKS} Audited \`shift.default.corrected\`. ${EVENT}`,
  request: { params: { id: "Default ID" }, body: defaultCorrectBody, example: { shiftId: "Shift ID" } },
  responses: { 200: { description: "All defaults after the change.", schema: itemsOf(defaultItem) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/shifts/defaults/:id/remove", operationId: "shiftDefaults.remove", summary: "Remove a default from a date", tag: "shifts", guard: manage,
  description: `Ends a default in force from the given date (people fall back to the branch default, else the company default, else "no schedule"). A scheduled default that starts on that date and is more than two days away is cancelled instead, reopening the default it closed. Past days keep their default. Only the latest default in a scope can be removed. ${LOCKS} Audited \`shift.default.removed\` or \`shift.default.cancelled\`. ${EVENT}`,
  request: { params: { id: "Default ID" }, body: defaultRemoveBody, example: { effectiveFrom: "2027-01-01" } },
  responses: { 200: { description: "All defaults after the change.", schema: itemsOf(defaultItem) } }, errors: [409] });

// ─── Branch timezones ─────────────────────────────────────────────────────────────────────────────

const zonePeriod = row({ timezone: z.string().nullable(), from: day, to: day });
const branchZone = row({
  id: z.string(), name: z.string(), code: z.string().nullable(), legalEntityName: z.string(), timezone: z.string().nullable(),
  timezoneFrom: day.nullable(), today: z.string().nullable(), history: z.array(zonePeriod),
});

describeRoute({ method: "get", path: "/api/shifts/branch-timezones", operationId: "branchTimezones.list", summary: "Branch timezones", tag: "shifts", guard: manage,
  description: "Each branch with its IANA timezone, the date it applies from, the zone in force today and the zones before it. A branch with no zone (`null`) uses the tenant timezone, given as `tenantTimezone`; `today` is the date on the tenant clock. Attendance dates and shift times use the branch zone; other dates follow the tenant timezone.",
  responses: { 200: { description: "Branches and their zones.", schema: z.object({ tenantTimezone: z.string(), today: day, items: z.array(branchZone) }) } } });
describeRoute({ method: "put", path: "/api/shifts/branch-timezones/:branchId", operationId: "branchTimezones.set", summary: "Set a branch timezone from a date", tag: "shifts", guard: manage,
  description: `An IANA zone (\`Asia/Dubai\`), or \`null\` to use the tenant timezone, from today or a later date — never backdated. The zone before it is kept as a closed period, so past days are read in the zone that applied to them. Daylight-saving changes come from the zone itself. ${LOCKS} Audited \`branch.timezone.set\`. ${EVENT}`,
  request: { params: { branchId: "Branch ID" }, body: branchTimezoneBody, example: { timezone: "Asia/Dubai", effectiveFrom: "2027-01-01" } },
  responses: { 200: { description: "The branch and its zones.", schema: branchZone } }, errors: [409] });

// ─── Roster ──────────────────────────────────────────────────────────────────────────────────────

describeRoute({ method: "get", path: "/api/roster", operationId: "roster.get", summary: "The roster for a week or a month", tag: "roster", guard: read,
  description: "One page of employees (at most 100) inside the caller's `attendance:read` scope, each with every day's schedule as the central schedule service answers it, and the holiday that applies. `canAssign` says whether the caller's `roster:assign` scope covers the person. A week runs Monday to Sunday. Weekly offs are not configured yet (spec 50), so `weeklyOff` is `not_configured` and no day is assumed off. Filtering by shift looks at at most 1000 matching people.",
  request: { query: rosterQuerySchema },
  responses: { 200: { description: "The roster page.", schema: rosterPage } }, errors: [400] });
describeRoute({ method: "get", path: "/api/roster/options", operationId: "roster.options", summary: "Choices for the roster screen", tag: "roster", guard: read,
  description: "Today on the tenant clock, active departments and branches (filters), and the active shifts and published rotations an assignment may use.",
  responses: { 200: { description: "Options.", schema: z.object({
    today: day, departments: z.array(row({ id: z.string(), name: z.string() })), branches: z.array(row({ id: z.string(), name: z.string() })),
    shifts: z.array(ref), rotations: z.array(row({ id: z.string(), name: z.string(), cycleDays: int })),
  }) } } });
// Spec 49, ESS: the caller's own shift and roster. The session is the only guard (no permission): the employee is the caller.
const self = { kind: "tenant-session" } as const;
const myTiming = row({ startTime: time, endTime: time, crossesMidnight: z.boolean() }).nullable();
const myRoster = row({
  today: day, view: z.enum(["week", "month"]), from: day, to: day,
  current: row({
    source: z.enum(["assignment", "default"]), kind: z.enum(["fixed", "flexible", "rotation"]), name: z.string(),
    rotation: row({ name: z.string(), cycleDays: int, todayStatus: scheduleStatus }).nullable(), timing: myTiming,
    workingMinutes: int.nullable(), breakMinutes: int.nullable(), effectiveFrom: day, effectiveTo: day.nullable(),
  }).nullable(),
  upcoming: row({ effectiveFrom: day, kind: z.enum(["fixed", "flexible", "rotation"]), name: z.string(), timing: myTiming }).nullable(),
  days: z.array(row({
    date: day, status: scheduleStatus, shift: row({ name: z.string(), kind: z.enum(SHIFT_KINDS) }).nullable(), timing: myTiming,
    rotationName: z.string().nullable(), adjusted: z.boolean(), holiday: row({ kind: z.enum(["holiday", "optional_picked"]), name: z.string() }).nullable(),
  })),
});
describeRoute({ method: "get", path: "/api/roster/me", operationId: "roster.me", summary: "My shift and roster", tag: "roster", guard: self,
  description: "The caller's own shift and roster for a Monday-to-Sunday week or a calendar month around `date` (default: today on the company clock). `current` is the arrangement in force today: the assignment, else the branch's default, with its shift or rotation name, clock times, working and break minutes and its dates (`effectiveTo` null = no end date). `upcoming` is the next change already set, looking up to a year ahead, or null. `days` gives each day's shift as the central schedule answers it, with a holiday when one applies and `adjusted` for a one-day roster change. Read only; 403 for a login with no employee record. Nothing of another employee is returned, and no shift codes or policy versions are included.",
  request: { query: myRosterQuerySchema },
  responses: { 200: { description: "My shift and roster.", schema: myRoster } }, errors: [400] });

describeRoute({ method: "get", path: "/api/roster/assignment-table", operationId: "rosterAssignments.table", summary: "Shift assignments, one row per employee", tag: "roster", guard: read,
  description: "The Assignments view: one page of employees (at most 100) inside the caller's `attendance:read` scope. Each row shows the assignment that matters now or next (active, else upcoming, else the latest ended one) with its dates, a `status` (`active`, `upcoming`, `ended` or `unassigned`, derived from the dates on the tenant clock), and the `shown` shift: the assignment's while it is active or upcoming, else the default that applies today (`kind: default`). Timing is the shift version in force on the relevant date. `canAssign` says whether the caller's `roster:assign` scope covers the person. Filtering by status or shift reads at most 1000 matching people.",
  request: { query: assignmentTableQuerySchema },
  responses: { 200: { description: "One page of assignment rows.", schema: assignmentTablePage } }, errors: [400] });
describeRoute({ method: "get", path: "/api/roster/schedule", operationId: "roster.schedule", summary: "What an employee is scheduled to work on a date", tag: "roster", guard: read,
  description: "The central schedule answer (`scheduleFor`): a one-day change wins, then the employee's assignment (shift or rotation), then the branch default, then the company default. Times are in the branch's timezone on that date (else the tenant's), converted to UTC, daylight-saving correct. An overnight shift belongs to its start date. Thresholds left null inherit the attendance rules (spec 50, not built yet). Includes the holiday answer for the date (spec 48).",
  request: { query: z.object({ employeeId: z.string(), date: day }) },
  responses: { 200: { description: "The schedule.", schema: schedule } }, errors: [400] });
describeRoute({ method: "get", path: "/api/roster/assignments", operationId: "rosterAssignments.list", summary: "An employee's shift assignments", tag: "roster", guard: read,
  request: { query: z.object({ employeeId: z.string() }) },
  responses: { 200: { description: "Assignments, newest first.", schema: itemsOf(assignment) } }, errors: [400] });
describeRoute({ method: "post", path: "/api/roster/assignments", operationId: "rosterAssignments.create", summary: "Assign a shift or a rotation", tag: "roster", guard: assign,
  description: `One shift or one published rotation, from a date (and to a date, or open-ended). An open assignment that started earlier is closed the day before; any other overlap is refused (409), never overwritten. The employee must be inside the caller's \`roster:assign\` scope (else 404). ${LOCKS} Audited \`roster.assignment.created\`. ${EVENT}`,
  request: { body: assignmentCreateBody, example: { employeeId: "Employee ID", shiftId: "Shift ID", effectiveFrom: "2027-01-04", reason: "Moved to the general shift" } },
  responses: { 201: { description: "The employee's assignments after the change.", schema: itemsOf(assignment) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/roster/assignments/:id/end", operationId: "rosterAssignments.end", summary: "End an open assignment", tag: "roster", guard: assign,
  description: `Sets the last day of an open-ended assignment. ${LOCKS} Audited \`roster.assignment.ended\`. ${EVENT}`,
  request: { params: { id: "Assignment ID" }, body: assignmentEndBody, example: { endDate: "2027-03-31", reason: "Project ends" } },
  responses: { 200: { description: "The employee's assignments after the change.", schema: itemsOf(assignment) } }, errors: [409] });
describeRoute({ method: "delete", path: "/api/roster/assignments/:id", operationId: "rosterAssignments.cancel", summary: "Cancel an assignment that has not started", tag: "roster", guard: assign,
  description: "Only an assignment starting after today; one that has started is ended instead (409). Audited `roster.assignment.cancelled`.",
  request: { params: { id: "Assignment ID" } },
  responses: { 200: { description: "The employee's assignments after the change.", schema: itemsOf(assignment) } }, errors: [409] });
describeRoute({ method: "get", path: "/api/roster/overrides", operationId: "rosterOverrides.list", summary: "An employee's one-day roster changes", tag: "roster", guard: read,
  request: { query: z.object({ employeeId: z.string(), from: day, to: day }) },
  responses: { 200: { description: "Changes in the range, by date.", schema: itemsOf(override) } }, errors: [400] });
describeRoute({ method: "post", path: "/api/roster/overrides", operationId: "rosterOverrides.create", summary: "Change one day of an employee's roster", tag: "roster", guard: assign,
  description: `Another shift that day, or \`off: true\` for a day off, with a reason. It wins over the assignment and the defaults. One per employee and day: a second is refused (409) — edit the first. ${LOCKS} Audited \`roster.override.created\`. ${EVENT}`,
  request: { body: overrideCreateBody, example: { employeeId: "Employee ID", date: "2027-01-06", shiftId: "Shift ID", reason: "Covering the evening counter" } },
  responses: { 201: { description: "The change.", schema: override } }, errors: [409] });
describeRoute({ method: "patch", path: "/api/roster/overrides/:id", operationId: "rosterOverrides.update", summary: "Edit a one-day roster change", tag: "roster", guard: assign,
  description: `${LOCKS} Audited \`roster.override.updated\`. ${EVENT}`,
  request: { params: { id: "Roster change ID" }, body: overrideUpdateBody, example: { off: true, reason: "Swapped with a colleague" } },
  responses: { 200: { description: "The change.", schema: override } }, errors: [409] });
describeRoute({ method: "delete", path: "/api/roster/overrides/:id", operationId: "rosterOverrides.delete", summary: "Remove a one-day roster change", tag: "roster", guard: assign,
  description: `The day goes back to the assignment or the defaults. ${LOCKS} Audited \`roster.override.deleted\`. ${EVENT}`,
  request: { params: { id: "Roster change ID" } }, responses: { 204: { description: "Removed." } }, errors: [409] });

// ─── Bulk assignment ─────────────────────────────────────────────────────────────────────────────

const BULK = "Each row is ready, a warning (it ends the person's current assignment the day before), a conflict (another assignment overlaps) or an error (unknown or inactive shift, draft rotation, person outside the caller's `roster:assign` scope, exited, or a locked period). Writes nothing. Send the `fingerprint` back to confirm.";
const CONFIRM = "Built again inside one transaction: 409 with `details.stale` when anything changed since the preview, 409 while any row is a conflict or an error. All rows or none. Audited `roster.assignment.bulk` once for the batch.";

describeRoute({ method: "post", path: "/api/roster/bulk/filter/preview", operationId: "rosterBulk.previewFilter", summary: "Preview assigning a shift to a group", tag: "roster", guard: assign,
  description: `The group is the active employees matching the filter (legal entity, branch, department, designation) or the named employees, at most 1000. ${BULK}`,
  request: { body: filterRequest, example: { filter: { branchId: "Branch ID" }, shiftId: "Shift ID", effectiveFrom: "2027-01-04" } },
  responses: { 200: { description: "The preview.", schema: preview } } });
describeRoute({ method: "post", path: "/api/roster/bulk/filter/confirm", operationId: "rosterBulk.confirmFilter", summary: "Assign a shift to a previewed group", tag: "roster", guard: assign,
  description: `Send the same request with the preview's \`fingerprint\`. ${CONFIRM} ${EVENT}`,
  request: { body: filterRequest, example: { filter: { branchId: "Branch ID" }, shiftId: "Shift ID", effectiveFrom: "2027-01-04", fingerprint: "Fingerprint from the preview" } },
  responses: { 201: { description: "Applied.", schema: confirmed } }, errors: [409] });
describeRoute({ method: "post", path: "/api/roster/bulk/csv/preview", operationId: "rosterBulk.previewCsv", summary: "Preview a roster CSV", tag: "roster", guard: assign,
  description: `Columns \`employee_code\` and one of \`shift_code\` or \`rotation_name\` per row (the template's columns); at most 1000 rows, 5 MB. One start date for the whole file, in the query. ${BULK}`,
  request: { query: bulkCsvQuerySchema, contentType: "text/csv", body: z.string(), example: csv },
  responses: { 200: { description: "The preview.", schema: preview } }, errors: [413] });
describeRoute({ method: "post", path: "/api/roster/bulk/csv/confirm", operationId: "rosterBulk.confirmCsv", summary: "Apply a previewed roster CSV", tag: "roster", guard: assign,
  description: `Send the same file and query with the preview's \`fingerprint\`. ${CONFIRM} ${EVENT}`,
  request: { query: bulkCsvQuerySchema, contentType: "text/csv", body: z.string(), example: csv },
  responses: { 201: { description: "Applied.", schema: confirmed } }, errors: [409, 413] });
describeRoute({ method: "get", path: "/api/roster/bulk/template", operationId: "rosterBulk.template", summary: "Download the roster CSV template", tag: "roster", guard: assign,
  description: "The header `employee_code,shift_code,rotation_name` and two example rows (one shift, one rotation). UTF-8 with a byte-order mark. Writes nothing.",
  responses: { 200: { description: "The template (`Content-Disposition: attachment`).", schema: z.string(), contentType: "text/csv", example: bulkTemplateCsv() } } });
