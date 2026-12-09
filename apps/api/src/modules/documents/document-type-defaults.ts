// What every tenant's document store starts with (spec 36, DOC-002), and the job types the store runs. No database
// client is imported here — the callers pass their own transaction — so both the platform code that creates a tenant
// and the seed can use it. The `documents` migration back-filled the same set for the tenants that already existed.
import type { Prisma } from "../../generated/prisma/client.js";

type DefaultType = Omit<Prisma.DocumentTypeCreateManyInput, "tenantId" | "id" | "createdAt" | "updatedAt" | "status">;

/**
 * Sensitive types are the employee's to neither see nor upload: only holders of the field group's permission reach
 * them. Medical follows spec 34 (HR Admin holds `field:medical` by default); disciplinary records have no default
 * holder at all — only people given a field grant by name see them (decisions-made.md, Spec 36).
 */
export const DEFAULT_DOCUMENT_TYPES: readonly DefaultType[] = [
  { code: "id_proof", name: "ID proof", isMandatory: true, requiresExpiry: false, reminderLeadDays: [60, 15], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true },
  { code: "address_proof", name: "Address proof", isMandatory: true, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true },
  { code: "education_certificate", name: "Education certificate", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true },
  { code: "regularization_evidence", name: "Attendance request evidence", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true },
  { code: "offer_letter", name: "Offer or appointment letter", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: false },
  { code: "medical_certificate", name: "Medical certificate", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: "medical", employeeCanView: false, employeeCanUpload: false },
  { code: "disciplinary_record", name: "Disciplinary record", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: "disciplinary", employeeCanView: false, employeeCanUpload: false },
];

// Structural, like recordJoin's writer: the platform transaction and the seed's client both accept it.
type TypeWriter = {
  documentType: { createMany: (args: { data: Prisma.DocumentTypeCreateManyInput[]; skipDuplicates?: boolean }) => PromiseLike<unknown> };
};

/** The default types for one tenant. A type the tenant already has (by code) is left as it is. */
export const seedDocumentTypes = async (tx: TypeWriter, tenantId: string): Promise<void> => {
  await tx.documentType.createMany({ data: DEFAULT_DOCUMENT_TYPES.map((type) => ({ ...type, tenantId })), skipDuplicates: true });
};

/** Scans one uploaded document (spec 36). Enqueued when the upload is confirmed. */
export const DOCUMENT_SCAN_JOB_TYPE = "documents.scan";

/** The daily expiry scan (AU-05). Each tenant has one schedule for it. */
export const DOCUMENT_EXPIRY_JOB_TYPE = "documents.expiry-scan";

/** The tenant's schedule row: 00:15 every day on the tenant's own clock. Written when a tenant is created. */
export const documentExpirySchedule = (tenantId: string, timezone: string) => ({
  tenantId,
  type: DOCUMENT_EXPIRY_JOB_TYPE,
  cron: "15 0 * * *",
  timezone,
});
