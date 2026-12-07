import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmployeeInput, EmployeeListQuery } from "@hrms/shared";

const { tx, tenantPrismaMock, writeAuditMock, resolveVisibleMock, lockOrgUnitMock, codeFormatMock, issueCodeMock, duplicatesMock } = vi.hoisted(() => {
  const delegate = () => ({
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  });
  const tx = {
    employee: delegate(),
    department: delegate(),
    designation: delegate(),
    legalEntity: delegate(),
    branch: delegate(),
    costCentre: delegate(),
    user: delegate(),
    employmentEvent: delegate(),
    reportingLine: delegate(),
  };
  return {
    tx,
    tenantPrismaMock: {
      ...tx,
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown, _options?: unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
    resolveVisibleMock: vi.fn(),
    lockOrgUnitMock: vi.fn(),
    codeFormatMock: vi.fn(),
    issueCodeMock: vi.fn(),
    duplicatesMock: vi.fn(),
  };
});

// tenantTransaction() is the interactive-transaction helper; the mock forwards it to the same spy the
// assertions below read, so "a transaction was (not) opened" and its options are checked as before.
vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: tenantPrismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown, options?: unknown) => tenantPrismaMock.$transaction(callback, options),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));
vi.mock("../../lib/access/ownership.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Decision OWN-1: no owner and no legacy owner record in these tests.
  isOrganizationOwner: async () => false,
  outsideWorkforceIds: async () => [],
  workforceWhere: async () => ({}),
  isInWorkforce: async () => true,
  assertInWorkforce: async () => undefined,
}));
// Only the lookup is faked; `coversPlacement` is the real one, so a scoped writer is judged by the real rule.
vi.mock("../../lib/access/scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/access/scope.js")>()),
  resolveVisibleEmployeeIds: resolveVisibleMock,
}));
// lockOrgUnit issues raw SQL (FOR SHARE) that only a real database can run; here it just reports a unit's status.
vi.mock("./org-structure-service.js", () => ({ lockOrgUnit: lockOrgUnitMock }));
// The code counter and the duplicate search are raw SQL (employee-code.ts, employee-duplicates.ts — covered by the
// integration suite); here they only report a format, a code and the matches.
vi.mock("./employee-code.js", () => ({
  resolveCodeFormat: codeFormatMock,
  issueEmployeeCode: issueCodeMock,
  previewEmployeeCode: vi.fn(),
}));
vi.mock("./employee-duplicates.js", () => ({ checkContactDuplicates: duplicatesMock }));

import { Prisma } from "../../generated/prisma/client.js";
import { EMPLOYEE_ID_FORMAT_DEFAULTS } from "../../lib/policy/types/employee-id-format.js";
import {
  buildEmployeeOrderBy,
  buildEmployeeWhere,
  createEmployee,
  diffEmployee,
  getEmployee,
  listEmployeeOptions,
  listEmployees,
  searchManagerOptions,
  updateEmployee,
  type EmployeeValues,
} from "./employee-service.js";

import { accessWith } from "../../test-support/access.js";

// A caller who may read and write every employee — the tenant_admin / hr case. `resolveVisibleMock` says "everyone" (null).
const ALL = accessWith({ "employee:read": "all", "employee:write": "all" });
const ctx = { tenantId: "t1", actorUserId: "u1", access: ALL };

const input = (overrides: Partial<EmployeeInput> = {}): EmployeeInput => ({
  code: "ACM-0249",
  name: "Asha Rao",
  email: "asha@acme.in",
  phone: null,
  joinedAt: "2026-04-01",
  departmentId: null,
  designationId: null,
  legalEntityId: "le1",
  branchId: null,
  costCentreId: null,
  managerId: null,
  status: "active",
  acknowledgeDuplicate: false,
  duplicateReason: null,
  ...overrides,
});

/** The stored values a diff compares — the input with a resolved code and no acknowledgement. */
const values = (overrides: Partial<EmployeeValues> = {}): EmployeeValues => {
  const { acknowledgeDuplicate: _a, duplicateReason: _r, ...rest } = input();
  return { ...rest, code: "ACM-0249", ...overrides };
};

const row =(overrides: Record<string, unknown> = {}) => ({
  id: "e1",
  code: "ACM-0249",
  name: "Asha Rao",
  email: "asha@acme.in",
  phone: null,
  joinedAt: new Date("2026-04-01T00:00:00.000Z"),
  status: "active",
  departmentId: null,
  designationId: null,
  legalEntityId: "le1",
  branchId: null,
  costCentreId: null,
  managerId: null,
  department: null,
  designation: null,
  legalEntity: { id: "le1", name: "Acme Textiles" },
  branch: null,
  costCentre: null,
  manager: null,
  ...overrides,
});

const query = (overrides: Partial<EmployeeListQuery> = {}): EmployeeListQuery => ({
  page: 1,
  pageSize: 25,
  sort: "name",
  dir: "asc",
  q: "",
  status: "active",
  ...overrides,
});

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("boom", { code, clientVersion: "test" });

beforeEach(() => {
  vi.clearAllMocks();
  writeAuditMock.mockReset();
  resolveVisibleMock.mockReset();
  resolveVisibleMock.mockResolvedValue(null);
  lockOrgUnitMock.mockReset();
  // Default: every unit looked up exists and is active.
  lockOrgUnitMock.mockResolvedValue("active");
  // Default: no ID format published (typed codes allowed), and no duplicates.
  codeFormatMock.mockReset();
  codeFormatMock.mockResolvedValue({ format: EMPLOYEE_ID_FORMAT_DEFAULTS, fromPolicy: false, manualAllowed: true });
  issueCodeMock.mockReset();
  issueCodeMock.mockResolvedValue("EMP-0007");
  duplicatesMock.mockReset();
  duplicatesMock.mockResolvedValue(null);
  tenantPrismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
});

describe("buildEmployeeWhere", () => {
  it("defaults to the status filter only", () => {
    expect(buildEmployeeWhere(query(), null)).toEqual({ status: "active" });
  });

  it("omits the status filter for 'all'", () => {
    expect(buildEmployeeWhere(query({ status: "all" }), null)).toEqual({});
  });

  it("searches name, code and email case-insensitively", () => {
    expect(buildEmployeeWhere(query({ q: "asha" }), null).OR).toEqual([
      { name: { contains: "asha", mode: "insensitive" } },
      { code: { contains: "asha", mode: "insensitive" } },
      { email: { contains: "asha", mode: "insensitive" } },
    ]);
  });

  it("applies department and designation filters", () => {
    const where = buildEmployeeWhere(query({ departmentId: "d1", designationId: "g1" }), null);
    expect(where).toMatchObject({ departmentId: "d1", designationId: "g1" });
  });

  it("applies legal entity and branch filters (spec 24)", () => {
    expect(buildEmployeeWhere(query({ legalEntityId: "le1", branchId: "b1" }), null)).toMatchObject({
      legalEntityId: "le1",
      branchId: "b1",
    });
  });

  it("restricts to the visible ids when the caller is scoped", () => {
    expect(buildEmployeeWhere(query(), ["e2", "e3"]).id).toEqual({ in: ["e2", "e3"] });
  });
});

describe("buildEmployeeOrderBy", () => {
  it("sorts relations by their name and always ends on id for stable paging", () => {
    expect(buildEmployeeOrderBy("department", "desc")).toEqual([{ department: { name: "desc" } }, { id: "asc" }]);
    expect(buildEmployeeOrderBy("manager", "asc")).toEqual([{ manager: { name: "asc" } }, { id: "asc" }]);
    expect(buildEmployeeOrderBy("joinedAt", "desc")).toEqual([{ joinedAt: "desc" }, { id: "asc" }]);
  });
});

describe("diffEmployee", () => {
  it("returns changed fields only", () => {
    expect(diffEmployee(values(), values({ name: "Asha R", managerId: "e9" }))).toEqual({
      name: { from: "Asha Rao", to: "Asha R" },
      managerId: { from: null, to: "e9" },
    });
  });

  it("is empty when nothing changed", () => {
    expect(diffEmployee(values(), values())).toEqual({});
  });
});

describe("listEmployeeOptions", () => {
  it("returns departments, designations, legal entities, branches and cost centres, flagging inactive ones", async () => {
    tx.department.findMany.mockResolvedValue([{ id: "d1", name: "Production" }]);
    tx.designation.findMany.mockResolvedValue([{ id: "g1", name: "Helper" }]);
    tx.legalEntity.findMany.mockResolvedValue([
      { id: "le2", name: "Zeta Exports", status: "inactive" },
      { id: "le1", name: "Acme Textiles", status: "active" },
    ]);
    tx.branch.findMany.mockResolvedValue([{ id: "b1", name: "Head Office", legalEntityId: "le1", status: "active" }]);
    tx.costCentre.findMany.mockResolvedValue([
      { id: "c2", code: "OPS", name: "Operations", status: "active" },
      { id: "c1", code: "ADM", name: "Admin", status: "inactive" },
    ]);

    expect(await listEmployeeOptions()).toEqual({
      departments: [{ id: "d1", name: "Production" }],
      designations: [{ id: "g1", name: "Helper" }],
      legalEntities: [
        { id: "le1", name: "Acme Textiles", active: true },
        { id: "le2", name: "Zeta Exports", active: false },
      ],
      branches: [{ id: "b1", name: "Head Office", legalEntityId: "le1", active: true }],
      costCentres: [
        { id: "c1", code: "ADM", name: "Admin", active: false },
        { id: "c2", code: "OPS", name: "Operations", active: true },
      ],
    });
  });
});

describe("listEmployees", () => {
  it("pages on the server and returns the total", async () => {
    tx.employee.findMany.mockResolvedValue([row()]);
    tx.employee.count.mockResolvedValue(61);

    const result = await listEmployees(query({ page: 3, pageSize: 25 }), { access: ALL });

    expect(tx.employee.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 50, take: 25 }));
    expect(result).toMatchObject({ total: 61, page: 3, pageSize: 25 });
    expect(result.items[0]).toMatchObject({ id: "e1", joinedAt: "2026-04-01" });
  });

  it("limits a manager to their direct and indirect reports", async () => {
    resolveVisibleMock.mockResolvedValue(["e2", "e3"]);
    tx.employee.findMany.mockResolvedValue([]);
    tx.employee.count.mockResolvedValue(0);
    const manager = accessWith({ "employee:read": "team" }, { employeeId: "m1" });

    await listEmployees(query(), { access: manager });

    expect(resolveVisibleMock).toHaveBeenCalledWith(manager, "employee:read");
    expect(tx.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ["e2", "e3"] } }) }),
    );
  });

  it("shows a caller whose scope reaches nobody nothing", async () => {
    resolveVisibleMock.mockResolvedValue([]);
    tx.employee.findMany.mockResolvedValue([]);
    tx.employee.count.mockResolvedValue(0);

    await listEmployees(query(), { access: accessWith({ "employee:read": "team" }, { employeeId: null }) });

    expect(tx.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [] } }) }),
    );
  });
});

describe("getEmployee", () => {
  it("returns 404 for a manager asking for someone outside their team, without querying the row", async () => {
    resolveVisibleMock.mockResolvedValue(["e2"]);

    await expect(getEmployee("e-other", { access: accessWith({ "employee:read": "team" }) })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(tx.employee.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the scoped lookup finds nothing (another tenant's id)", async () => {
    tx.employee.findUnique.mockResolvedValue(null);

    await expect(getEmployee("e-x", { access: ALL })).rejects.toMatchObject({ status: 404 });
  });

  it("returns a report of the manager", async () => {
    resolveVisibleMock.mockResolvedValue(["e1"]);
    tx.employee.findUnique.mockResolvedValue(row());

    expect(await getEmployee("e1", { access: accessWith({ "employee:read": "team" }) })).toMatchObject({ id: "e1" });
  });
});

describe("searchManagerOptions", () => {
  it("only offers active employees and caps the result", async () => {
    tx.employee.findMany.mockResolvedValue([]);

    await searchManagerOptions("ash");

    expect(tx.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: "active" }), take: 20 }),
    );
  });
});

describe("createEmployee", () => {
  it("creates the employee and writes one audit row with the set fields in the same transaction", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.create.mockResolvedValue(row());

    const item = await createEmployee(input(), ctx);

    expect(item).toMatchObject({ id: "e1", code: "ACM-0249" });
    expect(tx.employee.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: "t1", joinedAt: new Date("2026-04-01T00:00:00.000Z") }),
      }),
    );
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "t1",
        actorUserId: "u1",
        action: "employee.create",
        recordType: "Employee",
        recordId: "e1",
        diff: expect.objectContaining({ code: { from: null, to: "ACM-0249" } }),
      }),
    );
  });

  it("EMP-002 — starts the employment history in the same transaction: a join event, and a primary line to the manager", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue({ managerId: null });
    tx.designation.findUnique.mockResolvedValue({ id: "des1" });
    tx.employee.create.mockResolvedValue(row());

    await createEmployee(input({ managerId: "m1", designationId: "des1" }), ctx);

    expect(tx.employmentEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "t1",
        employeeId: "e1",
        type: "join",
        effectiveDate: new Date("2026-04-01T00:00:00.000Z"),
        createdBy: "u1",
        appliedAt: expect.any(Date),
        changes: expect.objectContaining({
          designationId: { from: null, to: "des1" },
          managerId: { from: null, to: "m1" },
          status: { from: null, to: "active" },
        }),
      }),
    });
    expect(tx.reportingLine.create).toHaveBeenCalledWith({
      data: { tenantId: "t1", employeeId: "e1", managerEmployeeId: "m1", kind: "primary", effectiveFrom: new Date("2026-04-01T00:00:00.000Z") },
    });
  });

  it("writes no reporting line for an employee without a manager", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.create.mockResolvedValue(row());

    await createEmployee(input(), ctx);

    expect(tx.employmentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.reportingLine.create).not.toHaveBeenCalled();
  });

  it("rejects a duplicate code as a field error and creates nothing", async () => {
    tx.employee.findFirst.mockResolvedValue({ id: "e-existing" });

    await expect(createEmployee(input(), ctx)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      field: "code",
    });
    expect(tx.employee.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("turns the unique-constraint backstop (a racing create) into the same field error", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.create.mockRejectedValue(prismaError("P2002"));

    await expect(createEmployee(input(), ctx)).rejects.toMatchObject({ code: "VALIDATION_ERROR", field: "code" });
  });

  it("rejects a department that isn't this tenant's", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.department.findUnique.mockResolvedValue(null);

    await expect(createEmployee(input({ departmentId: "d-foreign" }), ctx)).rejects.toMatchObject({
      field: "departmentId",
    });
    expect(tx.employee.create).not.toHaveBeenCalled();
  });

  it("rejects a manager that isn't in this tenant", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.findUnique.mockResolvedValue(null);

    await expect(createEmployee(input({ managerId: "e-foreign" }), ctx)).rejects.toMatchObject({
      field: "managerId",
    });
  });

  it("rejects when the audit write fails, so the transaction rolls the insert back", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.create.mockResolvedValue(row());
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(createEmployee(input(), ctx)).rejects.toThrow("audit down");
  });
});

describe("employee codes from the ID format (spec 34)", () => {
  const formatInForce = { format: { ...EMPLOYEE_ID_FORMAT_DEFAULTS, prefix: "ACM" }, fromPolicy: true, manualAllowed: false };

  it("generates the code when none is typed, resolving the format for the employee's entity, branch and joining date", async () => {
    codeFormatMock.mockResolvedValue(formatInForce);
    issueCodeMock.mockResolvedValue("ACM-0142");
    tx.employee.create.mockResolvedValue(row({ code: "ACM-0142" }));

    await createEmployee(input({ code: null, branchId: null }), ctx);

    expect(codeFormatMock).toHaveBeenCalledWith(tx, "t1", expect.objectContaining({ legalEntityId: "le1", branchId: null, joinedAt: "2026-04-01" }));
    expect(issueCodeMock).toHaveBeenCalledWith(tx, "t1", formatInForce.format);
    expect(tx.employee.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ code: "ACM-0142" }) }));
    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ diff: expect.objectContaining({ code: { from: null, to: "ACM-0142" } }) }));
  });

  it("refuses a typed code while a published format does not allow typed codes", async () => {
    codeFormatMock.mockResolvedValue(formatInForce);

    await expect(createEmployee(input({ code: "MANUAL-1" }), ctx)).rejects.toMatchObject({ status: 400, field: "code" });
    expect(issueCodeMock).not.toHaveBeenCalled();
    expect(tx.employee.create).not.toHaveBeenCalled();
  });

  it("accepts a typed code when the format allows it", async () => {
    codeFormatMock.mockResolvedValue({ ...formatInForce, manualAllowed: true });
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.create.mockResolvedValue(row({ code: "MANUAL-1" }));

    await createEmployee(input({ code: "MANUAL-1" }), ctx);

    expect(issueCodeMock).not.toHaveBeenCalled();
    expect(tx.employee.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ code: "MANUAL-1" }) }));
  });

  it("a generated code that a simultaneous typed code took first is a retryable 409, not a field error", async () => {
    tx.employee.create.mockRejectedValue(prismaError("P2002"));

    await expect(createEmployee(input({ code: null }), ctx)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("keeps the stored code when an edit sends none, and refuses changing it under a format without typed codes", async () => {
    tx.employee.findUnique.mockResolvedValue(row());
    await updateEmployee("e1", input({ code: null }), ctx);
    expect(tx.employee.update).not.toHaveBeenCalled();

    codeFormatMock.mockResolvedValue(formatInForce);
    await expect(updateEmployee("e1", input({ code: "ACM-9999" }), ctx)).rejects.toMatchObject({ field: "code" });
    expect(tx.employee.update).not.toHaveBeenCalled();
  });
});

describe("duplicate phone and email (spec 34, EMP-006)", () => {
  it("checks a new employee's phone and work email, and records an acknowledged match on the audit row", async () => {
    duplicatesMock.mockResolvedValue({ reason: "Rehire of a former employee", codes: "ACM-0087" });
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.create.mockResolvedValue(row());

    await createEmployee(input({ phone: "+91 98450 12345", acknowledgeDuplicate: true, duplicateReason: "Rehire of a former employee" }), ctx);

    expect(duplicatesMock).toHaveBeenCalledWith(
      tx,
      "t1",
      { employeeId: null, phone: "+91 98450 12345", emails: ["asha@acme.in"] },
      expect.objectContaining({ acknowledgeDuplicate: true }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        reason: "Rehire of a former employee",
        diff: expect.objectContaining({ duplicateOf: { from: null, to: "ACM-0087" } }),
      }),
    );
  });

  it("stops before writing when the check refuses", async () => {
    duplicatesMock.mockRejectedValue(Object.assign(new Error("dup"), { status: 409, code: "DUPLICATE_SUSPECTED" }));

    await expect(createEmployee(input(), ctx)).rejects.toMatchObject({ code: "DUPLICATE_SUSPECTED" });
    expect(tx.employee.create).not.toHaveBeenCalled();
    expect(issueCodeMock).not.toHaveBeenCalled();
  });

  it("an edit checks only a phone or email that changed", async () => {
    tx.employee.findUnique.mockResolvedValue(row());
    tx.employee.update.mockResolvedValue(row({ name: "Asha R" }));

    await updateEmployee("e1", input({ name: "Asha R" }), ctx);
    expect(duplicatesMock).not.toHaveBeenCalled();

    tx.employee.update.mockResolvedValue(row({ phone: "98450 12345" }));
    await updateEmployee("e1", input({ phone: "98450 12345" }), ctx);
    expect(duplicatesMock).toHaveBeenCalledWith(tx, "t1", { employeeId: "e1", phone: "98450 12345", emails: [] }, expect.anything());
  });
});

describe("organization structure references (spec 24)", () => {
  const branchRow = (overrides: Record<string, unknown> = {}) => ({ legalEntityId: "le1", ...overrides });

  it("creates an employee on the chosen legal entity, branch and cost centre", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.branch.findUnique.mockResolvedValue(branchRow());
    tx.employee.create.mockResolvedValue(row({ branchId: "b1", costCentreId: "c1" }));

    await createEmployee(input({ branchId: "b1", costCentreId: "c1" }), ctx);

    expect(tx.employee.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: "t1", legalEntityId: "le1", branchId: "b1", costCentreId: "c1" }),
      }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        diff: expect.objectContaining({
          legalEntityId: { from: null, to: "le1" },
          branchId: { from: null, to: "b1" },
          costCentreId: { from: null, to: "c1" },
        }),
      }),
    );
  });

  it("rejects a legal entity that is not this tenant's (the lookup finds nothing) as a field error", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    lockOrgUnitMock.mockResolvedValueOnce(null);

    await expect(createEmployee(input({ legalEntityId: "le-foreign" }), ctx)).rejects.toMatchObject({
      status: 400,
      field: "legalEntityId",
    });
    expect(tx.employee.create).not.toHaveBeenCalled();
    expect(lockOrgUnitMock).toHaveBeenCalledWith(tx, "LegalEntity", "le-foreign", "t1", "SHARE");
  });

  it("rejects a deactivated legal entity", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    lockOrgUnitMock.mockResolvedValueOnce("inactive");

    await expect(createEmployee(input(), ctx)).rejects.toMatchObject({
      field: "legalEntityId",
      message: "That legal entity is inactive",
    });
  });

  it("rejects a branch of a different legal entity with a 400 on branchId, and creates nothing", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.branch.findUnique.mockResolvedValue(branchRow({ legalEntityId: "le-other" }));

    await expect(createEmployee(input({ branchId: "b-other" }), ctx)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      field: "branchId",
      message: "That branch belongs to a different legal entity",
    });
    expect(tx.employee.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("rejects a branch that is not this tenant's, a deactivated branch, and a foreign cost centre", async () => {
    tx.employee.findFirst.mockResolvedValue(null);

    tx.branch.findUnique.mockResolvedValueOnce(null);
    await expect(createEmployee(input({ branchId: "b-foreign" }), ctx)).rejects.toMatchObject({ field: "branchId" });

    tx.branch.findUnique.mockResolvedValueOnce(branchRow());
    lockOrgUnitMock.mockResolvedValueOnce("active").mockResolvedValueOnce("inactive");
    await expect(createEmployee(input({ branchId: "b-off" }), ctx)).rejects.toMatchObject({
      field: "branchId",
      message: "That branch is inactive",
    });

    lockOrgUnitMock.mockResolvedValueOnce("active").mockResolvedValueOnce(null);
    await expect(createEmployee(input({ costCentreId: "c-foreign" }), ctx)).rejects.toMatchObject({
      field: "costCentreId",
    });
    expect(tx.employee.create).not.toHaveBeenCalled();
  });

  it("does not re-check units an edit leaves alone, so an employee on a since-deactivated unit stays editable", async () => {
    tx.employee.findUnique.mockResolvedValue(row({ branchId: "b1", costCentreId: "c1" }));
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.update.mockResolvedValue(row({ name: "Asha R", branchId: "b1", costCentreId: "c1" }));
    lockOrgUnitMock.mockResolvedValue("inactive");

    await updateEmployee("e1", input({ name: "Asha R", branchId: "b1", costCentreId: "c1" }), ctx);

    expect(lockOrgUnitMock).not.toHaveBeenCalled();
    expect(tx.branch.findUnique).not.toHaveBeenCalled();
    expect(tx.employee.update).toHaveBeenCalledWith(expect.objectContaining({ data: { name: "Asha R" } }));
  });

  it("changes a cost centre on an edit, checking the new one", async () => {
    tx.employee.findUnique.mockResolvedValue(row({ costCentreId: "c1" }));
    tx.employee.update.mockResolvedValue(row({ costCentreId: "c2" }));

    await updateEmployee("e1", input({ costCentreId: "c2" }), ctx);

    expect(lockOrgUnitMock).toHaveBeenCalledWith(tx, "CostCentre", "c2", "t1", "SHARE");
    expect(tx.employee.update).toHaveBeenCalledWith(expect.objectContaining({ data: { costCentreId: "c2" } }));
  });
});

describe("updateEmployee", () => {
  it("writes a diff-only audit row for the fields that changed", async () => {
    tx.employee.findUnique.mockResolvedValue(row());
    tx.employee.findFirst.mockResolvedValue(null);
    tx.employee.update.mockResolvedValue(row({ name: "Asha R" }));

    await updateEmployee("e1", input({ name: "Asha R" }), ctx);

    expect(tx.employee.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "e1" }, data: { name: "Asha R" } }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "employee.update",
        recordId: "e1",
        diff: { name: { from: "Asha Rao", to: "Asha R" } },
      }),
    );
  });

  it("is a no-op — no update, no audit row — when nothing changed", async () => {
    tx.employee.findUnique.mockResolvedValue(row());

    await updateEmployee("e1", input(), ctx);

    expect(tx.employee.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("returns 404 for an id the scoped client can't see", async () => {
    tx.employee.findUnique.mockResolvedValue(null);

    await expect(updateEmployee("e-foreign", input(), ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.employee.update).not.toHaveBeenCalled();
  });

  // Spec 35: these are the projection of the employment history. An edit that changes one is refused — the change is
  // an event with an effective date (employment-history-service) — and nothing is written.
  it.each([
    ["legalEntityId", { legalEntityId: "le2" }],
    ["branchId", { branchId: "b1" }],
    ["departmentId", { departmentId: "d2" }],
    ["designationId", { designationId: "des2" }],
    ["managerId", { managerId: "e2" }],
    ["status", { status: "exited" as const }],
  ])("EMP-002 — refuses changing %s on the record, pointing to Change job details", async (field, change) => {
    tx.employee.findUnique.mockResolvedValue(row());

    await expect(updateEmployee("e1", input(change), ctx)).rejects.toMatchObject({
      status: 400,
      field,
      message: expect.stringContaining("Change job details"),
    });
    expect(tx.employee.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("reports a serialization failure as a retryable 409", async () => {
    tenantPrismaMock.$transaction.mockRejectedValue(prismaError("P2034"));

    await expect(updateEmployee("e1", input({ name: "Asha R" }), ctx)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    });
  });

  it("reports a conflict detected only at COMMIT (bare driver-adapter error) as the same 409", async () => {
    const commitConflict = Object.assign(new Error("TransactionWriteConflict"), {
      cause: { kind: "TransactionWriteConflict", originalCode: "40001" },
    });
    tenantPrismaMock.$transaction.mockRejectedValue(commitConflict);

    await expect(updateEmployee("e1", input({ name: "Asha R" }), ctx)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    });
  });

  it("does not mistake an unrelated error for a serialization failure", async () => {
    tenantPrismaMock.$transaction.mockRejectedValue(new Error("connection reset"));

    await expect(updateEmployee("e1", input({ name: "Asha R" }), ctx)).rejects.toThrow("connection reset");
  });

  it("rejects a code another employee already uses, but not the employee's own", async () => {
    tx.employee.findUnique.mockResolvedValue(row());
    tx.employee.findFirst.mockResolvedValue({ id: "e-other" });

    await expect(updateEmployee("e1", input({ code: "ACM-0001" }), ctx)).rejects.toMatchObject({ field: "code" });

    expect(tx.employee.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ NOT: { id: "e1" } }) }),
    );
  });

});

describe("scoped writers (an HR Executive limited to one department)", () => {
  const scoped = { tenantId: "t1", actorUserId: "u1", access: accessWith({ "employee:write": "department" }, { departmentId: "d1" }) };

  it("may create an employee inside their department", async () => {
    tx.employee.findFirst.mockResolvedValue(null);
    tx.department.findUnique.mockResolvedValue({ id: "d1" });
    tx.employee.create.mockResolvedValue(row({ departmentId: "d1" }));

    await expect(createEmployee(input({ departmentId: "d1" }), scoped)).resolves.toMatchObject({ id: "e1" });
  });

  it("is refused (403) when creating someone outside their department, and nothing is written", async () => {
    await expect(createEmployee(input({ departmentId: "d2" }), scoped)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    await expect(createEmployee(input({ departmentId: null }), scoped)).rejects.toMatchObject({ status: 403 });

    expect(tx.employee.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("gets a 404 — not a 403 — for an employee outside their scope", async () => {
    resolveVisibleMock.mockResolvedValue(["e-in-scope"]);

    await expect(updateEmployee("e-elsewhere", input({ departmentId: "d1" }), scoped)).rejects.toMatchObject({ status: 404 });

    expect(tx.employee.findUnique).not.toHaveBeenCalled();
    expect(tx.employee.update).not.toHaveBeenCalled();
  });

  it("cannot move an employee by editing the record (a move is an event, judged by the history service)", async () => {
    resolveVisibleMock.mockResolvedValue(["e1"]);
    tx.employee.findUnique.mockResolvedValue(row({ departmentId: "d1" }));

    await expect(updateEmployee("e1", input({ departmentId: "d2" }), scoped)).rejects.toMatchObject({ status: 400, field: "departmentId" });

    expect(tx.employee.update).not.toHaveBeenCalled();
  });

  it("can edit someone in their scope", async () => {
    resolveVisibleMock.mockResolvedValue(["e1"]);
    tx.employee.findUnique.mockResolvedValue(row({ departmentId: "d1" }));
    tx.employee.update.mockResolvedValue(row({ departmentId: "d1", name: "Asha R" }));

    await expect(updateEmployee("e1", input({ departmentId: "d1", name: "Asha R" }), scoped)).resolves.toMatchObject({ id: "e1" });
    expect(resolveVisibleMock).toHaveBeenCalledWith(scoped.access, "employee:write");
  });

  it("does no scope lookups for a writer whose scope is everyone", async () => {
    tx.employee.findUnique.mockResolvedValue(row());
    tx.employee.update.mockResolvedValue(row({ name: "Asha R" }));

    await updateEmployee("e1", input({ name: "Asha R" }), ctx);

    expect(tx.employee.update).toHaveBeenCalled();
  });
});
