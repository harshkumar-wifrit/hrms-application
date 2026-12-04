# Document Store — Encrypted Storage, Types, Expiry

## Overview

One secure place for employee documents. Files live in private object storage, are scanned before anyone can download them, are fetched only through short-lived links after an access check, and are never hard-deleted. Letters and templates (DOC-003, P1 in Phase 3) and e-signature (DOC-006, P2) are out of scope. Enables the "Documents" tab that spec 13 left disabled.

**Implements:** DOC-001, DOC-002, DOC-004 (checklist), NT-12 (document expiring), AU-05 (expiry scan), RPT-O2 (expiry list, basic), PRD §12 "Object storage", §13 "Documents", §6.4 acceptance (passport expiring in 60 days → HR and employee notified once, item on the expiry report).
**Depends on:** 34, 30, 29

## Requirements

### Schema (migration `documents`)

- `DocumentType { id, tenantId, code, name, isMandatory, requiresExpiry, reminderLeadDays Int[] (e.g. {60,15}), isSensitive, employeeCanView, employeeCanUpload, status }` unique `(tenantId, code)`. A small seeded default set per tenant (ID proof, address proof, education certificate, offer/appointment letter, medical certificate *sensitive*, disciplinary record *sensitive*) editable by `document:manage`.
- `Document { id, tenantId, employeeId, typeId, filename, contentType, sizeBytes, sha256, storageKey, status pending_scan|clean|quarantined|removed, expiresOn?, uploadedBy, uploadedAt, removedBy?, removedAt?, removeReason? }`.
- `DocumentReminder { documentId, leadDays, sentAt }` unique `(documentId, leadDays)` — "reminder sent once per lead time" (AU-05).
- RLS + scoping + audit on every write (`document.upload|view|remove`, `document_type.*`).

### Storage

- S3-compatible bucket, **private**, server-side encryption, no public ACLs, keys `tenants/{tenantId}/employees/{employeeId}/{uuid}`. `StorageProvider` interface with an S3 implementation (AWS SDK v3 `client-s3` + `s3-request-presigner`, pinned) and a local-disk implementation for dev/test. Env: `S3_BUCKET`, `S3_REGION`, credentials via the platform's secret store. **Region follows the India-residency answer (Q-8).**
- **Upload:** `POST /documents/upload-url` validates type/size (allow-list: pdf, png, jpg, docx; default max 10 MB; rejected with the reason) and returns a presigned PUT; `POST /documents/:id/confirm` records it as `pending_scan` and enqueues the scan job. Content type and size are re-checked server-side after upload.
- **Scan:** a `VirusScanner` adapter (ClamAV or a vendor; `NoopScanner` is allowed **only** when `NODE_ENV !== "production"`) runs in a job. Clean → `clean`; infected or scan error after retries → `quarantined` (invisible to users, listed for admins). **A file is never downloadable while `pending_scan`.**
- **Download:** `GET /documents/:id/download` checks access **at request time**, then returns a presigned GET valid **60 seconds**, and writes `document.view` (always for sensitive types, throttled otherwise).
- **Remove:** marks `removed` with a required reason, keeps the audit trail and the object for the retention period (D-6, Phase 3); nothing is deleted from storage by the app.

### Access rules

- Employee: own documents of types with `employeeCanView`; may upload types with `employeeCanUpload` (DOC-004). HR roles: by scope. Manager: **no** document access. Sensitive types: `field:medical`/`field:disciplinary` holders only. Another tenant's or an unauthorised document → **404**.

### Expiry and checklist

- Daily job (AU-05): for documents with `expiresOn`, send NT-12 to the employee and HR at each configured lead time **once** (`DocumentReminder`), and surface them on **Documents → Expiring** (HR list: employee, type, expiry, days left, owner).
- Checklist (DOC-004): per employee, mandatory types with no `clean` document are listed as "requested"; the employee uploads against the item.

### UI

- Employee detail → **Documents** tab (live): list by type with status badges (pending scan / clean / quarantined only for admins), upload, download, remove, expiry dates, checklist. `/core-hr/documents` (HR): expiring list and document types admin.
- Uploads show progress, retry on failure, and a clear rejection reason; mobile camera upload works.

## Notes

- Scan latency means "uploaded" is not "available"; the UI says so.
- Checksums (`sha256`) enable duplicate-file warnings later; not built now.
- Bucket creation, encryption and the lifecycle policy are deployment tasks, documented in the spec's PR description and `coding-standards.md`.

## Testing

1. Upload flow end-to-end: rejected type/size with a reason; accepted file is `pending_scan`, then `clean` after the job; download refused until clean
2. A test-infected file (EICAR string) → `quarantined`, not downloadable, visible to admins
3. Download link works and expires after ~60 s; link for another tenant's key never issued (404)
4. Manager and unrelated roles → 404; employee sees only own `employeeCanView` types; sensitive type needs the field permission
5. Passport with `expiresOn` in 60 days and lead days {60,15} → one NT-12 to employee and HR, none on re-run; appears on the expiring list
6. Remove marks `removed`, audit row with reason, object still present
7. Mandatory type missing → shows in the employee's checklist; uploading clears it after the scan
8. `NoopScanner` refuses to start with `NODE_ENV=production`
9. All five states, 390px, light/dark
10. `npm run test`, `test:integration`, `lint`, `build` pass
