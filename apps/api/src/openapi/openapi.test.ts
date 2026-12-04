// Spec 43: the API description cannot silently go stale. Every mounted route has an entry, every entry has a
// route, the documented guard is the enforced one, and the built document is valid OpenAPI 3.1.
import { describe, expect, it, vi } from "vitest";
import SwaggerParser from "@apidevtools/swagger-parser";

// app.ts reads the environment at import time; nothing here connects to a database.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { API_MOUNTS } from "../app.js";
import { guardsEqual, routeGuardOf } from "../lib/route-guard.js";
import { enumerateRoutes } from "../test-support/routes.js";
import { buildOpenApiDocument, toOpenApiPath } from "./build.js";
import { describedRoutes, routeKey, TAGS } from "./registry.js";
import "./index.js";

// Registered on the app itself in app.ts, not on a router, so enumerateRoutes(API_MOUNTS) cannot see them.
const SYSTEM_ROUTES = ["GET /health", "GET /health/worker"];

const mounted = enumerateRoutes(API_MOUNTS);
const mountedKeys = new Set(mounted.map((route) => route.key));
const described = describedRoutes();

describe("every route is described (PRD §14 API style, §17 Contract)", () => {
  it("has an entry for every mounted route", () => {
    const describedKeys = new Set(described.map(routeKey));
    const missing = mounted.filter((route) => !describedKeys.has(route.key)).map((route) => route.key);
    expect(missing, `Add these to modules/<name>/openapi.ts: ${missing.join(", ")}`).toEqual([]);
  });

  it("has no entry for a route that does not exist", () => {
    const stale = described.map(routeKey).filter((key) => !mountedKeys.has(key) && !SYSTEM_ROUTES.includes(key));
    expect(stale, `Described but not mounted: ${stale.join(", ")}`).toEqual([]);
  });

  it("describes the two health routes under the system tag, and nothing else there", () => {
    const system = described.filter((route) => route.tag === "system").map(routeKey);
    expect(system.sort()).toEqual([...SYSTEM_ROUTES].sort());
  });

  it("documents the guard each route really enforces", () => {
    const byKey = new Map(described.map((route) => [routeKey(route), route]));
    const mismatched = mounted.flatMap((route) => {
      const entry = byKey.get(route.key);
      if (!entry) return [];
      const enforced = routeGuardOf(route.handlers);
      return guardsEqual(entry.guard, enforced)
        ? []
        : [`${route.key}: documented ${JSON.stringify(entry.guard)}, enforced ${JSON.stringify(enforced)}`];
    });
    expect(mismatched).toEqual([]);
  });

  it("finds a tagged guard on every route that is not public (the tag is not silently missing)", () => {
    const publicRoutes = mounted.filter((route) => routeGuardOf(route.handlers).kind === "public").map((route) => route.key);
    expect(publicRoutes.sort()).toEqual([
      "POST /api/auth/accept-invite",
      "POST /api/auth/forgot-password",
      "POST /api/auth/login",
      "POST /api/auth/logout",
      "POST /api/auth/mfa/verify",
      "POST /api/auth/refresh",
      "POST /api/auth/reset-password",
    ]);
  });

  it("uses the Express path form in the registry, so the comparison above is literal", () => {
    for (const route of described) expect(route.path).not.toMatch(/[{}]/);
  });
});

describe("the built document", () => {
  const document = buildOpenApiDocument();
  const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );

  it("is valid OpenAPI 3.1", async () => {
    expect(document.openapi).toBe("3.1.0");
    // validate() resolves references in place, so give it a copy.
    await expect(SwaggerParser.validate(structuredClone(document) as never)).resolves.toBeDefined();
  });

  it("has one operation per entry and no duplicate operationId", () => {
    expect(operations).toHaveLength(described.length);
    const ids = operations.map(({ operation }) => String(operation.operationId));
    const duplicated = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect(duplicated).toEqual([]);
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z]+\.[a-zA-Z]+$/);
  });

  it("writes path parameters as {id}", () => {
    expect(Object.keys(document.paths).every((path) => !path.includes(":"))).toBe(true);
    expect(toOpenApiPath("/api/tenants/:id/modules/:moduleCode")).toBe("/api/tenants/{id}/modules/{moduleCode}");
    expect(document.paths["/api/core-hr/employees/{id}"]?.get).toBeDefined();
  });

  it("uses only tags it declares", () => {
    const declared = new Set(document.tags.map((tag) => tag.name));
    expect([...declared].sort()).toEqual(Object.keys(TAGS).sort());
    for (const { operation } of operations) expect(operation.tags).toSatisfy((tags: string[]) => tags.every((tag) => declared.has(tag)));
  });

  it("declares cookie auth only, and no operation invents another scheme", () => {
    const schemes = (document.components as { securitySchemes: Record<string, { type: string; in: string; name: string }> }).securitySchemes;
    expect(Object.keys(schemes)).toEqual(["cookieAuth"]);
    expect(schemes.cookieAuth).toMatchObject({ type: "apiKey", in: "cookie", name: "access_token" });
  });

  it("states every operation's guard first, and never names a role", () => {
    for (const { operation } of operations) {
      expect(String(operation.description)).toMatch(/^(Public|Any signed-in user|Platform admin only|Tenant route)/);
      // Access is the union of a tenant's grants, so a role code is never the contract; the permission key is.
      expect(String(operation.description)).not.toMatch(/tenant_admin|hr_admin|super_admin|organization_admin/i);
    }
    const create = document.paths["/api/core-hr/employees"]?.post;
    expect(String(create?.description)).toContain("Tenant route · module `core_hr` · permission `employee:write`.");
  });

  it("routes every 4xx and 5xx through the one ApiError component", () => {
    const schemas = (document.components as { schemas: Record<string, unknown> }).schemas;
    expect(Object.keys(schemas)).toEqual(["ApiError"]);
    const responses = (document.components as { responses: Record<string, { content: Record<string, { schema: { $ref: string } }> }> }).responses;
    for (const response of Object.values(responses)) {
      expect(response.content["application/json"]?.schema.$ref).toBe("#/components/schemas/ApiError");
    }
    for (const { operation } of operations) {
      for (const [status, response] of Object.entries(operation.responses as Record<string, Record<string, unknown>>)) {
        if (Number(status) < 400 || Number(status) === 503) continue;
        // A shared component, or an operation-specific error sample (response-samples.ts) inlined with the same ApiError schema.
        const inline = (response.content as Record<string, { schema?: { $ref?: string } }> | undefined)?.["application/json"]?.schema?.$ref;
        expect(response.$ref ?? inline, `${operation.operationId} ${status}`).toMatch(/^#\/components\/(responses\/|schemas\/ApiError$)/);
      }
    }
  });

  it("documents a cross-tenant id as 404, never 403, on every route that takes an id", () => {
    for (const { path, operation } of operations) {
      if (!path.includes("{")) continue;
      expect(Object.keys(operation.responses as object), String(operation.operationId)).toContain("404");
    }
    const notFound = (document.components as { responses: { NotFound: { description: string } } }).responses.NotFound;
    expect(notFound.description).toContain("never 403");
  });

  // A tenant is named by the session only (CLAUDE.md). The three device routes are platform routes: the tenant there
  // is the thing being registered or filtered, not the caller's.
  it("offers no tenantId on a tenant route, and only the device registry offers one at all", () => {
    const withTenantId = operations
      .filter(({ operation }) => /"name":"tenantId"/.test(JSON.stringify(operation.parameters ?? [])) || /"tenantId":\{/.test(JSON.stringify(operation.requestBody ?? {})))
      .map(({ operation }) => String(operation.operationId));
    expect(withTenantId.sort()).toEqual(["devices.list", "devices.register", "devices.update"]);

    for (const route of described.filter((entry) => entry.guard.kind === "tenant")) {
      expect(JSON.stringify(document.paths[toOpenApiPath(route.path)]?.[route.method])).not.toContain('"tenantId"');
    }
  });

  it("shows the employees list's query parameters, all optional (the web sends them from the URL)", () => {
    const list = document.paths["/api/core-hr/employees"]?.get as { parameters: { name: string; in: string; required: boolean }[] };
    expect(list.parameters.map((parameter) => parameter.name).sort()).toEqual(
      ["asOf", "branchId", "departmentId", "designationId", "dir", "legalEntityId", "page", "pageSize", "q", "sort", "status"].sort(),
    );
    expect(list.parameters.every((parameter) => parameter.in === "query" && parameter.required === false)).toBe(true);
  });

  it("types a date field as a date-time string rather than an unconstrained value", () => {
    const body = (document.paths["/api/tenants/{id}/modules/{moduleCode}"]?.patch as { requestBody: { content: { "application/json": { schema: { properties: Record<string, unknown> } } } } }).requestBody.content["application/json"].schema;
    expect(body.properties.startsAt).toMatchObject({ type: "string", format: "date-time" });
  });
});
