import { describe, expect, it, vi } from "vitest";

// tenant-scope.ts calls appPrisma.$extends(...) at module load time — stub it out so this test doesn't
// need a real DATABASE_URL. Nothing here exercises the real `tenantPrisma` export.
vi.mock("./prisma.js", () => ({
  appPrisma: { $extends: vi.fn(() => ({})) },
}));

import {
  applyTenantScope,
  runWithTenantContext,
  tenantScopeMiddleware,
  TENANT_SCOPED_MODELS,
} from "./tenant-scope.js";

describe("applyTenantScope", () => {
  it("adds a tenantId filter to a findMany with no where clause", () => {
    expect(applyTenantScope("findMany", {}, "tenant-a")).toEqual({ where: { tenantId: "tenant-a" } });
  });

  it("merges tenantId into an existing where clause without dropping other filters", () => {
    expect(applyTenantScope("findMany", { where: { status: "active" } }, "tenant-a")).toEqual({
      where: { status: "active", tenantId: "tenant-a" },
    });
  });

  it("merges tenantId into findUnique's where so a cross-tenant id resolves to nothing", () => {
    expect(applyTenantScope("findUnique", { where: { id: "emp-1" } }, "tenant-a")).toEqual({
      where: { id: "emp-1", tenantId: "tenant-a" },
    });
  });

  it("tags tenantId onto create data", () => {
    expect(applyTenantScope("create", { data: { name: "Acme" } }, "tenant-a")).toEqual({
      data: { name: "Acme", tenantId: "tenant-a" },
    });
  });

  it("tags tenantId onto every row of a createMany", () => {
    expect(
      applyTenantScope("createMany", { data: [{ name: "A" }, { name: "B" }] }, "tenant-a"),
    ).toEqual({
      data: [
        { name: "A", tenantId: "tenant-a" },
        { name: "B", tenantId: "tenant-a" },
      ],
    });
  });

  it("scopes both sides of an upsert", () => {
    expect(
      applyTenantScope(
        "upsert",
        { where: { id: "emp-1" }, create: { name: "Acme" }, update: { name: "Acme 2" } },
        "tenant-a",
      ),
    ).toEqual({
      where: { id: "emp-1", tenantId: "tenant-a" },
      create: { name: "Acme", tenantId: "tenant-a" },
      update: { name: "Acme 2" },
    });
  });

  it("scopes update and delete by their where clause", () => {
    expect(applyTenantScope("update", { where: { id: "emp-1" }, data: { name: "x" } }, "tenant-a")).toEqual(
      { where: { id: "emp-1", tenantId: "tenant-a" }, data: { name: "x" } },
    );
    expect(applyTenantScope("delete", { where: { id: "emp-1" } }, "tenant-a")).toEqual({
      where: { id: "emp-1", tenantId: "tenant-a" },
    });
  });

  it("scopes updateMany/deleteMany/count/aggregate/groupBy by their where clause", () => {
    for (const operation of ["updateMany", "deleteMany", "count", "aggregate", "groupBy"]) {
      expect(applyTenantScope(operation, {}, "tenant-a")).toEqual({ where: { tenantId: "tenant-a" } });
    }
  });
});

describe("tenantScopeMiddleware", () => {
  it("passes non-tenant-scoped models straight through, untouched", async () => {
    const query = vi.fn(async (args: unknown) => args);

    await runWithTenantContext("tenant-a", async () => {
      const result = await tenantScopeMiddleware({
        model: "Tenant",
        operation: "findMany",
        args: { where: { slug: "acme" } },
        query,
      });
      expect(result).toEqual({ where: { slug: "acme" } });
    });

    expect(query).toHaveBeenCalledWith({ where: { slug: "acme" } });
  });

  it("passes raw queries with no model straight through", async () => {
    const query = vi.fn(async (args: unknown) => args);
    const result = await tenantScopeMiddleware({ operation: "queryRaw", args: {}, query });
    expect(result).toEqual({});
    expect(query).toHaveBeenCalledWith({});
  });

  it("scopes a tenant-scoped model's query to the current tenant context", async () => {
    const query = vi.fn(async (args: unknown) => args);

    const result = await runWithTenantContext("tenant-a", () =>
      tenantScopeMiddleware({ model: "Employee", operation: "findMany", args: {}, query }),
    );

    expect(result).toEqual({ where: { tenantId: "tenant-a" } });
    expect(query).toHaveBeenCalledWith({ where: { tenantId: "tenant-a" } });
  });

  it("throws — never silently runs unscoped — when a tenant-scoped model is queried with no context", async () => {
    const query = vi.fn(async (args: unknown) => args);

    await expect(
      tenantScopeMiddleware({ model: "Employee", operation: "findMany", args: {}, query }),
    ).rejects.toThrow(/tenant context/i);

    expect(query).not.toHaveBeenCalled();
  });

  it("isolates two tenants' contexts running concurrently", async () => {
    const query = vi.fn(async (args: unknown) => args);

    const [resultA, resultB] = await Promise.all([
      runWithTenantContext("tenant-a", () =>
        tenantScopeMiddleware({ model: "Employee", operation: "findMany", args: {}, query }),
      ),
      runWithTenantContext("tenant-b", () =>
        tenantScopeMiddleware({ model: "Employee", operation: "findMany", args: {}, query }),
      ),
    ]);

    expect(resultA).toEqual({ where: { tenantId: "tenant-a" } });
    expect(resultB).toEqual({ where: { tenantId: "tenant-b" } });
  });

  it("covers every model listed under TENANT SCOPE in schema.prisma", () => {
    expect([...TENANT_SCOPED_MODELS].sort()).toEqual(
      [
        // Spec 52-56 attendance tables, each carrying tenantId and row-level security.
        "PunchLocation",
        "PunchReview",
        "LocationAcknowledgement",
        "AttendanceDayRevision",
        "AttendanceRegularization",
        "PostLockAdjustment",
        "AttendanceLockDay",
        "AttendanceErrorReport",
        "AttendanceNoticeClaim",
        "User",
        "Employee",
        "EmployeeGroup",
        "EmployeeGroupMembership",
        "Department",
        "Designation",
        "LegalEntity",
        "Branch",
        "CostCentre",
        "RoleDefinition",
        "RoleGrant",
        "UserRole",
        "FieldGrant",
        "ImportBatch",
        "ImportRow",
        "Notification",
        "NotificationPreference",
        "NotificationDelivery",
        "NotificationTemplateOverride",
        "NotificationUserSetting",
        "NotificationDigest",
        "PolicyVersion",
        "PeriodLock",
        "EmployeeEducation",
        "BankAccount",
        "StatutoryIdentifier",
        "DependentContact",
        "EmployeeCodeCounter",
        "EmploymentEvent",
        "ReportingLine",
        "DocumentType",
        "Document",
        "DocumentReminder",
        "ApprovalChain",
        "ApprovalRequest",
        "ApprovalStep",
        "Delegation",
        "ProfileChange",
        "Resignation",
        "OnboardingTemplate",
        "OnboardingTemplateVersion",
        "EmployeeJoining",
        "JoiningFormItem",
        "TaskBundle",
        "Task",
        "HolidayCalendar",
        "Holiday",
        "HolidayCalendarAssignment",
        "EmployeeOptionalHoliday",
        "UserPermissionOverride",
        "DeviceUserMap",
        "PunchLog",
        "AttendanceDay",
        "Shift",
        "ShiftVersion",
        "RotationPattern",
        "RotationPatternStep",
        "ShiftAssignment",
        "ShiftDefault",
        "RosterOverride",
        "LeaveRequest",
        "LeaveType",
        "LeaveLedgerEntry",
        "AuditLog",
        "Job",
        "JobSchedule",
      ].sort(),
    );
  });
});
