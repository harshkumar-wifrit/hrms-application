// Spec 34 — employee record v2 (EMP-001, EMP-003, EMP-005, EMP-006; PRD §11 sensitive fields), against real Postgres.
// The cross-tenant and RLS sides of the five new tables are covered by the generated sweeps (isolation / rls /
// tenant-scope); this file is the behaviour: who sees which section (absent, masked, full), encryption at rest, the
// identity hard stop, the phone/email warning, generated codes under concurrency, and independent, audited sections.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type DuplicateSuspectedDetails, type EmployeeDetail, type EmployeeListItem } from "@hrms/shared";
import {
  cleanupCreated,
  createEmployee,
  createTenant,
  createUser,
  tokenFor,
  type TestTenant,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const EMPLOYEES = "/api/core-hr/employees";

type Detail = { item: EmployeeDetail };
type DuplicateError = { error: { code: string; message: string; field?: string; details?: DuplicateSuspectedDetails } };

const put = <T>(client: ApiClient, path: string, body: unknown) => client.request<T>("PUT", path, { body });

const PAN = "ABCDE1234F";
const ACCOUNT = "501002345678";

// Each scenario signs in six people and the longer tests fill every section: about twenty requests, which takes over the
// default 30 s at Neon latency (`test:integration:neon`). Locally the whole file runs in under 20 s.
const LONG_TEST_MS = 120_000;

describe("EMP-001 / EMP-003 / EMP-005 / EMP-006 employee record v2", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  type Scenario = {
    tenant: TestTenant;
    hr: ApiClient;
    hrUserId: string;
    payroll: ApiClient;
    auditor: ApiClient;
    manager: ApiClient;
    /** The subject's own login (Employee role). */
    self: ApiClient;
    subjectId: string;
    colleagueId: string;
  };

  /** A tenant with a subject who reports to the manager and has a login of their own, and one person for each role. */
  const scenario = async (): Promise<Scenario> => {
    const tenant = await createTenant();
    const managerUser = await createUser(tenant, Role.Manager);
    const subject = await createEmployee(tenant, { name: "Priya Sharma", managerId: managerUser.employee!.id });
    const colleague = await createEmployee(tenant, { name: "Ravi Kumar" });
    const hrUser = (await createUser(tenant, Role.Hr)).user;
    const client = (user: { id: string; tenantId: string | null; role: Role }) => createClient(server.baseUrl, tokenFor(user));
    return {
      tenant,
      hr: client(hrUser),
      hrUserId: hrUser.id,
      payroll: client((await createUser(tenant, Role.Employee, { templates: ["payroll_admin"] })).user),
      auditor: client((await createUser(tenant, Role.Employee, { templates: ["auditor"] })).user),
      manager: client(managerUser.user),
      self: client((await createUser(tenant, Role.Employee, { employee: subject })).user),
      subjectId: subject.id,
      colleagueId: colleague.id,
    };
  };

  /** Fills every section of the subject: HR enters the personal data, identifiers and dependents, Payroll the bank account. */
  const fillRecord = async (s: Scenario): Promise<void> => {
    const base = `${EMPLOYEES}/${s.subjectId}`;
    const address = { line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", postalCode: "560001", country: "India" };
    const responses = [
      await put(s.hr, `${base}/personal`, { dateOfBirth: "1992-05-14", gender: "female", personalEmail: `priya-${s.tenant.marker}@mail.example`, currentAddress: address }),
      await put(s.hr, `${base}/education`, { items: [{ level: "graduate", institution: "Christ University", yearFrom: 2010, yearTo: 2013 }] }),
      await put(s.hr, `${base}/emergency-contacts`, { items: [{ name: "Anil Sharma", relationship: "Father", phone: "+91 90000 11111" }] }),
      await put(s.hr, `${base}/dependents`, { items: [{ name: "Meera Sharma", relationship: "Daughter", dateOfBirth: "2019-02-01", isMedicalRelevant: true }] }),
      await put(s.hr, `${base}/statutory-ids/pan`, { idNumber: PAN }),
      await s.payroll.post(`${base}/bank-accounts`, { accountNumber: ACCOUNT, ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Priya Sharma", effectiveFrom: "2026-04-01" }),
    ];
    for (const response of responses) expect([200, 201], response.text).toContain(response.status);
  };

  const read = async (client: ApiClient, id: string): Promise<EmployeeDetail> => {
    const response = await client.get<Detail>(`${EMPLOYEES}/${id}`);
    expect(response.status, response.text).toBe(200);
    return response.body.item;
  };

  describe("1. who sees which section", () => {
    let s: Scenario;
    beforeAll(async () => {
      s = await scenario();
      await fillRecord(s);
    }, LONG_TEST_MS);

    it("HR Admin sees the personal sections, identifiers and dependents decrypted — and bank only through a field grant", async () => {
      const detail = await read(s.hr, s.subjectId);
      expect(detail.personal).toMatchObject({ dateOfBirth: "1992-05-14", gender: "female" });
      expect(detail.education).toHaveLength(1);
      expect(detail.emergencyContacts?.[0]).toMatchObject({ name: "Anil Sharma" });
      expect(detail.dependents?.[0]).toMatchObject({ name: "Meera Sharma", dateOfBirth: "2019-02-01" });
      expect(detail.statutoryIds?.[0]).toMatchObject({ type: "pan", idNumber: PAN, last4: "234F" });
      expect("bankAccounts" in detail).toBe(false);

      // PRD "g": a logged, time-boxed grant lifts HR Admin to the full bank details.
      await ownerPrisma.fieldGrant.create({
        data: { tenantId: s.tenant.id, userId: s.hrUserId, group: "bank", reason: "Salary dispute", grantedBy: "system", expiresAt: new Date(Date.now() + 3_600_000) },
      });
      const granted = await read(s.hr, s.subjectId);
      expect(granted.bankAccounts?.[0]).toMatchObject({ accountNumber: ACCOUNT, ifsc: "HDFC0001234", isPrimary: true });
      expect(granted.fieldVisibility.bank).toBe("full");
    });

    it("every unmasked read writes a sensitive.read row against the employee, one per group", async () => {
      const rows = await ownerPrisma.auditLog.findMany({
        where: { tenantId: s.tenant.id, actorUserId: s.hrUserId, action: "sensitive.read", recordType: "Employee", recordId: s.subjectId },
      });
      const groups = rows.map((row) => (row.diff as { group: { to: string } }).group.to).sort();
      expect(groups).toEqual(["bank", "medical", "statutory_id"]);
    });

    it("Payroll Admin sees bank accounts in full but no personal sections or identifiers (a limited profile)", async () => {
      const detail = await read(s.payroll, s.subjectId);
      expect(detail.bankAccounts?.[0]?.accountNumber).toBe(ACCOUNT);
      for (const key of ["personal", "education", "emergencyContacts", "dependents", "statutoryIds"]) expect(key in detail, key).toBe(false);
      expect(detail.canEdit).toMatchObject({ bank: true, statutory: false, core: false });
    });

    it("SSP acceptance: a manager sees directory fields only — the sections are absent from the JSON, not empty", async () => {
      const response = await s.manager.get<Detail>(`${EMPLOYEES}/${s.subjectId}`);
      expect(response.status).toBe(200);
      for (const key of ["personal", "education", "emergencyContacts", "dependents", "bankAccounts", "statutoryIds"]) {
        expect(key in response.body.item, key).toBe(false);
      }
      expect(response.text).not.toContain(ACCOUNT.slice(-4));
      expect(response.text).not.toContain(PAN);
      expect(response.body.item.canEdit).toMatchObject({ core: false, bank: false, statutory: false });
    });

    it("spec 42 D3a: the Auditor sees the personal profile masked, never a value, and no education or contacts", async () => {
      const detail = await read(s.auditor, s.subjectId);
      expect(detail.personal).toEqual({
        dateOfBirth: "••••••",
        gender: null,
        personalEmail: "••••••",
        maritalStatus: null,
        nationality: null,
        fatherName: null,
        currentAddress: { line1: "••••••", line2: null, city: "••••••", state: "••••••", postalCode: "••••••", country: "••••••" },
        permanentAddress: null,
      });
      expect("education" in detail).toBe(false);
      expect("emergencyContacts" in detail).toBe(false);
      // The record itself is still readable: the directory fields and the protected groups keep their own rules.
      expect(detail.code).toBeTruthy();
      const serialised = JSON.stringify(detail);
      for (const raw of ["1992-05-14", "female", `priya-${s.tenant.marker}@mail.example`, "12 MG Road", "Bengaluru", "560001", "Christ University", "Anil Sharma"]) {
        expect(serialised, raw).not.toContain(raw);
      }
    });

    it("the Auditor sees bank and PAN masked to the last four, dependents as initials", async () => {
      const detail = await read(s.auditor, s.subjectId);
      expect(detail.bankAccounts?.[0]?.accountNumber).toBe(`${"•".repeat(ACCOUNT.length - 4)}${ACCOUNT.slice(-4)}`);
      expect(detail.statutoryIds?.[0]?.idNumber).toBe("••••••234F");
      expect(detail.dependents?.[0]).toMatchObject({ name: "M**** Sharma", relationship: "Daughter", dateOfBirth: null });
      expect(detail.fieldVisibility).toEqual({ bank: "masked", statutory_id: "masked", medical: "masked" });
      expect(JSON.stringify(detail)).not.toContain(ACCOUNT);
      expect(JSON.stringify(detail)).not.toContain(PAN);
    });

    it("6. the employee reads their own record with bank and PAN masked, and a colleague's is a 404", async () => {
      const own = await read(s.self, s.subjectId);
      expect(own.isSelf).toBe(true);
      expect(own.personal?.dateOfBirth).toBe("1992-05-14");
      expect(own.bankAccounts?.[0]?.accountNumber.endsWith(ACCOUNT.slice(-4))).toBe(true);
      expect(own.bankAccounts?.[0]?.accountNumber).not.toBe(ACCOUNT);
      expect(own.statutoryIds?.[0]?.idNumber).toBe("••••••234F");
      expect(own.dependents?.[0]?.name).toBe("Meera Sharma");
      expect(own.canEdit).toEqual({ core: false, notice: false, personal: false, education: false, emergencyContacts: false, dependents: false, bank: false, statutory: false });

      expect((await s.self.get(`${EMPLOYEES}/${s.colleagueId}`)).status).toBe(404);
      // And they cannot change their own record here — that goes through self-service requests (spec 40).
      expect((await put(s.self, `${EMPLOYEES}/${s.subjectId}/personal`, { nationality: "Indian" })).status).toBe(403);
    });

    it("a role without the field write permission is refused with a 403 and a sensitive.denied row", async () => {
      const response = await s.manager.post<ErrorBody>(`${EMPLOYEES}/${s.subjectId}/bank-accounts`, {
        accountNumber: "999988887777",
        ifsc: "HDFC0001234",
        bankName: "HDFC Bank",
        holderName: "Someone Else",
        effectiveFrom: "2026-05-01",
      });
      expect(response.status).toBe(403);
      const denied = await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id, action: "sensitive.denied", recordId: "bank" } });
      expect(denied).toBeGreaterThanOrEqual(1);
    });
  });

  describe("2. the identity number hard stop", () => {
    it("the same PAN on a second employee is refused with a masked, friendly message; another tenant may hold it", async () => {
      const s = await scenario();
      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/statutory-ids/pan`, { idNumber: "PQRST6789K" })).status).toBe(200);
      const subjectCode = (await ownerPrisma.employee.findUniqueOrThrow({ where: { id: s.subjectId } })).code;

      // Spaces and lower case are the same number.
      const clash = await put<ErrorBody>(s.hr, `${EMPLOYEES}/${s.colleagueId}/statutory-ids/pan`, { idNumber: "pqrst 6789k" });
      expect(clash.status).toBe(409);
      expect(clash.body.error).toMatchObject({ code: "CONFLICT", field: "idNumber" });
      expect(clash.body.error.message).toContain(`${subjectCode}, P**** Sharma`);
      expect(clash.text).not.toContain("PQRST6789K");
      expect(await ownerPrisma.statutoryIdentifier.count({ where: { employeeId: s.colleagueId } })).toBe(0);

      const other = await scenario();
      expect((await put(other.hr, `${EMPLOYEES}/${other.subjectId}/statutory-ids/pan`, { idNumber: "PQRST6789K" })).status).toBe(200);
    });

    it("the database index holds when two saves of the same number race", async () => {
      const s = await scenario();
      const [first, second] = await Promise.all([
        put<ErrorBody>(s.hr, `${EMPLOYEES}/${s.subjectId}/statutory-ids/uan`, { idNumber: "100200300400" }),
        put<ErrorBody>(s.hr, `${EMPLOYEES}/${s.colleagueId}/statutory-ids/uan`, { idNumber: "100200300400" }),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      expect(await ownerPrisma.statutoryIdentifier.count({ where: { tenantId: s.tenant.id, type: "uan" } })).toBe(1);
    });

    it("a number that is not valid for its type is a 400 on idNumber", async () => {
      const s = await scenario();
      const response = await put<ErrorBody>(s.hr, `${EMPLOYEES}/${s.subjectId}/statutory-ids/pan`, { idNumber: "12345" });
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("idNumber");
    });
  });

  describe("3. the phone and email warning", () => {
    it("the same phone is DUPLICATE_SUSPECTED with masked matches; resubmitting with a reason saves and is audited", async () => {
      const s = await scenario();
      await ownerPrisma.employee.update({ where: { id: s.subjectId }, data: { phone: "+91 98450 12345" } });
      const subjectCode = (await ownerPrisma.employee.findUniqueOrThrow({ where: { id: s.subjectId } })).code;
      const body = { name: "New Hire", phone: "098450-12345", joinedAt: "2026-04-01", legalEntityId: s.tenant.legalEntityId };

      const warned = await s.hr.post<DuplicateError>(EMPLOYEES, body);
      expect(warned.status).toBe(409);
      expect(warned.body.error.code).toBe("DUPLICATE_SUSPECTED");
      expect(warned.body.error.details?.matches).toEqual([{ code: subjectCode, maskedName: "P**** Sharma", matchedOn: ["phone"] }]);
      expect(warned.text).not.toContain("Priya Sharma");

      const noReason = await s.hr.post<ErrorBody>(EMPLOYEES, { ...body, acknowledgeDuplicate: true });
      expect(noReason.status).toBe(400);
      expect(noReason.body.error.field).toBe("duplicateReason");

      const saved = await s.hr.post<{ item: EmployeeListItem }>(EMPLOYEES, { ...body, acknowledgeDuplicate: true, duplicateReason: "Shares a family phone" });
      expect(saved.status, saved.text).toBe(201);
      const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { recordId: saved.body.item.id, action: "employee.create" } });
      expect(audit.reason).toBe("Shares a family phone");
      expect(audit.diff).toMatchObject({ duplicateOf: { from: null, to: subjectCode } });
    });

    it("a personal email that is someone's work email is a warning too", async () => {
      const s = await scenario();
      const colleague = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: s.colleagueId } });
      const response = await put<DuplicateError>(s.hr, `${EMPLOYEES}/${s.subjectId}/personal`, { personalEmail: colleague.email!.toUpperCase() });
      expect(response.status).toBe(409);
      expect(response.body.error.details?.matches[0]).toMatchObject({ code: colleague.code, matchedOn: ["email"] });
    });
  });

  describe("4. generated employee codes", () => {
    const publish = (tenantId: string, config: Record<string, unknown>, scope: { scopeType?: "none" | "branch"; scopeId?: string } = {}) =>
      ownerPrisma.policyVersion.create({
        data: {
          tenantId,
          policyType: "employee_id_format",
          scopeType: scope.scopeType ?? "none",
          scopeId: scope.scopeId ?? "",
          version: 1,
          status: "active",
          effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
          config: { schemaVersion: 1, separator: "-", padLength: 4, startAt: 1, ...config },
          changeReason: "Test format",
          createdBy: "system",
        },
      });

    const hire = (s: Scenario, overrides: Record<string, unknown> = {}) =>
      s.hr.post<{ item: EmployeeListItem } & ErrorBody>(EMPLOYEES, {
        name: `Hire ${Math.random().toString(36).slice(2, 8)}`,
        joinedAt: "2026-04-01",
        legalEntityId: s.tenant.legalEntityId,
        ...overrides,
      });

    it("follow the published format, and twenty concurrent creates never collide or skip", async () => {
      const s = await scenario();
      await publish(s.tenant.id, { prefix: "ACM" });

      const responses = await Promise.all(Array.from({ length: 20 }, () => hire(s)));
      for (const response of responses) expect(response.status, response.text).toBe(201);
      const codes = responses.map((response) => response.body.item.code).sort();
      expect(codes).toEqual(Array.from({ length: 20 }, (_, i) => `ACM-${String(i + 1).padStart(4, "0")}`));
    });

    it("a typed code is refused under a format that does not allow it, and accepted where one does", async () => {
      const s = await scenario();
      await publish(s.tenant.id, { prefix: "ACM" });
      const refused = await hire(s, { code: "HAND-1" });
      expect(refused.status).toBe(400);
      expect(refused.body.error.field).toBe("code");

      const branch = await ownerPrisma.branch.create({ data: { tenantId: s.tenant.id, legalEntityId: s.tenant.legalEntityId, name: "Pune" } });
      await publish(s.tenant.id, { prefix: "PUN", allowManualCodes: true }, { scopeType: "branch", scopeId: branch.id });
      expect((await hire(s, { branchId: branch.id })).body.item.code).toBe("PUN-0001");
      expect((await hire(s, { branchId: branch.id, code: "HAND-1" })).body.item.code).toBe("HAND-1");
    });

    it("with no format published, a typed code is kept and an empty one takes the default series", async () => {
      const s = await scenario();
      expect((await hire(s, { code: "OLD-77" })).body.item.code).toBe("OLD-77");
      expect((await hire(s)).body.item.code).toBe("EMP-0001");

      const preview = await s.hr.get<{ manualAllowed: boolean; nextCode: string; fromPolicy: boolean }>(
        `${EMPLOYEES}/code-preview?legalEntityId=${s.tenant.legalEntityId}&joinedAt=2026-04-01`,
      );
      expect(preview.body).toEqual({ manualAllowed: true, nextCode: "EMP-0002", fromPolicy: false });
    });
  });

  describe("5. encryption at rest and no plaintext in the audit trail", () => {
    it("bank and identifier columns hold ciphertext; the plain values appear in no audit row", async () => {
      const s = await scenario();
      await fillRecord(s);

      const account = await ownerPrisma.bankAccount.findFirstOrThrow({ where: { employeeId: s.subjectId } });
      const identifier = await ownerPrisma.statutoryIdentifier.findFirstOrThrow({ where: { employeeId: s.subjectId } });
      const stored = JSON.stringify([account.accountNumber, account.ifsc, identifier.value, identifier.valueHash]);
      expect(account.accountNumber).toMatchObject({ v: expect.any(Number), iv: expect.any(String), ct: expect.any(String), tag: expect.any(String) });
      for (const plain of [ACCOUNT, "HDFC0001234", PAN]) expect(stored).not.toContain(plain);
      expect(account.accountLast4).toBe(ACCOUNT.slice(-4));

      const audit = await ownerPrisma.auditLog.findMany({ where: { tenantId: s.tenant.id } });
      const text = JSON.stringify(audit);
      for (const plain of [ACCOUNT, "HDFC0001234", PAN, "Meera Sharma"]) expect(text, plain).not.toContain(plain);

      const bankRow = audit.find((row) => row.action === "bank_account.create")!;
      expect(bankRow.diff).toMatchObject({ accountNumber: { from: "[protected]", to: "[protected]" }, accountLast4: { to: ACCOUNT.slice(-4) } });
      const panRow = audit.find((row) => row.action === "statutory_id.create")!;
      expect(panRow.diff).toMatchObject({ idNumber: { from: "[protected]", to: "[protected]" }, identifier: { to: "PAN" } });
    });

    it("a second account replaces the first, which is kept", async () => {
      const s = await scenario();
      await fillRecord(s);
      const second = await s.payroll.post<Detail>(`${EMPLOYEES}/${s.subjectId}/bank-accounts`, {
        accountNumber: "777766665555",
        ifsc: "ICIC0000001",
        bankName: "ICICI Bank",
        holderName: "Priya Sharma",
        effectiveFrom: "2026-06-01",
      });
      expect(second.status).toBe(201);
      expect(second.body.item.bankAccounts?.map((a) => [a.accountLast4, a.status, a.isPrimary])).toEqual([
        ["5555", "active", true],
        [ACCOUNT.slice(-4), "replaced", false],
      ]);
    });
  });

  describe("7. independent sections", () => {
    it("each save writes its own audit row; saving the same thing again writes none", async () => {
      const s = await scenario();
      const count = () => ownerPrisma.auditLog.count({ where: { recordType: "Employee", recordId: s.subjectId, action: { not: "sensitive.read" } } });
      const before = await count();

      const personal = { nationality: "Indian", maritalStatus: "married" };
      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/personal`, personal)).status).toBe(200);
      expect(await count()).toBe(before + 1);
      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/personal`, personal)).status).toBe(200);
      expect(await count()).toBe(before + 1);

      const contacts = { items: [{ name: "Anil", relationship: "Father", phone: "9000011111" }] };
      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/emergency-contacts`, contacts)).status).toBe(200);
      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/emergency-contacts`, contacts)).status).toBe(200);
      expect(await count()).toBe(before + 2);

      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/statutory-ids/uan`, { idNumber: "555566667777" })).status).toBe(200);
      expect((await put(s.hr, `${EMPLOYEES}/${s.subjectId}/statutory-ids/uan`, { idNumber: "5555 6666 7777" })).status).toBe(200);
      expect(await count()).toBe(before + 3);

      // Saving one section did not touch another.
      expect(await ownerPrisma.employeeEducation.count({ where: { employeeId: s.subjectId } })).toBe(0);
      const actions = await ownerPrisma.auditLog.findMany({
        where: { recordId: s.subjectId, action: { not: "sensitive.read" } },
        select: { action: true },
        orderBy: { createdAt: "asc" },
      });
      expect(actions.slice(-3).map((row) => row.action)).toEqual(["employee.personal_update", "employee.emergency_contacts_update", "statutory_id.create"]);
    });

    it("the Audit tab names the section changes", async () => {
      const s = await scenario();
      await put(s.hr, `${EMPLOYEES}/${s.subjectId}/personal`, { gender: "female", dateOfBirth: "1992-05-14" });
      const trail = await s.hr.get<{ items: { action: string; changes: { label: string; to: string | null }[] }[] }>(`${EMPLOYEES}/${s.subjectId}/audit`);
      const row = trail.body.items.find((item) => item.action === "employee.personal_update")!;
      expect(row.changes).toEqual(
        expect.arrayContaining([
          { label: "Gender", from: null, to: "Female" },
          { label: "Date of birth", from: null, to: "14 May 1992" },
        ]),
      );
    });
  });

  describe("8. another tenant's ids", () => {
    it("every section route answers 404 for another tenant's employee and changes nothing there", async () => {
      const a = await scenario();
      const b = await scenario();
      const base = `${EMPLOYEES}/${b.subjectId}`;
      const attempts = [
        await a.hr.get(base),
        await put(a.hr, `${base}/personal`, { nationality: "Hijacked", tenantId: b.tenant.id }),
        await put(a.hr, `${base}/education`, { items: [] }),
        await put(a.hr, `${base}/dependents`, { items: [] }),
        await put(a.hr, `${base}/statutory-ids/uan`, { idNumber: "123412341234" }),
      ];
      expect(attempts.map((response) => response.status)).toEqual([404, 404, 404, 404, 404]);
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id: b.subjectId } })).nationality).toBeNull();
      expect(await ownerPrisma.statutoryIdentifier.count({ where: { employeeId: b.subjectId } })).toBe(0);
    });
  });
});
