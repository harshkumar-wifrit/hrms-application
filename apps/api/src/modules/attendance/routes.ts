import { Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { withTenant } from "../../middleware/with-tenant.js";
import { myAttendance, myAttendanceEligibility, submitPunch } from "./punch-service.js";

export const attendanceRouter = Router();
const receiptTimes = new WeakMap<Request, Date>();
attendanceRouter.use((req, _res, next) => {
  if (req.method === "POST" && req.path === "/punches") receiptTimes.set(req, new Date());
  next();
});
const guard = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:check-in" });
const request = z.object({
  kind: z.enum(["in", "out", "break_start", "break_end"]),
  idempotencyKey: z.uuid(),
  capturedAt: z.iso.datetime({ offset: true }).optional(),
  location: z.unknown().optional(),
});
const rate = new Map<string, { count: number; until: number }>();

attendanceRouter.get("/me", guard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  const view = await myAttendance(employeeId);
  if (!view.webPunchEnabled) throw new AppError(403, "FORBIDDEN", "Web attendance is disabled by your attendance policy");
  res.json(view);
}));

// Lightweight: decides whether My Attendance is offered (navigation, dashboard card) without evaluating the day.
attendanceRouter.get("/me/eligibility", guard(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  res.json(await myAttendanceEligibility(employeeId));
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
