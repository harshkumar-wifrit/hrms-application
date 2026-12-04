import { Router } from "express";
import { mfaResetSchema } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { withPlatformAdmin } from "../../middleware/with-platform-admin.js";
import * as platformAdminService from "./service.js";

export const platformAdminsRouter = Router();

platformAdminsRouter.get(
  "/",
  withPlatformAdmin(async (_req, res) => {
    res.status(200).json({ items: await platformAdminService.listPlatformAdmins() });
  }),
);

platformAdminsRouter.post(
  "/:id/mfa/reset",
  withPlatformAdmin(async (req, res) => {
    const parsed = mfaResetSchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Give a reason for this change", "reason");
    }
    await platformAdminService.resetPlatformAdminMfa(String(req.params.id), parsed.data, req.auth!.userId);
    res.status(200).json({ ok: true });
  }),
);
