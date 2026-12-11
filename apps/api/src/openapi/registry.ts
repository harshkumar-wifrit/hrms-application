// The hand-maintained description of the API (spec 43). Each module registers its routes in
// `modules/<name>/openapi.ts` with describeRoute(); build.ts turns the registry into the OpenAPI document.
// A route handler is never touched. `openapi.test.ts` fails when a route has no entry, an entry has no route,
// or an entry's guard differs from the one the route enforces.
import type { z } from "zod";
import type { RouteGuard } from "../lib/route-guard.js";

export type HttpMethod = "get" | "post" | "patch" | "put" | "delete";

/**
 * The tags an operation can carry, with what they cover. A new module adds its tag here, so a typo in an
 * `openapi.ts` file is a type error and Swagger UI never shows a stray group.
 */
export const TAGS = {
  system: "Health checks for monitors. Public.",
  auth: "Sign in, refresh, sign out, and the current session. Cookie-based; see the security scheme.",
  "platform-admins": "Platform console: the platform's own accounts and their two-factor reset.",
  tenants: "Platform console: tenants and their module subscriptions.",
  devices: "Platform console: the biometric device registry and unknown serial numbers.",
  jobs: "Platform console: the background-job queue and its dead-letter list.",
  employees: "Core HR: the employee directory and employee records.",
  organization: "Core HR: departments, designations, legal entities, branches and cost centres.",
  documents: "Core HR: employee documents — types, upload and download links, the checklist, expiring and quarantined documents.",
  settings: "Tenant settings: company profile and subscription.",
  users: "Tenant settings: the tenant's logins.",
  roles: "Tenant settings: role definitions and assigning roles to users.",
  "access-review": "Tenant settings: the periodic review of sensitive role assignments.",
  audit: "Tenant settings: the audit log and its CSV export.",
  policies: "Tenant settings: versioned, effective-dated policy configuration — versions, drafts, preview and publish.",
  notifications: "The signed-in user's notification inbox and preferences, and the tenant admin's email delivery log and template overrides.",
  approvals: "Approvals: the approver's inbox, the requester's own requests, one request's history, and approve / reject / send back / withdraw.",
  "self-service": "Self service: an employee's requests to change their own record, sent through the approval engine.",
  onboarding: "Onboarding (spec 46): templates, joinings (verify, confirm, cancel) and the joiner's own joining form.",
  resignations: "Resignation self service, HR acceptance and contract notice overrides (spec 47).",
  holidays: "Holiday calendars per location (spec 48): HR's calendars, holidays, branch and company-default assignments, publishing, copy and CSV import; and the employee's own calendar and optional-holiday picks.",
  shifts: "Shift master (spec 49): shifts and their effective-dated versions, rotation patterns, and the company and branch default shifts.",
  roster: "Roster (spec 49): the weekly and monthly roster, what an employee is scheduled to work on a date, shift assignments, one-day changes and bulk assignment.",
  attendance: "Employee self-service web attendance punches and provisional status (spec 51).",
  leave: "Leave ledger balances, authorized adjustments and opening balance imports (spec 58).",
  tasks: "Module-generated tasks (TSK-006): the caller's own list, and completing one.",
} as const;

export type TagName = keyof typeof TAGS;

/** Status codes an entry may list in `errors`. 401 is for public routes (bad credentials); build.ts adds the others from the guard. */
export type ErrorStatus = 400 | 401 | 404 | 409 | 413 | 429;

/** A named response example: one variant of a response that differs by who asked (a role, a result). */
export type NamedExample = { summary: string; value: unknown };

export type SuccessResponse = {
  description: string;
  /** Body schema, written for the fields the web app reads. Use `z.looseObject` where the service returns more. */
  schema?: z.ZodType;
  /** Defaults to `application/json`. */
  contentType?: string;
  /**
   * The exact example the response shows. Omit it and examples.ts writes one from `schema` (spec 43). Set it when the
   * values matter (a login, a role's view). It must satisfy `schema`; response-examples.test.ts checks it.
   */
  example?: unknown;
  /**
   * Named variants, shown by Swagger UI as a selector: "Platform admin", "Employee", … Use it only where the response
   * really differs by caller. Each value must satisfy `schema`. Wins over `example`.
   */
  examples?: Record<string, NamedExample>;
};

export type RouteDescription = {
  method: HttpMethod;
  /** Express form, full path: `/api/core-hr/employees/:id`. build.ts converts it to `{id}`. */
  path: string;
  /** `<resource>.<action>`, unique across the document. */
  operationId: string;
  summary: string;
  /** Extra detail, shown after the guard sentence. */
  description?: string;
  tag: TagName;
  /** What the route enforces — the test compares it with the guard the router really uses. */
  guard: RouteGuard;
  request?: {
    /** Descriptions for path params; every `:name` in the path is a required string whether listed or not. */
    params?: Record<string, string>;
    query?: z.ZodObject;
    body?: z.ZodType;
    /** Defaults to `application/json`; file uploads may use `text/csv`. */
    contentType?: string;
    /**
     * The body example Swagger UI shows and fills in. Omit it and examples.ts writes one from the body's schema.
     * Set it when the route needs an exact one (a tenant, a login). A non-JSON body (CSV) needs one: nothing generates it.
     */
    example?: unknown;
    /**
     * Per-field examples for a field whose value depends on the route. Keys are dotted paths from the body root,
     * with `[]` for an array item: `"name"`, `"modules[].seatLimit"`. A key matching no path fails openapi.test.ts.
     */
    fieldExamples?: Record<string, unknown>;
  };
  /** Success responses by status. */
  responses: Record<number, SuccessResponse>;
  /**
   * Errors beyond the automatic ones. 401/403 follow the guard, 500 is always there, 400 follows a `body`,
   * 404 follows a path param. Say 409 / 413 / 429 / a strict `query`'s 400 here.
   */
  errors?: ErrorStatus[];
};

const entries: RouteDescription[] = [];

/** Route keys — `"GET /api/core-hr/employees/:id"` — in the form `enumerateRoutes()` produces. */
export const routeKey = (route: Pick<RouteDescription, "method" | "path">): string =>
  `${route.method.toUpperCase()} ${route.path}`;

export const describeRoute = (route: RouteDescription): void => {
  const key = routeKey(route);
  if (entries.some((existing) => routeKey(existing) === key)) {
    throw new Error(`${key} is described twice in the OpenAPI registry`);
  }
  entries.push(route);
};

export const describedRoutes = (): readonly RouteDescription[] => entries;
