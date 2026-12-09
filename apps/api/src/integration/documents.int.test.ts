// Spec 36 — the document store (DOC-001, DOC-002, DOC-004, NT-12, AU-05, RPT-O2; PRD §6.4, §13), against a real
// Postgres and the local disk store: an upload end to end (refused files, the link, the scan), quarantine, the
// 60-second download link, who sees what, the expiry reminders and the expiring list, removal, and the checklist.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Role,
  type DocumentDownloadResponse,
  type DocumentItem,
  type DocumentUploadResponse,
  type EmployeeDocumentsResponse,
  type ExpiringDocumentsResponse,
  type QuarantinedDocumentItem,
} from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { getStorageProvider } from "../lib/storage/storage-provider.js";
import { EICAR_TEST_STRING } from "../lib/storage/virus-scanner.js";
import { runExpiryScan } from "../modules/documents/document-expiry.js";
import { scanDocument } from "../modules/documents/document-scan.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";
import { cleanupCreated, createEmployee, createTenant, createUser, grantRole, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

const DOCUMENTS = "/api/documents";
const PDF = (text: string): Buffer => Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`);
// The longer tests upload, scan and download several files: about twenty-five requests, which takes over the default
// 30 s at Neon latency (`test:integration:neon`). Locally the whole file runs in a few seconds.
const LONG_TEST_MS = 120_000;

describe("DOC-001 / DOC-002 / DOC-004 the document store", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;

  let admin: ApiClient; // Super Admin: every document grant, no medical field grant
  let adminUser: TestUser;
  let hr: ApiClient; // HR Admin: every document grant, and field:medical
  let hrUser: TestUser;
  let manager: ApiClient; // Manager: no document grant at all
  let employee: ApiClient; // Employee: their own record
  let employeeUser: TestUser;
  let staff: Prisma.EmployeeModel; // the employee's record
  let colleague: Prisma.EmployeeModel;

  const typeId = async (code: string, tenantId = tenant.id): Promise<string> =>
    (await ownerPrisma.documentType.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code } } })).id;

  /** Asks for a link, PUTs the bytes to it (on the test server: the link names the configured API address) and confirms. */
  const upload = async (
    as: ApiClient,
    params: { employeeId: string; typeCode: string; bytes: Buffer; filename?: string; contentType?: string; expiresOn?: string | null },
  ): Promise<DocumentItem> => {
    const started = await as.post<DocumentUploadResponse>(`${DOCUMENTS}/upload-url`, {
      employeeId: params.employeeId,
      typeId: await typeId(params.typeCode),
      filename: params.filename ?? "file.pdf",
      contentType: params.contentType ?? "application/pdf",
      sizeBytes: params.bytes.length,
      expiresOn: params.expiresOn ?? null,
    });
    expect(started.status, started.text).toBe(201);
    const put = await putTo(started.body.upload.url, started.body.upload.headers, params.bytes);
    expect(put.status).toBe(200);
    const confirmed = await as.post<{ item: DocumentItem }>(`${DOCUMENTS}/${started.body.item.id}/confirm`);
    expect(confirmed.status, confirmed.text).toBe(200);
    return confirmed.body.item;
  };

  const onTestServer = (url: string): string => `${server.baseUrl}${new URL(url).pathname}`;
  const putTo = (url: string, headers: Record<string, string>, bytes: Buffer) =>
    fetch(onTestServer(url), { method: "PUT", headers, body: new Uint8Array(bytes) });

  const scan = (documentId: string, attempt = 1) => inTenant(tenant.id, () => scanDocument(documentId, { attempt, maxAttempts: 5 }));

  const uploadAndScan = async (as: ApiClient, params: Parameters<typeof upload>[1]): Promise<DocumentItem> => {
    const item = await upload(as, params);
    await scan(item.id);
    return item;
  };

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ timezone: "Asia/Kolkata" });
    other = await createTenant();
    today = todayInTimeZone("Asia/Kolkata");

    ({ user: adminUser } = await createUser(tenant, Role.TenantAdmin));
    admin = createClient(server.baseUrl, tokenFor(adminUser));
    ({ user: hrUser } = await createUser(tenant, Role.Hr));
    hr = createClient(server.baseUrl, tokenFor(hrUser));
    staff = await createEmployee(tenant, { name: "Document Holder" });
    colleague = await createEmployee(tenant, { name: "Colleague" });
    ({ user: employeeUser } = await createUser(tenant, Role.Employee, { employee: staff }));
    employee = createClient(server.baseUrl, tokenFor(employeeUser));
    const { user: managerUser } = await createUser(tenant, Role.Manager);
    manager = createClient(server.baseUrl, tokenFor(managerUser));
  });

  afterAll(async () => {
    vi.useRealTimers();
    await server?.close();
    await cleanupCreated();
  });

  // ── 1. Upload end to end ─────────────────────────────────────────────────────────────────────────
  describe("1 — upload end to end", () => {
    it("a refused type or size gives the reason, and records nothing", async () => {
      const body = { employeeId: staff.id, typeId: await typeId("education_certificate"), expiresOn: null };
      const exe = await admin.post<ErrorBody>(`${DOCUMENTS}/upload-url`, { ...body, filename: "setup.exe", contentType: "application/x-msdownload", sizeBytes: 100 });
      expect(exe.status).toBe(400);
      expect(exe.body.error).toMatchObject({ field: "file", message: expect.stringMatching(/can't be uploaded/) });

      const big = await admin.post<ErrorBody>(`${DOCUMENTS}/upload-url`, { ...body, filename: "big.pdf", contentType: "application/pdf", sizeBytes: 11 * 1024 * 1024 });
      expect(big.status).toBe(400);
      expect(big.body.error.message).toMatch(/larger than 10 MB/);

      expect(await ownerPrisma.document.count({ where: { tenantId: tenant.id, employeeId: staff.id, filename: { in: ["setup.exe", "big.pdf"] } } })).toBe(0);
    });

    it("an accepted file is pending_scan once uploaded, not downloadable, then clean after the job", async () => {
      const bytes = PDF("certificate");
      const started = await admin.post<DocumentUploadResponse>(`${DOCUMENTS}/upload-url`, {
        employeeId: staff.id,
        typeId: await typeId("education_certificate"),
        filename: "degree.pdf",
        contentType: "application/pdf",
        sizeBytes: bytes.length,
      });
      expect(started.status, started.text).toBe(201);
      expect(started.body.item.status).toBe("awaiting_upload");
      // Not listed until the upload is confirmed.
      const listed = await admin.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
      expect(listed.body.items.map((item) => item.id)).not.toContain(started.body.item.id);

      // Confirming before the bytes arrive is refused with the reason.
      const early = await admin.post<ErrorBody>(`${DOCUMENTS}/${started.body.item.id}/confirm`);
      expect(early.status).toBe(400);
      expect(early.body.error.message).toMatch(/didn't arrive/);

      // A PUT that differs from the link (another size) is refused by the store; the real one lands; a second is refused.
      expect((await putTo(started.body.upload.url, started.body.upload.headers, PDF("other bytes, other size"))).status).toBe(403);
      expect((await putTo(started.body.upload.url, started.body.upload.headers, bytes)).status).toBe(200);
      expect((await putTo(started.body.upload.url, started.body.upload.headers, bytes)).status).toBe(412);

      const confirmed = await admin.post<{ item: DocumentItem }>(`${DOCUMENTS}/${started.body.item.id}/confirm`);
      expect(confirmed.body.item.status).toBe("pending_scan");
      // The scan waits until the upload link has closed.
      const row = await ownerPrisma.document.findUniqueOrThrow({ where: { id: started.body.item.id } });
      const job = await ownerPrisma.job.findFirstOrThrow({ where: { tenantId: tenant.id, idempotencyKey: `${tenant.id}:documents.scan:${row.id}` } });
      expect(job.runAt.getTime()).toBeGreaterThanOrEqual(row.uploadedAt.getTime() + 120_000);

      const refused = await admin.get<ErrorBody>(`${DOCUMENTS}/${row.id}/download`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/still being scanned/);

      expect(await scan(row.id)).toMatchObject({ status: "clean" });
      const scanned = await ownerPrisma.document.findUniqueOrThrow({ where: { id: row.id } });
      expect(scanned).toMatchObject({ status: "clean", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
      // A rerun of the job changes nothing.
      expect(await scan(row.id)).toBeNull();

      const link = await admin.get<DocumentDownloadResponse>(`${DOCUMENTS}/${row.id}/download`);
      expect(link.status).toBe(200);
      const file = await fetch(onTestServer(link.body.url));
      expect(file.status).toBe(200);
      expect(file.headers.get("content-disposition")).toMatch(/^attachment; filename="degree.pdf"/);
      expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    });

    it("a file that is not what it claims is quarantined by the scan", async () => {
      const fake = Buffer.from("MZ this is not a PDF");
      const item = await uploadAndScan(admin, { employeeId: staff.id, typeCode: "education_certificate", bytes: fake, filename: "fake.pdf" });
      expect(await ownerPrisma.document.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ status: "quarantined", quarantineReason: expect.stringMatching(/don't match/) });
    });

    it("a scan that keeps failing quarantines the file on its last attempt", async () => {
      const item = await upload(admin, { employeeId: staff.id, typeCode: "education_certificate", bytes: PDF("lost") });
      // The stored object disappears (outside the app): every attempt fails, the last one quarantines.
      const row = await ownerPrisma.document.update({ where: { id: item.id }, data: { storageKey: `tenants/${tenant.id}/employees/${staff.id}/00000000-0000-4000-8000-000000000000` } });
      await expect(scan(row.id, 1)).rejects.toThrow();
      expect((await ownerPrisma.document.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("pending_scan");
      expect(await scan(row.id, 5)).toMatchObject({ status: "quarantined", reason: "The file could not be scanned" });
    });
  });

  // ── 2. Quarantine ────────────────────────────────────────────────────────────────────────────────
  it("2 — an EICAR test file is quarantined: not downloadable, listed for admins only", async () => {
    const infected = Buffer.concat([PDF("start"), Buffer.from(EICAR_TEST_STRING, "latin1")]);
    const item = await uploadAndScan(employee, { employeeId: staff.id, typeCode: "address_proof", bytes: infected, filename: "address.pdf" });
    const row = await ownerPrisma.document.findUniqueOrThrow({ where: { id: item.id } });
    expect(row).toMatchObject({ status: "quarantined", quarantineReason: "Virus found: EICAR-Test-File" });

    const forAdmin = await admin.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
    expect(forAdmin.body.items.find((doc) => doc.id === item.id)).toMatchObject({ status: "quarantined", quarantineReason: "Virus found: EICAR-Test-File" });
    const quarantined = await admin.get<{ items: QuarantinedDocumentItem[] }>(`${DOCUMENTS}/quarantined`);
    expect(quarantined.body.items.map((doc) => doc.id)).toContain(item.id);
    expect((await admin.get<ErrorBody>(`${DOCUMENTS}/${item.id}/download`)).status).toBe(409);

    // Invisible to the employee who uploaded it.
    const forEmployee = await employee.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
    expect(forEmployee.body.items.map((doc) => doc.id)).not.toContain(item.id);
    expect((await employee.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(404);
    // The checklist still asks for an address proof.
    expect(forEmployee.body.checklist.find((entry) => entry.typeName === "Address proof")?.state).toBe("requested");
  });

  // ── 3. The download link ─────────────────────────────────────────────────────────────────────────
  it("3 — the download link works and expires after 60 seconds; another tenant's document has no link (404)", async () => {
    const item = await uploadAndScan(admin, { employeeId: staff.id, typeCode: "offer_letter", bytes: PDF("offer"), filename: "offer.pdf" });
    const link = await admin.get<DocumentDownloadResponse>(`${DOCUMENTS}/${item.id}/download`);
    expect(link.status).toBe(200);
    expect(new Date(link.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
    expect((await fetch(onTestServer(link.body.url))).status).toBe(200);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    try {
      expect((await fetch(onTestServer(link.body.url))).status).toBe(403);
    } finally {
      vi.useRealTimers();
    }

    const foreignType = await typeId("offer_letter", other.id);
    const foreignEmployee = await createEmployee(other);
    const foreign = await ownerPrisma.document.create({
      data: {
        tenantId: other.id,
        employeeId: foreignEmployee.id,
        typeId: foreignType,
        filename: "theirs.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
        storageKey: `tenants/${other.id}/employees/${foreignEmployee.id}/11111111-1111-4111-8111-111111111111`,
        status: "clean",
        uploadedBy: "system",
      },
    });
    const refused = await admin.get<ErrorBody>(`${DOCUMENTS}/${foreign.id}/download`);
    expect(refused.status).toBe(404);
    expect(refused.text).not.toContain(foreign.storageKey);
  });

  // ── 4. Who sees what ─────────────────────────────────────────────────────────────────────────────
  describe("4 — access", () => {
    it("a role with no document grant is refused at the door; one whose grant does not reach the employee gets 404", async () => {
      const item = await uploadAndScan(admin, { employeeId: staff.id, typeCode: "offer_letter", bytes: PDF("letter"), filename: "letter.pdf" });
      // The manager holds no document permission at all: the same 403 for any id, real or not, so nothing is revealed.
      expect((await manager.get<ErrorBody>(`${DOCUMENTS}/employees/${staff.id}`)).status).toBe(403);
      expect((await manager.get<ErrorBody>(`${DOCUMENTS}/${item.id}/download`)).status).toBe(403);

      // An HR Executive limited to another department reaches neither the employee nor the document.
      const elsewhere = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Elsewhere ${tenant.marker}` } });
      const { user } = await createUser(tenant, Role.Hr, { templates: [] });
      await grantRole(tenant, user.id, "hr_executive", { scopeDepartmentId: elsewhere.id });
      const executive = createClient(server.baseUrl, tokenFor(user));
      expect((await executive.get(`${DOCUMENTS}/employees/${staff.id}`)).status).toBe(404);
      expect((await executive.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(404);
    });

    it("an employee sees only their own documents, of the types marked employeeCanView", async () => {
      const visible = await uploadAndScan(admin, { employeeId: staff.id, typeCode: "offer_letter", bytes: PDF("mine"), filename: "mine.pdf" });
      const internal = await admin.post<{ item: { id: string } }>(`${DOCUMENTS}/types`, {
        code: `internal_${tenant.marker.slice(0, 6)}`,
        name: "Internal review",
        isMandatory: false,
        requiresExpiry: false,
        reminderLeadDays: [],
        sensitiveGroup: null,
        employeeCanView: false,
        employeeCanUpload: false,
      });
      expect(internal.status, internal.text).toBe(201);
      const internalCode = (await ownerPrisma.documentType.findUniqueOrThrow({ where: { id: internal.body.item.id } })).code;
      const hidden = await uploadAndScan(admin, { employeeId: staff.id, typeCode: internalCode, bytes: PDF("hidden"), filename: "review.pdf" });

      const own = await employee.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
      expect(own.status).toBe(200);
      const ids = own.body.items.map((doc) => doc.id);
      expect(ids).toContain(visible.id);
      expect(ids).not.toContain(hidden.id);
      expect(own.body.canRemove).toBe(false);
      // Spec 54: an employee uploads regularization evidence before attaching it to a request.
      expect(own.body.uploadableTypes.map((type) => type.code).sort()).toEqual(["address_proof", "education_certificate", "id_proof", "regularization_evidence"]);
      expect((await employee.get(`${DOCUMENTS}/${hidden.id}/download`)).status).toBe(404);
      expect((await employee.get(`${DOCUMENTS}/${visible.id}/download`)).status).toBe(200);

      // A colleague's documents do not exist for them, and they cannot upload a type marked HR-only.
      expect((await employee.get(`${DOCUMENTS}/employees/${colleague.id}`)).status).toBe(404);
      const offer = await employee.post<ErrorBody>(`${DOCUMENTS}/upload-url`, {
        employeeId: staff.id,
        typeId: await typeId("offer_letter"),
        filename: "offer.pdf",
        contentType: "application/pdf",
        sizeBytes: 100,
      });
      expect(offer.status).toBe(403);
      // The directory-wide lists are not theirs.
      expect((await employee.get(`${DOCUMENTS}/expiring`)).status).toBe(403);
    });

    it("a sensitive type needs its field permission: HR Admin holds medical, Super Admin does not", async () => {
      const medicalBody = { employeeId: staff.id, typeId: await typeId("medical_certificate"), filename: "sick.pdf", contentType: "application/pdf", sizeBytes: 100 };
      expect((await admin.post<ErrorBody>(`${DOCUMENTS}/upload-url`, medicalBody)).status).toBe(400);

      const item = await uploadAndScan(hr, { employeeId: staff.id, typeCode: "medical_certificate", bytes: PDF("sick note"), filename: "sick.pdf" });
      const forHr = await hr.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
      expect(forHr.body.items.map((doc) => doc.id)).toContain(item.id);
      const forAdmin = await admin.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
      expect(forAdmin.body.items.map((doc) => doc.id)).not.toContain(item.id);
      expect((await admin.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(404);
      expect((await employee.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(404);

      // Every download of a sensitive document is on record; a plain one at most once in ten minutes.
      expect((await hr.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(200);
      expect((await hr.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "document.view", recordId: item.id } })).toBe(2);

      const plain = await uploadAndScan(admin, { employeeId: staff.id, typeCode: "offer_letter", bytes: PDF("plain"), filename: "plain.pdf" });
      await admin.get(`${DOCUMENTS}/${plain.id}/download`);
      await admin.get(`${DOCUMENTS}/${plain.id}/download`);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "document.view", recordId: plain.id } })).toBe(1);
    });

    it("a disciplinary record has no default holder: only a field grant by name opens it", async () => {
      const row = await ownerPrisma.document.create({
        data: {
          tenantId: tenant.id,
          employeeId: staff.id,
          typeId: await typeId("disciplinary_record"),
          filename: "warning.pdf",
          contentType: "application/pdf",
          sizeBytes: 10,
          storageKey: `tenants/${tenant.id}/employees/${staff.id}/22222222-2222-4222-8222-222222222222`,
          status: "clean",
          uploadedBy: hrUser.id,
        },
      });
      expect((await hr.get(`${DOCUMENTS}/${row.id}/download`)).status).toBe(404);
      expect((await admin.get(`${DOCUMENTS}/${row.id}/download`)).status).toBe(404);

      await ownerPrisma.fieldGrant.create({ data: { tenantId: tenant.id, userId: hrUser.id, group: "disciplinary", reason: "Case handler", grantedBy: adminUser.id } });
      expect((await hr.get(`${DOCUMENTS}/${row.id}/download`)).status).toBe(200);
    });
  });

  // ── 5. Expiry reminders and the expiring list ────────────────────────────────────────────────────
  it("5 — a passport expiring in 60 days with lead days {60,15}: one NT-12 to the employee and HR, none on a re-run; on the expiring list", async () => {
    const expiresOn = addDaysToIso(today, 60);
    const item = await uploadAndScan(employee, { employeeId: staff.id, typeCode: "id_proof", bytes: PDF("passport"), filename: "passport.pdf", expiresOn });

    const first = await inTenant(tenant.id, () => runExpiryScan());
    expect(first.notified).toBe(1);
    const notices = await ownerPrisma.notification.findMany({ where: { tenantId: tenant.id, type: "NT-12" } });
    expect(new Set(notices.map((notice) => notice.userId))).toEqual(new Set([employeeUser.id, hrUser.id, adminUser.id]));
    expect(notices[0]!.title).toMatch(/^ID proof expires on /);
    expect(notices[0]!.body).toMatch(/Document Holder's ID proof expires on .*, in 60 days/);
    expect(await ownerPrisma.documentReminder.findMany({ where: { documentId: item.id }, select: { leadDays: true } })).toEqual([{ leadDays: 60 }]);

    const second = await inTenant(tenant.id, () => runExpiryScan());
    expect(second.notified).toBe(0);
    expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, type: "NT-12" } })).toBe(notices.length);

    const expiring = await hr.get<ExpiringDocumentsResponse>(`${DOCUMENTS}/expiring?withinDays=90`);
    expect(expiring.status).toBe(200);
    expect(expiring.body.items.find((row) => row.id === item.id)).toMatchObject({
      employee: { id: staff.id, name: "Document Holder" },
      type: { name: "ID proof" },
      expiresOn,
      daysLeft: 60,
    });
    const narrower = await hr.get<ExpiringDocumentsResponse>(`${DOCUMENTS}/expiring?withinDays=30`);
    expect(narrower.body.items.map((row) => row.id)).not.toContain(item.id);
  });

  // ── 6. Remove ────────────────────────────────────────────────────────────────────────────────────
  it("6 — remove marks it removed with an audit row and the reason; the stored object stays", async () => {
    const item = await uploadAndScan(admin, { employeeId: staff.id, typeCode: "education_certificate", bytes: PDF("to remove"), filename: "remove.pdf" });
    const noReason = await admin.post<ErrorBody>(`${DOCUMENTS}/${item.id}/remove`, { reason: "" });
    expect(noReason.status).toBe(400);
    // Removing is an admin's: the employee cannot, even for their own document.
    expect((await employee.post(`${DOCUMENTS}/${item.id}/remove`, { reason: "Mine" })).status).toBe(403);

    const removed = await admin.post<{ item: DocumentItem }>(`${DOCUMENTS}/${item.id}/remove`, { reason: "Uploaded to the wrong employee" });
    expect(removed.status, removed.text).toBe(200);
    const row = await ownerPrisma.document.findUniqueOrThrow({ where: { id: item.id } });
    expect(row).toMatchObject({ status: "removed", removedBy: adminUser.id, removeReason: "Uploaded to the wrong employee" });
    const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { tenantId: tenant.id, action: "document.remove", recordId: item.id } });
    expect(audit.reason).toBe("Uploaded to the wrong employee");
    expect(await getStorageProvider().head(row.storageKey)).not.toBeNull();

    const listed = await admin.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${staff.id}`);
    expect(listed.body.items.map((doc) => doc.id)).not.toContain(item.id);
    expect((await admin.get(`${DOCUMENTS}/${item.id}/download`)).status).toBe(404);
    expect((await admin.post(`${DOCUMENTS}/${item.id}/remove`, { reason: "Again" })).status).toBe(404);
  });

  // ── 7. The checklist ─────────────────────────────────────────────────────────────────────────────
  it("7 — a missing mandatory type is requested on the checklist; uploading clears it after the scan", async () => {
    const newcomer = await createEmployee(tenant, { name: "Newcomer" });
    const { user } = await createUser(tenant, Role.Employee, { employee: newcomer });
    const self = createClient(server.baseUrl, tokenFor(user));
    const stateOf = async (typeName: string) =>
      (await self.get<EmployeeDocumentsResponse>(`${DOCUMENTS}/employees/${newcomer.id}`)).body.checklist.find((entry) => entry.typeName === typeName)?.state;

    expect(await stateOf("ID proof")).toBe("requested");
    expect(await stateOf("Address proof")).toBe("requested");

    const item = await upload(self, { employeeId: newcomer.id, typeCode: "address_proof", bytes: PDF("utility bill"), filename: "bill.pdf" });
    expect(await stateOf("Address proof")).toBe("pending_scan");
    await scan(item.id);
    expect(await stateOf("Address proof")).toBe("done");
    expect(await stateOf("ID proof")).toBe("requested");
  });

  // ── Document types ───────────────────────────────────────────────────────────────────────────────
  it("DOC-002 every tenant starts with the default types, and editing one is audited", async () => {
    const types = await admin.get<{ items: { code: string; sensitiveGroup: string | null }[] }>(`${DOCUMENTS}/types`);
    expect(types.body.items.map((type) => type.code)).toEqual(
      expect.arrayContaining(["id_proof", "address_proof", "education_certificate", "offer_letter", "medical_certificate", "disciplinary_record"]),
    );
    const id = await typeId("education_certificate");
    const saved = await admin.patch<{ item: { reminderLeadDays: number[] } }>(`${DOCUMENTS}/types/${id}`, {
      name: "Education certificate",
      isMandatory: false,
      requiresExpiry: false,
      reminderLeadDays: [30, 90],
      sensitiveGroup: null,
      employeeCanView: true,
      employeeCanUpload: true,
      status: "active",
    });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.item.reminderLeadDays).toEqual([90, 30]);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "document_type.update", recordId: id } })).toBe(1);
    // Only `document:manage` edits types.
    expect((await employee.patch(`${DOCUMENTS}/types/${id}`, {})).status).toBe(403);
  });
});
