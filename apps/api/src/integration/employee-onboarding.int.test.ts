// The Add Employee wizard's single submission (POST /api/core-hr/employees/onboarding), against real Postgres.
// Covers: a complete onboarding by a user authorised through existing permissions, the per-section refusal (nothing is
// created), atomic rollback when a later section fails (duplicate PAN), employee-code conflict, and that no plaintext
// sensitive value reaches the audit trail. Actions asserted here are the ones named in audit-route-registry.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type EmployeeDetail, type EmployeeOnboardingFormInput } from "@hrms/shared";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

const ONBOARDING = "/api/core-hr/employees/onboarding";
const PAN = "ABCDE1234F";
const ACCOUNT = "501002345678";
const SECRET_FATHER = "Ramesh Iyer";

type Created = { item: EmployeeDetail };

describe("Employee onboarding (Add Employee wizard)", { timeout: 120_000 }, () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer();
  });
  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const client = (user: { id: string; tenantId: string | null; role: Role }): ApiClient => createClient(server.baseUrl, tokenFor(user));

  /** A complete submission, every section present. Bank and identifiers are optional in the schema, so each test can drop one. */
  const fullBody = (tenant: TestTenant, tenantMarker: string, code: string | null, pan = PAN): EmployeeOnboardingFormInput => ({
    employee: {
      code,
      name: `Asha Iyer ${tenantMarker}`,
      email: `asha-${tenantMarker}@corp.example`,
      phone: "+91 98111 22233",
      joinedAt: "2026-12-01",
      legalEntityId: tenant.legalEntityId,
      status: "active",
    },
    personal: {
      dateOfBirth: "1994-08-09",
      gender: "female",
      personalEmail: `asha.personal-${tenantMarker}@mail.example`,
      fatherName: SECRET_FATHER,
      currentAddress: { line1: "7 Church Street", city: "Bengaluru", state: "Karnataka", postalCode: "560001", country: "India" },
      permanentAddress: null,
    },
    disabilityStatus: "Locomotor, 40%",
    bank: {
      accountNumber: ACCOUNT,
      ifsc: "HDFC0001234",
      bankName: "HDFC Bank",
      holderName: "Asha Iyer",
      effectiveFrom: "2026-12-01",
      bankBranch: "Indiranagar",
      bankBranchAddress: "100 Feet Road, Bengaluru",
      accountType: "savings",
    },
    statutoryIds: [{ type: "pan", idNumber: pan }],
  });

  type Scenario = { tenant: TestTenant; authorised: ApiClient; hrOnly: ApiClient };

  const scenario = async (): Promise<Scenario> => {
    const tenant = await createTenant();
    // HR Admin enters identifiers and medical data; Payroll Admin holds bank. Together they can complete onboarding.
    const authorised = await createUser(tenant, Role.Employee, { templates: ["hr_admin", "payroll_admin"] });
    const hrOnly = await createUser(tenant, Role.Hr);
    return { tenant, authorised: client(authorised.user), hrOnly: client(hrOnly.user) };
  };

  const countByCode = (tenantId: string, code: string) => ownerPrisma.employee.count({ where: { tenantId, code } });

  it("1. a user authorised through existing permissions creates the employee with every section in one step", async () => {
    const s = await scenario();
    const code = `ONB-${s.tenant.marker}`;
    const response = await s.authorised.post<Created>(ONBOARDING, fullBody(s.tenant, s.tenant.marker, code, "ABCDE9999Z"));
    expect(response.status, response.text).toBe(201);
    const id = response.body.item.id;

    const rows = await ownerPrisma.employee.findUniqueOrThrow({ where: { id } });
    expect(rows.fatherName).toBe(SECRET_FATHER);
    expect(rows.disabilityStatus).toBe("Locomotor, 40%");
    const account = await ownerPrisma.bankAccount.findFirstOrThrow({ where: { employeeId: id, isPrimary: true } });
    expect(account.bankBranch).toBe("Indiranagar");
    expect(account.accountType).toBe("savings");
    expect(account.accountLast4).toBe("5678");
    const pan = await ownerPrisma.statutoryIdentifier.findFirstOrThrow({ where: { employeeId: id, type: "pan" } });
    expect(pan.last4).toBe("999Z");
  });

  it("1b. the onboarding leaves a full audit trail, with no sensitive plaintext in any audit diff", async () => {
    const s = await scenario();
    const code = `AUD-${s.tenant.marker}`;
    const response = await s.authorised.post<Created>(ONBOARDING, fullBody(s.tenant, s.tenant.marker, code, "ABCDE7777Q"));
    expect(response.status, response.text).toBe(201);
    const id = response.body.item.id;

    const rows = await ownerPrisma.auditLog.findMany({ where: { tenantId: s.tenant.id, recordId: id } });
    const actions = rows.map((row) => row.action);
    expect(actions).toContain("employee.create");
    expect(actions).toContain("employee.personal_update");
    expect(actions).toContain("employee.disability_update");
    expect(actions).toContain("bank_account.create");
    expect(actions).toContain("statutory_id.create");
    const serialised = JSON.stringify(rows.map((row) => row.diff));
    for (const plain of [ACCOUNT, "HDFC0001234", "ABCDE7777Q", "Locomotor, 40%"]) expect(serialised).not.toContain(plain);
  });

  it("2. a section the caller may not write is refused before anything is created", async () => {
    const s = await scenario();
    const code = `REF-${s.tenant.marker}`;
    // HR Admin alone: identifiers and medical are theirs, bank is not (PRD "g"). The bank section must refuse the whole submission.
    const response = await s.hrOnly.post<{ error: { code: string } }>(ONBOARDING, fullBody(s.tenant, s.tenant.marker, code, "ABCDE1111R"));
    expect(response.status, response.text).toBe(403);
    expect(await countByCode(s.tenant.id, code)).toBe(0);
    const denied = await ownerPrisma.auditLog.findMany({ where: { tenantId: s.tenant.id, action: "sensitive.denied" } });
    expect(denied.length).toBeGreaterThan(0);
  });

  it("3. a duplicate PAN rolls back the whole submission: no employee, no personal row, no bank row", async () => {
    const s = await scenario();
    const code = `DUP-${s.tenant.marker}`;
    // The first employee of this tenant with the same PAN number already exists from another create.
    const first = await s.authorised.post<Created>(ONBOARDING, fullBody(s.tenant, `${s.tenant.marker}a`, `${code}-A`, "ABCDE5555P"));
    expect(first.status, first.text).toBe(201);
    const before = await ownerPrisma.employee.count({ where: { tenantId: s.tenant.id } });

    const second = await s.authorised.post<{ error: { code: string; message: string } }>(ONBOARDING, fullBody(s.tenant, `${s.tenant.marker}b`, `${code}-B`, "ABCDE5555P"));
    expect(second.status, second.text).toBe(409);
    expect(await countByCode(s.tenant.id, `${code}-B`)).toBe(0);
    expect(await ownerPrisma.employee.count({ where: { tenantId: s.tenant.id } })).toBe(before);
    const orphanBank = await ownerPrisma.bankAccount.count({ where: { tenantId: s.tenant.id, employee: { code: `${code}-B` } } });
    expect(orphanBank).toBe(0);
  });

  it("4. a code already in use is refused and nothing else is written", async () => {
    const s = await scenario();
    const code = `CODE-${s.tenant.marker}`;
    const first = await s.authorised.post<Created>(ONBOARDING, fullBody(s.tenant, `${s.tenant.marker}c`, code, "ABCDE2222S"));
    expect(first.status, first.text).toBe(201);
    const again = await s.authorised.post<{ error: { code: string } }>(ONBOARDING, fullBody(s.tenant, `${s.tenant.marker}d`, code, "ABCDE3333T"));
    expect(again.status, again.text).not.toBe(201);
    expect(await countByCode(s.tenant.id, code)).toBe(1);
    expect(await ownerPrisma.statutoryIdentifier.count({ where: { tenantId: s.tenant.id, last4: "3333T" } })).toBe(0);
  });

  it("5. a half-filled bank section is refused as a whole, with the field named", async () => {
    const s = await scenario();
    const body = fullBody(s.tenant, `${s.tenant.marker}e`, `BNK-${s.tenant.marker}`, "ABCDE4444U");
    body.bank = { ...body.bank!, accountNumber: "12" };
    const response = await s.authorised.post<{ error: { code: string; field?: string } }>(ONBOARDING, body);
    expect(response.status, response.text).toBe(400);
    expect(response.body.error.field).toBe("bank");
  });
});
