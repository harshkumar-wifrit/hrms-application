// Spec 42 §1: the PRD's cross-cutting acceptance criteria as named tests. Phase 1 has the modules for AC-01, 02, 03,
// 04, 06 and 08; AC-05, 07, 09 and 10 need payroll / attendance / anomaly modules (Phase 2 and 3) and are listed as
// todo here so the gap stays visible.
//
// Where each Phase 1 criterion is proved (the tests name the ID):
//   AC-01 out-of-scope data returns none of it, sensitive attempts logged — isolation.int.test.ts, rls.int.test.ts,
//         role-template-matrix.int.test.ts, audit-completeness.int.test.ts (cross-tenant bank account 404, no write)
//   AC-02 sensitive changes audited with actor/time/old/new and immutable — audit-v2.int.test.ts, audit-completeness.int.test.ts
//   AC-03 an earlier date uses the earlier policy version — policy.int.test.ts
//   AC-04 an absent approver's request routes to the delegate / next approver — approval-delegation.int.test.ts
//   AC-08 import preview gives every failed row a reason; nothing commits before confirm — phase1-acceptance.int.test.ts
//   AC-06 below.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import type { EmailProvider } from "../lib/notify/email-provider.js";
import { EMAIL_JOB_TYPE } from "../lib/notify/notify.js";
import { deliverEmail } from "../modules/notifications/email-job.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const REASON = "AC-06 outage drill: access needed for the quarter-end review";

/** The email provider is down: every send fails as a connection error would. */
const downProvider: EmailProvider = {
  name: "ac06-down",
  send: async () => {
    throw new Error("connect ECONNREFUSED mail.example.com:587");
  },
};

describe("PRD cross-cutting acceptance criteria (Phase 1)", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let admin: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    const { user } = await createUser(tenant, Role.TenantAdmin);
    admin = createClient(server.baseUrl, tokenFor(user));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("AC-06: with the email provider down, a core HR action succeeds and its email stays pending with a retry", async () => {
    const { user: target } = await createUser(tenant, Role.Employee);

    // The core HR action: assign a role (NT-06 tells the person by email).
    const response = await admin.post<{ item?: { id: string } }>(`/api/settings/users/${target.id}/roles`, {
      roleId: tenant.roleIds.recruiter,
      reason: REASON,
    });
    expect(response.status, response.text).toBe(201);
    const held = await ownerPrisma.userRole.findMany({ where: { userId: target.id, roleId: tenant.roleIds.recruiter } });
    expect(held).toHaveLength(1);

    // The dependent step exists: the in-app notice, an email delivery queued, and its job.
    const notice = await ownerPrisma.notification.findFirstOrThrow({ where: { tenantId: tenant.id, userId: target.id, type: "NT-06" } });
    const delivery = await ownerPrisma.notificationDelivery.findFirstOrThrow({ where: { notificationId: notice.id, channel: "email" } });
    expect(delivery.status).toBe("queued");
    expect(await ownerPrisma.job.count({ where: { type: EMAIL_JOB_TYPE, tenantId: tenant.id } })).toBeGreaterThan(0);

    // The outage: the first attempt fails. The delivery stays queued for the next retry; nothing is rolled back.
    await expect(inTenant(tenant.id, () => deliverEmail(delivery.id, { attempt: 1, maxAttempts: 5 }, downProvider))).rejects.toThrow("ECONNREFUSED");
    const afterFailure = await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(afterFailure).toMatchObject({ status: "queued", attempts: 1 });
    expect(afterFailure.lastError).toContain("ECONNREFUSED");
    expect(await ownerPrisma.userRole.count({ where: { userId: target.id, roleId: tenant.roleIds.recruiter } })).toBe(1);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "user_role.assign", recordType: "User", recordId: target.id } })).toBe(1);

    // The provider is back: the retry sends it.
    const sent: string[] = [];
    const upProvider: EmailProvider = { name: "ac06-up", send: async (message) => (sent.push(message.to), { providerMessageId: "ac06-1" }) };
    expect(await inTenant(tenant.id, () => deliverEmail(delivery.id, { attempt: 2, maxAttempts: 5 }, upProvider))).toBe("sent");
    expect(sent).toEqual([target.email]);
    expect(await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).toMatchObject({ status: "sent", attempts: 2 });
  });

  it.todo("AC-05: payroll run prepared and approved by the same user is refused — Phase 2 (payroll module)");
  it.todo("AC-07: 360 px punch, leave application and payslip view without horizontal scroll — Phase 2 (attendance, leave, payroll)");
  it.todo("AC-09: anomaly warning shows the employee the underlying records, no automatic penalty — Phase 3");
  it.todo("AC-10: locked payroll period unchanged, adjustment queued for the next period — Phase 2 (payroll)");
});
