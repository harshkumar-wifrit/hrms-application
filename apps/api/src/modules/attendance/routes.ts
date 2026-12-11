import { Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { withTenant } from "../../middleware/with-tenant.js";
import { myAttendance, myAttendanceEligibility, provisionalDaysFor, submitPunch } from "./punch-service.js";
import { acknowledgeLocationNotice, getLocationSettings, locationEligibility, locationSettingsSchema, noticeSchema, publishLocationNotice, updateLocationSettings } from "./location-service.js";
import { listPunchReviews, markPunchReviewed, punchReviewDetail, reviewFilterSchema } from "./punch-review.js";
import { assertDirectoryAccess, resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { enqueue } from "../../jobs/enqueue.js";
import { ATTENDANCE_PROCESS_JOB, attendanceProcessPayload } from "./processing-job.js";
import { myRegularizations, regularizationDetail, regularizationEvidence, regularizationRequestSchema, submitRegularization, withdrawRegularization } from "./regularization-service.js";
import { attendanceDetail, attendanceFilterOptions, attendanceRangeSchema, choiceSearchOf, correctAttendance, correctionSchema, employeeChoiceQuerySchema, listAttendance, listLockedAdjustments, listLockedAttendance, selfCalendarContext, unpinAttendance } from "./register-service.js";
import { attendanceLockChecklist, lockableEntities, lockAttendancePeriod, lockRequestSchema, overrideLockedDay, overrideSchema, reopenAttendancePeriod } from "./lock-service.js";
import { exceptionFilterSchema, listAttendanceExceptions } from "./exceptions-service.js";
import { attendanceErrorSchema, myAttendanceErrors, reportAttendanceError } from "./error-report-service.js";
import { liveAttendance } from "./live-service.js";

export const attendanceRouter = Router();
const receiptTimes = new WeakMap<Request, Date>();
attendanceRouter.use((req, _res, next) => {
  if (req.method === "POST" && req.path === "/punches") receiptTimes.set(req, new Date());
  next();
});
const guard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:check-in" });
// An employee's own history: attendance:read OR attendance:check-in. Web clock-in being off by policy, or the check-in
// permission being withdrawn, never removes history the person is authorized to read (only the punch route refuses).
const selfReadGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: ["attendance:read", "attendance:check-in"] });
const request = z.object({
  kind: z.enum(["in", "out", "break_start", "break_end"]),
  idempotencyKey: z.uuid(),
  capturedAt: z.iso.datetime({ offset: true }).optional(),
  location: z.unknown().optional(),
});
const rate = new Map<string, { count: number; until: number }>();

// Web clock-in being off is shown in the view (`webPunchEnabled`), not refused: the history stays readable.
attendanceRouter.get("/me", selfReadGuard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  res.json(await myAttendance(employeeId));
}));

// Lightweight: decides whether My Attendance is offered (navigation, dashboard card) without evaluating the day.
attendanceRouter.get("/me/eligibility", selfReadGuard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  res.json(await myAttendanceEligibility(employeeId));
}));

attendanceRouter.get("/me/location-notice", guard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  const view = await myAttendance(employeeId);
  res.json(await locationEligibility(employeeId, view.date));
}));
attendanceRouter.post("/me/location-notice/acknowledge", guard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  const body = z.strictObject({ version: z.number().int().positive() }).safeParse(req.body);
  if (!body.success) throw new AppError(400, "VALIDATION_ERROR", "Provide the notice version");
  res.json(await acknowledgeLocationNotice(employeeId, body.data.version));
}));

const settingsGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "settings:manage" });
attendanceRouter.get("/location-settings", settingsGuard(async (_req, res) => res.json(await getLocationSettings())));
attendanceRouter.patch("/location-settings", settingsGuard(async (req, res) => {
  const input = locationSettingsSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the location settings");
  res.json(await updateLocationSettings(input.data, req.tenant!.userId));
}));
attendanceRouter.post("/location-notice", settingsGuard(async (req, res) => {
  const input = noticeSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the notice");
  res.json(await publishLocationNotice(input.data, req.tenant!.userId));
}));

const reviewGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:approve" });
attendanceRouter.get("/review", reviewGuard(async (req, res) => {
  const input = reviewFilterSchema.safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the filters");
  res.json(await listPunchReviews(req.tenant!.access, input.data));
}));
attendanceRouter.post("/review/:id", reviewGuard(async (req, res) => {
  const input = z.strictObject({ note: z.string().trim().min(1).max(2000) }).safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Enter a review note");
  res.json(await markPunchReviewed(req.tenant!.access, String(req.params.id), input.data.note, req.tenant!.userId));
}));

const correctionGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:correct" });
attendanceRouter.post("/process", correctionGuard(async (req, res) => {
  const input = attendanceProcessPayload.required({ from: true, to: true }).safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Choose a date range");
  const from = input.data.from, to = input.data.to;
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > 61 || from > to) throw new AppError(400, "VALIDATION_ERROR", "Choose at most 62 days");
  const visible = await resolveVisibleEmployeeIds(req.tenant!.access, "attendance:correct");
  const employeeIds = input.data.employeeIds ?? visible ?? (await tenantPrisma.employee.findMany({ select: { id: true } })).map((row) => row.id);
  if (visible && employeeIds.some((employeeId) => !visible.includes(employeeId))) throw new AppError(404, "NOT_FOUND", "Employee not found");
  // Tenant-wide reach (visible === null) still has to name this tenant's employees: an unknown id is a 404, never a queued job.
  if (!visible && input.data.employeeIds) {
    const requested = [...new Set(input.data.employeeIds)];
    if (await tenantPrisma.employee.count({ where: { id: { in: requested } } }) !== requested.length) throw new AppError(404, "NOT_FOUND", "Employee not found");
  }
  const job = await tenantTransaction((tx) => enqueue(tx, { tenantId: req.tenant!.tenantId, type: ATTENDANCE_PROCESS_JOB,
    payload: { from, to, employeeIds, actorUserId: req.tenant!.userId } }));
  res.status(202).json({ jobId: job.id, queued: true });
}));

const regularizationGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:regularize" });
attendanceRouter.get("/me/regularizations", regularizationGuard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "An employee account is required");
  const range = z.object({ from: z.iso.date(), to: z.iso.date() }).safeParse(req.query);
  if (!range.success) throw new AppError(400, "VALIDATION_ERROR", "Choose a date range");
  res.json({ items: await myRegularizations(employeeId, range.data.from, range.data.to) });
}));
attendanceRouter.post("/me/regularizations", regularizationGuard(async (req, res) => {
  const input = regularizationRequestSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the request");
  res.status(201).json(await submitRegularization(input.data, req.tenant!.userId, req.tenant!.access));
}));
attendanceRouter.post("/me/regularizations/:id/withdraw", regularizationGuard(async (req, res) => {
  res.json(await withdrawRegularization(String(req.params.id), req.tenant!.userId, req.tenant!.access));
}));

const readGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:read" });
// One's OWN attendance history and error reports are personal self-service: every employee role clocks in, but not every
// role reads attendance (Payroll Admin reads finalized attendance only; Finance, Recruiter, IT hold no attendance key).
// These routes only ever read or change the caller's own employee (`access.employeeId`); the owner has none.
attendanceRouter.get("/me/error-reports", selfReadGuard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "An employee account is required");
  const range = z.object({ from: z.iso.date(), to: z.iso.date() }).safeParse(req.query);
  if (!range.success) throw new AppError(400, "VALIDATION_ERROR", "Choose attendance dates");
  res.json(await myAttendanceErrors(employeeId, range.data.from, range.data.to));
}));
attendanceRouter.post("/me/error-reports", selfReadGuard(async (req, res) => {
  const input = attendanceErrorSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the report");
  res.status(201).json(await reportAttendanceError(req.tenant!.access, req.tenant!.userId, input.data));
}));
// Today's raw punches for HR and authorized administrators: provisional, read-only, never the processed register.
attendanceRouter.get("/live", readGuard(async (req, res) => {
  const input = z.object({ page: z.coerce.number().int().min(1).default(1) }).safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid page");
  res.json(await liveAttendance(req.tenant!.access, new Date(), input.data.page));
}));
// The register's and punch review's employee picker (spec 55: HR at its scope, managers for their team). It is a directory:
// a grant of `self` alone (every employee's own attendance) is refused, as on the employees directory; one's own days are
// on /me/days. Organization choices are part of the same administrative response.
attendanceRouter.get("/filter-options", readGuard(async (req, res) => {
  assertDirectoryAccess(req.tenant!.access, "attendance:read");
  const choice = employeeChoiceQuerySchema.safeParse(req.query);
  if (!choice.success) throw new AppError(400, "VALIDATION_ERROR", "Choose attendance dates");
  res.json(await attendanceFilterOptions(req.tenant!.access, choice.data.from, choice.data.to, "attendance:read", choiceSearchOf(choice.data)));
}));
attendanceRouter.get("/review/filter-options", reviewGuard(async (req, res) => {
  assertDirectoryAccess(req.tenant!.access, "attendance:approve");
  const choice = employeeChoiceQuerySchema.safeParse(req.query);
  if (!choice.success) throw new AppError(400, "VALIDATION_ERROR", "Choose attendance dates");
  res.json(await attendanceFilterOptions(req.tenant!.access, choice.data.from, choice.data.to, "attendance:approve", choiceSearchOf(choice.data)));
}));
attendanceRouter.get("/review/:id", reviewGuard(async (req, res) => {
  res.json(await punchReviewDetail(req.tenant!.access, String(req.params.id)));
}));
attendanceRouter.get("/exceptions", readGuard(async (req, res) => {
  const input = exceptionFilterSchema.safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Choose valid exception filters");
  res.json(await listAttendanceExceptions(req.tenant!.access, input.data));
}));
attendanceRouter.get("/days", readGuard(async (req, res) => {
  const input = attendanceRangeSchema.safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Choose attendance dates");
  res.json(await listAttendance(req.tenant!.access, input.data));
}));
attendanceRouter.get("/regularizations/:id", readGuard(async (req, res) => {
  res.json(await regularizationDetail(String(req.params.id), req.tenant!.access));
}));
attendanceRouter.get("/regularizations/:id/evidence", readGuard(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(await regularizationEvidence(String(req.params.id), req.tenant!.access, req.tenant!.userId));
}));
attendanceRouter.get("/locked/days", withTenant(async (req, res) => {
  const input = attendanceRangeSchema.safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Choose attendance dates");
  res.json(await listLockedAttendance(input.data));
}, { module: "attendance", permission: "attendance:read-locked" }));
attendanceRouter.get("/locked/adjustments", withTenant(async (req, res) => {
  const input = attendanceRangeSchema.safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Choose attendance dates");
  res.json(await listLockedAdjustments(input.data));
}, { module: "attendance", permission: "attendance:read-locked" }));
attendanceRouter.get("/me/days", selfReadGuard(async (req, res) => {
  if (!req.tenant!.access.employeeId) throw new AppError(403, "FORBIDDEN", "An employee account is required");
  const input = attendanceRangeSchema.safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Choose attendance dates");
  const employeeId = req.tenant!.access.employeeId!;
  const { from, to } = input.data;
  const [days, calendar, processed] = await Promise.all([listAttendance(req.tenant!.access, input.data, true), selfCalendarContext(employeeId),
    tenantPrisma.attendanceDay.findMany({ where: { employeeId, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } }, select: { date: true } })]);
  // Saved punches with no processed day yet (in progress, pending processing, or blocked). A status or flag filter shows processed days only.
  const filtered = Boolean(input.data.status || input.data.flag);
  const provisional = filtered ? [] : await provisionalDaysFor(employeeId, from, to, new Set(processed.map((row) => row.date.toISOString().slice(0, 10))));
  res.json({ ...days, calendar, provisional });
}));
attendanceRouter.get("/days/:id", selfReadGuard(async (req, res) => res.json(await attendanceDetail(req.tenant!.access, String(req.params.id)))));
attendanceRouter.patch("/days/:id", correctionGuard(async (req, res) => {
  const input = correctionSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the correction");
  res.json(await correctAttendance(req.tenant!.access, req.tenant!.userId, String(req.params.id), input.data));
}));
attendanceRouter.post("/days/:id/unpin", correctionGuard(async (req, res) => {
  const input = z.strictObject({ reason: z.string().trim().min(1).max(2000) }).safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Enter a reason");
  res.json(await unpinAttendance(req.tenant!.access, req.tenant!.userId, String(req.params.id), input.data.reason));
}));

const lockGuard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:lock" });
attendanceRouter.get("/lock/entities", lockGuard(async (req, res) => res.json({ items: await lockableEntities(req.tenant!.access) })));
attendanceRouter.get("/lock/checklist", lockGuard(async (req, res) => {
  const input = z.object({ legalEntityId: z.string().min(1), onDate: z.iso.date() }).safeParse(req.query);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Choose an entity and date");
  res.json(await attendanceLockChecklist(req.tenant!.access, input.data.legalEntityId, input.data.onDate));
}));
attendanceRouter.post("/lock", lockGuard(async (req, res) => {
  const input = lockRequestSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the lock request");
  res.status(201).json(await lockAttendancePeriod(req.tenant!.access, req.tenant!.userId, input.data));
}));
attendanceRouter.post("/lock/:id/reopen", lockGuard(async (req, res) => {
  const input = z.strictObject({ reason: z.string().trim().min(1).max(2000) }).safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", "Enter a reopen reason");
  res.json(await reopenAttendancePeriod(req.tenant!.access, req.tenant!.userId, String(req.params.id), input.data.reason));
}));
attendanceRouter.post("/days/:id/override", lockGuard(async (req, res) => {
  const input = overrideSchema.safeParse(req.body);
  if (!input.success) throw new AppError(400, "VALIDATION_ERROR", input.error.issues[0]?.message ?? "Check the override");
  res.json(await overrideLockedDay(req.tenant!.access, req.tenant!.userId, String(req.params.id), input.data));
}));

attendanceRouter.post("/punches", guard(async (req, res) => {
  const receivedAt = receiptTimes.get(req) ?? new Date();
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  const key = `${req.tenant!.tenantId}:${req.tenant!.userId}`;
  const now = Date.now();
  const current = rate.get(key);
  const next = current && current.until > now ? { count: current.count + 1, until: current.until } : { count: 1, until: now + 60_000 };
  rate.set(key, next);
  if (next.count > 120) throw new AppError(429, "TOO_MANY_REQUESTS", "Too many attendance requests. Please try again shortly.");
  const parsed = request.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Check the attendance request");
  const { response, writeMs } = await submitPunch(employeeId, parsed.data, receivedAt, req.get("user-agent"));
  res.setHeader("Server-Timing", `punch-write;dur=${writeMs.toFixed(2)}`);
  res.status(201).json(response);
}));
