import express, { Router } from "express";
import { z } from "zod";
import { can, resolvedGrant, type Access } from "../../lib/access/rbac.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { todayInTimeZone, dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { withTenant } from "../../middleware/with-tenant.js";
import { adjustLeave, adjustmentInput } from "./adjustment-service.js";
import { balanceOf } from "./ledger-service.js";
import * as imports from "../core-hr/import-service.js";

export const leaveRouter = Router();
const read = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "leave:read" });
const adjust = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "leave:adjust" });
const query = z.object({
  leaveTypeId: z.string().min(1).optional(),
  asOf: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(400, "VALIDATION_ERROR", result.error.issues[0]?.message ?? "Check the request");
  return result.data;
};
const today = async () => {
  const tenant = await tenantPrisma.tenant.findFirst({ select: { timezone: true } });
  return todayInTimeZone(tenant?.timezone ?? "UTC");
};
/**
 * Leave self-service (decision LV-SELF-1). A role template holds one scope per permission, so a role that gives
 * `leave:read` at team, department, branch or entity replaces the `self` grant its `SELF_SERVICE` block carried — a
 * Department Head whose own record sits outside the department they head would lose their own balance. Leave self-
 * service is therefore read from the grants, not the role: a user linked to an employee record who may apply for their
 * own leave (`leave:apply` at self) and holds `leave:read` at any scope reads their OWN leave record. Nothing else is
 * added: no other employee, no wider scope. An individual Deny of `leave:read` removes the permission before this runs,
 * and the organization owner has no employee record and no `leave:apply` (OWN-1).
 */
const readsOwnLeave = (access: Access): access is Access & { employeeId: string } =>
  access.employeeId !== null && !access.owner && can(access, "leave:read") !== "none" && resolvedGrant(access, "leave:apply").self;

const authorized = async (req: Parameters<Parameters<typeof withTenant>[0]>[0], employeeId: string,
  permission: "leave:read" | "attendance:read-locked" = "leave:read") => {
  // The route gate resolves individual Deny first; `readsOwnLeave` needs the permission it left.
  if (can(req.tenant!.access, permission) === "none") throw new AppError(403, "FORBIDDEN", "You do not have permission to perform this action");
  if (permission === "leave:read" && employeeId === req.tenant!.access.employeeId && readsOwnLeave(req.tenant!.access)) return;
  const allowed = await tenantTransaction((tx) => canReachEmployee(tx, req.tenant!.access, permission, employeeId));
  if (!allowed || !await tenantPrisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } }))
    throw new AppError(404, "NOT_FOUND", "Employee not found");
};
const balances = async (employeeId: string, asOf: string) => {
  const day = dateOfIso(asOf);
  if (Number.isNaN(day.getTime()) || isoDateOf(day) !== asOf) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid date", "asOf");
  const types = await tenantPrisma.leaveType.findMany({
    where: { OR: [{ status: "active" }, { ledgerEntries: { some: { employeeId } } }] },
    orderBy: { name: "asc" },
    select: { id: true, code: true, name: true, unit: true, status: true },
  });
  return Promise.all(types.map(async (type) => ({ ...type, ...(await balanceOf(employeeId, type.id, asOf)) })));
};
const history = async (employeeId: string, input: z.infer<typeof query>, window: Record<string, unknown> = {}) => {
  if (input.leaveTypeId && !await tenantPrisma.leaveType.findUnique({ where: { id: input.leaveTypeId }, select: { id: true } }))
    throw new AppError(404, "NOT_FOUND", "Leave type not found");
  const where = { employeeId, ...window, ...(input.leaveTypeId ? { leaveTypeId: input.leaveTypeId } : {}),
    ...(input.asOf ? { effectiveDate: { lte: dateOfIso(input.asOf) } } : {}) };
  const [items, total] = await Promise.all([
    tenantPrisma.leaveLedgerEntry.findMany({ where, orderBy: [{ effectiveDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      skip: (input.page - 1) * input.pageSize, take: input.pageSize,
      include: { leaveType: { select: { code: true, name: true, unit: true } } } }),
    tenantPrisma.leaveLedgerEntry.count({ where }),
  ]);
  return { items: items.map((entry) => ({ ...entry, amount: entry.amount.toFixed(2) })), total, page: input.page, pageSize: input.pageSize };
};

leaveRouter.get("/me/balances", read(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  await authorized(req, employeeId);
  const input = parse(query, req.query);
  res.json({ items: await balances(employeeId, input.asOf ?? await today()) });
}));
leaveRouter.get("/me/ledger", read(async (req, res) => {
  const employeeId = req.tenant!.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "A linked employee record is required");
  await authorized(req, employeeId);
  res.json(await history(employeeId, parse(query, req.query)));
}));
leaveRouter.get("/employees/:id/balances", read(async (req, res) => {
  const employeeId = String(req.params.id);
  await authorized(req, employeeId);
  const input = parse(query, req.query);
  res.json({ items: await balances(employeeId, input.asOf ?? await today()) });
}));
leaveRouter.get("/employees/:id/ledger", read(async (req, res) => {
  const employeeId = String(req.params.id);
  await authorized(req, employeeId);
  res.json(await history(employeeId, parse(query, req.query)));
}));
leaveRouter.post("/adjustments", adjust(async (req, res) => {
  const result = await adjustLeave(parse(adjustmentInput, req.body), req.tenant!.access, req.tenant!.userId);
  res.status(result.created ? 201 : 200).json(result);
}));
// Spec 58 / Spec 56: Payroll Admin reads ledger entries dated inside an open attendance lock period, through
// `attendance:read-locked` only. No balance totals and no adjustment path are exposed here.
const lockedRead = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "attendance", permission: "attendance:read-locked" });
const lockedQuery = query.extend({ employeeId: z.string().min(1), from: z.iso.date(), to: z.iso.date() });
leaveRouter.get("/locked/ledger", lockedRead(async (req, res) => {
  const input = parse(lockedQuery, req.query);
  if (input.from > input.to || Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`) > 92 * 86400000)
    throw new AppError(400, "VALIDATION_ERROR", "Choose at most 93 days");
  await authorized(req, input.employeeId, "attendance:read-locked");
  const from = dateOfIso(input.from);
  const to = dateOfIso(input.to);
  const locks = await tenantPrisma.periodLock.findMany({ where: { kind: "attendance", reopenedAt: null,
    periodStart: { lte: to }, periodEnd: { gte: from } }, select: { periodStart: true, periodEnd: true } });
  if (!locks.length) {
    res.json({ items: [], total: 0, page: input.page, pageSize: input.pageSize });
    return;
  }
  const windows = locks.map((lock) => ({ effectiveDate: {
    gte: lock.periodStart > from ? lock.periodStart : from, lte: lock.periodEnd < to ? lock.periodEnd : to } }));
  res.json(await history(input.employeeId, input, { OR: windows }));
}));
leaveRouter.get("/employees", read(async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const visible = await resolveVisibleEmployeeIds(req.tenant!.access, "leave:read", { includeSelf: true });
  // The caller's own record when leave self-service applies (`readsOwnLeave`), matching the by-id and /me reads.
  // The read guard above already refused an explicit individual Deny.
  const own = readsOwnLeave(req.tenant!.access) ? req.tenant!.access.employeeId : null;
  const ids = visible === null ? null : [...new Set([...visible, ...(own ? [own] : [])])];
  const items = await tenantPrisma.employee.findMany({ where: {
    ...(ids ? { id: { in: ids } } : {}),
    ...(q ? { OR: [{ code: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }] } : {}),
  }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" }, take: 100 });
  res.json({ items });
}));

const importContext = (req: Parameters<Parameters<typeof withTenant>[0]>[0]) => ({
  tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId, access: req.tenant!.access,
});
const leaveBatch = async (id: string, userId: string) => {
  const batch = await imports.getImportBatch(id);
  if (batch.kind !== "leave_opening_balance" || batch.uploadedBy !== userId) throw new AppError(404, "NOT_FOUND", "Import batch not found");
  return batch;
};
leaveRouter.get("/imports/template.csv", adjust(async (_req, res) => {
  const csv = await imports.getImportTemplate("leave_opening_balance");
  res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", 'attachment; filename="leave-opening-balance-template.csv"').send(csv);
}));
leaveRouter.post("/imports", express.raw({ type: ["text/csv", "application/csv"], limit: "5mb" }), adjust(async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new AppError(400, "VALIDATION_ERROR", "Upload a CSV file with Content-Type text/csv.");
  res.status(201).json(await imports.uploadCsv(req.body, req.get("x-file-name") ?? "leave-opening-balances.csv",
    "leave_opening_balance", { tenantId: req.tenant!.tenantId, userId: req.tenant!.userId }));
}));
leaveRouter.get("/imports/:id", adjust(async (req, res) => res.json({ item: await leaveBatch(String(req.params.id), req.tenant!.userId) })));
leaveRouter.get("/imports/:id/preview", adjust(async (req, res) => {
  const id = String(req.params.id);
  await leaveBatch(id, req.tenant!.userId);
  const result = await imports.getImportPreview(id, req.tenant!.tenantId);
  res.status(result.status === "validating" ? 202 : 200).json(result);
}));
leaveRouter.post("/imports/:id/commit", adjust(async (req, res) => {
  const id = String(req.params.id);
  const input = parse(z.strictObject({ mode: z.enum(["all_or_nothing", "partial"]).default("all_or_nothing") }), req.body);
  await leaveBatch(id, req.tenant!.userId);
  res.status(202).json(await imports.requestImportCommit(id, input.mode, importContext(req)));
}));
// The viewer is the uploader (leaveBatch), and their scope can narrow after the upload: balances are shown only for
// employees they may still adjust.
const importScope = (req: Parameters<Parameters<typeof withTenant>[0]>[0]) => resolveVisibleEmployeeIds(req.tenant!.access, "leave:adjust");
leaveRouter.get("/imports/:id/results", adjust(async (req, res) => {
  const id = String(req.params.id);
  await leaveBatch(id, req.tenant!.userId);
  res.json(await imports.getImportBatchResults(id, await importScope(req)));
}));
leaveRouter.get("/imports/:id/errors.csv", adjust(async (req, res) => {
  const id = String(req.params.id);
  await leaveBatch(id, req.tenant!.userId);
  const report = await imports.exportImportErrorsCsv(id);
  res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="${report.fileName}"`).send(report.csv);
}));
leaveRouter.get("/imports/:id/reconciliation.csv", adjust(async (req, res) => {
  const id = String(req.params.id);
  await leaveBatch(id, req.tenant!.userId);
  const report = await imports.exportImportReconciliationCsv(id, await importScope(req));
  res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="${report.fileName}"`).send(report.csv);
}));
leaveRouter.delete("/imports/:id", adjust(async (req, res) => {
  const id = String(req.params.id);
  await leaveBatch(id, req.tenant!.userId);
  res.json(await imports.cancelEmployeeImport(id, importContext(req)));
}));
