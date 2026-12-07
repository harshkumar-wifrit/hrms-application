// Shift master and roster (spec 49). Two routers, never mixed:
//   * `/api/shifts` — shifts, their versions, rotation patterns and default shifts: `shift:manage`.
//   * `/api/roster` — the roster read (`attendance:read`), and assignments, one-day changes and bulk assignment
//     (`roster:assign`). Reads of one person's data also check the caller can see that person.
// Every id in a path is looked up through the tenant-scoped client: another tenant's id is 404, never 403.
import express, { Router, type Request, type Response } from "express";
import { z } from "zod";
import { SHIFT_KINDS, shiftStatusSchema } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { withTenant, withTenantSession } from "../../middleware/with-tenant.js";
import { IMPORT_MAX_BYTES } from "../core-hr/import-csv.js";
import { type ShiftContext } from "./common.js";
import * as shifts from "./shift-service.js";
import * as rotations from "./rotation-service.js";
import * as defaults from "./default-service.js";
import * as assignments from "./assignment-service.js";
import * as bulk from "./bulk-assignment.js";
import * as overrides from "./override-service.js";
import * as branchZones from "./branch-timezone-service.js";
import { getRoster, getRosterOptions, type RosterView } from "./roster-read.js";
import { getAssignmentTable } from "./assignment-table.js";
import { getMyRoster } from "./my-roster.js";
import { scheduleFor } from "./schedule-loader.js";

export const shiftsRouter = Router();
export const rosterRouter = Router();

const ctxOf = (req: Request): ShiftContext => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId, access: req.tenant!.access });
const id = (req: Request, name = "id"): string => String(req.params[name]);
const manageShifts = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "shift:manage" });
const readRoster = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:read" });
const assignRoster = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "roster:assign" });
const csvBody = express.raw({ type: ["text/csv", "application/csv"], limit: IMPORT_MAX_BYTES });

const csvOf = (req: Request): Buffer => {
  if (!Buffer.isBuffer(req.body) || req.body.byteLength === 0) throw new AppError(400, "VALIDATION_ERROR", "Upload a CSV file with Content-Type text/csv.");
  return req.body;
};

const parseQuery = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
  throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the request and try again", field);
};

const ShiftKindSchema = z.enum(SHIFT_KINDS);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");

/**
 * A read of one person's roster data: the employee must exist in this tenant (the tenant-scoped client) and be inside the
 * caller's `attendance:read` scope, else 404 (never 403).
 */
const assertVisible = async (ctx: ShiftContext, employeeId: string): Promise<void> => {
  const notFound = new AppError(404, "NOT_FOUND", "Employee not found", "employeeId");
  const employee = await tenantPrisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } });
  if (!employee) throw notFound;
  const visible = await resolveVisibleEmployeeIds(ctx.access, "attendance:read");
  if (visible && !visible.includes(employeeId)) throw notFound;
};

// ─── Shifts, versions, rotations and defaults (`shift:manage`) ───────────────────────────────────

shiftsRouter.get("/", manageShifts(async (req, res) => {
  const query = parseQuery(z.object({ q: z.string().optional(), kind: ShiftKindSchema.optional(), status: shiftStatusSchema.shape.status.optional() }), req.query);
  res.json({ items: await shifts.listShifts(ctxOf(req), query) });
}));

shiftsRouter.post("/", manageShifts(async (req, res) => {
  res.status(201).json(await shifts.createShift(ctxOf(req), req.body));
}));

// Rotations and defaults are declared before `/:id`, so their paths are never read as a shift id.
shiftsRouter.get("/rotations", manageShifts(async (_req, res) => {
  res.json({ items: await rotations.listRotations() });
}));

shiftsRouter.post("/rotations", manageShifts(async (req, res) => {
  res.status(201).json(await rotations.createRotation(ctxOf(req), req.body));
}));

shiftsRouter.get("/rotations/:id", manageShifts(async (req, res) => {
  res.json(await rotations.getRotation(id(req)));
}));

shiftsRouter.patch("/rotations/:id", manageShifts(async (req, res) => {
  res.json(await rotations.updateRotation(ctxOf(req), id(req), req.body));
}));

shiftsRouter.post("/rotations/:id/publish", manageShifts(async (req, res) => {
  res.json(await rotations.publishRotation(ctxOf(req), id(req)));
}));

shiftsRouter.delete("/rotations/:id", manageShifts(async (req, res) => {
  await rotations.deleteRotationDraft(ctxOf(req), id(req));
  res.status(204).end();
}));

shiftsRouter.get("/defaults", manageShifts(async (req, res) => {
  res.json({ items: await defaults.listDefaults(ctxOf(req)) });
}));

shiftsRouter.put("/defaults", manageShifts(async (req, res) => {
  res.json({ items: await defaults.setDefault(ctxOf(req), req.body) });
}));

shiftsRouter.get("/defaults/history", manageShifts(async (req, res) => {
  res.json({ items: await defaults.defaultHistory(ctxOf(req)) });
}));

shiftsRouter.patch("/defaults/:id", manageShifts(async (req, res) => {
  res.json({ items: await defaults.correctDefault(ctxOf(req), id(req), req.body) });
}));

shiftsRouter.post("/defaults/:id/remove", manageShifts(async (req, res) => {
  res.json({ items: await defaults.removeDefault(ctxOf(req), id(req), req.body) });
}));

// Branch timezones (spec 49 §14): attendance dates and shift times use the branch zone, else the tenant's.
shiftsRouter.get("/branch-timezones", manageShifts(async (req, res) => {
  res.json(await branchZones.listBranchTimezones(ctxOf(req)));
}));

shiftsRouter.put("/branch-timezones/:branchId", manageShifts(async (req, res) => {
  res.json(await branchZones.setBranchTimezone(ctxOf(req), id(req, "branchId"), req.body));
}));

shiftsRouter.get("/:id", manageShifts(async (req, res) => {
  res.json(await shifts.getShift(ctxOf(req), id(req)));
}));

shiftsRouter.post("/:id/versions", manageShifts(async (req, res) => {
  res.status(201).json(await shifts.publishShiftVersion(ctxOf(req), id(req), req.body));
}));

shiftsRouter.get("/:id/history", manageShifts(async (req, res) => {
  res.json({ items: await shifts.shiftHistory(ctxOf(req), id(req)) });
}));

shiftsRouter.post("/:id/status", manageShifts(async (req, res) => {
  const body = parseQuery(shiftStatusSchema, req.body);
  res.json(await shifts.setShiftStatus(ctxOf(req), id(req), body.status));
}));

// ─── Roster (`attendance:read`, `roster:assign`) ──────────────────────────────────────────────────

export const rosterQuerySchema = z.object({
  view: z.enum(["week", "month"]).default("week"),
  date: day,
  q: z.string().trim().max(100).optional(),
  departmentId: z.string().trim().min(1).optional(),
  branchId: z.string().trim().min(1).optional(),
  shiftId: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

rosterRouter.get("/", readRoster(async (req, res) => {
  const query = parseQuery(rosterQuerySchema, req.query);
  res.json(await getRoster(ctxOf(req), { ...query, view: query.view as RosterView }));
}));

rosterRouter.get("/options", readRoster(async (req, res) => {
  res.json(await getRosterOptions(ctxOf(req)));
}));

// ─── My shift & roster (spec 49, ESS): the caller's own schedule. No permission: only the session's own employee. ───

/** A calendar date that exists (the format check alone accepts 2026-13-45). */
const realDay = (value: string): boolean => {
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
};

export const myRosterQuerySchema = z.object({
  view: z.enum(["week", "month"]).default("week"),
  date: day.refine(realDay, "Enter a valid date").optional(),
});

rosterRouter.get("/me", withTenantSession(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "Only an employee has a shift and roster");
  const query = parseQuery(myRosterQuerySchema, req.query);
  res.json(await getMyRoster(req.tenant!.tenantId, employeeId, { view: query.view, date: query.date ?? null }));
}));

export const assignmentTableQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  departmentId: z.string().trim().min(1).optional(),
  branchId: z.string().trim().min(1).optional(),
  shiftId: z.string().trim().min(1).optional(),
  status: z.enum(["active", "upcoming", "ended", "unassigned"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

rosterRouter.get("/assignment-table", readRoster(async (req, res) => {
  const query = parseQuery(assignmentTableQuerySchema, req.query);
  res.json(await getAssignmentTable(ctxOf(req), query));
}));

rosterRouter.get("/schedule", readRoster(async (req, res) => {
  const query = parseQuery(z.object({ employeeId: z.string().trim().min(1), date: day }), req.query);
  const ctx = ctxOf(req);
  await assertVisible(ctx, query.employeeId);
  res.json(await scheduleFor(query.employeeId, query.date));
}));

rosterRouter.get("/overrides", readRoster(async (req, res) => {
  const query = parseQuery(z.object({ employeeId: z.string().trim().min(1), from: day, to: day }), req.query);
  await assertVisible(ctxOf(req), query.employeeId);
  res.json({ items: await overrides.listOverrides(query.employeeId, query.from, query.to) });
}));

rosterRouter.get("/assignments", readRoster(async (req, res) => {
  const query = parseQuery(z.object({ employeeId: z.string().trim().min(1) }), req.query);
  const ctx = ctxOf(req);
  await assertVisible(ctx, query.employeeId);
  res.json({ items: await assignments.listAssignments(ctx, query.employeeId) });
}));

rosterRouter.post("/assignments", assignRoster(async (req, res) => {
  res.status(201).json({ items: await assignments.createAssignment(ctxOf(req), req.body) });
}));

rosterRouter.post("/assignments/:id/end", assignRoster(async (req, res) => {
  res.json({ items: await assignments.endAssignment(ctxOf(req), id(req), req.body) });
}));

rosterRouter.delete("/assignments/:id", assignRoster(async (req, res) => {
  res.json({ items: await assignments.cancelAssignment(ctxOf(req), id(req)) });
}));

rosterRouter.post("/overrides", assignRoster(async (req, res) => {
  res.status(201).json(await overrides.createOverride(ctxOf(req), req.body));
}));

rosterRouter.patch("/overrides/:id", assignRoster(async (req, res) => {
  res.json(await overrides.updateOverride(ctxOf(req), id(req), req.body));
}));

rosterRouter.delete("/overrides/:id", assignRoster(async (req, res) => {
  await overrides.deleteOverride(ctxOf(req), id(req));
  res.status(204).end();
}));

rosterRouter.post("/bulk/filter/preview", assignRoster(async (req, res) => {
  res.json(await bulk.previewFilterAssignment(ctxOf(req), req.body));
}));

rosterRouter.post("/bulk/filter/confirm", assignRoster(async (req, res) => {
  res.status(201).json(await bulk.confirmFilterAssignment(ctxOf(req), req.body));
}));

export const bulkCsvQuerySchema = z.object({
  effectiveFrom: day,
  effectiveTo: day.nullable().optional(),
  reason: z.string().trim().max(300).optional(),
  fingerprint: z.string().optional(),
});

const csvQuery = (req: Request) => {
  const query = parseQuery(bulkCsvQuerySchema, req.query);
  return { effectiveFrom: query.effectiveFrom, effectiveTo: query.effectiveTo ?? null, reason: query.reason ?? null, fingerprint: query.fingerprint ?? null };
};

rosterRouter.post("/bulk/csv/preview", csvBody, assignRoster(async (req, res) => {
  res.json(await bulk.previewCsvAssignment(ctxOf(req), csvOf(req), csvQuery(req)));
}));

rosterRouter.post("/bulk/csv/confirm", csvBody, assignRoster(async (req, res) => {
  res.status(201).json(await bulk.confirmCsvAssignment(ctxOf(req), csvOf(req), csvQuery(req)));
}));

rosterRouter.get("/bulk/template", assignRoster(async (_req, res: Response) => {
  res.status(200).type("text/csv; charset=utf-8").setHeader("Content-Disposition", 'attachment; filename="roster-assignments-template.csv"').send(bulk.bulkTemplateCsv());
}));
