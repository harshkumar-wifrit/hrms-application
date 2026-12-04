// Spec 46 — onboarding, the joining form and module tasks.
//
//   /api/onboarding/templates…, /settings   `onboarding:configure` (Settings → Onboarding)
//   /api/onboarding/joiners…                `onboarding:manage`, reaching the joiner through its scope (Core HR → Onboarding)
//   /api/tasks                              the caller's own tasks (withTenantSession: owning a task is the authority)
//   /api/ess/joining                        the caller's own joining form — the only product routes a joiner reaches
//                                           before day one (`preJoining: "allow"`)
// Every handler runs behind withTenant / withTenantSession: the tenant comes from the verified token only, and an id in
// the URL that belongs to another tenant (or outside the caller's scope) is a 404.
import { Router, type Request } from "express";
import type { z } from "zod";
import {
  joinerListQuerySchema,
  joiningCancelSchema,
  joiningItemReturnSchema,
  joiningRescheduleSchema,
  onboardingArchiveSchema,
  onboardingDraftSchema,
  onboardingPreviewSchema,
  onboardingPublishSchema,
  onboardingSettingsSchema,
  onboardingTemplateCreateSchema,
  probationEndDateSchema,
  taskCompleteSchema,
  taskListQuerySchema,
} from "@hrms/shared";
import { z as zod } from "zod";
import { AppError } from "../../lib/errors.js";
import { withTenant, withTenantSession } from "../../middleware/with-tenant.js";
import * as form from "./joining-form-service.js";
import * as joinings from "./joining-service.js";
import * as tasks from "./task-service.js";
import * as templates from "./template-service.js";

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

const ctxOf = (req: Request) => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId, access: req.tenant!.access });
const param = (req: Request, name: string): string => String(req.params[name]);

// ─── /api/onboarding ─────────────────────────────────────────────────────────────────────────────

export const onboardingRouter = Router();

const configure = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "core_hr", permission: "onboarding:configure" });
const manage = (handler: Parameters<typeof withTenant>[0]) => withTenant(handler, { module: "core_hr", permission: "onboarding:manage" });

onboardingRouter.get(
  "/templates",
  configure(async (req, res) => {
    res.status(200).json(await templates.listTemplates(ctxOf(req)));
  }),
);

onboardingRouter.post(
  "/templates",
  configure(async (req, res) => {
    res.status(201).json({ item: await templates.createTemplate(parse(onboardingTemplateCreateSchema, req.body), ctxOf(req)) });
  }),
);

// Before `/templates/:id`, so "preview" is never read as an id.
onboardingRouter.post(
  "/templates/preview",
  configure(async (req, res) => {
    res.status(200).json(await templates.previewTemplate(parse(onboardingPreviewSchema, req.body)));
  }),
);

onboardingRouter.get(
  "/templates/:id",
  configure(async (req, res) => {
    res.status(200).json({ item: await templates.getTemplate(param(req, "id")) });
  }),
);

onboardingRouter.put(
  "/templates/:id/draft",
  configure(async (req, res) => {
    res.status(200).json({ item: await templates.saveDraft(param(req, "id"), parse(onboardingDraftSchema, req.body), ctxOf(req)) });
  }),
);

onboardingRouter.delete(
  "/templates/:id/draft",
  configure(async (req, res) => {
    res.status(200).json({ item: await templates.discardDraft(param(req, "id"), ctxOf(req)) });
  }),
);

onboardingRouter.post(
  "/templates/:id/publish",
  configure(async (req, res) => {
    const input = parse(onboardingPublishSchema, req.body);
    res.status(200).json({ item: await templates.publishDraft(param(req, "id"), input.changeReason, ctxOf(req)) });
  }),
);

onboardingRouter.post(
  "/templates/:id/archive",
  configure(async (req, res) => {
    const input = parse(onboardingArchiveSchema, req.body);
    res.status(200).json({ item: await templates.archiveTemplate(param(req, "id"), input.reason, ctxOf(req)) });
  }),
);

onboardingRouter.put(
  "/settings",
  configure(async (req, res) => {
    res.status(200).json(await templates.updateOnboardingSettings(parse(onboardingSettingsSchema, req.body), ctxOf(req)));
  }),
);

onboardingRouter.get(
  "/joiners",
  manage(async (req, res) => {
    const query = parse(joinerListQuerySchema, req.query);
    res.status(200).json(await joinings.listJoiners(query.status, ctxOf(req)));
  }),
);

onboardingRouter.get(
  "/joiners/:employeeId",
  manage(async (req, res) => {
    res.status(200).json(await joinings.getJoiner(param(req, "employeeId"), ctxOf(req)));
  }),
);

onboardingRouter.post(
  "/joiners/:employeeId/confirm",
  manage(async (req, res) => {
    res.status(200).json(await joinings.confirmJoining(param(req, "employeeId"), ctxOf(req)));
  }),
);

onboardingRouter.post(
  "/joiners/:employeeId/reschedule",
  manage(async (req, res) => {
    const input = parse(joiningRescheduleSchema, req.body);
    res.status(200).json(await joinings.rescheduleJoining(param(req, "employeeId"), input, ctxOf(req)));
  }),
);

onboardingRouter.post(
  "/joiners/:employeeId/cancel",
  manage(async (req, res) => {
    const input = parse(joiningCancelSchema, req.body);
    res.status(200).json(await joinings.cancelJoining(param(req, "employeeId"), input.reason, ctxOf(req)));
  }),
);

onboardingRouter.post(
  "/joiners/:employeeId/items/:itemKey/verify",
  manage(async (req, res) => {
    res.status(200).json(await joinings.verifyItem(param(req, "employeeId"), param(req, "itemKey"), ctxOf(req)));
  }),
);

onboardingRouter.post(
  "/joiners/:employeeId/items/:itemKey/return",
  manage(async (req, res) => {
    const input = parse(joiningItemReturnSchema, req.body);
    res.status(200).json(await joinings.returnItem(param(req, "employeeId"), param(req, "itemKey"), input.reason, ctxOf(req)));
  }),
);

onboardingRouter.put(
  "/joiners/:employeeId/probation",
  manage(async (req, res) => {
    res.status(200).json(await joinings.setProbationEndDate(param(req, "employeeId"), parse(probationEndDateSchema, req.body), ctxOf(req)));
  }),
);

// ─── /api/tasks ──────────────────────────────────────────────────────────────────────────────────

export const tasksRouter = Router();

const taskCtx = (req: Request): tasks.TaskContext => ({
  tenantId: req.tenant!.tenantId,
  userId: req.tenant!.userId,
  employeeId: req.tenant!.access.employeeId,
});

tasksRouter.get(
  "/",
  withTenantSession(async (req, res) => {
    const query = parse(taskListQuerySchema, req.query);
    res.status(200).json(await tasks.listMyTasks(query.status, taskCtx(req)));
  }),
);

tasksRouter.post(
  "/:id/complete",
  withTenantSession(async (req, res) => {
    const input = parse(taskCompleteSchema, req.body);
    res.status(200).json({ item: await tasks.completeTask(param(req, "id"), input.note, taskCtx(req)) });
  }),
);

// ─── /api/ess/joining ────────────────────────────────────────────────────────────────────────────

export const essJoiningRouter = Router();

const PRE_JOINING = { preJoining: "allow" } as const;
const joinerCtx = (req: Request): form.JoinerContext => ({ tenantId: req.tenant!.tenantId, userId: req.tenant!.userId, access: req.tenant!.access });

const joiningUploadSchema = zod.object({
  typeId: zod.string().trim().min(1, "Choose a document type").max(100),
  filename: zod.string().trim().min(1, "Choose a file").max(255),
  contentType: zod.string().trim().max(150),
  sizeBytes: zod.number().int(),
  expiresOn: zod.string().trim().nullish().transform((value) => value ?? null),
});

essJoiningRouter.get(
  "/",
  withTenantSession(async (req, res) => {
    res.status(200).json(await form.getMyJoining(joinerCtx(req)));
  }, PRE_JOINING),
);

essJoiningRouter.put(
  "/sections/:key",
  withTenantSession(async (req, res) => {
    res.status(200).json(await form.saveSection(param(req, "key"), req.body ?? {}, joinerCtx(req)));
  }, PRE_JOINING),
);

essJoiningRouter.post(
  "/items/:itemKey/submit",
  withTenantSession(async (req, res) => {
    res.status(200).json(await form.submitItem(param(req, "itemKey"), joinerCtx(req)));
  }, PRE_JOINING),
);

essJoiningRouter.post(
  "/documents/upload-url",
  withTenantSession(async (req, res) => {
    res.status(201).json(await form.requestJoiningUpload(parse(joiningUploadSchema, req.body), joinerCtx(req)));
  }, PRE_JOINING),
);

essJoiningRouter.post(
  "/documents/:id/confirm",
  withTenantSession(async (req, res) => {
    res.status(200).json({ item: await form.confirmJoiningUpload(param(req, "id"), joinerCtx(req)) });
  }, PRE_JOINING),
);
