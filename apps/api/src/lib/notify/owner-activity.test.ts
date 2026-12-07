// Decision OWN-1: which audited changes the organization owner hears about, and when nothing is sent. Delivery itself is
// `notify()` (tested in notify.test.ts); the end-to-end flow (commit, rollback, tenant isolation) is in
// integration/organization-owner.int.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { notifyMock, tenantContext } = vi.hoisted(() => ({
  notifyMock: vi.fn(),
  tenantContext: { current: { tenantId: "tenant-a" } as { tenantId: string } | undefined },
}));

vi.mock("./notify.js", async (importOriginal) => ({ ...(await importOriginal<object>()), notify: notifyMock }));
vi.mock("../tenant-scope.js", () => ({ getTenantContext: () => tenantContext.current }));

import { notifyOwnerOfActivity, OWNER_ACTIVITY_TYPE, OWNER_SECURITY_ACTIVITY_TYPE, ruleFor } from "./owner-activity.js";

const makeTx = (ownerUserId: string | null = "owner") => ({
  tenant: { findUnique: vi.fn(async () => ({ ownerUserId })) },
  notification: {},
  user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ name: where.id === "hr" ? "Neha Kapoor" : null, email: `${where.id}@x.test`, employee: null })) },
  employee: { findUnique: vi.fn(async () => ({ name: "Arjun Mehta" })) },
  resignation: { findUnique: vi.fn() },
  document: { findUnique: vi.fn(async () => ({ employeeId: "emp-1" })) },
  employeeJoining: { findUnique: vi.fn() },
});

const row = (action: string, extra: Partial<{ actorUserId: string; recordType: string; recordId: string; tenantId: string | null }> = {}) => ({
  tenantId: "tenant-a",
  actorUserId: "hr",
  action,
  recordType: "Employee",
  recordId: "emp-1",
  ...extra,
});

beforeEach(() => {
  notifyMock.mockReset();
  tenantContext.current = { tenantId: "tenant-a" };
});

describe("OWN-1 owner activity rules", () => {
  it.each([
    ["employee.create", false],
    ["employee.update", false],
    ["employee.personal_update", false],
    ["bank_account.pending_create", false],
    ["bank_account.update", true],
    ["bank_account.create", true],
    ["statutory_id.create", true],
    ["employee.event", false],
    ["department.create", false],
    ["policy.publish", false],
    ["approval_chain.publish", false],
    ["shift.created", false],
    ["roster.assignment.bulk", false],
    ["resignation.submit", false],
    ["joining.confirm", false],
    ["holiday.calendar.published", false],
    ["user_role.assign", true],
    ["user_permission.update", true],
    ["role.update_grants", true],
    ["user.disable", true],
    ["mfa.reset", true],
    ["company.security_policy_update", true],
  ] as const)("%s is covered (security: %s)", (action, security) => {
    expect(ruleFor(action)?.security ?? false).toBe(security);
  });

  it.each(["document.view", "sensitive.read", "auth.login", "policy.draft_create", "approval.approve", "holiday.optional.picked", "task.complete"])(
    "%s is noise and sends nothing",
    (action) => expect(ruleFor(action)).toBeNull(),
  );
});

describe("OWN-1 notifyOwnerOfActivity", () => {
  it("tells the owner who did what to whom, with a link to the record and no protected value", async () => {
    await notifyOwnerOfActivity(makeTx(), row("bank_account.update"));
    expect(notifyMock).toHaveBeenCalledWith(expect.anything(), {
      tenantId: "tenant-a",
      type: OWNER_SECURITY_ACTIVITY_TYPE,
      recipients: ["owner"],
      data: { activity: "Employee bank details updated", detail: "The bank details of Arjun Mehta were updated.", actorName: "Neha Kapoor" },
      link: "/core-hr/employees/emp-1",
    });
  });

  it("uses the general (optional) type for ordinary organizational activity", async () => {
    await notifyOwnerOfActivity(makeTx(), row("employee.update"));
    expect(notifyMock.mock.calls[0]![1]).toMatchObject({ type: OWNER_ACTIVITY_TYPE, link: "/core-hr/employees/emp-1" });
  });

  it("uses the mandatory security type for role and permission changes", async () => {
    await notifyOwnerOfActivity(makeTx(), row("user_role.assign", { recordType: "User", recordId: "u-9" }));
    expect(notifyMock.mock.calls[0]![1]).toMatchObject({ type: OWNER_SECURITY_ACTIVITY_TYPE, link: "/settings?tab=users" });
  });

  it("a document change names the employee whose record it is", async () => {
    await notifyOwnerOfActivity(makeTx(), row("document.upload", { recordType: "Document", recordId: "doc-1" }));
    expect(notifyMock.mock.calls[0]![1]).toMatchObject({ data: { detail: "A document was added to the record of Arjun Mehta." } });
  });

  it("sends nothing for the owner's own change, a system job, an uncovered action, no owner, or outside the tenant's context", async () => {
    await notifyOwnerOfActivity(makeTx(), row("employee.update", { actorUserId: "owner" }));
    await notifyOwnerOfActivity(makeTx(), row("employee.update", { actorUserId: "system" }));
    await notifyOwnerOfActivity(makeTx(), row("document.view"));
    await notifyOwnerOfActivity(makeTx(null), row("employee.update"));
    await notifyOwnerOfActivity(makeTx(), row("employee.update", { tenantId: null }));
    await notifyOwnerOfActivity(makeTx(), row("employee.update", { tenantId: "tenant-b" }));
    tenantContext.current = undefined;
    await notifyOwnerOfActivity(makeTx(), row("employee.update"));
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("does nothing with a client that cannot raise notifications (a unit test's fake audit client)", async () => {
    await notifyOwnerOfActivity({ auditLog: { create: vi.fn() } }, row("employee.update"));
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("a person signing themselves out is not news; being signed out by someone else is", async () => {
    await notifyOwnerOfActivity(makeTx(), row("session.revoke", { recordType: "User", recordId: "hr" }));
    expect(notifyMock).not.toHaveBeenCalled();
    await notifyOwnerOfActivity(makeTx(), row("session.revoke", { recordType: "User", recordId: "u-9" }));
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });
});
