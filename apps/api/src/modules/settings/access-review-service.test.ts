import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, tenantPrismaMock, writeAuditMock, revokeRoleMock, authorityMock, lockMock } = vi.hoisted(() => {
  const delegate = () => ({ findMany: vi.fn(), findUnique: vi.fn() });
  const tx = { userRole: delegate() };
  return {
    tx,
    tenantPrismaMock: {
      userRole: delegate(),
      auditLog: delegate(),
      user: delegate(),
      legalEntity: delegate(),
      branch: delegate(),
      department: delegate(),
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
    revokeRoleMock: vi.fn(),
    authorityMock: vi.fn(),
    lockMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: tenantPrismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => tenantPrismaMock.$transaction(callback),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));
vi.mock("./role-service.js", () => ({ revokeRole: revokeRoleMock }));
// Spec 78 §13: the override rows have their own tests (user-permission-service, user-permissions.int); none here.
vi.mock("./user-permission-service.js", () => ({ listOverrideReviewItems: async () => [] }));
// The reviewer's live authority (decision 09-6) is read under the lock; here it is whatever a test says.
vi.mock("../../lib/access/access.js", () => ({ resolveRoleAdminAuthority: authorityMock }));
vi.mock("../../lib/access/role-guards.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/access/role-guards.js")>()),
  lockRoleAdministration: lockMock,
}));

import { ACCESS_CONFIRM_ACTION, confirmAccess, listAccessReview, revokeAccess } from "./access-review-service.js";

const ctx = { tenantId: "tenant-a", actorUserId: "admin-1" };

const person = (id: string, name: string) => ({ id, name: null, email: `${id}@acme.in`, employee: { name } });

const assignment = (overrides: Record<string, unknown> = {}) => ({
  id: "ur-1",
  userId: "u1",
  roleId: "r-auditor",
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
  grantedBy: "admin-1",
  grantedAt: new Date("2026-10-01T09:00:00.000Z"),
  user: person("u1", "Priya Sharma"),
  role: {
    name: "Auditor or Read-Only",
    grants: [
      { permission: "employee:read", scope: "all" },
      { permission: "audit:export", scope: "all" },
      { permission: "audit:read", scope: "all" },
      { permission: "report:export", scope: "none" },
    ],
  },
  ...overrides,
});

beforeEach(() => {
  for (const model of [tx.userRole, tenantPrismaMock.userRole, tenantPrismaMock.auditLog, tenantPrismaMock.user, tenantPrismaMock.legalEntity, tenantPrismaMock.branch, tenantPrismaMock.department]) {
    for (const fn of Object.values(model)) fn.mockReset().mockResolvedValue([]);
  }
  tx.userRole.findUnique.mockResolvedValue(null);
  tenantPrismaMock.userRole.findUnique.mockResolvedValue(null);
  tenantPrismaMock.$transaction.mockClear();
  writeAuditMock.mockReset();
  revokeRoleMock.mockReset();
  lockMock.mockReset();
  authorityMock.mockReset();
  authorityMock.mockResolvedValue({ canAssignRoles: true, canManageRoles: true });
});

describe("listAccessReview", () => {
  it("reads only active roles held by logins that are not disabled", async () => {
    await listAccessReview();

    expect(tenantPrismaMock.userRole.findMany.mock.calls[0]?.[0].where).toEqual({
      role: { status: "active" },
      user: { status: { not: "disabled" } },
    });
  });

  it("lists exactly the assignments holding a sensitive permission, naming which ones", async () => {
    tenantPrismaMock.userRole.findMany.mockResolvedValue([
      assignment(),
      assignment({
        id: "ur-2",
        userId: "u2",
        user: person("u2", "Rahul Verma"),
        role: { name: "Manager", grants: [{ permission: "employee:read", scope: "team" }, { permission: "leave:approve", scope: "team" }] },
      }),
      assignment({ id: "ur-3", userId: "u3", user: person("u3", "Neha Kapoor"), role: { name: "Employee", grants: [{ permission: "report:export", scope: "none" }] } }),
    ]);

    const { items } = await listAccessReview();

    expect(items.map((item) => item.id)).toEqual(["ur-1"]);
    expect(items[0]).toMatchObject({
      userName: "Priya Sharma",
      userEmail: "u1@acme.in",
      roleName: "Auditor or Read-Only",
      scope: null,
      sensitivePermissions: ["audit:export", "audit:read"],
      grantedAt: "2026-10-01T09:00:00.000Z",
      lastConfirmedAt: null,
      lastConfirmedBy: null,
    });
  });

  it("is empty when nobody holds a sensitive permission, without further queries", async () => {
    tenantPrismaMock.userRole.findMany.mockResolvedValue([
      assignment({ role: { name: "Employee", grants: [{ permission: "employee:read", scope: "self" }] } }),
    ]);

    expect(await listAccessReview()).toEqual({ items: [], overrides: [] });
    expect(tenantPrismaMock.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("names who granted it (the system for seeded roles), the part of the company it is limited to, and the latest confirmation", async () => {
    tenantPrismaMock.userRole.findMany.mockResolvedValue([
      assignment({ id: "ur-1", grantedBy: "system" }),
      assignment({
        id: "ur-2",
        userId: "u2",
        user: person("u2", "Rahul Verma"),
        grantedBy: "admin-1",
        scopeDepartmentId: "d1",
        role: { name: "Custom export", grants: [{ permission: "employee:export", scope: "department" }] },
      }),
    ]);
    tenantPrismaMock.department.findMany.mockResolvedValue([{ id: "d1", name: "Production" }]);
    tenantPrismaMock.auditLog.findMany.mockResolvedValue([
      { recordId: "ur-2", actorUserId: "admin-1", createdAt: new Date("2026-10-10T10:00:00.000Z") }, // newest first
      { recordId: "ur-2", actorUserId: "admin-2", createdAt: new Date("2026-09-01T10:00:00.000Z") },
    ]);
    tenantPrismaMock.user.findMany.mockResolvedValue([person("admin-1", "Asha Menon")]);

    const { items } = await listAccessReview();

    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    expect(byId["ur-1"]).toMatchObject({ grantedBy: "System", lastConfirmedAt: null });
    expect(byId["ur-2"]).toMatchObject({
      grantedBy: "Asha Menon",
      scope: "Department · Production",
      lastConfirmedAt: "2026-10-10T10:00:00.000Z",
      lastConfirmedBy: "Asha Menon",
    });
    expect(tenantPrismaMock.auditLog.findMany.mock.calls[0]?.[0].where).toMatchObject({
      action: ACCESS_CONFIRM_ACTION,
      recordType: "UserRole",
    });
  });

  it("puts what was never confirmed, then what was confirmed longest ago, first", async () => {
    tenantPrismaMock.userRole.findMany.mockResolvedValue([
      assignment({ id: "ur-confirmed", user: person("u1", "Aaron") }),
      assignment({ id: "ur-never", userId: "u2", user: person("u2", "Zoya") }),
    ]);
    tenantPrismaMock.auditLog.findMany.mockResolvedValue([{ recordId: "ur-confirmed", actorUserId: "admin-1", createdAt: new Date("2026-10-10T10:00:00.000Z") }]);

    const { items } = await listAccessReview();

    expect(items.map((item) => item.id)).toEqual(["ur-never", "ur-confirmed"]);
  });
});

describe("confirmAccess", () => {
  it("writes one access_review.confirm audit row against the assignment, with the note as the reason", async () => {
    tx.userRole.findUnique.mockResolvedValue({ id: "ur-1", userId: "u1" });

    await confirmAccess("ur-1", { note: "Still covers payroll audits" }, ctx);

    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      actorUserId: "admin-1",
      action: "access_review.confirm",
      recordType: "UserRole",
      recordId: "ur-1",
      reason: "Still covers payroll audits",
    });
  });

  it("needs no note", async () => {
    tx.userRole.findUnique.mockResolvedValue({ id: "ur-1", userId: "u1" });

    await confirmAccess("ur-1", { note: null }, ctx);

    expect(writeAuditMock.mock.calls[0]?.[1].reason).toBeUndefined();
  });

  it("404s for an assignment outside the tenant", async () => {
    await expect(confirmAccess("foreign", { note: null }, ctx)).rejects.toMatchObject({ status: 404 });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("refuses to confirm your own access", async () => {
    tx.userRole.findUnique.mockResolvedValue({ id: "ur-mine", userId: "admin-1" });

    await expect(confirmAccess("ur-mine", { note: null }, ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("rejects when the audit write fails", async () => {
    tx.userRole.findUnique.mockResolvedValue({ id: "ur-1", userId: "u1" });
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(confirmAccess("ur-1", { note: null }, ctx)).rejects.toThrow("audit down");
  });

  it("decision 09-6: reads the reviewer's role:manage again after taking the role-administration lock", async () => {
    tx.userRole.findUnique.mockResolvedValue({ id: "ur-1", userId: "u1" });

    await confirmAccess("ur-1", { note: null }, ctx);

    expect(lockMock).toHaveBeenCalledWith(tx, "tenant-a");
    expect(authorityMock).toHaveBeenCalledWith(tx, "admin-1");
    expect(authorityMock.mock.invocationCallOrder[0]!).toBeGreaterThan(lockMock.mock.invocationCallOrder[0]!);
  });

  it("decision 09-6: a reviewer who no longer holds role:manage is refused (403) and nothing is written", async () => {
    tx.userRole.findUnique.mockResolvedValue({ id: "ur-1", userId: "u1" });
    authorityMock.mockResolvedValue({ canAssignRoles: true, canManageRoles: false });

    await expect(confirmAccess("ur-1", { note: null }, ctx)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

describe("revokeAccess", () => {
  it("is the ordinary revoke — same rules, same audit row — for the assignment's user", async () => {
    tenantPrismaMock.userRole.findUnique.mockResolvedValue({ userId: "u1" });

    await revokeAccess("ur-1", { reason: "No longer needed" }, ctx);

    expect(revokeRoleMock).toHaveBeenCalledWith("u1", "ur-1", { reason: "No longer needed" }, ctx, undefined);
  });

  it("404s for an assignment outside the tenant and revokes nothing", async () => {
    await expect(revokeAccess("foreign", { reason: "No longer needed" }, ctx)).rejects.toMatchObject({ status: 404 });
    expect(revokeRoleMock).not.toHaveBeenCalled();
  });
});
