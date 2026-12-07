// The document store (spec 36, DOC-001/002/004; PRD §13). The bytes never pass through here: an upload is a link the
// browser PUTs to, a download a link it opens within 60 seconds. This file decides who may have a link, keeps the
// row's state (awaiting_upload → pending_scan → clean | quarantined, or removed), and audits every write.
//
// Every read goes through the tenant client and is checked against the caller's grants (document-access.ts). A
// document, type or employee the caller may not see is a 404 — another tenant's id included.
import { randomUUID } from "node:crypto";
import {
  uploadProblem,
  type DocumentChecklistItem,
  type DocumentDownloadResponse,
  type DocumentItem,
  type DocumentRemoveInput,
  type DocumentSensitiveGroup,
  type DocumentStatus,
  type DocumentTypeCreateInput,
  type DocumentTypeItem,
  type DocumentTypeUpdateInput,
  type DocumentUploadRequest,
  type DocumentUploadResponse,
  type EmployeeDocumentsResponse,
  type ExpiringDocumentItem,
  type ExpiringDocumentsQuery,
  type ExpiringDocumentsResponse,
  type FieldGroup,
  type QuarantinedDocumentItem,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { enqueue } from "../../jobs/enqueue.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { addDaysToIso, daysBetweenIso, dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import type { Access } from "../../lib/access/rbac.js";
import { assertDirectoryAccess, resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { loadActiveFieldGrantGroups, SENSITIVE_READ_WINDOW_MS } from "../../lib/field-protection/field-protection.js";
import { documentStorageKey, getStorageProvider } from "../../lib/storage/storage-provider.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { canSeeType, canUploadType, reachesAtAll, reachOf, sensitiveAccessFor, type Reach, type SensitiveAccess } from "./document-access.js";
import { DOCUMENT_SCAN_JOB_TYPE } from "./document-type-defaults.js";
import { assertMayChangeEmployeeAccount } from "../../lib/access/target-protection.js";

export type DocumentContext = { tenantId: string; actorUserId: string; access: Access };

/** How long an upload link writes. The scan waits for it to run out, so nothing can replace a file once scanned. */
export const UPLOAD_LINK_SECONDS = 120;
/** PRD §13 / DOC-001: a download link is short-lived. */
export const DOWNLOAD_LINK_SECONDS = 60;

const documentNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Document not found");
const employeeNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Employee not found");

// ─── Rows → items ───────────────────────────────────────────────────────────────────────────────

const TYPE_SELECT = {
  id: true,
  code: true,
  name: true,
  isMandatory: true,
  requiresExpiry: true,
  reminderLeadDays: true,
  sensitiveGroup: true,
  employeeCanView: true,
  employeeCanUpload: true,
  status: true,
} as const satisfies Prisma.DocumentTypeSelect;

type TypeRow = Prisma.DocumentTypeGetPayload<{ select: typeof TYPE_SELECT }>;

const DOCUMENT_INCLUDE = { type: { select: TYPE_SELECT } } as const satisfies Prisma.DocumentInclude;
type DocumentRow = Prisma.DocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>;

const sensitiveGroupOf = (type: Pick<TypeRow, "sensitiveGroup">): DocumentSensitiveGroup | null =>
  (type.sensitiveGroup as DocumentSensitiveGroup | null) ?? null;

const ruleOf = (type: TypeRow) => ({
  sensitiveGroup: (type.sensitiveGroup as FieldGroup | null) ?? null,
  employeeCanView: type.employeeCanView,
  employeeCanUpload: type.employeeCanUpload,
});

/** Display names of the users who uploaded, through the tenant client: the linked employee's name wins (as on User). */
const uploaderNames = async (userIds: readonly string[]): Promise<Map<string, string>> => {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const users = await tenantPrisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, employee: { select: { name: true } } },
  });
  return new Map(users.map((user) => [user.id, user.employee?.name ?? user.name ?? user.email]));
};

const toItem = (row: DocumentRow, names: ReadonlyMap<string, string>, withQuarantineReason: boolean): DocumentItem => {
  const name = names.get(row.uploadedBy);
  return {
    id: row.id,
    employeeId: row.employeeId,
    type: { id: row.type.id, code: row.type.code, name: row.type.name, sensitiveGroup: sensitiveGroupOf(row.type) },
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    status: row.status as DocumentStatus,
    ...(withQuarantineReason && row.status === "quarantined" ? { quarantineReason: row.quarantineReason } : {}),
    expiresOn: row.expiresOn ? isoDateOf(row.expiresOn) : null,
    uploadedBy: name ? { id: row.uploadedBy, name } : null,
    uploadedAt: row.uploadedAt.toISOString(),
  };
};

const tenantToday = async (db: Pick<TenantTransactionClient, "tenant">, tenantId: string): Promise<string> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  return todayInTimeZone(tenant?.timezone ?? "UTC");
};

const audit = (tx: TenantTransactionClient, ctx: DocumentContext, action: string, recordId: string, diff: AuditDiff, reason?: string) =>
  writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action, recordType: "Document", recordId, diff, reason });

// ─── Who reaches what ───────────────────────────────────────────────────────────────────────────

type EmployeeAccess = { view: Reach; upload: Reach; manage: Reach; sensitive: SensitiveAccess };

const employeeAccess = async (ctx: DocumentContext, employeeId: string): Promise<EmployeeAccess> => {
  const { access } = ctx;
  const activeGrants = await loadActiveFieldGrantGroups(tenantPrisma, access.userId);
  const [view, upload, manage, sensitive] = await Promise.all([
    reachOf(tenantPrisma, access, "document:view", employeeId),
    reachOf(tenantPrisma, access, "document:upload", employeeId),
    reachOf(tenantPrisma, access, "document:manage", employeeId),
    sensitiveAccessFor(tenantPrisma, access, activeGrants, employeeId),
  ]);
  return { view, upload, manage, sensitive };
};

/** The document if the caller may see it (its employee and its type both), else a 404. */
const loadVisibleDocument = async (ctx: DocumentContext, id: string): Promise<{ row: DocumentRow; reach: EmployeeAccess }> => {
  const row = await tenantPrisma.document.findUnique({ where: { id }, include: DOCUMENT_INCLUDE });
  if (!row) throw documentNotFound();
  const reach = await employeeAccess(ctx, row.employeeId);
  if (!canSeeType(reach.view, ruleOf(row.type), reach.sensitive)) throw documentNotFound();
  // A removed document is gone for everyone; a quarantined one exists only for the admins who look after them.
  if (row.status === "removed") throw documentNotFound();
  if (row.status === "quarantined" && !reach.manage.broad) throw documentNotFound();
  return { row, reach };
};

// ─── Document types ─────────────────────────────────────────────────────────────────────────────

const toTypeItem = (row: TypeRow & { _count: { documents: number } }): DocumentTypeItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  isMandatory: row.isMandatory,
  requiresExpiry: row.requiresExpiry,
  reminderLeadDays: [...row.reminderLeadDays].sort((a, b) => b - a),
  sensitiveGroup: sensitiveGroupOf(row),
  employeeCanView: row.employeeCanView,
  employeeCanUpload: row.employeeCanUpload,
  status: row.status,
  documentCount: row._count.documents,
});

const TYPE_WITH_COUNT = {
  ...TYPE_SELECT,
  _count: { select: { documents: { where: { status: { notIn: ["removed", "awaiting_upload"] } } } } },
} as const satisfies Prisma.DocumentTypeSelect;

export const listDocumentTypes = async (): Promise<DocumentTypeItem[]> => {
  const rows = await tenantPrisma.documentType.findMany({ select: TYPE_WITH_COUNT, orderBy: { name: "asc" } });
  return rows.map(toTypeItem);
};

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const typeValues = (input: DocumentTypeCreateInput | DocumentTypeUpdateInput) => ({
  name: input.name,
  isMandatory: input.isMandatory,
  requiresExpiry: input.requiresExpiry,
  reminderLeadDays: input.reminderLeadDays,
  sensitiveGroup: input.sensitiveGroup,
  employeeCanView: input.employeeCanView,
  employeeCanUpload: input.employeeCanUpload,
});

const typeDiff = (before: Record<string, unknown> | null, after: Record<string, unknown>): AuditDiff => {
  const diff: AuditDiff = {};
  for (const [key, value] of Object.entries(after)) {
    const from = (before?.[key] ?? null) as AuditDiff[string]["from"];
    if (JSON.stringify(from) !== JSON.stringify(value)) diff[key] = { from, to: value as AuditDiff[string]["to"] };
  }
  return diff;
};

export const createDocumentType = async (input: DocumentTypeCreateInput, ctx: DocumentContext): Promise<DocumentTypeItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const values = { code: input.code, ...typeValues(input) };
      const created = await tx.documentType.create({ data: { tenantId: ctx.tenantId, ...values }, select: TYPE_WITH_COUNT });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "document_type.create",
        recordType: "DocumentType",
        recordId: created.id,
        diff: typeDiff(null, values),
      });
      return toTypeItem(created);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(400, "VALIDATION_ERROR", "A document type with this code already exists", "code");
    throw err;
  }
};

export const updateDocumentType = async (id: string, input: DocumentTypeUpdateInput, ctx: DocumentContext): Promise<DocumentTypeItem> =>
  tenantTransaction(async (tx) => {
    const before = await tx.documentType.findUnique({ where: { id }, select: TYPE_SELECT });
    if (!before) throw new AppError(404, "NOT_FOUND", "Document type not found");
    const values = { ...typeValues(input), status: input.status };
    const diff = typeDiff({ ...before, reminderLeadDays: [...before.reminderLeadDays].sort((a, b) => b - a) }, values);
    const updated = await tx.documentType.update({ where: { id }, data: values, select: TYPE_WITH_COUNT });
    // A save that changes nothing writes nothing (as everywhere else).
    if (Object.keys(diff).length > 0) {
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: before.status !== input.status ? (input.status === "inactive" ? "document_type.deactivate" : "document_type.reactivate") : "document_type.update",
        recordType: "DocumentType",
        recordId: id,
        diff,
      });
    }
    return toTypeItem(updated);
  });

// ─── One employee's documents ───────────────────────────────────────────────────────────────────

/** What the employee's Documents tab shows this viewer: the documents, the checklist, and what they may add or remove. */
export const listEmployeeDocuments = async (employeeId: string, ctx: DocumentContext): Promise<EmployeeDocumentsResponse> => {
  const employee = await tenantPrisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } });
  if (!employee) throw employeeNotFound();
  const reach = await employeeAccess(ctx, employeeId);
  if (!reachesAtAll(reach.view)) throw employeeNotFound();

  const [types, rows] = await Promise.all([
    tenantPrisma.documentType.findMany({ select: TYPE_SELECT, orderBy: { name: "asc" } }),
    tenantPrisma.document.findMany({
      where: { employeeId, status: { in: reach.manage.broad ? ["pending_scan", "clean", "quarantined"] : ["pending_scan", "clean"] } },
      include: DOCUMENT_INCLUDE,
      orderBy: { uploadedAt: "desc" },
    }),
  ]);

  const visibleTypes = types.filter((type) => canSeeType(reach.view, ruleOf(type), reach.sensitive));
  const visibleTypeIds = new Set(visibleTypes.map((type) => type.id));
  const visibleRows = rows.filter((row) => visibleTypeIds.has(row.typeId));
  const names = await uploaderNames(visibleRows.map((row) => row.uploadedBy));

  const checklist: DocumentChecklistItem[] = visibleTypes
    .filter((type) => type.isMandatory && type.status === "active")
    .map((type) => {
      const ofType = visibleRows.filter((row) => row.typeId === type.id);
      const state = ofType.some((row) => row.status === "clean") ? "done" : ofType.some((row) => row.status === "pending_scan") ? "pending_scan" : "requested";
      return { typeId: type.id, typeName: type.name, state };
    });

  const uploadableTypes = types
    .filter((type) => type.status === "active" && canUploadType(reach.upload, ruleOf(type), reach.sensitive))
    .map((type) => ({ id: type.id, code: type.code, name: type.name, requiresExpiry: type.requiresExpiry, isMandatory: type.isMandatory }));

  return {
    items: visibleRows.map((row) => toItem(row, names, reach.manage.broad)),
    checklist,
    uploadableTypes,
    canRemove: reach.manage.broad,
  };
};

// ─── Upload ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Step one of an upload: checks the caller may add this type for this employee and that the file is allowed, records
 * the document as `awaiting_upload` and returns the link the browser PUTs the bytes to. Nothing is shown to anyone
 * until the upload is confirmed.
 */
export const requestUpload = async (input: DocumentUploadRequest, ctx: DocumentContext): Promise<DocumentUploadResponse> => {
  const employee = await tenantPrisma.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } });
  if (!employee) throw employeeNotFound();
  const reach = await employeeAccess(ctx, input.employeeId);
  if (!reachesAtAll(reach.view) && !reachesAtAll(reach.upload)) throw employeeNotFound();

  // Another tenant's type id is simply not found by the tenant client.
  const type = await tenantPrisma.documentType.findUnique({ where: { id: input.typeId }, select: TYPE_SELECT });
  const typeIsKnown = type !== null && (canSeeType(reach.view, ruleOf(type), reach.sensitive) || canUploadType(reach.upload, ruleOf(type), reach.sensitive));
  if (!type || type.status !== "active" || !typeIsKnown) {
    throw new AppError(400, "VALIDATION_ERROR", "Choose a document type", "typeId");
  }
  if (!canUploadType(reach.upload, ruleOf(type), reach.sensitive)) {
    throw new AppError(403, "FORBIDDEN", "You can't upload this type of document for this employee");
  }

  const problem = uploadProblem(input);
  if (problem) throw new AppError(400, "VALIDATION_ERROR", problem, "file");

  if (type.requiresExpiry && !input.expiresOn) throw new AppError(400, "VALIDATION_ERROR", "Enter the expiry date", "expiresOn");
  if (input.expiresOn && input.expiresOn < (await tenantToday(tenantPrisma, ctx.tenantId))) {
    throw new AppError(400, "VALIDATION_ERROR", "The expiry date has already passed", "expiresOn");
  }

  const storageKey = documentStorageKey(ctx.tenantId, input.employeeId, randomUUID());
  // Asked for before the row exists: a store that is not set up answers 503 and leaves nothing behind.
  const storage = getStorageProvider();

  const row = await tenantTransaction(async (tx) => {
    // PLT-004 / decision OWN-1: a protected administrator's record (and the owner's legacy record) is changed only by
    // someone with authority over them; a person's own documents are theirs to upload.
    if (input.employeeId !== ctx.access.employeeId) await assertMayChangeEmployeeAccount(tx, ctx, input.employeeId, "change the documents of");
    const created = await tx.document.create({
      data: {
        tenantId: ctx.tenantId,
        employeeId: input.employeeId,
        typeId: type.id,
        filename: input.filename,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        storageKey,
        status: "awaiting_upload",
        expiresOn: input.expiresOn ? dateOfIso(input.expiresOn) : null,
        uploadedBy: ctx.actorUserId,
      },
      include: DOCUMENT_INCLUDE,
    });
    await audit(tx, ctx, "document.upload", created.id, {
      employeeId: { from: null, to: input.employeeId },
      type: { from: null, to: type.code },
      filename: { from: null, to: input.filename },
      sizeBytes: { from: null, to: input.sizeBytes },
      expiresOn: { from: null, to: input.expiresOn },
      status: { from: null, to: "awaiting_upload" },
    });
    return created;
  });

  const upload = await storage.presignUpload({ key: storageKey, contentType: input.contentType, sizeBytes: input.sizeBytes, expiresInSeconds: UPLOAD_LINK_SECONDS });
  const names = await uploaderNames([row.uploadedBy]);
  return { item: toItem(row, names, false), upload };
};

/**
 * Step two: the browser says the bytes are up. Only the person who asked for the link may confirm it. The stored
 * object's size (and, where the store keeps it, its content type) must match what was asked for; then the document
 * waits for its scan, which starts once the upload link can no longer write. Confirming twice is harmless.
 */
export const confirmUpload = async (id: string, ctx: DocumentContext): Promise<DocumentItem> => {
  const row = await tenantPrisma.document.findUnique({ where: { id }, include: DOCUMENT_INCLUDE });
  if (!row || row.uploadedBy !== ctx.actorUserId) throw documentNotFound();
  const names = await uploaderNames([row.uploadedBy]);
  if (row.status === "pending_scan" || row.status === "clean") return toItem(row, names, false);
  if (row.status !== "awaiting_upload") throw documentNotFound();

  const stored = await getStorageProvider().head(row.storageKey);
  if (!stored) throw new AppError(400, "VALIDATION_ERROR", "The file didn't arrive. Upload it again.", "file");
  if (stored.sizeBytes !== row.sizeBytes || (stored.contentType !== null && stored.contentType !== row.contentType)) {
    throw new AppError(400, "VALIDATION_ERROR", "The uploaded file isn't the one that was chosen. Upload it again.", "file");
  }

  const linkClosesAt = new Date(row.uploadedAt.getTime() + UPLOAD_LINK_SECONDS * 1000);
  const updated = await tenantTransaction(async (tx) => {
    // Only the first confirm moves it on; a second one, racing, finds nothing to change.
    const moved = await tx.document.updateMany({ where: { id, status: "awaiting_upload" }, data: { status: "pending_scan" } });
    if (moved.count === 1) {
      await enqueue(tx, {
        type: DOCUMENT_SCAN_JOB_TYPE,
        payload: { documentId: id },
        tenantId: ctx.tenantId,
        runAt: new Date(Math.max(Date.now(), linkClosesAt.getTime())),
        idempotencyKey: `${DOCUMENT_SCAN_JOB_TYPE}:${id}`,
      });
      await audit(tx, ctx, "document.confirm", id, { status: { from: "awaiting_upload", to: "pending_scan" } });
    }
    return tx.document.findUniqueOrThrow({ where: { id }, include: DOCUMENT_INCLUDE });
  });
  return toItem(updated, names, false);
};

// ─── Download ───────────────────────────────────────────────────────────────────────────────────

/** A plain document's `document.view` row is written at most once per viewer per document in this window. */
export const DOCUMENT_VIEW_WINDOW_MS = SENSITIVE_READ_WINDOW_MS;

export const documentViewThrottleKey = (actorUserId: string, documentId: string): string => `${actorUserId}:Document:${documentId}:view`;

/**
 * A link valid for 60 seconds, issued only for a clean document the caller may see at this moment. The `document.view`
 * row is committed first — always for a sensitive type, at most once per ten minutes otherwise — so a link never
 * leaves without its record.
 */
export const downloadDocument = async (id: string, ctx: DocumentContext): Promise<DocumentDownloadResponse> => {
  const { row } = await loadVisibleDocument(ctx, id);
  if (row.status === "pending_scan") throw new AppError(409, "CONFLICT", "This document is still being scanned. Try again in a few minutes.");
  if (row.status === "quarantined") throw new AppError(409, "CONFLICT", "This document was quarantined and can't be downloaded.");
  if (row.status !== "clean") throw documentNotFound();

  const storage = getStorageProvider();
  const sensitive = row.type.sensitiveGroup !== null;
  const throttleKey = documentViewThrottleKey(ctx.actorUserId, id);

  await tenantTransaction(async (tx) => {
    if (!sensitive) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${throttleKey}))`;
      const recent = await tx.auditLog.findFirst({
        where: { action: "document.view", throttleKey, createdAt: { gt: new Date(Date.now() - DOCUMENT_VIEW_WINDOW_MS) } },
        select: { id: true },
      });
      if (recent) return;
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "document.view",
      recordType: "Document",
      recordId: id,
      diff: { employeeId: { from: null, to: row.employeeId }, type: { from: null, to: row.type.code } },
      ...(sensitive ? {} : { throttleKey }),
    });
  });

  return storage.presignDownload({ key: row.storageKey, filename: row.filename, contentType: row.contentType, expiresInSeconds: DOWNLOAD_LINK_SECONDS });
};

// ─── Remove ─────────────────────────────────────────────────────────────────────────────────────

/** Takes a document down with a reason. The row, its audit trail and the stored object all stay (retention: D-6). */
export const removeDocument = async (id: string, input: DocumentRemoveInput, ctx: DocumentContext): Promise<DocumentItem> => {
  const { row, reach } = await loadVisibleDocument(ctx, id);
  if (!reach.manage.broad) throw new AppError(403, "FORBIDDEN", "You can't remove documents");

  const updated = await tenantTransaction(async (tx) => {
    // PLT-004 / decision OWN-1: as for an upload, removing a document changes the record.
    if (row.employeeId !== ctx.access.employeeId) await assertMayChangeEmployeeAccount(tx, ctx, row.employeeId, "change the documents of");
    const moved = await tx.document.updateMany({
      where: { id, status: { not: "removed" } },
      data: { status: "removed", removedBy: ctx.actorUserId, removedAt: new Date(), removeReason: input.reason },
    });
    if (moved.count === 0) throw documentNotFound();
    await audit(tx, ctx, "document.remove", id, { status: { from: row.status, to: "removed" } }, input.reason);
    return tx.document.findUniqueOrThrow({ where: { id }, include: DOCUMENT_INCLUDE });
  });
  return toItem(updated, await uploaderNames([updated.uploadedBy]), false);
};

// ─── Lists across employees ─────────────────────────────────────────────────────────────────────

type EmployeeRef = { id: string; name: string; code: string };

/** Keeps the rows whose employee and type the caller may see, working each employee's access out once. */
const filterVisible = async <T extends { employeeId: string; type: TypeRow }>(ctx: DocumentContext, rows: readonly T[]): Promise<T[]> => {
  const byEmployee = new Map<string, EmployeeAccess>();
  const kept: T[] = [];
  for (const row of rows) {
    let reach = byEmployee.get(row.employeeId);
    if (!reach) {
      reach = await employeeAccess(ctx, row.employeeId);
      byEmployee.set(row.employeeId, reach);
    }
    if (canSeeType(reach.view, ruleOf(row.type), reach.sensitive)) kept.push(row);
  }
  return kept;
};

/** Quarantined documents, for the admins who look after them (`document:manage`). Never downloadable. */
export const listQuarantined = async (ctx: DocumentContext): Promise<QuarantinedDocumentItem[]> => {
  assertDirectoryAccess(ctx.access, "document:manage");
  const visible = await resolveVisibleEmployeeIds(ctx.access, "document:manage");
  const rows = await tenantPrisma.document.findMany({
    where: { status: "quarantined", ...(visible ? { employeeId: { in: visible } } : {}) },
    include: { ...DOCUMENT_INCLUDE, employee: { select: { id: true, name: true, code: true } } },
    orderBy: { uploadedAt: "desc" },
    take: 200,
  });
  const kept = await filterVisible(ctx, rows);
  const names = await uploaderNames(kept.map((row) => row.uploadedBy));
  return kept.map((row) => ({ ...toItem(row, names, true), employee: row.employee as EmployeeRef }));
};

/**
 * Documents expiring within `withinDays` of today on the tenant's calendar, already-expired ones included (RPT-O2,
 * basic): one row per employee and type — the latest clean document, so a renewed passport replaces the old one.
 */
export const listExpiring = async (query: ExpiringDocumentsQuery, ctx: DocumentContext): Promise<ExpiringDocumentsResponse> => {
  assertDirectoryAccess(ctx.access, "document:view");
  const visible = await resolveVisibleEmployeeIds(ctx.access, "document:view");
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const until = addDaysToIso(today, query.withinDays);

  const rows = await tenantPrisma.document.findMany({
    where: { status: "clean", ...(visible ? { employeeId: { in: visible } } : {}) },
    include: {
      ...DOCUMENT_INCLUDE,
      employee: { select: { id: true, name: true, code: true, status: true, manager: { select: { id: true, name: true } } } },
    },
    orderBy: { uploadedAt: "desc" },
  });

  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.employeeId}:${row.typeId}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  const candidates = [...latest.values()].filter(
    (row) => row.expiresOn !== null && isoDateOf(row.expiresOn) <= until && row.employee.status === "active",
  );
  const kept = await filterVisible(ctx, candidates);

  const items: ExpiringDocumentItem[] = kept
    .map((row) => {
      const expiresOn = isoDateOf(row.expiresOn!);
      return {
        id: row.id,
        employee: { id: row.employee.id, name: row.employee.name, code: row.employee.code },
        type: { id: row.type.id, name: row.type.name },
        expiresOn,
        daysLeft: daysBetweenIso(today, expiresOn),
        owner: row.employee.manager ? { id: row.employee.manager.id, name: row.employee.manager.name } : null,
      };
    })
    .sort((a, b) => a.daysLeft - b.daysLeft || a.employee.name.localeCompare(b.employee.name));

  return { items, withinDays: query.withinDays };
};

