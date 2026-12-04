import { Router } from "express";
import { AppError } from "../../lib/errors.js";
import { withPlatformAdmin } from "../../middleware/with-platform-admin.js";
import { ModuleCode } from "@hrms/shared";
import {
  createTenantSchema,
  listTenantsQuerySchema,
  toggleTenantModuleSchema,
  updateTenantModuleSchema,
} from "./schema.js";
import * as tenantsService from "./service.js";

export const tenantsRouter = Router();

tenantsRouter.get(
  "/",
  withPlatformAdmin(async (req, res) => {
    const parsed = listTenantsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid search or status filter");
    }

    const items = await tenantsService.listTenants(parsed.data);
    res.status(200).json({ items });
  }),
);

tenantsRouter.post(
  "/",
  withPlatformAdmin(async (req, res) => {
    const parsed = createTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid tenant details");
    }

    const tenant = await tenantsService.createTenant(parsed.data, req.auth!.userId);
    res.status(201).json({ ok: true, tenant: { id: tenant.id, slug: tenant.slug } });
  }),
);

const MODULE_CODES = Object.values(ModuleCode) as string[];

const parseModuleCode = (value: string | string[] | undefined): ModuleCode => {
  if (typeof value !== "string" || !MODULE_CODES.includes(value)) {
    throw new AppError(404, "NOT_FOUND", "Module not found");
  }
  return value as ModuleCode;
};

tenantsRouter.get(
  "/:id",
  withPlatformAdmin(async (req, res) => {
    const tenant = await tenantsService.getTenantDetail(String(req.params.id));
    res.status(200).json({ tenant });
  }),
);

tenantsRouter.patch(
  "/:id/modules/:moduleCode/toggle",
  withPlatformAdmin(async (req, res) => {
    const parsed = toggleTenantModuleSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", "Provide { enabled: true | false }");
    }

    await tenantsService.toggleTenantModule(
      String(req.params.id),
      parseModuleCode(req.params.moduleCode),
      parsed.data,
      req.auth!.userId,
    );
    res.status(200).json({ ok: true });
  }),
);

tenantsRouter.patch(
  "/:id/modules/:moduleCode",
  withPlatformAdmin(async (req, res) => {
    const parsed = updateTenantModuleSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid subscription details");
    }

    await tenantsService.updateTenantModule(
      String(req.params.id),
      parseModuleCode(req.params.moduleCode),
      parsed.data,
      req.auth!.userId,
    );
    res.status(200).json({ ok: true });
  }),
);
