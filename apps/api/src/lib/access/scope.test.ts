import { afterEach, describe, expect, it, vi } from "vitest";

const { findMany, lineFindMany, tenantFindUnique } = vi.hoisted(() => ({
  findMany: vi.fn(),
  lineFindMany: vi.fn(),
  tenantFindUnique: vi.fn(async () => ({ timezone: "Asia/Kolkata" })),
}));

vi.mock("../tenant-scope.js", () => ({
  tenantPrisma: { employee: { findMany }, reportingLine: { findMany: lineFindMany }, tenant: { findUnique: tenantFindUnique } },
  getTenantContext: () => ({ tenantId: "t1" }),
}));

import { accessFrom, accessWith, assignment } from "../../test-support/access.js";
import { assertDirectoryAccess, canReachEmployee, coversPlacement, resolveTeamEmployeeIds, resolveVisibleEmployeeIds } from "./scope.js";

/** The primary lines in force on `day` reporting to `managers` — what every level of the walk asks for. */
const linesTo = (managers: string[], day: Date) => ({
  where: {
    managerEmployeeId: { in: managers },
    kind: "primary",
    effectiveFrom: { lte: day },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
  },
  select: { employeeId: true },
});

const reports = (...ids: string[]) => ids.map((employeeId) => ({ employeeId }));

describe("resolveTeamEmployeeIds", () => {
  afterEach(() => vi.useRealTimers());

  it("returns an empty list for a manager with no reports", async () => {
    lineFindMany.mockReset().mockResolvedValueOnce([]);

    const result = await resolveTeamEmployeeIds("mgr-1");

    expect(result).toEqual([]);
    expect(lineFindMany).toHaveBeenCalledTimes(1);
  });

  it("§7 rule 3 / spec 35 — reads the primary lines in force today on the TENANT's calendar, never the server's", async () => {
    // 20:00 UTC on 31 March is 01:30 on 1 April in India: a manager change effective 1 April already counts.
    vi.useFakeTimers({ now: new Date("2026-03-31T20:00:00.000Z") });
    lineFindMany.mockReset().mockResolvedValueOnce([]);

    await resolveTeamEmployeeIds("mgr-1");

    expect(lineFindMany).toHaveBeenCalledWith(linesTo(["mgr-1"], new Date("2026-04-01T00:00:00.000Z")));
  });

  it("includes direct reports", async () => {
    lineFindMany.mockReset().mockResolvedValueOnce(reports("emp-1", "emp-2")).mockResolvedValueOnce([]);

    const result = await resolveTeamEmployeeIds("mgr-1");

    expect(result).toEqual(["emp-1", "emp-2"]);
  });

  it("walks indirect reports level by level", async () => {
    lineFindMany
      .mockReset()
      .mockResolvedValueOnce(reports("emp-1")) // mgr-1's direct report
      .mockResolvedValueOnce(reports("emp-2", "emp-3")) // emp-1's direct reports
      .mockResolvedValueOnce([]); // no further reports

    const result = await resolveTeamEmployeeIds("mgr-1");

    expect(result).toEqual(["emp-1", "emp-2", "emp-3"]);
    expect(lineFindMany.mock.calls[1]![0].where.managerEmployeeId).toEqual({ in: ["emp-1"] });
    expect(lineFindMany.mock.calls[2]![0].where.managerEmployeeId).toEqual({ in: ["emp-2", "emp-3"] });
  });

  it("terminates instead of looping forever on a malformed cycle", async () => {
    // emp-1 reports to mgr-1, and — data corruption — mgr-1 also shows up reporting to emp-1.
    lineFindMany.mockReset().mockResolvedValueOnce(reports("emp-1")).mockResolvedValueOnce(reports("mgr-1", "emp-1"));

    const result = await resolveTeamEmployeeIds("mgr-1");

    expect(result).toEqual(["emp-1"]);
    expect(lineFindMany).toHaveBeenCalledTimes(2);
  });
});

describe("resolveVisibleEmployeeIds", () => {
  const reset = () => {
    findMany.mockReset();
    lineFindMany.mockReset();
  };

  it("is everyone (null) for an `all` grant, without touching the database", async () => {
    reset();

    expect(await resolveVisibleEmployeeIds(accessWith({ "employee:read": "all" }), "employee:read")).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("is nobody for a permission the user does not hold", async () => {
    reset();

    expect(await resolveVisibleEmployeeIds(accessWith({ "employee:read": "all" }), "employee:write")).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("walks the live reporting chain for `team`, anchored on the user's own employee record", async () => {
    reset();
    lineFindMany.mockResolvedValueOnce(reports("r1")).mockResolvedValueOnce([]);

    const ids = await resolveVisibleEmployeeIds(accessWith({ "employee:read": "team" }, { employeeId: "m1" }), "employee:read");

    expect(ids).toEqual(["r1"]);
    expect(lineFindMany.mock.calls[0]![0].where.managerEmployeeId).toEqual({ in: ["m1"] });
  });

  it("is nobody for `team` when the login has no employee record", async () => {
    reset();

    expect(await resolveVisibleEmployeeIds(accessWith({ "employee:read": "team" }, { employeeId: null }), "employee:read")).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("finds the employees in the assigned department", async () => {
    reset();
    findMany.mockResolvedValueOnce([{ id: "e1" }, { id: "e2" }]);

    const ids = await resolveVisibleEmployeeIds(accessWith({ "employee:read": "department" }, { departmentId: "d1" }), "employee:read");

    expect(ids?.sort()).toEqual(["e1", "e2"]);
    expect(findMany).toHaveBeenCalledWith({ where: { OR: [{ departmentId: { in: ["d1"] } }] }, select: { id: true } });
  });

  it("matches a branch or a legal entity target on the matching column", async () => {
    reset();
    findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await resolveVisibleEmployeeIds(accessWith({ "employee:read": "department" }, { branchId: "b1" }), "employee:read");
    await resolveVisibleEmployeeIds(accessWith({ "employee:read": "department" }, { entityId: "le1" }), "employee:read");

    expect(findMany).toHaveBeenNthCalledWith(1, { where: { OR: [{ branchId: { in: ["b1"] } }] }, select: { id: true } });
    expect(findMany).toHaveBeenNthCalledWith(2, { where: { OR: [{ legalEntityId: { in: ["le1"] } }] }, select: { id: true } });
  });

  it("unions the chain and the department for a manager who is also a department head", async () => {
    reset();
    lineFindMany
      .mockResolvedValueOnce(reports("r1")) // direct report
      .mockResolvedValueOnce([]); // no deeper reports
    findMany.mockResolvedValueOnce([{ id: "d-1" }, { id: "r1" }]); // the department, overlapping the chain

    const access = accessFrom(
      [assignment({ "employee:read": "team" }), assignment({ "employee:read": "department" }, { departmentId: "d1" })],
      { employeeId: "m1" },
    );

    expect((await resolveVisibleEmployeeIds(access, "employee:read"))?.sort()).toEqual(["d-1", "r1"]);
  });

  it("leaves the user's own record out unless asked, because `self` means ESS, not the directory", async () => {
    reset();
    const access = accessWith({ "employee:read": "self" }, { employeeId: "me" });

    expect(await resolveVisibleEmployeeIds(access, "employee:read")).toEqual([]);
    expect(await resolveVisibleEmployeeIds(access, "employee:read", { includeSelf: true })).toEqual(["me"]);
  });
});

describe("assertDirectoryAccess", () => {
  it("refuses a grant that reaches nobody but the user — the employee role, decided by its grants", () => {
    expect(() => assertDirectoryAccess(accessWith({ "employee:read": "self" }), "employee:read")).toThrow(
      expect.objectContaining({ status: 403, code: "FORBIDDEN" }),
    );
    expect(() => assertDirectoryAccess(accessFrom([]), "employee:read")).toThrow(expect.objectContaining({ status: 403 }));
  });

  it.each([
    ["all", accessWith({ "employee:read": "all" })],
    ["team", accessWith({ "employee:read": "team" })],
    ["a department", accessWith({ "employee:read": "department" }, { departmentId: "d1" })],
    ["a branch", accessWith({ "employee:read": "department" }, { branchId: "b1" })],
    ["a legal entity", accessWith({ "employee:read": "department" }, { entityId: "le1" })],
  ])("lets through a grant that reaches %s", (_label, access) => {
    expect(() => assertDirectoryAccess(access, "employee:read")).not.toThrow();
  });
});

describe("coversPlacement", () => {
  const placement = { legalEntityId: "le1", branchId: "b1", departmentId: "d1" };

  it("covers everything for `all`", () => {
    expect(coversPlacement(accessWith({ "employee:write": "all" }), "employee:write", placement)).toBe(true);
  });

  it("covers a placement in an assigned department, branch or legal entity, and nothing else", () => {
    const write = (targets: Parameters<typeof accessWith>[1]) => accessWith({ "employee:write": "department" }, targets);

    expect(coversPlacement(write({ departmentId: "d1" }), "employee:write", placement)).toBe(true);
    expect(coversPlacement(write({ departmentId: "d2" }), "employee:write", placement)).toBe(false);
    expect(coversPlacement(write({ branchId: "b1" }), "employee:write", placement)).toBe(true);
    expect(coversPlacement(write({ entityId: "le1" }), "employee:write", placement)).toBe(true);
    expect(coversPlacement(write({ entityId: "le2" }), "employee:write", placement)).toBe(false);
    expect(coversPlacement(write({ departmentId: "d1" }), "employee:write", { ...placement, departmentId: null })).toBe(false);
  });

  it("covers an existing employee in the reporting chain for `team`, but never a new one", () => {
    const team = accessWith({ "employee:write": "team" });

    expect(coversPlacement(team, "employee:write", { ...placement, id: "r1" }, ["r1"])).toBe(true);
    expect(coversPlacement(team, "employee:write", { ...placement, id: "x" }, ["r1"])).toBe(false);
    expect(coversPlacement(team, "employee:write", placement, ["r1"])).toBe(false);
  });

  it("covers nothing for a permission the user does not hold", () => {
    expect(coversPlacement(accessWith({ "employee:read": "all" }), "employee:write", placement)).toBe(false);
  });
});

describe("canReachEmployee", () => {
  const people: Record<string, { id: string; managerId: string | null; legalEntityId: string; branchId: string | null; departmentId: string | null }> = {
    top: { id: "top", managerId: null, legalEntityId: "le1", branchId: "b1", departmentId: "d1" },
    mgr: { id: "mgr", managerId: "top", legalEntityId: "le1", branchId: "b1", departmentId: "d1" },
    direct: { id: "direct", managerId: "mgr", legalEntityId: "le1", branchId: "b2", departmentId: "d2" },
    indirect: { id: "indirect", managerId: "direct", legalEntityId: "le1", branchId: "b2", departmentId: "d3" },
    outsider: { id: "outsider", managerId: null, legalEntityId: "le2", branchId: null, departmentId: null },
    loopA: { id: "loopA", managerId: "loopB", legalEntityId: "le2", branchId: null, departmentId: null },
    loopB: { id: "loopB", managerId: "loopA", legalEntityId: "le2", branchId: null, departmentId: null },
  };
  // Each person's primary line in force today (spec 35): the walk up reads the lines, not `Employee.managerId`.
  const tx = {
    employee: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => people[where.id] ?? null) },
    reportingLine: {
      findFirst: vi.fn(async ({ where }: { where: { employeeId: string } }) => {
        const managerId = people[where.employeeId]?.managerId;
        return managerId ? { managerEmployeeId: managerId } : null;
      }),
    },
    tenant: { findUnique: tenantFindUnique },
  };
  const reaches = (access: ReturnType<typeof accessWith>, id: string) => canReachEmployee(tx as never, access, "approval:act", id);

  it("is false without the permission, and true for `all` without reading anyone", async () => {
    tx.employee.findUnique.mockClear();
    expect(await reaches(accessWith({ "employee:read": "all" }), "direct")).toBe(false);
    expect(await reaches(accessWith({ "approval:act": "all" }), "direct")).toBe(true);
    expect(tx.employee.findUnique).not.toHaveBeenCalled();
  });

  it("`self` reaches only the caller's own record", async () => {
    const self = accessFrom([assignment({ "approval:act": "self" })], { employeeId: "direct" });
    expect(await reaches(self, "direct")).toBe(true);
    expect(await reaches(self, "mgr")).toBe(false);
  });

  it("`team` reaches direct and indirect reports by walking up from them, and no one else", async () => {
    const manager = accessFrom([assignment({ "approval:act": "team" })], { employeeId: "mgr" });
    expect(await reaches(manager, "direct")).toBe(true);
    expect(await reaches(manager, "indirect")).toBe(true);
    expect(await reaches(manager, "top")).toBe(false);
    expect(await reaches(manager, "mgr")).toBe(false);
    expect(await reaches(manager, "outsider")).toBe(false);
  });

  it("a department, branch or entity assignment reaches an employee placed there", async () => {
    expect(await reaches(accessWith({ "approval:act": "department" }, { departmentId: "d2" }), "direct")).toBe(true);
    expect(await reaches(accessWith({ "approval:act": "department" }, { departmentId: "d2" }), "indirect")).toBe(false);
    expect(await reaches(accessWith({ "approval:act": "branch" }, { branchId: "b2" }), "indirect")).toBe(true);
    expect(await reaches(accessWith({ "approval:act": "entity" }, { entityId: "le2" }), "outsider")).toBe(true);
    expect(await reaches(accessWith({ "approval:act": "entity" }, { entityId: "le2" }), "direct")).toBe(false);
  });

  it("an employee that does not exist (or is another tenant's) is not reachable", async () => {
    expect(await reaches(accessWith({ "approval:act": "department" }, { departmentId: "d1" }), "ghost")).toBe(false);
  });

  it("a reporting loop ends instead of walking for ever", async () => {
    const manager = accessFrom([assignment({ "approval:act": "team" })], { employeeId: "mgr" });
    expect(await reaches(manager, "loopA")).toBe(false);
  });
});
