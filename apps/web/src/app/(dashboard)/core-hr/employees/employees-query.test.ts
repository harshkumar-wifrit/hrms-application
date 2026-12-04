import { describe, expect, it } from "vitest";
import {
  clearedFilters,
  hasActiveFilters,
  parseEmployeesQuery,
  toApiSearch,
  toUrlSearch,
  withChange,
} from "./employees-query";

describe("parseEmployeesQuery", () => {
  it("falls back to the defaults for an empty URL", () => {
    expect(parseEmployeesQuery("")).toEqual({
      page: 1,
      pageSize: 25,
      sort: "name",
      dir: "asc",
      q: "",
      status: "active",
      departmentId: undefined,
      designationId: undefined,
      legalEntityId: undefined,
      branchId: undefined,
    });
  });

  it("reads every filter from the URL", () => {
    const query = parseEmployeesQuery(
      "?q=asha&departmentId=d1&designationId=g1&status=all&sort=joinedAt&dir=desc&pageSize=50&page=3",
    );
    expect(query).toMatchObject({
      q: "asha",
      departmentId: "d1",
      designationId: "g1",
      status: "all",
      sort: "joinedAt",
      dir: "desc",
      pageSize: 50,
      page: 3,
    });
  });

  it("reads the legal entity and branch filters (spec 24)", () => {
    expect(parseEmployeesQuery("legalEntityId=le1&branchId=b1")).toMatchObject({ legalEntityId: "le1", branchId: "b1" });
  });

  it("ignores values it doesn't recognise instead of failing", () => {
    expect(parseEmployeesQuery("sort=salary&dir=up&page=-4&pageSize=9999&status=fired")).toMatchObject({
      sort: "name",
      dir: "asc",
      page: 1,
      pageSize: 25,
      status: "active",
    });
  });
});

describe("toUrlSearch", () => {
  it("leaves defaults out so the default view is the bare path", () => {
    expect(toUrlSearch(parseEmployeesQuery(""))).toBe("");
  });

  it("round-trips a filtered, sorted, paged view", () => {
    const search = "q=asha&departmentId=d1&status=all&sort=code&dir=desc&pageSize=50&page=2";
    expect(toUrlSearch(parseEmployeesQuery(search))).toBe(search);
  });

  it("round-trips the legal entity and branch filters", () => {
    const search = "legalEntityId=le1&branchId=b1&status=all";
    expect(toUrlSearch(parseEmployeesQuery(search))).toBe(search);
  });
});

describe("toApiSearch", () => {
  it("always sends the paging, sort and status explicitly", () => {
    const params = new URLSearchParams(toApiSearch(parseEmployeesQuery("")));
    expect(Object.fromEntries(params)).toEqual({ page: "1", pageSize: "25", sort: "name", dir: "asc", status: "active" });
  });

  it("includes search and org filters only when set", () => {
    const params = new URLSearchParams(toApiSearch(parseEmployeesQuery("q=ash&departmentId=d1")));
    expect(params.get("q")).toBe("ash");
    expect(params.get("departmentId")).toBe("d1");
    expect(params.has("designationId")).toBe(false);
    expect(params.has("legalEntityId")).toBe(false);
    expect(params.has("branchId")).toBe(false);
  });

  it("sends the legal entity and branch filters when set", () => {
    const params = new URLSearchParams(toApiSearch(parseEmployeesQuery("legalEntityId=le1&branchId=b1")));
    expect(params.get("legalEntityId")).toBe("le1");
    expect(params.get("branchId")).toBe("b1");
  });
});

describe("as of a date (spec 35)", () => {
  it("round-trips through the URL and is sent to the API", () => {
    const query = parseEmployeesQuery("asOf=2026-03-31&status=all");
    expect(toUrlSearch(query)).toBe("status=all&asOf=2026-03-31");
    expect(new URLSearchParams(toApiSearch(query)).get("asOf")).toBe("2026-03-31");
  });

  it("drops an impossible date instead of failing the page", () => {
    expect(parseEmployeesQuery("asOf=2026-02-31").asOf).toBeUndefined();
    expect(new URLSearchParams(toApiSearch(parseEmployeesQuery("asOf=soon"))).has("asOf")).toBe(false);
  });

  it("is a view, not a filter: clearing the filters keeps it", () => {
    expect(toUrlSearch(clearedFilters(parseEmployeesQuery("asOf=2026-03-31&q=a")))).toBe("asOf=2026-03-31");
  });
});

describe("withChange", () => {
  it("returns to page 1 when a filter, search or sort changes", () => {
    const query = parseEmployeesQuery("page=4");
    expect(withChange(query, { departmentId: "d1" }).page).toBe(1);
    expect(withChange(query, { q: "x" }).page).toBe(1);
    expect(withChange(query, { sort: "code", dir: "desc" }).page).toBe(1);
  });

  it("keeps the page it is told to move to", () => {
    expect(withChange(parseEmployeesQuery("page=1"), { page: 2 }).page).toBe(2);
  });
});

describe("filters", () => {
  it("treats only the default view as unfiltered", () => {
    expect(hasActiveFilters(parseEmployeesQuery(""))).toBe(false);
    expect(hasActiveFilters(parseEmployeesQuery("status=all"))).toBe(true);
    expect(hasActiveFilters(parseEmployeesQuery("q=a"))).toBe(true);
    expect(hasActiveFilters(parseEmployeesQuery("legalEntityId=le1"))).toBe(true);
    expect(hasActiveFilters(parseEmployeesQuery("branchId=b1"))).toBe(true);
  });

  it("clears search and filters but keeps sort and page size", () => {
    const cleared = clearedFilters(parseEmployeesQuery("q=a&departmentId=d1&status=all&sort=code&pageSize=50&page=3"));
    expect(toUrlSearch(cleared)).toBe("sort=code&pageSize=50");
    expect(toUrlSearch(clearedFilters(parseEmployeesQuery("legalEntityId=le1&branchId=b1")))).toBe("");
  });
});
