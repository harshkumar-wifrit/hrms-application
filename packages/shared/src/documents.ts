// The document store (spec 36, DOC-001/002/004): document types, an employee's documents, the upload checks both apps
// apply, and the expiring list. The web checks a file with `uploadProblem` before asking for an upload link so the
// person sees the reason at once; the API checks the same rules again, and the stored bytes once more after upload.
import { z } from "zod";
import { calendarDate, reasonSchema } from "./common.ts";

export const DOCUMENT_STATUSES = ["awaiting_upload", "pending_scan", "clean", "quarantined", "removed"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** The field groups a document type can be protected by (PRD §11). Salary, bank and identity numbers are record fields. */
export const DOCUMENT_SENSITIVE_GROUPS = ["medical", "disciplinary"] as const;
export type DocumentSensitiveGroup = (typeof DOCUMENT_SENSITIVE_GROUPS)[number];

/** What may be uploaded (PRD §13): PDF, PNG, JPEG and Word documents, each with the extensions it may carry. */
export const DOCUMENT_CONTENT_TYPES = {
  "application/pdf": { label: "PDF", extensions: [".pdf"] },
  "image/png": { label: "PNG", extensions: [".png"] },
  "image/jpeg": { label: "JPG", extensions: [".jpg", ".jpeg"] },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { label: "DOCX", extensions: [".docx"] },
} as const;
export type DocumentContentType = keyof typeof DOCUMENT_CONTENT_TYPES;

export const DOCUMENT_CONTENT_TYPE_LIST = Object.keys(DOCUMENT_CONTENT_TYPES) as DocumentContentType[];

/** For an `<input type="file" accept>`: every allowed type and extension. */
export const DOCUMENT_ACCEPT = [
  ...DOCUMENT_CONTENT_TYPE_LIST,
  ...Object.values(DOCUMENT_CONTENT_TYPES).flatMap((entry) => entry.extensions),
].join(",");

export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_FILENAME_MAX_LENGTH = 200;

export const isDocumentContentType = (value: string): value is DocumentContentType => value in DOCUMENT_CONTENT_TYPES;

const extensionOf = (filename: string): string => {
  const dot = filename.lastIndexOf(".");
  return dot < 0 ? "" : filename.slice(dot).toLowerCase();
};

/**
 * Why a file may not be uploaded, in words for the person uploading it, or null when it may. The type is decided by
 * the extension and the declared content type together, so a renamed file is refused before any upload starts.
 */
export const uploadProblem = (file: { filename: string; contentType: string; sizeBytes: number }): string | null => {
  const allowed = "PDF, PNG, JPG or DOCX";
  if (!isDocumentContentType(file.contentType)) return `This kind of file can't be uploaded. Choose a ${allowed} file.`;
  const extensions: readonly string[] = DOCUMENT_CONTENT_TYPES[file.contentType].extensions;
  if (!extensions.includes(extensionOf(file.filename))) return `The file name doesn't match its type. Choose a ${allowed} file.`;
  if (file.sizeBytes <= 0) return "This file is empty.";
  if (file.sizeBytes > DOCUMENT_MAX_BYTES) return `This file is larger than ${DOCUMENT_MAX_BYTES / (1024 * 1024)} MB.`;
  return null;
};

/** The last path part of a name as a browser or phone gave it, without control characters. */
export const cleanFilename = (name: string): string => {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"]+/g, "").trim();
  return cleaned.slice(-DOCUMENT_FILENAME_MAX_LENGTH);
};

// ─── Document types ─────────────────────────────────────────────────────────────────────────────

export const DOCUMENT_TYPE_CODE_PATTERN = /^[a-z][a-z0-9_]{1,49}$/;
export const REMINDER_LEAD_DAYS_MAX = 3650;

const leadDaysSchema = z
  .array(
    z
      .number({ message: "Enter a whole number of days" })
      .int("Enter a whole number of days")
      .min(0, "Days can't be negative")
      .max(REMINDER_LEAD_DAYS_MAX, `At most ${REMINDER_LEAD_DAYS_MAX} days`),
  )
  .max(5, "At most five reminders")
  // Largest first and each once, so the list reads like the reminders go out: 60 days before, then 15.
  .transform((days) => [...new Set(days)].sort((a, b) => b - a));

const typeFields = {
  name: z
    .string({ message: "Enter a name" })
    .trim()
    .min(2, "Enter a name")
    .max(100, "Name must be 100 characters or fewer"),
  isMandatory: z.boolean(),
  requiresExpiry: z.boolean(),
  reminderLeadDays: leadDaysSchema,
  sensitiveGroup: z.enum(DOCUMENT_SENSITIVE_GROUPS).nullable(),
  employeeCanView: z.boolean(),
  employeeCanUpload: z.boolean(),
};

// An employee who cannot see a type cannot be asked to upload it either; a sensitive type is never the employee's.
const typeRules = <T extends { employeeCanView?: boolean; employeeCanUpload?: boolean; sensitiveGroup?: DocumentSensitiveGroup | null }>(
  value: T,
  ctx: z.RefinementCtx,
): void => {
  if (value.employeeCanUpload && value.employeeCanView === false) {
    ctx.addIssue({ code: "custom", path: ["employeeCanUpload"], message: "An employee who can't see this type can't upload it" });
  }
  if (value.sensitiveGroup && (value.employeeCanView || value.employeeCanUpload)) {
    ctx.addIssue({ code: "custom", path: ["sensitiveGroup"], message: "Employees can't see or upload a sensitive type" });
  }
};

export const documentTypeCreateSchema = z
  .object({
    code: z
      .string({ message: "Enter a code" })
      .trim()
      .regex(DOCUMENT_TYPE_CODE_PATTERN, "Use 2–50 lowercase letters, digits or underscores, starting with a letter"),
    ...typeFields,
  })
  .superRefine(typeRules);
export type DocumentTypeCreateInput = z.infer<typeof documentTypeCreateSchema>;

/** Everything but the code, which never changes once documents use it. */
export const documentTypeUpdateSchema = z
  .object({ ...typeFields, status: z.enum(["active", "inactive"]) })
  .superRefine(typeRules);
export type DocumentTypeUpdateInput = z.infer<typeof documentTypeUpdateSchema>;

export type DocumentTypeItem = {
  id: string;
  code: string;
  name: string;
  isMandatory: boolean;
  requiresExpiry: boolean;
  reminderLeadDays: number[];
  sensitiveGroup: DocumentSensitiveGroup | null;
  employeeCanView: boolean;
  employeeCanUpload: boolean;
  status: "active" | "inactive";
  /** Documents of this type that are not removed. */
  documentCount: number;
};

// ─── Documents ──────────────────────────────────────────────────────────────────────────────────

export const documentUploadRequestSchema = z.object({
  employeeId: z.string({ message: "Choose an employee" }).trim().min(1, "Choose an employee").max(100),
  typeId: z.string({ message: "Choose a document type" }).trim().min(1, "Choose a document type").max(100),
  filename: z
    .string({ message: "Choose a file" })
    .transform(cleanFilename)
    .pipe(z.string().min(1, "Choose a file")),
  contentType: z.string({ message: "Choose a file" }).trim().max(150),
  sizeBytes: z.number({ message: "Choose a file" }).int(),
  expiresOn: z
    .string()
    .trim()
    .nullish()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || calendarDate.safeParse(value).success, { message: "Enter a valid date" }),
});
export type DocumentUploadRequest = z.infer<typeof documentUploadRequestSchema>;

/** Where the browser sends the bytes: one PUT to `url` with exactly these headers. */
export type DocumentUploadTarget = {
  method: "PUT";
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
};

export type DocumentUploadResponse = { item: DocumentItem; upload: DocumentUploadTarget };

export const documentRemoveSchema = z.object({ reason: reasonSchema });
export type DocumentRemoveInput = z.infer<typeof documentRemoveSchema>;

export type DocumentItem = {
  id: string;
  employeeId: string;
  type: { id: string; code: string; name: string; sensitiveGroup: DocumentSensitiveGroup | null };
  filename: string;
  contentType: string;
  sizeBytes: number;
  status: DocumentStatus;
  /** Admins only (`document:manage`), and only on a quarantined document. */
  quarantineReason?: string | null;
  expiresOn: string | null;
  uploadedBy: { id: string; name: string } | null;
  uploadedAt: string;
};

/** A mandatory type and whether this employee has it (DOC-004). */
export type DocumentChecklistItem = {
  typeId: string;
  typeName: string;
  /** `requested`: nothing uploaded yet; `pending_scan`: uploaded, not scanned yet; `done`: a clean document exists. */
  state: "requested" | "pending_scan" | "done";
};

export type EmployeeDocumentsResponse = {
  items: DocumentItem[];
  checklist: DocumentChecklistItem[];
  /** Types the viewer may upload for this employee. Empty when they may upload nothing. */
  uploadableTypes: Pick<DocumentTypeItem, "id" | "code" | "name" | "requiresExpiry" | "isMandatory">[];
  canRemove: boolean;
};

export type DocumentDownloadResponse = { url: string; expiresAt: string };

export const expiringDocumentsQuerySchema = z.object({
  withinDays: z.coerce.number().int().min(0).max(365).default(90),
});
export type ExpiringDocumentsQuery = z.infer<typeof expiringDocumentsQuerySchema>;

export type ExpiringDocumentItem = {
  id: string;
  employee: { id: string; name: string; code: string };
  type: { id: string; name: string };
  expiresOn: string;
  /** Negative once expired. */
  daysLeft: number;
  /** Who chases the renewal: the employee's reporting manager, or null when they have none. */
  owner: { id: string; name: string } | null;
};

export type ExpiringDocumentsResponse = { items: ExpiringDocumentItem[]; withinDays: number };

export type QuarantinedDocumentItem = DocumentItem & { employee: { id: string; name: string; code: string } };
