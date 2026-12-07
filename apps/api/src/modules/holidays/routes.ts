// Holiday calendars per location (spec 48). Two route groups, never mixed:
//   * HR administration, `holiday:manage` in the `attendance` module ("Attendance & Leave"; Q-3 packaging open):
//     calendars, holidays, branch and company-default assignments, publish, copy, CSV import / export / template,
//     and revoking a pick.
//   * The employee's own calendar under `/me`: a tenant session only — the employee is always the session's own
//     (`access.employeeId`), never an id from the request, so nobody can read or change another employee's picks.
// Every id in a path is looked up through the tenant-scoped client: another tenant's id is 404, never 403.
import express, { Router, type Request, type Response } from "express";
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
import { AppError } from "../../lib/errors.js";
import { withTenant, withTenantSession } from "../../middleware/with-tenant.js";
import { IMPORT_MAX_BYTES } from "../core-hr/import-csv.js";
import * as calendars from "./calendar-service.js";
import * as ess from "./ess-service.js";
import { blankTemplateCsv, exportCalendarCsv, sampleTemplateCsv, type CsvFile } from "./holiday-export.js";
import { confirmHolidayImport, previewHolidayImport } from "./holiday-import.js";
import { cancelOptionalHoliday, pickOptionalHoliday, revokeOptionalPick, type HolidayAdminContext } from "./optional-picks.js";

export const holidaysRouter = Router();

const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
  throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
};

const admin = (req: Request): HolidayAdminContext => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId, access: req.tenant!.access });
const self = (req: Request) => ess.selfContext(req.tenant!);
const id = (req: Request, name = "id"): string => String(req.params[name]);
const manage = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "holiday:manage" });
const csvBody = express.raw({ type: ["text/csv", "application/csv"], limit: IMPORT_MAX_BYTES });
const sendCsv = (res: Response, file: CsvFile): void => {
  res.status(200).type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`).send(file.csv);
};
const csvOf = (req: Request): Buffer => {
  if (!Buffer.isBuffer(req.body) || req.body.byteLength === 0) throw new AppError(400, "VALIDATION_ERROR", "Upload a CSV file with Content-Type text/csv.");
  return req.body;
};

// ─── HR administration (`holiday:manage`) ────────────────────────────────────────────────────────

holidaysRouter.get("/options", manage(async (req, res) => {
  res.json(await calendars.getHolidayOptions(admin(req)));
}));

// The import file for a year: `blank` (the header row only) or `sample` (illustrative rows dated in that year).
const templateQuery = holidayYearQuerySchema.extend({ kind: z.enum(["blank", "sample"]).default("blank") });
holidaysRouter.get("/import-template", manage(async (req, res) => {
  const { year, kind } = parse(templateQuery, req.query);
  sendCsv(res, kind === "sample" ? sampleTemplateCsv(admin(req), year) : blankTemplateCsv(admin(req), year));
}));

holidaysRouter.get("/calendars", manage(async (req, res) => {
  const { year } = parse(holidayYearQuerySchema, req.query);
  res.json(await calendars.listCalendars(admin(req), year));
}));

holidaysRouter.post("/calendars", manage(async (req, res) => {
  res.status(201).json({ item: await calendars.createCalendar(admin(req), parse(holidayCalendarCreateSchema, req.body)) });
}));

holidaysRouter.get("/calendars/:id", manage(async (req, res) => {
  res.json({ item: await calendars.getCalendar(admin(req), id(req)) });
}));

// Every holiday of a draft or published calendar in the import's columns (never employees' picks).
holidaysRouter.get("/calendars/:id/export", manage(async (req, res) => {
  sendCsv(res, await exportCalendarCsv(admin(req), id(req)));
}));

holidaysRouter.patch("/calendars/:id", manage(async (req, res) => {
  res.json({ item: await calendars.updateCalendar(admin(req), id(req), parse(holidayCalendarUpdateSchema, req.body)) });
}));

holidaysRouter.post("/calendars/:id/publish", manage(async (req, res) => {
  res.json({ item: await calendars.publishCalendar(admin(req), id(req)) });
}));

holidaysRouter.post("/calendars/:id/copy", manage(async (req, res) => {
  const result = await calendars.copyCalendar(admin(req), id(req), parse(holidayCalendarCopySchema, req.body));
  res.status(201).json({ item: result.calendar, skipped: result.skipped });
}));

holidaysRouter.post("/calendars/:id/holidays", manage(async (req, res) => {
  res.status(201).json({ item: await calendars.addHoliday(admin(req), id(req), parse(holidayCreateSchema, req.body)) });
}));

holidaysRouter.post("/calendars/:id/assignments", manage(async (req, res) => {
  res.status(201).json({ item: await calendars.assignCalendar(admin(req), id(req), parse(holidayAssignmentSchema, req.body)) });
}));

holidaysRouter.get("/calendars/:id/picks", manage(async (req, res) => {
  res.json({ items: await calendars.listFuturePicks(admin(req), id(req)) });
}));

// The calendar is looked up before the file is read, so another tenant's id is a 404 whatever was uploaded.
holidaysRouter.post("/calendars/:id/import/preview", csvBody, manage(async (req, res) => {
  await calendars.getCalendar(admin(req), id(req));
  res.json(await previewHolidayImport(admin(req), id(req), csvOf(req)));
}));

holidaysRouter.post("/calendars/:id/import/confirm", csvBody, manage(async (req, res) => {
  await calendars.getCalendar(admin(req), id(req));
  const { fingerprint } = parse(holidayImportConfirmQuerySchema, req.query);
  res.json(await confirmHolidayImport(admin(req), id(req), csvOf(req), fingerprint));
}));

holidaysRouter.patch("/holidays/:id", manage(async (req, res) => {
  res.json({ item: await calendars.updateHoliday(admin(req), id(req), parse(holidayUpdateSchema, req.body)) });
}));

holidaysRouter.delete("/holidays/:id", manage(async (req, res) => {
  await calendars.removeHoliday(admin(req), id(req));
  res.json({ ok: true });
}));

holidaysRouter.patch("/assignments/:id", manage(async (req, res) => {
  res.json({ item: await calendars.endAssignment(admin(req), id(req), parse(holidayAssignmentEndSchema, req.body)) });
}));

holidaysRouter.post("/picks/:id/revoke", manage(async (req, res) => {
  const { reason } = parse(optionalPickRevokeSchema, req.body);
  res.json({ item: await revokeOptionalPick(admin(req), id(req), reason) });
}));

// ─── The employee's own calendar (no permission: their own data only) ────────────────────────────

holidaysRouter.get("/me", withTenantSession(async (req, res) => {
  const { year } = parse(holidayYearQuerySchema, req.query);
  res.json(await ess.getMyCalendar(self(req), year));
}));

holidaysRouter.get("/me/upcoming", withTenantSession(async (req, res) => {
  const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(20).default(5) }), req.query);
  res.json({ items: await ess.getMyUpcoming(self(req), limit) });
}));

holidaysRouter.post("/me/picks", withTenantSession(async (req, res) => {
  const { holidayId } = parse(optionalPickSchema, req.body);
  res.status(201).json({ item: await pickOptionalHoliday(self(req), holidayId) });
}));

holidaysRouter.post("/me/picks/:id/cancel", withTenantSession(async (req, res) => {
  res.json({ item: await cancelOptionalHoliday(self(req), id(req)) });
}));
