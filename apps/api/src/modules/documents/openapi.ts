import { z } from "zod";
import {
  DOCUMENT_SENSITIVE_GROUPS,
  DOCUMENT_STATUSES,
  documentRemoveSchema,
  documentTypeCreateSchema,
  documentTypeUpdateSchema,
  documentUploadRequestSchema,
  expiringDocumentsQuerySchema,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, row } from "../../openapi/common.js";

const guardFor = (permission: "document:view" | "document:upload" | "document:manage"): RouteGuard => ({ kind: "tenant", module: "core_hr", permission });
const viewGuard = guardFor("document:view");
const uploadGuard = guardFor("document:upload");
const manageGuard = guardFor("document:manage");

const calendarDay = z.string().meta({ format: "date" });
const ref = z.object({ id: z.string(), name: z.string() });
const employeeRef = z.object({ id: z.string(), name: z.string(), code: z.string() });
const sensitiveGroup = z.enum(DOCUMENT_SENSITIVE_GROUPS).nullable();

const reach =
  "A document exists for a caller only when their `document:view` reaches its employee — at `self`, only their own documents of types " +
  "marked `employeeCanView` — and, for a sensitive type, when they hold that field group (`field:medical:read`, `field:disciplinary:read`) " +
  "in full or through a field grant. Anything else, another tenant's id included, is a 404.";

const documentType = row({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  isMandatory: z.boolean(),
  requiresExpiry: z.boolean(),
  reminderLeadDays: z.array(z.number().int()),
  sensitiveGroup,
  employeeCanView: z.boolean(),
  employeeCanUpload: z.boolean(),
  status: z.enum(["active", "inactive"]),
  documentCount: z.number().int(),
});

const document = row({
  id: z.string(),
  employeeId: z.string(),
  type: z.object({ id: z.string(), code: z.string(), name: z.string(), sensitiveGroup }),
  filename: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  status: z.enum(DOCUMENT_STATUSES),
  quarantineReason: z.string().nullable().optional(),
  expiresOn: calendarDay.nullable(),
  uploadedBy: ref.nullable(),
  uploadedAt: isoTimestamp,
});

const id = { id: "The document's id" };

describeRoute({
  method: "get",
  path: "/api/documents/types",
  operationId: "documentTypes.list",
  summary: "List document types",
  description: "Every type the tenant has, active and inactive, alphabetical, with how many documents use each.",
  tag: "documents",
  guard: viewGuard,
  responses: { 200: { description: "The types.", schema: itemsOf(documentType) } },
});

describeRoute({
  method: "post",
  path: "/api/documents/types",
  operationId: "documentTypes.create",
  summary: "Add a document type",
  description:
    "`code` is unique per tenant (a duplicate is a 400 on `code`) and never changes. `reminderLeadDays` are the days before expiry at which " +
    "NT-12 goes out, once each. A sensitive type (`sensitiveGroup`) can be neither seen nor uploaded by the employee.",
  tag: "documents",
  guard: manageGuard,
  request: {
    body: documentTypeCreateSchema,
    fieldExamples: {
      code: "passport_copy",
      name: "Passport copy",
      isMandatory: true,
      requiresExpiry: true,
      sensitiveGroup: null,
      employeeCanView: true,
      employeeCanUpload: true,
    },
  },
  responses: { 201: { description: "Created.", schema: itemOf(documentType) } },
});

describeRoute({
  method: "patch",
  path: "/api/documents/types/:id",
  operationId: "documentTypes.update",
  summary: "Edit or deactivate a document type",
  description: "Everything but the code. An inactive type takes no new uploads and leaves the checklist; its documents stay.",
  tag: "documents",
  guard: manageGuard,
  request: { params: { id: "The type's id" }, body: documentTypeUpdateSchema, fieldExamples: { name: "Passport copy", isMandatory: true, requiresExpiry: true } },
  responses: { 200: { description: "Saved.", schema: itemOf(documentType) } },
});

describeRoute({
  method: "get",
  path: "/api/documents/expiring",
  operationId: "documents.expiring",
  summary: "Documents expiring soon",
  description:
    "The latest clean document of each type per active employee whose expiry date falls within `withinDays` of today on the tenant's calendar " +
    "(already expired ones included, with a negative `daysLeft`), soonest first. `owner` is the employee's reporting manager. Only employees " +
    "the caller's `document:view` reaches beyond their own record; a grant of `self` alone is a 403.",
  tag: "documents",
  guard: viewGuard,
  request: { query: expiringDocumentsQuerySchema },
  responses: {
    200: {
      description: "The list.",
      schema: z.object({
        items: z.array(row({ id: z.string(), employee: employeeRef, type: ref, expiresOn: calendarDay, daysLeft: z.number().int(), owner: ref.nullable() })),
        withinDays: z.number().int(),
      }),
    },
  },
  errors: [400],
});

describeRoute({
  method: "get",
  path: "/api/documents/quarantined",
  operationId: "documents.quarantined",
  summary: "Quarantined documents",
  description: "Documents the scan refused — infected, not the kind of file they claim to be, or unscannable — with the reason. None can be downloaded.",
  tag: "documents",
  guard: manageGuard,
  responses: { 200: { description: "Newest first, at most 200.", schema: itemsOf(document.extend({ employee: employeeRef })) } },
});

describeRoute({
  method: "get",
  path: "/api/documents/employees/:employeeId",
  operationId: "documents.listForEmployee",
  summary: "An employee's documents and checklist",
  description:
    "The documents the caller may see (pending scan and clean; quarantined ones too for `document:manage`), the mandatory types with whether " +
    "this employee has one (`requested`, `pending_scan`, `done`), the types the caller may upload for them, and whether they may remove. " +
    `An employee the caller's \`document:view\` does not reach is a 404. ${reach}`,
  tag: "documents",
  guard: viewGuard,
  request: { params: { employeeId: "The employee's id" } },
  responses: {
    200: {
      description: "The documents.",
      schema: z.object({
        items: z.array(document),
        checklist: z.array(z.object({ typeId: z.string(), typeName: z.string(), state: z.enum(["requested", "pending_scan", "done"]) })),
        uploadableTypes: z.array(z.object({ id: z.string(), code: z.string(), name: z.string(), requiresExpiry: z.boolean(), isMandatory: z.boolean() })),
        canRemove: z.boolean(),
      }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/documents/upload-url",
  operationId: "documents.requestUpload",
  summary: "Start an upload",
  description:
    "Checks the file (PDF, PNG, JPG or DOCX, at most 10 MB, the name matching the type — otherwise a 400 on `file` with the reason), the type " +
    "(a 400 on `typeId` when unknown or inactive; a 403 when the caller may not upload it for this employee: at `self` only types marked " +
    "`employeeCanUpload`, a sensitive type only with that field group's write permission) and the expiry date (required by some types, a 400 on " +
    "`expiresOn`; never in the past). Records the document as `awaiting_upload` and returns a link valid for two minutes: PUT the bytes to " +
    "`upload.url` with exactly `upload.headers`. The link writes once. A store that is not set up is a 503.",
  tag: "documents",
  guard: uploadGuard,
  request: { body: documentUploadRequestSchema },
  responses: {
    201: {
      description: "Recorded; upload the bytes, then confirm.",
      schema: z.object({
        item: document,
        upload: z.object({ method: z.literal("PUT"), url: z.string(), headers: z.record(z.string(), z.string()), expiresAt: isoTimestamp }),
      }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/documents/:id/confirm",
  operationId: "documents.confirmUpload",
  summary: "Finish an upload",
  description:
    "Only the person who started the upload may finish it (anyone else: 404). The stored file must have the size and type that were declared, " +
    "else a 400 on `file` — start again. The document is then `pending_scan`: never downloadable until the virus scan, which starts once the " +
    "upload link has closed, marks it `clean` (or `quarantined`). Confirming again changes nothing.",
  tag: "documents",
  guard: uploadGuard,
  request: { params: id },
  responses: { 200: { description: "Waiting for its scan.", schema: itemOf(document) } },
});

describeRoute({
  method: "get",
  path: "/api/documents/:id/download",
  operationId: "documents.download",
  summary: "A short-lived download link",
  description:
    `Checked at this moment, not when the page was loaded. Returns a link valid for 60 seconds. A document still being scanned, or quarantined, ` +
    `is a 409. Writes \`document.view\` to the audit log first — every time for a sensitive type, at most once in ten minutes per viewer ` +
    `otherwise. ${reach}`,
  tag: "documents",
  guard: viewGuard,
  request: { params: id },
  responses: { 200: { description: "The link.", schema: z.object({ url: z.string(), expiresAt: isoTimestamp }) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/documents/:id/remove",
  operationId: "documents.remove",
  summary: "Remove a document",
  description:
    "Marks it `removed` with the reason; it leaves every list. The audit trail and the stored file stay — the app deletes nothing from storage. " +
    `A caller whose \`document:manage\` does not reach the employee is a 403 when they can see the document. ${reach}`,
  tag: "documents",
  guard: manageGuard,
  request: { params: id, body: documentRemoveSchema },
  responses: { 200: { description: "Removed.", schema: itemOf(document) } },
});
