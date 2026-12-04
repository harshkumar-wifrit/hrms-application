import { Router } from "express";
import type { ZodError } from "zod";
import { deviceListQuerySchema, registerDeviceSchema, updateDeviceSchema } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { withPlatformAdmin } from "../../middleware/with-platform-admin.js";
import * as devicesService from "./service.js";

// The device registry is platform-only: a tenant must never be able to claim a serial number,
// because the serial is what resolves a punch to a tenant.
export const devicesRouter = Router();

// Names the offending field so the register/edit dialog can show the message under that input.
const validationError = (error: ZodError): AppError => {
  const issue = error.issues[0];
  return new AppError(
    400,
    "VALIDATION_ERROR",
    issue?.message ?? "Invalid device details",
    typeof issue?.path[0] === "string" ? issue.path[0] : undefined,
  );
};

devicesRouter.get(
  "/",
  withPlatformAdmin(async (req, res) => {
    // The query schema falls back per field, so a stale or hand-edited filter never fails the request.
    const result = await devicesService.listDevices(deviceListQuerySchema.parse(req.query));
    res.status(200).json(result);
  }),
);

devicesRouter.get(
  "/unknown",
  withPlatformAdmin(async (_req, res) => {
    const items = await devicesService.listUnknownSns();
    res.status(200).json({ items });
  }),
);

devicesRouter.post(
  "/",
  withPlatformAdmin(async (req, res) => {
    const parsed = registerDeviceSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const item = await devicesService.registerDevice(parsed.data, req.auth!.userId);
    res.status(201).json({ item });
  }),
);

devicesRouter.patch(
  "/:id",
  withPlatformAdmin(async (req, res) => {
    const parsed = updateDeviceSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const item = await devicesService.updateDevice(String(req.params.id), parsed.data, req.auth!.userId);
    res.status(200).json({ item });
  }),
);
