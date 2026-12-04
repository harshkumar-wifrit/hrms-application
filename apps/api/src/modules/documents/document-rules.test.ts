// Spec 36: the rules a document has to pass, without a database — the upload checks both apps share, who sees and
// uploads which type, the scan's verdict, and when an expiry reminder is due.
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { cleanFilename, documentTypeCreateSchema, DOCUMENT_MAX_BYTES, documentUploadRequestSchema, uploadProblem } from "@hrms/shared";
import { buildAccess } from "../../lib/access/rbac.js";
import { EICAR_TEST_STRING } from "../../lib/storage/virus-scanner.js";
import { canSeeType, canUploadType, withoutSelf, type SensitiveAccess } from "./document-access.js";
import { dueLeadDays, displayDate } from "./document-expiry.js";
import { judgeDocument } from "./document-scan.js";
import { DEFAULT_DOCUMENT_TYPES } from "./document-type-defaults.js";

const pdf = { filename: "passport.pdf", contentType: "application/pdf", sizeBytes: 2048 };

describe("DOC-001 upload checks (uploadProblem)", () => {
  it("accepts PDF, PNG, JPG and DOCX up to 10 MB", () => {
    expect(uploadProblem(pdf)).toBeNull();
    expect(uploadProblem({ filename: "scan.PNG", contentType: "image/png", sizeBytes: 10 })).toBeNull();
    expect(uploadProblem({ filename: "photo.jpeg", contentType: "image/jpeg", sizeBytes: 10 })).toBeNull();
    expect(uploadProblem({ ...pdf, sizeBytes: DOCUMENT_MAX_BYTES })).toBeNull();
  });

  it("refuses with the reason: another type, a renamed file, an empty or too-large file", () => {
    expect(uploadProblem({ filename: "setup.exe", contentType: "application/x-msdownload", sizeBytes: 10 })).toMatch(/can't be uploaded/);
    expect(uploadProblem({ filename: "passport.exe", contentType: "application/pdf", sizeBytes: 10 })).toMatch(/doesn't match its type/);
    expect(uploadProblem({ ...pdf, sizeBytes: 0 })).toMatch(/empty/);
    expect(uploadProblem({ ...pdf, sizeBytes: DOCUMENT_MAX_BYTES + 1 })).toMatch(/larger than 10 MB/);
  });

  it("keeps only the last part of a file name, without control characters", () => {
    expect(cleanFilename("C:\\Users\\me\\Desktop\\pass\u0000port.pdf")).toBe("passport.pdf");
    expect(cleanFilename("../../etc/passwd")).toBe("passwd");
    expect(documentUploadRequestSchema.safeParse({ employeeId: "e", typeId: "t", ...pdf, filename: "/" }).success).toBe(false);
  });
});

describe("DOC-002 document types", () => {
  const base = { code: "visa", name: "Visa", isMandatory: false, requiresExpiry: true, reminderLeadDays: [15, 60, 15], sensitiveGroup: null, employeeCanView: true, employeeCanUpload: true };

  it("orders lead days largest first, each once", () => {
    const parsed = documentTypeCreateSchema.parse(base);
    expect(parsed.reminderLeadDays).toEqual([60, 15]);
  });

  it("an employee can't upload what they can't see, and never sees a sensitive type", () => {
    expect(documentTypeCreateSchema.safeParse({ ...base, employeeCanView: false }).success).toBe(false);
    expect(documentTypeCreateSchema.safeParse({ ...base, sensitiveGroup: "medical" }).success).toBe(false);
    expect(documentTypeCreateSchema.safeParse({ ...base, sensitiveGroup: "medical", employeeCanView: false, employeeCanUpload: false }).success).toBe(true);
    expect(documentTypeCreateSchema.safeParse({ ...base, code: "Has Spaces" }).success).toBe(false);
  });

  it("the defaults pass the same rules, and the two sensitive ones are medical and disciplinary", () => {
    for (const type of DEFAULT_DOCUMENT_TYPES) {
      expect(documentTypeCreateSchema.safeParse(type).success, type.code).toBe(true);
    }
    expect(DEFAULT_DOCUMENT_TYPES.filter((type) => type.sensitiveGroup).map((type) => [type.code, type.sensitiveGroup])).toEqual([
      ["medical_certificate", "medical"],
      ["disciplinary_record", "disciplinary"],
    ]);
  });
});

describe("DOC-001 per-document access rules", () => {
  const none: SensitiveAccess = { read: new Set(), write: new Set() };
  const medical: SensitiveAccess = { read: new Set(["medical"]), write: new Set(["medical"]) };
  const plain = { sensitiveGroup: null, employeeCanView: true, employeeCanUpload: false };
  const hidden = { sensitiveGroup: null, employeeCanView: false, employeeCanUpload: false };
  const sick = { sensitiveGroup: "medical" as const, employeeCanView: false, employeeCanUpload: false };

  it("as their own record only, an employee sees the employeeCanView types and uploads the employeeCanUpload ones", () => {
    const self = { broad: false, self: true };
    expect(canSeeType(self, plain, none)).toBe(true);
    expect(canSeeType(self, hidden, none)).toBe(false);
    expect(canUploadType(self, plain, none)).toBe(false);
    expect(canUploadType(self, { ...plain, employeeCanUpload: true }, none)).toBe(true);
  });

  it("HR reaching the employee sees every ordinary type", () => {
    const hr = { broad: true, self: false };
    expect(canSeeType(hr, hidden, none)).toBe(true);
    expect(canUploadType(hr, hidden, none)).toBe(true);
  });

  it("a sensitive type needs its field group, however broad the reach", () => {
    const hr = { broad: true, self: false };
    expect(canSeeType(hr, sick, none)).toBe(false);
    expect(canUploadType(hr, sick, none)).toBe(false);
    expect(canSeeType(hr, sick, medical)).toBe(true);
    expect(canUploadType(hr, sick, { read: medical.read, write: new Set() })).toBe(false);
  });

  it("no reach at all sees nothing", () => {
    expect(canSeeType({ broad: false, self: false }, plain, medical)).toBe(false);
  });

  it("withoutSelf leaves only the reach a role gives over other people", () => {
    const employeeOnly = buildAccess({
      userId: "u",
      employeeId: "e",
      assignments: [{ roleStatus: "active", grants: [{ permission: "document:view", scope: "self" }], scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null }],
    });
    expect(withoutSelf(employeeOnly, "document:view").grants.get("document:view")).toMatchObject({ scope: "none", self: false });

    const hrToo = buildAccess({
      userId: "u",
      employeeId: "e",
      assignments: [
        { roleStatus: "active", grants: [{ permission: "document:view", scope: "self" }], scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null },
        { roleStatus: "active", grants: [{ permission: "document:view", scope: "department" }], scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: "d1" },
      ],
    });
    expect(withoutSelf(hrToo, "document:view").grants.get("document:view")).toMatchObject({ scope: "department", self: false, departmentIds: ["d1"] });
  });
});

describe("the scan's verdict (judgeDocument)", () => {
  const clean = async () => ({ clean: true as const });
  const bytes = Buffer.from("%PDF-1.7\nhello\n%%EOF");

  it("a real PDF of the declared size is clean, with its checksum", async () => {
    const verdict = await judgeDocument(bytes, { contentType: "application/pdf", sizeBytes: bytes.length }, clean);
    expect(verdict).toEqual({ status: "clean", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("quarantines a size mismatch, a file that is not what it claims, and a virus", async () => {
    expect(await judgeDocument(bytes, { contentType: "application/pdf", sizeBytes: 1 }, clean)).toMatchObject({ status: "quarantined", reason: expect.stringMatching(/size/) });
    expect(await judgeDocument(bytes, { contentType: "image/png", sizeBytes: bytes.length }, clean)).toMatchObject({ status: "quarantined", reason: expect.stringMatching(/don't match/) });
    const infected = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(EICAR_TEST_STRING, "latin1")]);
    const verdict = await judgeDocument(infected, { contentType: "application/pdf", sizeBytes: infected.length }, async () => ({ clean: false, threat: "EICAR-Test-File" }));
    expect(verdict).toMatchObject({ status: "quarantined", reason: "Virus found: EICAR-Test-File" });
  });
});

describe("AU-05 reminder lead times (dueLeadDays)", () => {
  it("is due at each lead time the expiry has come within", () => {
    expect(dueLeadDays([60, 15], 61)).toEqual([]);
    expect(dueLeadDays([60, 15], 60)).toEqual([60]);
    expect(dueLeadDays([60, 15], 30)).toEqual([60]);
    expect(dueLeadDays([60, 15], 15)).toEqual([60, 15]);
    expect(dueLeadDays([60, 15], 0)).toEqual([60, 15]);
  });

  it("is never due after the expiry date, or with no lead times", () => {
    expect(dueLeadDays([60, 15], -1)).toEqual([]);
    expect(dueLeadDays([], 5)).toEqual([]);
  });

  it("shows the expiry as a calendar date, whatever the server's zone", () => {
    expect(displayDate("2026-12-28")).toBe("28 Dec 2026");
  });
});
