import { describe, expect, it, vi } from "vitest";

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

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API_MOUNTS } from "../app.js";
import { routeGuardOf } from "../lib/route-guard.js";
import { AUDIT_ROUTE_REVIEWS, AUDIT_SERVICE_FILES } from "./audit-route-registry.js";
import { enumerateRoutes } from "./routes.js";

const mutations = enumerateRoutes(API_MOUNTS).filter((route) => ["POST", "PUT", "PATCH", "DELETE"].includes(route.method));
const mounted = new Map(mutations.map((route) => [route.key, route]));
const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative: string): string => readFileSync(path.join(srcRoot, relative), "utf8");
const quoted = (source: string, action: string): boolean => [`"${action}"`, `'${action}'`, `\`${action}\``].some((q) => source.includes(q));
/** org-service writes `${kind}.create` etc.; accept that template for the department/designation actions. */
const writes = (source: string, action: string): boolean => {
  if (quoted(source, action)) return true;
  const verb = action.slice(action.lastIndexOf(".") + 1);
  return /^(department|designation)\./.test(action) && source.includes(`\`\${kind}.${verb}\``);
};

describe("Spec 42 mutation audit registry", () => {
  it("classifies every mounted mutation, including a controlled negative fixture", () => {
    const extra = process.env.SPEC42_UNAUDITED_ROUTE ? [process.env.SPEC42_UNAUDITED_ROUTE] : [];
    const missing = [...mounted.keys(), ...extra].filter((key) => !(key in AUDIT_ROUTE_REVIEWS));
    expect(missing, `Unclassified mutation routes: ${missing.join(", ")}`).toEqual([]);
  });

  it("does not retain stale route reviews", () => {
    expect(Object.keys(AUDIT_ROUTE_REVIEWS).filter((key) => !mounted.has(key))).toEqual([]);
  });

  it("requires concrete action, resource, service, tenant context and evidence for audited routes", () => {
    for (const [key, review] of Object.entries(AUDIT_ROUTE_REVIEWS)) {
      if (review.status === "EXPLICITLY_EXEMPT") {
        expect(review.reason.length, key).toBeGreaterThan(20);
        expect(review.prd.length, key).toBeGreaterThan(5);
        expect(review.reviewer.length, key).toBeGreaterThan(5);
        continue;
      }
      for (const value of [review.action, review.service, review.test]) expect(value.length, key).toBeGreaterThan(5);
      expect(review.resource.length, key).toBeGreaterThan(2);
      const route = mounted.get(key);
      if (route && review.tenant === "request") {
        expect(["tenant", "tenant-session"], key).toContain(routeGuardOf(route.handlers).kind);
      }
    }
  });

  it("backs every AUDITED entry with the writing service and an integration test that asserts the action", () => {
    const problems: string[] = [];
    for (const [key, review] of Object.entries(AUDIT_ROUTE_REVIEWS)) {
      if (review.status !== "AUDITED") continue;
      const serviceFile = AUDIT_SERVICE_FILES[review.service];
      if (!serviceFile || !existsSync(path.join(srcRoot, serviceFile))) {
        problems.push(`${key}: unknown service ${review.service}`);
        continue;
      }
      const testFile = path.join("integration", review.test);
      if (!existsSync(path.join(srcRoot, testFile))) {
        problems.push(`${key}: test file ${review.test} does not exist`);
        continue;
      }
      const service = read(serviceFile);
      const test = read(testFile);
      const actions = review.action.split("|");
      if (!actions.some((action) => writes(service, action))) problems.push(`${key}: ${review.service} never writes ${review.action}`);
      if (!actions.some((action) => quoted(test, action))) problems.push(`${key}: ${review.test} never asserts ${review.action}`);
      // The record type the ledger claims must at least be one the service names (org-service writes it as a template).
      const templated = review.service === "core-hr/org-service";
      if (!templated && !quoted(service, review.resource)) problems.push(`${key}: ${review.service} never names record type ${review.resource}`);
    }
    expect(problems, problems.join("; ")).toEqual([]);
  });

  it("forbids exemptions for protected mutations", () => {
    const protectedRoute = /\/bank-accounts|\/statutory-ids|\/roles(?:\/|$)|\/mfa\/|\/imports|\/delegations|\/documents\/:id\/|\/chains\/[^/]+\/(?:draft|publish|rollback)/;
    // Named carve-outs only. /mfa/setup stores an unconfirmed secret; the factor becomes active (and audited as
    // mfa.enable) only on /mfa/confirm.
    const allowed = new Set(["POST /api/auth/mfa/setup"]);
    const bad = Object.entries(AUDIT_ROUTE_REVIEWS)
      .filter(([key, review]) => protectedRoute.test(key) && review.status === "EXPLICITLY_EXEMPT" && !allowed.has(key))
      .map(([key]) => key);
    expect(bad).toEqual([]);
  });
});
