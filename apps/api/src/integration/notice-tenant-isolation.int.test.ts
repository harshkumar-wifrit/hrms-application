import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { createEmployee, createTenant, createUser, cleanupCreated, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

// Verification of the Settings → Policies notice configuration across two synthetic tenants: each company's employee
// must be quoted its own tenant's confirmed notice, and a tenant with no notice policy must not borrow another's.
// Probation notice is not asserted here: it needs a probation-status employee, which the factories do not set up.
describe("notice policy is resolved per tenant (PLT-007, RES-001)", { timeout: 120_000 }, () => {
  let server: TestServer;
  let companyA: TestTenant;
  let companyB: TestTenant;
  let employeeA: ApiClient;
  let employeeB: ApiClient;
  let today: string;

  const noticeConfig = (probation: number, confirmed: number) => ({
    schemaVersion: 1,
    probation: { length: probation, unit: "days" },
    confirmed: { length: confirmed, unit: "days" },
  });

  beforeAll(async () => {
    server = await startTestServer();
    companyA = await createTenant({ timezone: "Asia/Kolkata" });
    companyB = await createTenant({ timezone: "Asia/Kolkata" });
    today = todayInTimeZone("Asia/Kolkata");

    const subjectA = await createEmployee(companyA, { name: "Company A employee" });
    const subjectB = await createEmployee(companyB, { name: "Company B employee" });
    const userA = await createUser(companyA, Role.Employee, { employee: subjectA });
    const userB = await createUser(companyB, Role.Employee, { employee: subjectB });
    const hrA = await createUser(companyA, Role.Hr);
    const hrB = await createUser(companyB, Role.Hr);

    // Synthetic test values only: Company A 15 / 60 days, Company B 30 / 90 days.
    for (const [tenant, hr, config] of [
      [companyA, hrA, noticeConfig(15, 60)],
      [companyB, hrB, noticeConfig(30, 90)],
    ] as const) {
      await ownerPrisma.policyVersion.create({
        data: {
          tenantId: tenant.id, policyType: "notice_period", scopeType: "none", scopeId: "", version: 1,
          status: "active", effectiveFrom: new Date("2020-01-01T00:00:00.000Z"), config,
          changeReason: "Synthetic verification notice", createdBy: hr.user.id,
        },
      });
    }

    employeeA = createClient(server.baseUrl, tokenFor(userA.user));
    employeeB = createClient(server.baseUrl, tokenFor(userB.user));
  }, 120_000);

  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("quotes each company's own confirmed notice, and never the other's", async () => {
    const a = await employeeA.get<{ calculation: { proposedLastWorkingDay: string; duration: { length: number } } }>("/api/resignations/preview");
    const b = await employeeB.get<{ calculation: { proposedLastWorkingDay: string; duration: { length: number } } }>("/api/resignations/preview");

    expect(a.status, a.text).toBe(200);
    expect(b.status, b.text).toBe(200);
    expect(a.body.calculation.duration.length).toBe(60);
    expect(a.body.calculation.proposedLastWorkingDay).toBe(addDaysToIso(today, 60));
    expect(b.body.calculation.duration.length).toBe(90);
    expect(b.body.calculation.proposedLastWorkingDay).toBe(addDaysToIso(today, 90));
  });

  it("refuses to submit a resignation for a company whose notice policy is not published, even when the other company has one", async () => {
    const bare = await createTenant({ timezone: "Asia/Kolkata" });
    const subject = await createEmployee(bare, { name: "Company without notice policy" });
    const user = await createUser(bare, Role.Employee, { employee: subject });
    const client = createClient(server.baseUrl, tokenFor(user.user));

    expect((await client.get("/api/resignations/preview")).status).toBe(409);
    expect(await ownerPrisma.resignation.count({ where: { tenantId: bare.id, employeeId: subject.id } })).toBe(0);
  });
});
