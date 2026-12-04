// Employee documents (spec 36): types, Aarav's documents and checklist, expiring and quarantined documents, and the
// short-lived upload and download links. Links point at a fictional storage host and carry no real signature.
// `uploadedBy` names a user; `quarantineReason` is returned only on the quarantined list (it is absent elsewhere).
import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";
import { cuid, employeeCodeRef, employeeRef, PEOPLE, TENANT } from "./world.js";

const aarav = PEOPLE.aarav;
const STORAGE = "https://documents.hrms-platform.example";

const TYPES = {
  passport: { id: cuid("doctype:passport"), code: "passport_copy", name: "Passport copy", isMandatory: true, requiresExpiry: true, reminderLeadDays: [60, 30, 7], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true, status: "active", documentCount: 97 },
  pan: { id: cuid("doctype:pan"), code: "pan_card", name: "PAN card", isMandatory: true, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true, status: "active", documentCount: 139 },
  addressProof: { id: cuid("doctype:address"), code: "address_proof", name: "Address proof", isMandatory: true, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true, status: "active", documentCount: 118 },
  offerLetter: { id: cuid("doctype:offer"), code: "offer_letter", name: "Offer letter", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: false, status: "active", documentCount: 142 },
  medical: { id: cuid("doctype:medical"), code: "medical_certificate", name: "Medical certificate", isMandatory: false, requiresExpiry: false, reminderLeadDays: [], sensitiveGroup: "medical", employeeCanView: false, employeeCanUpload: false, status: "active", documentCount: 11 },
  visa: { id: cuid("doctype:visa"), code: "work_visa", name: "Work visa", isMandatory: false, requiresExpiry: true, reminderLeadDays: [90, 30], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true, status: "inactive", documentCount: 4 },
} as const;

const typeRef = (type: (typeof TYPES)[keyof typeof TYPES]) => ({ id: type.id, code: type.code, name: type.name, sensitiveGroup: type.sensitiveGroup });
const uploadable = (type: (typeof TYPES)[keyof typeof TYPES]) => ({ id: type.id, code: type.code, name: type.name, requiresExpiry: type.requiresExpiry, isMandatory: type.isMandatory });

const DOCS = {
  passport: { id: cuid("doc:aarav:passport"), employeeId: aarav.employeeId, type: typeRef(TYPES.passport), filename: "aarav-sharma-passport.pdf", contentType: "application/pdf", sizeBytes: 412_903, status: "clean", expiresOn: "2034-06-30", uploadedBy: { id: aarav.userId, name: aarav.name }, uploadedAt: "2026-05-05T06:12:40.000Z" },
  pan: { id: cuid("doc:aarav:pan"), employeeId: aarav.employeeId, type: typeRef(TYPES.pan), filename: "pan-card.jpg", contentType: "image/jpeg", sizeBytes: 188_221, status: "clean", expiresOn: null, uploadedBy: { id: aarav.userId, name: aarav.name }, uploadedAt: "2026-05-05T06:14:02.000Z" },
  offer: { id: cuid("doc:aarav:offer"), employeeId: aarav.employeeId, type: typeRef(TYPES.offerLetter), filename: "offer-letter-EMP-0014.pdf", contentType: "application/pdf", sizeBytes: 96_540, status: "clean", expiresOn: null, uploadedBy: { id: PEOPLE.priya.userId, name: PEOPLE.priya.name }, uploadedAt: "2026-05-04T04:40:19.000Z" },
  medical: { id: cuid("doc:aarav:medical"), employeeId: aarav.employeeId, type: typeRef(TYPES.medical), filename: "fitness-certificate.pdf", contentType: "application/pdf", sizeBytes: 74_118, status: "clean", expiresOn: null, uploadedBy: { id: PEOPLE.priya.userId, name: PEOPLE.priya.name }, uploadedAt: "2026-11-18T09:02:55.000Z" },
  addressPending: { id: cuid("doc:aarav:address"), employeeId: aarav.employeeId, type: typeRef(TYPES.addressProof), filename: "electricity-bill-nov-2026.pdf", contentType: "application/pdf", sizeBytes: 230_877, status: "pending_scan", expiresOn: null, uploadedBy: { id: aarav.userId, name: aarav.name }, uploadedAt: "2026-12-02T05:03:11.000Z" },
} as const;

export const DOCUMENT_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "documentTypes.list": {
    200: { example: { items: [TYPES.addressProof, TYPES.medical, TYPES.offerLetter, TYPES.pan, TYPES.passport, TYPES.visa] } },
  },
  "documentTypes.create": { 201: { example: { item: { ...TYPES.passport, documentCount: 0 } } } },
  "documentTypes.update": {
    200: {
      examples: {
        edited: { summary: "Reminder days changed", value: { item: { ...TYPES.passport, reminderLeadDays: [90, 30, 7] } } },
        deactivated: { summary: "Deactivated: takes no new uploads and leaves the checklist; its documents stay", value: { item: TYPES.visa } },
      },
    },
  },

  "documents.expiring": {
    200: {
      example: {
        items: [
          { id: cuid("doc:ishita:visa"), employee: employeeCodeRef("ishita"), type: { id: TYPES.visa.id, name: TYPES.visa.name }, expiresOn: "2026-11-28", daysLeft: -4, owner: employeeRef("rohan") },
          { id: cuid("doc:rohan:passport"), employee: employeeCodeRef("rohan"), type: { id: TYPES.passport.id, name: TYPES.passport.name }, expiresOn: "2026-12-20", daysLeft: 18, owner: null },
        ],
        withinDays: 30,
      },
    },
  },

  "documents.quarantined": {
    200: {
      example: {
        items: [
          {
            id: cuid("doc:ishita:quarantined"),
            employeeId: PEOPLE.ishita.employeeId,
            type: typeRef(TYPES.addressProof),
            filename: "rent-agreement.pdf",
            contentType: "application/pdf",
            sizeBytes: 1_048_201,
            status: "quarantined",
            quarantineReason: "The file's contents don't match its type",
            expiresOn: null,
            uploadedBy: { id: PEOPLE.ishita.userId, name: PEOPLE.ishita.name },
            uploadedAt: "2026-11-30T14:22:08.000Z",
            employee: employeeCodeRef("ishita"),
          },
        ],
      },
    },
  },

  "documents.listForEmployee": {
    200: {
      examples: {
        hrAdmin: {
          summary: "HR Admin (`document:manage`, `field:medical:read`): every document including the medical one, and may remove",
          value: {
            items: [DOCS.addressPending, DOCS.medical, DOCS.pan, DOCS.passport, DOCS.offer],
            checklist: [
              { typeId: TYPES.addressProof.id, typeName: TYPES.addressProof.name, state: "pending_scan" },
              { typeId: TYPES.pan.id, typeName: TYPES.pan.name, state: "done" },
              { typeId: TYPES.passport.id, typeName: TYPES.passport.name, state: "done" },
            ],
            uploadableTypes: [TYPES.addressProof, TYPES.medical, TYPES.offerLetter, TYPES.pan, TYPES.passport].map(uploadable),
            canRemove: true,
          },
        },
        employeeSelf: {
          summary: "The employee (`document:view` at `self`): only types marked `employeeCanView`, uploads only `employeeCanUpload` types",
          value: {
            items: [DOCS.addressPending, DOCS.pan, DOCS.passport, DOCS.offer],
            checklist: [
              { typeId: TYPES.addressProof.id, typeName: TYPES.addressProof.name, state: "pending_scan" },
              { typeId: TYPES.pan.id, typeName: TYPES.pan.name, state: "done" },
              { typeId: TYPES.passport.id, typeName: TYPES.passport.name, state: "done" },
            ],
            uploadableTypes: [TYPES.addressProof, TYPES.pan, TYPES.passport].map(uploadable),
            canRemove: false,
          },
        },
      },
    },
  },

  "documents.requestUpload": {
    201: {
      example: {
        item: { ...DOCS.addressPending, status: "awaiting_upload", uploadedAt: "2026-12-02T05:02:58.000Z" },
        upload: {
          method: "PUT",
          url: `${STORAGE}/tenants/${TENANT.id}/employees/${aarav.employeeId}/7c1e5a42-93b0-4f6d-8a21-5e0c9d3b6f18?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=120&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match&X-Amz-Signature=…`,
          headers: { "Content-Type": "application/pdf", "If-None-Match": "*", "x-amz-server-side-encryption": "AES256" },
          expiresAt: "2026-12-02T05:04:58.000Z",
        },
      },
    },
  },
  "documents.confirmUpload": { 200: { example: { item: DOCS.addressPending } } },
  "documents.download": {
    200: {
      example: {
        url: `${STORAGE}/tenants/${TENANT.id}/employees/${aarav.employeeId}/2b9f4c10-6e7d-4a31-b8c5-0d4e2f1a9c73?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=60&response-content-disposition=attachment%3B%20filename%3D%22aarav-sharma-passport.pdf%22&X-Amz-Signature=…`,
        expiresAt: "2026-12-02T05:06:00.000Z",
      },
    },
    409: {
      examples: {
        scanning: { summary: "Still being scanned", value: apiError("CONFLICT", "This document is still being scanned. Try again in a few minutes.") },
        quarantined: { summary: "Quarantined by the scan", value: apiError("CONFLICT", "This document was quarantined and can't be downloaded.") },
      },
    },
  },
  "documents.remove": { 200: { example: { item: { ...DOCS.offer, status: "removed" } } } },
};
