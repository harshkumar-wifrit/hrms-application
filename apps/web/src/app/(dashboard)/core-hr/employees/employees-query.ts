import {
  DEFAULT_EMPLOYEE_PAGE_SIZE,
  employeeListQuerySchema,
  EmployeeStatus,
  type EmployeeListQuery,
} from "@hrms/shared";

// The URL is the single source of truth for the list: filters, sort and page all live in
// `searchParams`, so a copied link opens the same view. Both directions go through the shared schema,
// which is also what the API parses — a hand-edited URL falls back to defaults on both sides.

export const EMPLOYEES_PATH = "/core-hr/employees";

const DEFAULT_QUERY: EmployeeListQuery = employeeListQuerySchema.parse({});

export function parseEmployeesQuery(search: string): EmployeeListQuery {
  const params = new URLSearchParams(search);
  const raw: Record<string, string> = {};
  for (const [key, value] of params) raw[key] = value;
  return employeeListQuerySchema.parse(raw);
}

/** Query string for the browser URL: values that equal their default are left out, so links stay short. */
export function toUrlSearch(query: EmployeeListQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.departmentId) params.set("departmentId", query.departmentId);
  if (query.designationId) params.set("designationId", query.designationId);
  if (query.legalEntityId) params.set("legalEntityId", query.legalEntityId);
  if (query.branchId) params.set("branchId", query.branchId);
  if (query.status !== DEFAULT_QUERY.status) params.set("status", query.status);
  if (query.sort !== DEFAULT_QUERY.sort) params.set("sort", query.sort);
  if (query.dir !== DEFAULT_QUERY.dir) params.set("dir", query.dir);
  if (query.pageSize !== DEFAULT_EMPLOYEE_PAGE_SIZE) params.set("pageSize", String(query.pageSize));
  if (query.page !== 1) params.set("page", String(query.page));
  if (query.asOf) params.set("asOf", query.asOf);
  return params.toString();
}

/** Query string for the API: always explicit, so the request never depends on the server's defaults. */
export function toApiSearch(query: EmployeeListQuery): string {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize),
    sort: query.sort,
    dir: query.dir,
    status: query.status,
  });
  if (query.q) params.set("q", query.q);
  if (query.departmentId) params.set("departmentId", query.departmentId);
  if (query.designationId) params.set("designationId", query.designationId);
  if (query.legalEntityId) params.set("legalEntityId", query.legalEntityId);
  if (query.branchId) params.set("branchId", query.branchId);
  if (query.asOf) params.set("asOf", query.asOf);
  return params.toString();
}

/** Applies a filter/sort/search change. Anything but a page or page-size change goes back to page 1. */
export function withChange(query: EmployeeListQuery, change: Partial<EmployeeListQuery>): EmployeeListQuery {
  const keepsPage = "page" in change;
  return { ...query, ...change, page: keepsPage ? (change.page ?? 1) : 1 };
}

export function hasActiveFilters(query: EmployeeListQuery): boolean {
  return Boolean(
    query.q ||
      query.departmentId ||
      query.designationId ||
      query.legalEntityId ||
      query.branchId ||
      query.status !== EmployeeStatus.Active,
  );
}

/** Clears the filters; an "as of" date is a view of the directory, not a filter, so it stays. */
export function clearedFilters(query: EmployeeListQuery): EmployeeListQuery {
  return {
    ...query,
    q: "",
    departmentId: undefined,
    designationId: undefined,
    legalEntityId: undefined,
    branchId: undefined,
    status: DEFAULT_QUERY.status,
    page: 1,
  };
}
