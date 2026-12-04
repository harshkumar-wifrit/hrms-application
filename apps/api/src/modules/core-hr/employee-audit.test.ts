import { beforeEach, describe, expect, it, vi } from "vitest";

const { tenantPrismaMock, listTenantAuditLogsMock, getEmployeeMock } = vi.hoisted(() => {
  const delegate = () => ({ findMany: vi.fn() });
  return {
    tenantPrismaMock: {
      department: delegate(),
      designation: delegate(),
      employee: delegate(),
      user: delegate(),
      legalEntity: delegate(),
      branch: delegate(),
      costCentre: delegate(),
    },
    listTenantAuditLogsMock: vi.fn(),
    getEmployeeMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({ tenantPrisma: tenantPrismaMock }));
vi.mock("../../lib/audit.js", () => ({ listTenantAuditLogs: listTenantAuditLogsMock, SYSTEM_ACTOR: "system" }));
vi.mock("./employee-service.js", () => ({ getEmployee: getEmployeeMock }));

import { AppError } from "../../lib/errors.js";
import { accessWith } from "../../test-support/access.js";
import { describeChanges, formatAuditValue, listEmployeeAudit, parseDiff, type NameLookup } from "./employee-audit.js";

const names: NameLookup = {
  departments: new Map([["d1", "Production"], ["d2", "Finance"]]),
  designations: new Map([["g1", "Line Supervisor"]]),
  employees: new Map([["m1", "Rahul Verma"]]),
  legalEntities: new Map([["le1", "Acme Textiles"], ["le2", "Acme Exports"]]),
  branches: new Map([["b1", "Head Office"]]),
  costCentres: new Map([["c1", "OPS · Operations"]]),
};

const ctx = { access: accessWith({ "employee:read": "all" }) };

describe("parseDiff", () => {
  it("keeps { from, to } entries and drops everything else", () => {
    expect(parseDiff({ name: { from: "A", to: "B" }, junk: "x", partial: { from: 1 } })).toEqual({
      name: { from: "A", to: "B" },
    });
  });

  it("treats a missing or non-object diff as no changes", () => {
    expect(parseDiff(null)).toEqual({});
    expect(parseDiff([1, 2])).toEqual({});
    expect(parseDiff("text")).toEqual({});
  });
});

describe("formatAuditValue", () => {
  it("writes an object value as readable key: value pairs, never [object Object] (the audit.export filters)", () => {
    expect(formatAuditValue("filter", { recordType: "Employee", ip: "10.0.0.1" }, names)).toBe("recordType: Employee, ip: 10.0.0.1");
    expect(formatAuditValue("filter", { source: "", action: null }, names)).toBe("none");
    expect(formatAuditValue("filter", {}, names)).toBe("none");
  });

  it("labels the fields cross-cutting audit rows carry", () => {
    expect(describeChanges({ filter: { from: null, to: { ip: "10.0.0.1" } }, rows: { from: null, to: 7 } }, names)).toEqual([
      { label: "Filters", from: null, to: "ip: 10.0.0.1" },
      { label: "Rows exported", from: null, to: "7" },
    ]);
  });

  it("resolves department, designation and manager ids to names", () => {
    expect(formatAuditValue("departmentId", "d1", names)).toBe("Production");
    expect(formatAuditValue("designationId", "g1", names)).toBe("Line Supervisor");
    expect(formatAuditValue("managerId", "m1", names)).toBe("Rahul Verma");
  });

  it("does not show a raw id for a record that no longer resolves", () => {
    expect(formatAuditValue("departmentId", "gone", names)).toBe("Deleted department");
    expect(formatAuditValue("designationId", "gone", names)).toBe("Deleted designation");
    expect(formatAuditValue("managerId", "gone", names)).toBe("Unknown employee");
  });

  it("resolves legal entity, branch and cost centre ids to names, and never shows a raw id (spec 24)", () => {
    expect(formatAuditValue("legalEntityId", "le1", names)).toBe("Acme Textiles");
    expect(formatAuditValue("branchId", "b1", names)).toBe("Head Office");
    expect(formatAuditValue("costCentreId", "c1", names)).toBe("OPS · Operations");
    expect(formatAuditValue("legalEntityId", "gone", names)).toBe("Unknown legal entity");
    expect(formatAuditValue("branchId", "gone", names)).toBe("Unknown branch");
    expect(formatAuditValue("costCentreId", "gone", names)).toBe("Unknown cost centre");
  });

  it("shows a fiscal-year start as a month name", () => {
    expect(formatAuditValue("fiscalYearStartMonth", 4, names)).toBe("April");
    expect(formatAuditValue("fiscalYearStartMonth", "1", names)).toBe("January");
  });

  it("formats the joined date without shifting it by a timezone", () => {
    expect(formatAuditValue("joinedAt", "2021-06-14", names)).toBe("14 Jun 2021");
  });

  it("capitalises the status and treats empty values as null", () => {
    expect(formatAuditValue("status", "exited", names)).toBe("Exited");
    expect(formatAuditValue("phone", null, names)).toBeNull();
    expect(formatAuditValue("phone", "", names)).toBeNull();
  });
});

describe("describeChanges", () => {
  it("labels each field and formats both sides", () => {
    expect(describeChanges({ departmentId: { from: "d1", to: "d2" }, phone: { from: null, to: "+91 98200 11422" } }, names)).toEqual([
      { label: "Department", from: "Production", to: "Finance" },
      { label: "Mobile", from: null, to: "+91 98200 11422" },
    ]);
  });

  it("labels the org-structure fields, and calls a branch or cost centre code just 'Code'", () => {
    expect(describeChanges({ legalEntityId: { from: "le1", to: "le2" }, branchId: { from: null, to: "b1" } }, names)).toEqual([
      { label: "Legal entity", from: "Acme Textiles", to: "Acme Exports" },
      { label: "Branch", from: null, to: "Head Office" },
    ]);
    expect(describeChanges({ code: { from: "HO", to: "HQ" } }, names)).toEqual([
      { label: "Employee code", from: "HO", to: "HQ" },
    ]);
    expect(describeChanges({ code: { from: "HO", to: "HQ" } }, names, "Branch")).toEqual([
      { label: "Code", from: "HO", to: "HQ" },
    ]);
    expect(describeChanges({ code: { from: "OPS", to: "OP2" } }, names, "CostCentre")[0]!.label).toBe("Code");
    expect(describeChanges({ fiscalYearStartMonth: { from: 4, to: 1 } }, names, "LegalEntity")).toEqual([
      { label: "Fiscal year starts", from: "April", to: "January" },
    ]);
  });

  it("labels the Add Employee wizard fields; disability stays [protected] and the account type reads as its label", () => {
    expect(
      describeChanges(
        {
          fatherName: { from: null, to: "Ramesh Kumar" },
          disabilityStatus: { from: null, to: "[protected]" },
          bankBranch: { from: null, to: "MG Road" },
          bankBranchAddress: { from: null, to: "12 MG Road, Bengaluru" },
          accountType: { from: null, to: "savings" },
        },
        names,
      ),
    ).toEqual([
      { label: "Father's name", from: null, to: "Ramesh Kumar" },
      { label: "Disability status", from: null, to: "[protected]" },
      { label: "Bank branch", from: null, to: "MG Road" },
      { label: "Branch address", from: null, to: "12 MG Road, Bengaluru" },
      { label: "Account type", from: null, to: "Savings" },
    ]);
  });

  it("falls back to the field name for a field it has no label for", () => {
    expect(describeChanges({ shiftId: { from: "a", to: "b" } }, names)).toEqual([
      { label: "shiftId", from: "a", to: "b" },
    ]);
  });
});

describe("listEmployeeAudit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEmployeeMock.mockResolvedValue({ id: "e1" });
    tenantPrismaMock.department.findMany.mockResolvedValue([]);
    tenantPrismaMock.designation.findMany.mockResolvedValue([]);
    tenantPrismaMock.employee.findMany.mockResolvedValue([]);
    tenantPrismaMock.user.findMany.mockResolvedValue([]);
  });

  it("is a 404 — and reads no audit rows — when the employee is not visible to the caller", async () => {
    getEmployeeMock.mockRejectedValue(new AppError(404, "NOT_FOUND", "Employee not found"));

    await expect(listEmployeeAudit("other-tenant-id", ctx)).rejects.toMatchObject({ status: 404 });
    expect(getEmployeeMock).toHaveBeenCalledWith("other-tenant-id", ctx);
    expect(listTenantAuditLogsMock).not.toHaveBeenCalled();
  });

  it("reads only this employee's rows and returns an empty list when there are none", async () => {
    listTenantAuditLogsMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });

    await expect(listEmployeeAudit("e1", ctx)).resolves.toEqual({ items: [], total: 0 });
    expect(listTenantAuditLogsMock).toHaveBeenCalledWith({ recordType: "Employee", recordId: "e1", pageSize: 100 });
    // Nothing to resolve, so no lookups are made.
    expect(tenantPrismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("returns oldest first, with actor and reference names resolved", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      // The reader hands back newest first.
      items: [
        {
          id: "a2",
          actorUserId: "u1",
          action: "employee.update",
          createdAt: new Date("2026-04-01T09:12:00.000Z"),
          diff: { departmentId: { from: "d1", to: "d2" }, managerId: { from: null, to: "m1" } },
        },
        {
          id: "a1",
          actorUserId: "u2",
          action: "employee.create",
          createdAt: new Date("2021-06-14T11:03:00.000Z"),
          diff: { name: { from: null, to: "Arjun Mehta" } },
        },
      ],
      total: 2,
      page: 1,
      pageSize: 100,
    });
    tenantPrismaMock.department.findMany.mockResolvedValue([{ id: "d1", name: "Production" }, { id: "d2", name: "Finance" }]);
    tenantPrismaMock.employee.findMany.mockResolvedValue([{ id: "m1", name: "Rahul Verma" }]);
    tenantPrismaMock.user.findMany.mockResolvedValue([
      { id: "u1", email: "neha@acme.in", employee: { name: "Neha Kapoor" } },
      { id: "u2", email: "priya@acme.in", employee: null },
    ]);

    const result = await listEmployeeAudit("e1", ctx);

    expect(result.total).toBe(2);
    expect(result.items.map((entry) => entry.id)).toEqual(["a1", "a2"]);
    expect(result.items[0]).toMatchObject({
      createdAt: "2021-06-14T11:03:00.000Z",
      action: "employee.create",
      // A login with no HR record falls back to its email.
      actor: "priya@acme.in",
      changes: [{ label: "Name", from: null, to: "Arjun Mehta" }],
    });
    expect(result.items[1]).toMatchObject({
      actor: "Neha Kapoor",
      changes: [
        { label: "Department", from: "Production", to: "Finance" },
        { label: "Reporting manager", from: null, to: "Rahul Verma" },
      ],
    });
  });

  it("shows an unknown actor and no changes for a row it cannot interpret", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [{ id: "a1", actorUserId: "gone", action: "employee.update", createdAt: new Date("2026-04-01T00:00:00.000Z"), diff: null }],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    tenantPrismaMock.user.findMany.mockResolvedValue([]);

    const result = await listEmployeeAudit("e1", ctx);

    expect(result.items[0]).toMatchObject({ actor: "Unknown user", changes: [] });
  });

  it("reports the full total when more rows exist than were returned", async () => {
    listTenantAuditLogsMock.mockResolvedValue({
      items: [{ id: "a1", actorUserId: "u1", action: "employee.update", createdAt: new Date(), diff: {} }],
      total: 250,
      page: 1,
      pageSize: 100,
    });

    const result = await listEmployeeAudit("e1", ctx);

    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(250);
  });
});
