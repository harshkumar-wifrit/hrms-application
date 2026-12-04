import { beforeEach, describe, expect, it, vi } from "vitest";
import { settingsAuditQuerySchema } from "@hrms/shared";

const { tenantPrismaMock, listTenantAuditLogsMock } = vi.hoisted(() => ({
  tenantPrismaMock: {
    tenant: { findUnique: vi.fn() },
    user: { findMany: vi.fn() },
    employee: { findMany: vi.fn() },
    department: { findMany: vi.fn() },
    designation: { findMany: vi.fn() },
    legalEntity: { findMany: vi.fn() },
    branch: { findMany: vi.fn() },
    costCentre: { findMany: vi.fn() },
    roleDefinition: { findMany: vi.fn() },
    userRole: { findMany: vi.fn() },
    fieldGrant: { findMany: vi.fn() },
    auditLog: { findMany: vi.fn() },
  },
  listTenantAuditLogsMock: vi.fn(),
}));

vi.mock("../../lib/tenant-scope.js", () => ({ tenantPrisma: tenantPrismaMock }));
// Only the reader is faked; `redactProtectedFields` and the filter builder are the real ones.
vi.mock("../../lib/audit.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/audit.js")>()), listTenantAuditLogs: listTenantAuditLogsMock }));

import { getAuditOptions, listSettingsAudit } from "./audit-service.js";

const query = (raw: Record<string, unknown> = {}) => settingsAuditQuerySchema.parse(raw);

const auditRow = (overrides: Record<string, unknown> = {}) => ({
  id: "a1",
  tenantId: "tenant-a",
  actorUserId: "user-1",
  action: "user.role_change",
  recordType: "User",
  recordId: "user-2",
  diff: { role: { from: "hr", to: "manager" } },
  reason: null,
  createdAt: new Date("2026-10-09T18:30:00.000Z"),
  ...overrides,
});

beforeEach(() => {
  for (const model of Object.values(tenantPrismaMock)) for (const fn of Object.values(model)) fn.mockReset().mockResolvedValue([]);
  tenantPrismaMock.tenant.findUnique.mockReset().mockResolvedValue({ timezone: "Asia/Kolkata" });
  listTenantAuditLogsMock.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
});

describe("listSettingsAudit", () => {
  it("reads through listTenantAuditLogs, the tenant-scoped reader — never the platform one", async () => {
    await listSettingsAudit(query(), "tenant-a");
    expect(listTenantAuditLogsMock).toHaveBeenCalledTimes(1);
  });

  it("passes the actor, action and paging filters through", async () => {
    await listSettingsAudit(query({ actorUserId: "user-1", action: "user.disable", page: "3", pageSize: "50" }), "tenant-a");

    expect(listTenantAuditLogsMock).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user-1", action: "user.disable", page: 3, pageSize: 50 }),
    );
  });

  it("reads a date filter as whole days in the tenant's timezone, inclusive of the end day", async () => {
    await listSettingsAudit(query({ from: "2026-10-10", to: "2026-10-10" }), "tenant-a");

    const filters = listTenantAuditLogsMock.mock.calls[0]?.[0];
    expect(filters.from.toISOString()).toBe("2026-10-09T18:30:00.000Z");
    expect(filters.to.toISOString()).toBe("2026-10-10T18:29:59.999Z");
  });

  it("uses a different window when the tenant's timezone is different", async () => {
    tenantPrismaMock.tenant.findUnique.mockResolvedValue({ timezone: "UTC" });

    await listSettingsAudit(query({ from: "2026-10-10" }), "tenant-a");

    expect(listTenantAuditLogsMock.mock.calls[0]?.[0].from.toISOString()).toBe("2026-10-10T00:00:00.000Z");
    expect(listTenantAuditLogsMock.mock.calls[0]?.[0].to).toBeUndefined();
  });

  it("applies no date bounds when none are given", async () => {
    await listSettingsAudit(query(), "tenant-a");
    const filters = listTenantAuditLogsMock.mock.calls[0]?.[0];
    expect(filters.from).toBeUndefined();
    expect(filters.to).toBeUndefined();
  });

  it("makes a user row readable: actor by name, record by name, role id turned into its label", async () => {
    listTenantAuditLogsMock.mockResolvedValue({ items: [auditRow()], total: 1, page: 1, pageSize: 25 });
    tenantPrismaMock.user.findMany.mockResolvedValue([
      { id: "user-1", name: null, email: "neha@acme.in", employee: { name: "Neha Kapoor" } },
      { id: "user-2", name: null, email: "priya@acme.in", employee: { name: "Priya Sharma" } },
    ]);

    const { items, total } = await listSettingsAudit(query(), "tenant-a");

    expect(total).toBe(1);
    expect(items[0]).toEqual({
      id: "a1",
      createdAt: "2026-10-09T18:30:00.000Z",
      action: "user.role_change",
      actor: "Neha Kapoor",
      record: "User · Priya Sharma",
      changes: [{ label: "Role", from: "HR", to: "Manager" }],
      reason: null,
      recordType: "User",
      recordId: "user-2",
      source: null,
      ip: null,
      userAgent: null,
      correlationId: null,
    });
  });

  it("makes a role assignment readable: the tenant's name for the role, the department it is limited to, and the reason", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [
        auditRow({
          action: "user_role.assign",
          diff: { role: { from: null, to: "department_head" }, scopeDepartmentId: { from: null, to: "d1" } },
          reason: "Covering for Rahul",
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 25,
    });
    tenantPrismaMock.user.findMany.mockResolvedValue([
      { id: "user-1", name: null, email: "neha@acme.in", employee: { name: "Neha Kapoor" } },
      { id: "user-2", name: null, email: "priya@acme.in", employee: { name: "Priya Sharma" } },
    ]);
    tenantPrismaMock.department.findMany.mockResolvedValue([{ id: "d1", name: "Production" }]);
    tenantPrismaMock.roleDefinition.findMany.mockResolvedValue([{ id: "r1", code: "department_head", name: "Department Head" }]);

    const { items } = await listSettingsAudit(query(), "tenant-a");

    expect(items[0]?.changes).toEqual([
      { label: "Role", from: null, to: "Department Head" },
      { label: "Limited to department", from: null, to: "Production" },
    ]);
    expect(items[0]?.reason).toBe("Covering for Rahul");
  });

  it("names a role definition and an access-review confirmation by the people and roles involved", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [
        auditRow({ id: "a2", action: "role.update_grants", recordType: "RoleDefinition", recordId: "r1", diff: { "employee:read": { from: "all", to: "team" } } }),
        auditRow({ id: "a3", action: "access_review.confirm", recordType: "UserRole", recordId: "ur1", diff: null, reason: "Still needed" }),
      ],
      total: 2,
      page: 1,
      pageSize: 25,
    });
    tenantPrismaMock.user.findMany.mockResolvedValue([{ id: "user-1", name: null, email: "neha@acme.in", employee: { name: "Neha Kapoor" } }]);
    tenantPrismaMock.roleDefinition.findMany.mockResolvedValue([{ id: "r1", code: "custom_hr_lite", name: "HR Lite" }]);
    tenantPrismaMock.userRole.findMany.mockResolvedValue([
      { id: "ur1", role: { name: "Auditor or Read-Only" }, user: { name: null, email: "priya@acme.in", employee: { name: "Priya Sharma" } } },
    ]);

    const { items } = await listSettingsAudit(query(), "tenant-a");

    expect(items.map((item) => item.record)).toEqual(["Role · HR Lite", "Role assignment · Priya Sharma · Auditor or Read-Only"]);
    expect(items[0]?.changes).toEqual([{ label: "employee:read", from: "all", to: "team" }]);
    expect(items[1]?.reason).toBe("Still needed");
  });

  it("resolves a linked employee id in an invite diff to the employee's name", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [auditRow({ action: "user.invite", diff: { employeeId: { from: null, to: "emp-9" } } })],
      total: 1,
      page: 1,
      pageSize: 25,
    });
    tenantPrismaMock.employee.findMany.mockResolvedValue([{ id: "emp-9", name: "Nikhil Joshi" }]);
    tenantPrismaMock.user.findMany.mockResolvedValue([{ id: "user-1", name: null, email: "neha@acme.in", employee: null }]);

    const { items } = await listSettingsAudit(query(), "tenant-a");

    expect(items[0]?.changes).toEqual([{ label: "Linked employee", from: null, to: "Nikhil Joshi" }]);
  });

  it("labels a company row 'Company' and formats its fields", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [
        auditRow({
          action: "company.update",
          recordType: "Tenant",
          recordId: "tenant-a",
          diff: { timezone: { from: "Asia/Kolkata", to: "Asia/Dubai" } },
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 25,
    });

    const { items } = await listSettingsAudit(query(), "tenant-a");

    expect(items[0]?.record).toBe("Company");
    expect(items[0]?.changes).toEqual([{ label: "Timezone", from: "Asia/Kolkata", to: "Asia/Dubai" }]);
  });

  it("names a deleted department from its delete row, and an unknown actor as 'Unknown user'", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [
        auditRow({
          action: "department.delete",
          recordType: "Department",
          recordId: "dept-gone",
          actorUserId: "user-gone",
          diff: { name: { from: "Sales", to: null } },
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 25,
    });

    const { items } = await listSettingsAudit(query(), "tenant-a");

    expect(items[0]?.record).toBe("Department · Sales");
    expect(items[0]?.actor).toBe("Unknown user");
  });

  it("falls back to the bare record type for a record kind it cannot name", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [auditRow({ recordType: "AttendanceDay", recordId: "ad-1", diff: null })],
      total: 1,
      page: 1,
      pageSize: 25,
    });

    const { items } = await listSettingsAudit(query(), "tenant-a");

    expect(items[0]?.record).toBe("AttendanceDay");
    expect(items[0]?.changes).toEqual([]);
  });

  it("404s when the tenant is gone", async () => {
    tenantPrismaMock.tenant.findUnique.mockResolvedValue(null);
    await expect(listSettingsAudit(query(), "tenant-a")).rejects.toMatchObject({ status: 404 });
  });
});

describe("getAuditOptions", () => {
  it("lists the tenant's users by display name and the distinct actions in its log", async () => {
    tenantPrismaMock.user.findMany.mockResolvedValue([
      { id: "u2", name: null, email: "rahul@acme.in", employee: { name: "Rahul Verma" } },
      { id: "u1", name: "Ext Accountant", email: "acct@x.in", employee: null },
    ]);
    tenantPrismaMock.auditLog.findMany.mockResolvedValue([{ action: "company.update" }, { action: "user.invite" }]);

    const options = await getAuditOptions();

    expect(options.actors).toEqual([
      { id: "u1", name: "Ext Accountant" },
      { id: "u2", name: "Rahul Verma" },
    ]);
    expect(options.actions).toEqual(["company.update", "user.invite"]);
    expect(tenantPrismaMock.auditLog.findMany.mock.calls[0]?.[0]).toMatchObject({ distinct: ["action"] });
  });
});

describe("settingsAuditQuerySchema", () => {
  it("falls back to defaults and drops filters it cannot read instead of failing the request", () => {
    expect(query({ page: "abc", pageSize: "7", from: "not-a-date", to: "2026-02-31" })).toEqual({
      page: 1,
      pageSize: 25,
      actorUserId: undefined,
      action: undefined,
      from: undefined,
      to: undefined,
    });
  });
});
