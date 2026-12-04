// Spec 40 — the self-service routes behind /api/self-service: an employee's requests to change their own record.
//
// All four are withTenantSession, like the approvals routes a requester uses: asking for a change to your own record is
// every employee's right (PRD §6.5), not a granted permission, and the record touched is always the caller's own —
// never one named in the URL or body. Reading one request is the requester's, or anyone the approval engine lets see
// the request behind it; anyone else gets a 404. Decisions go through /api/approvals/:id/* (the engine).
import { Router, type Request } from "express";
import type { z } from "zod";
import { profileChangeInputSchema, selfServicePhoneSchema } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { withTenantSession } from "../../middleware/with-tenant.js";
import * as changes from "./profile-change-service.js";

export const selfServiceRouter = Router();

const context = (req: Request): changes.SelfServiceContext => ({
  tenantId: req.tenant!.tenantId,
  userId: req.tenant!.userId,
  access: req.tenant!.access,
});

// First issue wins, and a path that names a form field travels with it (the nested one: `accountNumber`, not `bankAccount`).
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const named = issue?.path.filter((part): part is string => typeof part === "string");
    const field = named && named.length > 0 ? named[named.length - 1] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

selfServiceRouter.get(
  "/profile-changes",
  withTenantSession(async (req, res) => {
    res.status(200).json(await changes.listMyProfileChanges(context(req)));
  }),
);

selfServiceRouter.post(
  "/profile-changes",
  withTenantSession(async (req, res) => {
    res.status(201).json({ item: await changes.submitProfileChange(parse(profileChangeInputSchema, req.body), context(req)) });
  }),
);

selfServiceRouter.patch(
  "/phone",
  withTenantSession(async (req, res) => {
    await changes.updateMyPhone(parse(selfServicePhoneSchema, req.body), context(req));
    res.status(204).end();
  }),
);

selfServiceRouter.get(
  "/profile-changes/:id",
  withTenantSession(async (req, res) => {
    res.status(200).json({ item: await changes.getProfileChange(String(req.params.id), context(req)) });
  }),
);

selfServiceRouter.post(
  "/profile-changes/:id/resubmit",
  withTenantSession(async (req, res) => {
    res.status(200).json({ item: await changes.resubmitProfileChange(String(req.params.id), parse(profileChangeInputSchema, req.body), context(req)) });
  }),
);
