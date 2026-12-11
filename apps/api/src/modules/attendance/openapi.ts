import { z } from "zod";
import { describeRoute } from "../../openapi/registry.js";
import type { Permission } from "../../lib/access/rbac.js";
import { locationSettingsSchema, noticeSchema } from "./location-service.js";
import { reviewFilterSchema } from "./punch-review.js";
import { attendanceProcessPayload } from "./processing-job.js";
import { regularizationRequestSchema } from "./regularization-service.js";
import { attendanceRangeSchema, correctionSchema, employeeChoiceQuerySchema } from "./register-service.js";
import { lockRequestSchema, overrideSchema } from "./lock-service.js";
import { exceptionFilterSchema } from "./exceptions-service.js";
import { attendanceErrorSchema } from "./error-report-service.js";

const guard = { kind: "tenant", module: "attendance", permission: "attendance:check-in" } as const;
// An employee's own history: read OR clock-in (matches `selfReadGuard` in routes.ts).
const selfGuard = { kind: "tenant" as const, module: "attendance" as const, permission: ["attendance:read", "attendance:check-in"] as Permission[] };
const view = z.looseObject({
  date: z.string(), zone: z.string(), provisional: z.literal(true), webPunchEnabled: z.boolean(),
  nextAction: z.enum(["in", "out", "break_start", "break_end"]),
  lifecycle: z.enum(["not_clocked_in", "clocked_in", "completed", "auto_clocked_out"]).optional()
    .meta({ description: "One Clock In and one Clock Out per attendance workday. `completed` and `auto_clocked_out` accept no further punch for this workday." }),
  timing: z.looseObject({ earlyClockInMinutes: z.number().nullable(), autoClockOutMinutes: z.number().nullable(), clockInOpensAt: z.string().nullable(),
    autoClockOutAt: z.string().nullable(), acceptsPunchesUntil: z.string().nullable() }).optional()
    .meta({ description: "When this workday accepts Clock In (null = not restricted) and when an open session is closed automatically (null = no automatic clock-out)." }),
  autoClockOut: z.looseObject({ scheduledAt: z.string(), executedAt: z.string() }).nullable().optional()
    .meta({ description: "Set when the system closed the session: the deadline it closed at, and when the closure ran. Not working time." }),
  punches: z.array(z.looseObject({ id: z.string(), kind: z.string(), punchedAt: z.string(), reviewFlags: z.array(z.string()) })),
  // `result` is the Spec 50 evaluation of the day so far; `live` reads it for a workday still in progress.
  live: z.object({
    activity: z.enum(["not_clocked_in", "clocked_in", "on_break", "clocked_out"]), activityLabel: z.string(),
    state: z.enum(["on_time", "late", "missing_clock_out", "not_clocked_in", "no_shift", "day_result", "auto_clock_out"]), stateLabel: z.string(),
    explanation: z.string(), attention: z.boolean(),
    review: z.object({ required: z.boolean(), reasons: z.array(z.string()) }), provisional: z.literal(true),
  }).optional().meta({ description: "Current activity and on-time / late reading of the day in progress. Absent only in the replay of a punch stored before this field existed." }),
});

describeRoute({ method: "get", path: "/api/attendance/me", operationId: "attendance.me", summary: "My provisional attendance", tag: "attendance", guard: selfGuard,
  description: "Readable with attendance:read or attendance:check-in. `webPunchEnabled: false` means web clock-in is off by policy: the history is still returned, and the punch route refuses punches.",
  responses: { 200: { description: "The authenticated employee's workday, punches and next suggested action.", schema: view } } });
describeRoute({ method: "get", path: "/api/attendance/me/eligibility", operationId: "attendance.eligibility", summary: "Is my own attendance available, and is web clock-in on", tag: "attendance", guard: selfGuard,
  description: "Resolves the employee's current workday and attendance policy only (no punches, no day evaluation). `available` decides whether My Attendance and the history are offered; `webPunchEnabled` only decides whether clock-in is offered. The punch route re-checks the policy on every punch.",
  responses: { 200: { description: "Whether the employee's own attendance is available, and whether web clock-in is on.", schema: z.object({ available: z.boolean(), reason: z.enum(["policy_not_configured"]).nullable(), webPunchEnabled: z.boolean() }) } } });
describeRoute({ method: "post", path: "/api/attendance/punches", operationId: "attendance.punch", summary: "Clock in, clock out or record a tracked break", tag: "attendance", guard,
  description: "The server stamps the punch with its own time at receipt; the device clock is never trusted for a live punch. A `capturedAt` more than a minute old marks an offline punch (`offline_sync`); one ahead of the server is stored at the server time (`clock_drift`). The employee comes from the session, never the body. Repeating the same `idempotencyKey` returns the first response and writes nothing. One Clock In and one Clock Out per attendance workday: a repeated Clock In or Clock Out, a Clock Out without an open Clock In, a punch after the workday is completed, a Clock In before the configured Early Clock In window, and a Clock Out after the session's automatic clock-out deadline are refused with 409. Concurrent punches of one employee are decided one after the other.",
  request: { body: z.object({ kind: z.enum(["in", "out", "break_start", "break_end"]), idempotencyKey: z.uuid(), capturedAt: z.iso.datetime({ offset: true }).optional(), location: z.unknown().optional() }), example: { kind: "in", idempotencyKey: "550e8400-e29b-41d4-a716-446655440000" } },
  responses: { 201: { description: "The provisional day after this punch. An idempotent retry returns the same body.", schema: view } }, errors: [400, 409, 429] });

const reviewGuard = { kind: "tenant", module: "attendance", permission: "attendance:approve" } as const;
const readGuard = { kind: "tenant", module: "attendance", permission: "attendance:read" } as const;
const selfReadGuard = selfGuard;
const correctGuard = { kind: "tenant", module: "attendance", permission: "attendance:correct" } as const;
const lockGuard = { kind: "tenant", module: "attendance", permission: "attendance:lock" } as const;
const regularizeGuard = { kind: "tenant", module: "attendance", permission: "attendance:regularize" } as const;
const lockedReadGuard = { kind: "tenant", module: "attendance", permission: "attendance:read-locked" } as const;
const settingsGuard = { kind: "tenant", module: "attendance", permission: "settings:manage" } as const;
const item = z.looseObject({ id: z.string() });
const list = z.looseObject({ items: z.array(z.looseObject({ id: z.string() })) });

describeRoute({ method: "get", path: "/api/attendance/me/location-notice", operationId: "attendance.locationNoticeMe", summary: "My location notice eligibility", tag: "attendance", guard,
  responses: { 200: { description: "Whether the current notice needs acknowledgement before location capture.", schema: z.looseObject({ eligible: z.boolean(), needsAcknowledgement: z.boolean() }) } } });
describeRoute({ method: "post", path: "/api/attendance/me/location-notice/acknowledge", operationId: "attendance.locationNoticeAcknowledge", summary: "Acknowledge the current location notice", tag: "attendance", guard,
  request: { body: z.strictObject({ version: z.number().int().positive() }), example: { version: 2 } }, responses: { 200: { description: "Notice version acknowledged.", schema: z.object({ acknowledged: z.boolean(), version: z.number() }) } }, errors: [400, 409] });
describeRoute({ method: "get", path: "/api/attendance/location-settings", operationId: "attendance.locationSettingsGet", summary: "Location and notice settings", tag: "attendance", guard: settingsGuard,
  responses: { 200: { description: "Tenant location capture, retention, notice and missing-punch time.", schema: z.looseObject({ locationCaptureEnabled: z.boolean(), punchLocationRetentionDays: z.number() }) } } });
describeRoute({ method: "patch", path: "/api/attendance/location-settings", operationId: "attendance.locationSettingsUpdate", summary: "Update location and notice settings", tag: "attendance", guard: settingsGuard,
  request: { body: locationSettingsSchema, example: { locationCaptureEnabled: false, punchLocationRetentionDays: 90, missingPunchNoticeAt: "10:00", reason: "Reviewed by company counsel" } },
  responses: { 200: { description: "Audited settings change.", schema: z.looseObject({ locationCaptureEnabled: z.boolean(), punchLocationRetentionDays: z.number() }) } }, errors: [400, 409] });
describeRoute({ method: "post", path: "/api/attendance/location-notice", operationId: "attendance.locationNoticePublish", summary: "Publish a new employee location notice", tag: "attendance", guard: settingsGuard,
  request: { body: noticeSchema, example: { text: "Location is captured only when you punch, only if your company has turned capture on, and only within your branch radius.", reason: "Counsel approved the revised wording." } }, responses: { 200: { description: "New version published and audited.", schema: z.looseObject({ locationNoticeVersion: z.number() }) } }, errors: [400] });
describeRoute({ method: "get", path: "/api/attendance/review", operationId: "attendance.reviewList", summary: "Flagged punches for review", tag: "attendance", guard: reviewGuard,
  description: "Scoped to employees the caller may approve. Coordinates are omitted unless the caller separately has scoped attendance:read-location.", request: { query: reviewFilterSchema },
  responses: { 200: { description: "Flagged punches and open count.", schema: z.looseObject({ items: z.array(z.looseObject({ id: z.string() })), total: z.number(), unreviewed: z.number() }) } }, errors: [400] });
describeRoute({ method: "get", path: "/api/attendance/review/:id", operationId: "attendance.reviewDetail", summary: "Authorized flagged punch detail", tag: "attendance", guard: reviewGuard,
  description: "Uses the same historical review scope and coordinate redaction as the review list.",
  responses: { 200: { description: "Punch and review history.", schema: z.looseObject({ id: z.string(), history: z.array(item) }) } }, errors: [404] });
describeRoute({ method: "post", path: "/api/attendance/review/:id", operationId: "attendance.reviewMark", summary: "Mark a punch reviewed", tag: "attendance", guard: reviewGuard,
  request: { body: z.strictObject({ note: z.string().trim().min(1).max(2000) }), example: { note: "Confirmed with the employee; the punch is valid." } },
  responses: { 200: { description: "Review history was written without altering the raw punch.", schema: z.object({ reviewed: z.boolean(), reviewId: z.string() }) } }, errors: [400, 404, 409] });
describeRoute({ method: "post", path: "/api/attendance/process", operationId: "attendance.process", summary: "Queue attendance day processing", tag: "attendance", guard: correctGuard,
  request: { body: attendanceProcessPayload.required({ from: true, to: true }), example: { from: "2026-11-01", to: "2026-11-30" } },
  responses: { 202: { description: "Scoped processing job queued.", schema: z.object({ jobId: z.string(), queued: z.boolean() }) } }, errors: [400, 404] });
describeRoute({ method: "get", path: "/api/attendance/me/regularizations", operationId: "attendance.regularizationMine", summary: "My regularization requests", tag: "attendance", guard: regularizeGuard,
  request: { query: z.object({ from: z.iso.date(), to: z.iso.date() }) }, responses: { 200: { description: "Requests in the selected range.", schema: list } }, errors: [400] });
describeRoute({ method: "post", path: "/api/attendance/me/regularizations", operationId: "attendance.regularizationSubmit", summary: "Request attendance regularization", tag: "attendance", guard: regularizeGuard,
  request: { body: regularizationRequestSchema, example: { date: "2026-11-03", kind: "missing_out", reason: "I left at 18:30 but missed clocking out.", requestedOutAt: "2026-11-03T18:30:00+05:30" } },
  responses: { 201: { description: "Approval request opened.", schema: z.looseObject({ id: z.string(), approvalRequestId: z.string() }) } }, errors: [400, 409] });
describeRoute({ method: "post", path: "/api/attendance/me/regularizations/:id/withdraw", operationId: "attendance.regularizationWithdraw", summary: "Withdraw my pending request", tag: "attendance", guard: regularizeGuard,
  responses: { 200: { description: "Approval request withdrawn.", schema: z.looseObject({ requestId: z.string() }) } }, errors: [404, 409] });
for (const [path, operationId, summary, guard] of [
  ["/api/attendance/days", "attendance.daysList", "Attendance register", readGuard],
  ["/api/attendance/me/days", "attendance.daysMine", "My attendance days and provisional punches", selfReadGuard],
] as const) describeRoute({ method: "get", path, operationId, summary, tag: "attendance", guard,
  request: { query: attendanceRangeSchema }, responses: { 200: { description: "Scoped attendance days.", schema: path === "/api/attendance/me/days"
    ? z.looseObject({ items: z.array(item), total: z.number(), page: z.number(), calendar: z.looseObject({}),
      provisional: z.array(z.looseObject({ date: z.string(), state: z.enum(["in_progress", "pending_processing", "processing_blocked", "auto_clocked_out"]), stateLabel: z.string(), reason: z.string().nullable(), provisional: z.literal(true) })) })
    : z.looseObject({ items: z.array(item), total: z.number(), page: z.number() }) } }, errors: [400, 404] });
describeRoute({ method: "get", path: "/api/attendance/live", operationId: "attendance.live", summary: "Today's provisional attendance", tag: "attendance", guard: readGuard,
  description: "Today's provisional reading for every employee the caller may read: the same workday, shift, attendance policy, evaluation and live state the employee sees on My Attendance. Read-only and never the processed register. An employee whose attendance configuration is missing is listed with `configured: false` and the reason. Rows are paged (50); the summary counts everyone in reach from today's raw punches.",
  request: { query: z.object({ page: z.coerce.number().int().min(1).optional() }) }, errors: [400],
  responses: { 200: { description: "Provisional live view.", schema: z.looseObject({ provisional: z.literal(true), date: z.string(), timezone: z.string(), items: z.array(z.looseObject({ employeeId: z.string(), configured: z.boolean(), activity: z.string(), stateLabel: z.string(), workMinutes: z.number(), punchCount: z.number(), provisional: z.literal(true) })), total: z.number(), page: z.number(), pageSize: z.number(), summary: z.looseObject({}) }) } } });
// Employees are a bounded, searchable page (q, limit ≤ 100, default 50), filtered to the caller's reach on the range;
// `employeesTruncated` says more matches exist. Example: `?from=2026-12-01&to=2026-12-11&q=ven&limit=20`.
const employeeChoiceResponse = z.looseObject({ employees: z.array(z.looseObject({ id: z.string(), name: z.string(), code: z.string() })),
  employeesTruncated: z.boolean(), legalEntities: z.array(item), branches: z.array(item), departments: z.array(item) });
describeRoute({ method: "get", path: "/api/attendance/filter-options", operationId: "attendance.filterOptions", summary: "Authorized attendance filter choices", tag: "attendance", guard: readGuard,
  description: "Employee search is server-side: `q` matches name or code (case-insensitive), `limit` caps the rows (max 100), and `employeeId` keeps one chosen employee in the list. Requires attendance:read reaching beyond the caller's own record (a `self` grant alone is 403: this is the register's directory picker; one's own days are /api/attendance/me/days); the employees returned are only those the caller's attendance reach covers.",
  request: { query: employeeChoiceQuerySchema.meta({ description: "Date range plus an optional bounded employee search." }) }, errors: [400],
  responses: { 200: { description: "Employee and organization choices for register filters.", schema: employeeChoiceResponse } } });
describeRoute({ method: "get", path: "/api/attendance/review/filter-options", operationId: "attendance.reviewFilterOptions", summary: "Review scoped employee and organization choices", tag: "attendance", guard: reviewGuard,
  description: "The same bounded employee search as /api/attendance/filter-options, scoped to the caller's historical approval reach (attendance:approve, beyond their own record).",
  request: { query: employeeChoiceQuerySchema.meta({ description: "Date range plus an optional bounded employee search." }) },
  responses: { 200: { description: "Choices within the caller's historical approval scope.", schema: employeeChoiceResponse } }, errors: [400] });
describeRoute({ method: "get", path: "/api/attendance/exceptions", operationId: "attendance.exceptions", summary: "Open attendance and punch exceptions", tag: "attendance", guard: readGuard,
  description: "Derived from current attendance outcomes and unreviewed punch flags; no independent exception state is stored.", request: { query: exceptionFilterSchema },
  responses: { 200: { description: "Scoped open exceptions and responsible owners.", schema: z.looseObject({ items: z.array(item), total: z.number(), page: z.number() }) } }, errors: [400, 404] });
describeRoute({ method: "get", path: "/api/attendance/me/error-reports", operationId: "attendance.errorReportsMine", summary: "My attendance error reports", tag: "attendance", guard: selfReadGuard,
  request: { query: z.object({ from: z.iso.date(), to: z.iso.date() }) }, responses: { 200: { description: "Reports and correction outcomes.", schema: list } }, errors: [400] });
describeRoute({ method: "post", path: "/api/attendance/me/error-reports", operationId: "attendance.errorReportsCreate", summary: "Report an attendance error to HR", tag: "attendance", guard: selfReadGuard,
  request: { body: attendanceErrorSchema, example: { dayId: "attendance-day-id", reason: "The approved on-duty day is still marked absent." } },
  responses: { 201: { description: "An open error appears in HR's exceptions list.", schema: item } }, errors: [400, 404, 409] });
describeRoute({ method: "get", path: "/api/attendance/days/:id", operationId: "attendance.dayDetail", summary: "Raw punches for one day", tag: "attendance", guard: selfReadGuard,
  description: "Exact retained coordinates are included only for the employee or separately authorized HR.", responses: { 200: { description: "Punches and review state.", schema: z.looseObject({ dayId: z.string(), punches: z.array(item) }) } }, errors: [404] });
describeRoute({ method: "get", path: "/api/attendance/locked/days", operationId: "attendance.lockedList", summary: "Locked attendance for payroll", tag: "attendance", guard: lockedReadGuard,
  request: { query: attendanceRangeSchema }, responses: { 200: { description: "Only active finalized periods are included.", schema: z.looseObject({ items: z.array(item), total: z.number(), page: z.number() }) } }, errors: [400] });
describeRoute({ method: "get", path: "/api/attendance/locked/adjustments", operationId: "attendance.lockedAdjustments", summary: "Post-lock attendance adjustments", tag: "attendance", guard: lockedReadGuard,
  request: { query: attendanceRangeSchema }, responses: { 200: { description: "Queued adjustments for active locked periods, with baseline-to-current deltas.", schema: z.looseObject({ items: z.array(item), total: z.number(), page: z.number() }) } }, errors: [400] });
describeRoute({ method: "get", path: "/api/attendance/regularizations/:id", operationId: "attendance.regularizationDetail", summary: "Attendance request detail for employee or approver", tag: "attendance", guard: readGuard,
  responses: { 200: { description: "Requested times, raw punch context, evidence metadata and period cap.", schema: item } }, errors: [404] });
describeRoute({ method: "get", path: "/api/attendance/regularizations/:id/evidence", operationId: "attendance.regularizationEvidence", summary: "Download authorized request evidence", tag: "attendance", guard: readGuard,
  responses: { 200: { description: "Short-lived private storage link after a view audit.", schema: z.looseObject({ url: z.string() }) } }, errors: [404, 409] });
describeRoute({ method: "patch", path: "/api/attendance/days/:id", operationId: "attendance.dayCorrect", summary: "Correct and pin an attendance day", tag: "attendance", guard: correctGuard,
  request: { body: correctionSchema, example: { status: "present", reason: "Verified paper register after device outage." } },
  responses: { 200: { description: "Corrected day and revision.", schema: z.looseObject({ id: z.string(), corrected: z.boolean() }) } }, errors: [400, 404, 409] });
describeRoute({ method: "post", path: "/api/attendance/days/:id/unpin", operationId: "attendance.dayUnpin", summary: "Remove a correction and recalculate", tag: "attendance", guard: correctGuard,
  request: { body: z.strictObject({ reason: z.string().trim().min(1).max(2000) }), example: { reason: "Original device batch was restored." } },
  responses: { 200: { description: "Correction removed and recomputation queued.", schema: z.looseObject({ id: z.string(), pinned: z.boolean() }) } }, errors: [400, 404, 409] });
describeRoute({ method: "get", path: "/api/attendance/lock/checklist", operationId: "attendance.lockChecklist", summary: "Pre-lock checklist", tag: "attendance", guard: lockGuard,
  request: { query: z.object({ legalEntityId: z.string(), onDate: z.iso.date() }) },
  responses: { 200: { description: "Period and open item counts.", schema: z.looseObject({ counts: z.looseObject({ unprocessed: z.number() }) }) } }, errors: [400, 404] });
describeRoute({ method: "get", path: "/api/attendance/lock/entities", operationId: "attendance.lockEntities", summary: "Legal entities available to lock", tag: "attendance", guard: lockGuard,
  responses: { 200: { description: "Entities in the caller's lock scope.", schema: list } } });
describeRoute({ method: "post", path: "/api/attendance/lock", operationId: "attendance.lockCreate", summary: "Finalize an attendance period", tag: "attendance", guard: lockGuard,
  request: { body: lockRequestSchema }, responses: { 201: { description: "Audited attendance lock.", schema: item } }, errors: [400, 404, 409] });
describeRoute({ method: "post", path: "/api/attendance/lock/:id/reopen", operationId: "attendance.lockReopen", summary: "Reopen an attendance period", tag: "attendance", guard: lockGuard,
  request: { body: z.strictObject({ reason: z.string().trim().min(1).max(2000) }), example: { reason: "Approved late device import requires recalculation." } },
  responses: { 200: { description: "Period reopened with audit history.", schema: item } }, errors: [400, 404, 409] });
describeRoute({ method: "post", path: "/api/attendance/days/:id/override", operationId: "attendance.lockOverride", summary: "Override a locked employee-day", tag: "attendance", guard: lockGuard,
  request: { body: overrideSchema, example: { status: "present", payableFraction: 1, reason: "HR verified the missed punch after finalization." } },
  responses: { 200: { description: "Override revision and queued adjustment.", schema: z.looseObject({ dayId: z.string(), adjustmentId: z.string() }) } }, errors: [400, 404, 409] });
