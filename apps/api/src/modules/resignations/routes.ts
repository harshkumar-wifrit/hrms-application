import { Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { noticeDurationSchema } from "../../lib/policy/types/notice-period.js";
import { withTenant, withTenantSession } from "../../middleware/with-tenant.js";
import * as service from "./service.js";

export const resignationRouter = Router();
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Enter a valid date");
const context = (req: Request): service.ResignationContext => ({ tenantId: req.tenant!.tenantId,
  userId: req.tenant!.userId, access: req.tenant!.access });
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form", String(issue?.path[0] ?? ""));
};
const submission = z.object({
  category: z.enum(["career", "personal", "relocation", "health", "compensation", "other"]),
  reason: z.string().trim().min(1).max(2000),
  preferredLastWorkingDay: calendarDate.nullable().optional(),
  requestedDecision: z.enum(["none", "waiver", "buyout"]).optional(),
});
const acceptance = z.object({ agreedLastWorkingDay: calendarDate,
  adjustmentReason: z.string().trim().max(2000).nullable().optional(),
  finalDecision: z.enum(["none", "waiver", "buyout", "declined"]) });
const filters = z.object({ legalEntityId: z.string().optional(), branchId: z.string().optional(),
  departmentId: z.string().optional(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  status: z.enum(["open", "accepted"]).optional() });

resignationRouter.get("/mine", withTenantSession(async (req, res) => {
  res.json(await service.listMine(context(req)));
}));
resignationRouter.get("/preview", withTenantSession(async (req, res) => {
  const preferred = req.query.preferredLastWorkingDay ? parse(calendarDate, req.query.preferredLastWorkingDay) : null;
  res.json({ calculation: await service.previewMyNotice(context(req), preferred) });
}));
// Before `/mine/:id`, so the path is not read as a resignation id. Own record only: no permission beyond the session.
resignationRouter.get("/mine/notice-term", withTenantSession(async (req, res) => {
  res.json({ item: await service.getMyNoticeTerm(context(req)) });
}));
resignationRouter.post("/mine", withTenant(async (req, res) => {
  res.status(201).json({ item: await service.submit(parse(submission, req.body), context(req)) });
}, { permission: "resignation:submit" }));
resignationRouter.get("/mine/:id", withTenantSession(async (req, res) => {
  res.json({ item: await service.getMine(String(req.params.id), context(req)) });
}));
resignationRouter.post("/mine/:id/withdraw", withTenantSession(async (req, res) => {
  res.json({ item: await service.withdraw(String(req.params.id), context(req)) });
}));
resignationRouter.post("/mine/:id/resubmit", withTenantSession(async (req, res) => {
  res.json({ item: await service.resubmit(String(req.params.id), context(req)) });
}));
resignationRouter.get("/approval/:requestId", withTenantSession(async (req, res) => {
  res.json({ item: await service.getForApproval(String(req.params.requestId), context(req)) });
}));
resignationRouter.get("/managed", withTenant(async (req, res) => {
  res.json(await service.listManaged(context(req), parse(filters, req.query)));
}, { module: "core_hr", permission: "resignation:manage" }));
resignationRouter.get("/managed/:id", withTenant(async (req, res) => {
  res.json({ item: await service.getManaged(String(req.params.id), context(req)) });
}, { module: "core_hr", permission: "resignation:manage" }));
resignationRouter.post("/managed/:id/acceptance", withTenant(async (req, res) => {
  res.json({ item: await service.prepareAcceptance(String(req.params.id), parse(acceptance, req.body), context(req)) });
}, { module: "core_hr", permission: "resignation:manage" }));
// Contract notice is governed by `resignation:manage` (the notice-term authority), not by generic `employee:write`:
// a grant that only lets someone edit employee records does not let them change a contract term.
resignationRouter.get("/employees/:id/notice-override", withTenant(async (req, res) => {
  const item = await service.getEmployeeOverride(String(req.params.id), context(req));
  res.json({ item });
}, { module: "core_hr", permission: "resignation:manage" }));
resignationRouter.put("/employees/:id/notice-override", withTenant(async (req, res) => {
  const input = parse(z.object({ duration: noticeDurationSchema.nullable() }), req.body);
  res.json({ item: await service.updateOverride(String(req.params.id), input.duration, context(req)) });
}, { module: "core_hr", permission: "resignation:manage" }));
