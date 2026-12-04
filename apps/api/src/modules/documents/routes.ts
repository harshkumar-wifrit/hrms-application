// The document store's routes (spec 36). Every handler runs behind withTenant, which resolved the tenant from the
// verified token only. The guard's permission is only the door: which employees and which types a caller reaches is
// decided per request in document-service.ts, and anything outside it is a 404.
import { Router, type Request, type RequestHandler } from "express";
import type { z } from "zod";
import {
  documentRemoveSchema,
  documentTypeCreateSchema,
  documentTypeUpdateSchema,
  documentUploadRequestSchema,
  expiringDocumentsQuerySchema,
} from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import type { Permission } from "../../lib/access/rbac.js";
import { withTenant } from "../../middleware/with-tenant.js";
import * as documents from "./document-service.js";

export const documentsRouter = Router();

const guard = (handler: RequestHandler, permission: Extract<Permission, `document:${string}`>): RequestHandler =>
  withTenant(handler, { module: "core_hr", permission });

const context = (req: Request): documents.DocumentContext => ({
  tenantId: req.tenant!.tenantId,
  actorUserId: req.tenant!.userId,
  access: req.tenant!.access,
});

// First issue wins, and a path that names a form field travels with it.
const parseBody = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

// ─── Document types (DOC-002) ───────────────────────────────────────────────────────────────────

documentsRouter.get(
  "/types",
  guard(async (_req, res) => {
    res.status(200).json({ items: await documents.listDocumentTypes() });
  }, "document:view"),
);

documentsRouter.post(
  "/types",
  guard(async (req, res) => {
    const item = await documents.createDocumentType(parseBody(documentTypeCreateSchema, req.body), context(req));
    res.status(201).json({ item });
  }, "document:manage"),
);

documentsRouter.patch(
  "/types/:id",
  guard(async (req, res) => {
    const item = await documents.updateDocumentType(String(req.params.id), parseBody(documentTypeUpdateSchema, req.body), context(req));
    res.status(200).json({ item });
  }, "document:manage"),
);

// ─── Lists across employees. Registered before `/:id/...` so the names are not read as ids. ─────

documentsRouter.get(
  "/expiring",
  guard(async (req, res) => {
    res.status(200).json(await documents.listExpiring(parseBody(expiringDocumentsQuerySchema, req.query), context(req)));
  }, "document:view"),
);

documentsRouter.get(
  "/quarantined",
  guard(async (req, res) => {
    res.status(200).json({ items: await documents.listQuarantined(context(req)) });
  }, "document:manage"),
);

documentsRouter.get(
  "/employees/:employeeId",
  guard(async (req, res) => {
    res.status(200).json(await documents.listEmployeeDocuments(String(req.params.employeeId), context(req)));
  }, "document:view"),
);

// ─── One document ───────────────────────────────────────────────────────────────────────────────

documentsRouter.post(
  "/upload-url",
  guard(async (req, res) => {
    res.status(201).json(await documents.requestUpload(parseBody(documentUploadRequestSchema, req.body), context(req)));
  }, "document:upload"),
);

documentsRouter.post(
  "/:id/confirm",
  guard(async (req, res) => {
    res.status(200).json({ item: await documents.confirmUpload(String(req.params.id), context(req)) });
  }, "document:upload"),
);

documentsRouter.get(
  "/:id/download",
  guard(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(200).json(await documents.downloadDocument(String(req.params.id), context(req)));
  }, "document:view"),
);

documentsRouter.post(
  "/:id/remove",
  guard(async (req, res) => {
    res.status(200).json({ item: await documents.removeDocument(String(req.params.id), parseBody(documentRemoveSchema, req.body), context(req)) });
  }, "document:manage"),
);
