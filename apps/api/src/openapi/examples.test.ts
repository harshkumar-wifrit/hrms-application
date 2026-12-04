// Spec 43: request-body examples are readable, valid against the route's own Zod body, and never change validation.
// The unit tests below pin each precedence rule; the document tests check every operation that takes a body.
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

// app.ts and some modules read the environment at import time; nothing here connects to a database.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { createTenantSchema, isValidTimeZone, newPasswordSchema, passwordPolicyIssue } from "@hrms/shared";
import { jsonSchema, buildOpenApiDocument, toOpenApiPath } from "./build.js";
import { FICTIONAL_PASSWORD, requestExamples, type ExampleOverrides } from "./examples.js";
import { describedRoutes } from "./registry.js";
import "./index.js";

/** The one example of a schema, converted the way the document converts it. */
const exampleOf = (schema: z.ZodType, request: { example?: unknown; fieldExamples?: ExampleOverrides } = {}): unknown => {
  const media = requestExamples(jsonSchema(schema, "input"), request).media;
  if (!("example" in media)) throw new Error("expected one example, got named examples");
  return media.example;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Every string a generated example can hold. The secrets test reads them all.
const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringsIn);
  return [];
};

describe("example precedence (spec 43)", () => {
  it("uses a readable semantic default for a common field, not a regex-generated string", () => {
    const body = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(12) });
    const example = exampleOf(body) as Record<string, string>;
    expect(example.email).toBe("admin@example.com");
    expect(example.email).toMatch(EMAIL);
    expect(example.password).toBe(FICTIONAL_PASSWORD);
  });

  it("never writes the placeholder \"string\" where a meaningful value exists", () => {
    const body = z.object({ firstName: z.string().min(1), lastName: z.string().min(1), timezone: z.string().min(1), country: z.string() });
    expect(exampleOf(body)).toEqual({ firstName: "Aarav", lastName: "Sharma", timezone: "Asia/Kolkata", country: "India" });
  });

  it("keeps an explicit operation example exactly as written", () => {
    const explicit = { name: "Acme Technologies", adminEmail: "admin@example.com" };
    const body = z.object({ name: z.string(), adminEmail: z.string().email() });
    expect(exampleOf(body, { example: explicit })).toEqual(explicit);
  });

  it("applies an operation field override where the field's meaning depends on the route", () => {
    const body = z.object({ name: z.string().min(1), code: z.string().min(1) });
    const example = exampleOf(body, { fieldExamples: { name: "Engineering" } }) as Record<string, string>;
    expect(example.name).toBe("Engineering");
    expect(example.code).toBe("Example code");
  });

  it("applies an override to a field inside an array item", () => {
    const body = z.object({
      modules: z.array(z.object({ moduleCode: z.enum(["core_hr", "ess"]), seatLimit: z.number().int().nullable().optional() })),
    });
    const example = exampleOf(body, { fieldExamples: { "modules[].seatLimit": 250 } }) as { modules: { seatLimit: number }[] };
    expect(example.modules[0]?.seatLimit).toBe(250);
  });

  it("leaves a field out when its override is undefined", () => {
    const body = z.object({ kind: z.enum(["approvals", "permission"]).default("approvals"), permission: z.string().optional() });
    expect(exampleOf(body, { fieldExamples: { permission: undefined } })).toEqual({ kind: "approvals" });
  });

  it("reports an override that matches no field, so a typo cannot ship silently", () => {
    const media = requestExamples(jsonSchema(z.object({ name: z.string() }), "input"), { fieldExamples: { nmae: "Typo" } });
    expect(media.unusedOverrides).toEqual(["nmae"]);
  });
});

describe("the fallback for fields with nothing better to show", () => {
  it("uses a field's own constant, default or enum before a generic value", () => {
    const body = z.object({
      kind: z.literal("bank_account"),
      status: z.enum(["active", "exited"]).default("active"),
      level: z.enum(["secondary", "graduate"]),
    });
    expect(exampleOf(body)).toEqual({ kind: "bank_account", status: "active", level: "secondary" });
  });

  it("keeps every enum value to one the schema allows", () => {
    const body = z.object({ scope: z.enum(["all", "branch", "self"]), billingBasis: z.enum(["per_employee_month", "flat_month"]) });
    const example = exampleOf(body) as { scope: string; billingBasis: string };
    expect(["all", "branch", "self"]).toContain(example.scope);
    expect(["per_employee_month", "flat_month"]).toContain(example.billingBasis);
  });

  it("writes a required record reference as a placeholder, and leaves an optional one out", () => {
    const body = z.object({ departmentId: z.string().min(1), managerId: z.string().nullable().optional() });
    const example = exampleOf(body) as Record<string, unknown>;
    expect(example.departmentId).toBe("example-department-id");
    expect(example).not.toHaveProperty("managerId");
  });

  it("gives each distinct array item its own value, so a \"once only\" rule holds", () => {
    const body = z.object({ requestIds: z.array(z.string().min(1)).min(2) });
    const example = exampleOf(body) as { requestIds: string[] };
    expect(example.requestIds).toHaveLength(2);
    expect(new Set(example.requestIds).size).toBe(2);
  });

  it("shows a nullable scalar as null and a nullable object with its content", () => {
    const body = z.object({
      remark: z.string().nullable(),
      currentAddress: z.object({ line1: z.string().min(1), city: z.string().min(1) }).nullable(),
    });
    const example = exampleOf(body) as { remark: unknown; currentAddress: { line1: string } };
    expect(example.remark).toBeNull();
    expect(example.currentAddress.line1).toBe("12 MG Road");
  });

  it("builds nested objects and arrays, and leaves an optional nested field only when it has a value", () => {
    const body = z.object({
      items: z.array(z.object({ name: z.string().min(1), relationship: z.string().min(1), id: z.string().optional() })).min(1),
    });
    const example = exampleOf(body) as { items: Record<string, unknown>[] };
    expect(example.items[0]).toMatchObject({ name: "Aarav Sharma", relationship: "Spouse" });
    expect(example.items[0]).not.toHaveProperty("id");
  });

  it("writes a date-time field as a date-time string and a date field as a calendar date", () => {
    const body = z.object({ startsAt: z.coerce.date(), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
    const example = exampleOf(body) as { startsAt: string; effectiveFrom: string };
    expect(Number.isNaN(Date.parse(example.startsAt))).toBe(false);
    expect(example.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("writes a number in range", () => {
    const body = z.object({ fiscalYearStartMonth: z.number().int().min(1).max(12), slaHours: z.number().int().min(1).max(720) });
    const example = exampleOf(body) as { fiscalYearStartMonth: number; slaHours: number };
    expect(example.fiscalYearStartMonth).toBeGreaterThanOrEqual(1);
    expect(example.fiscalYearStartMonth).toBeLessThanOrEqual(12);
    expect(example.slaHours).toBeGreaterThanOrEqual(1);
  });

  it("names a union of objects with one example per branch, keyed by its discriminator", () => {
    const body = z.union([
      z.object({ kind: z.literal("legal_name"), name: z.string().min(1) }),
      z.object({ kind: z.literal("address"), line1: z.string().min(1) }),
    ]);
    const media = requestExamples(jsonSchema(body, "input"), {}).media;
    expect(media).toHaveProperty("examples");
    const examples = (media as { examples: Record<string, { value: unknown }> }).examples;
    expect(Object.keys(examples).sort()).toEqual(["address", "legal_name"]);
    expect(examples.legal_name?.value).toEqual({ kind: "legal_name", name: "Aarav Sharma" });
  });
});

describe("the semantic defaults match the real validators (spec 43, section 5)", () => {
  it("writes a password that meets the policy and is not a common or personal one", () => {
    expect(newPasswordSchema.safeParse(FICTIONAL_PASSWORD).success).toBe(true);
    expect(passwordPolicyIssue(FICTIONAL_PASSWORD, { email: "admin@example.com", name: "Priya Mehta" })).toBeNull();
  });

  it("writes a tenant slug and a timezone the tenant creation validator accepts", () => {
    const example = requestExamples(jsonSchema(createTenantSchema, "input"), {}).media as { example: { slug: string; timezone: string } };
    expect(createTenantSchema.shape.slug.safeParse(example.example.slug).success).toBe(true);
    expect(isValidTimeZone(example.example.timezone)).toBe(true);
  });

  it("does not use a semantic default the field's schema rejects", () => {
    // "acme-technologies" is 17 characters; this field allows 10, so the semantic default must not be used.
    const body = z.object({ slug: z.string().max(10) });
    expect(exampleOf(body)).not.toEqual({ slug: "acme-technologies" });
  });
});

describe("validation is not changed by the examples (spec 43, section 5)", () => {
  it("still rejects a weak password, whatever the example says", () => {
    expect(newPasswordSchema.safeParse("short").success).toBe(false);
    expect(createTenantSchema.safeParse({ ...(exampleOfTenant()), slug: "Not A Slug" }).success).toBe(false);
  });

  it("does not put examples into the Zod schema it converts", () => {
    const before = JSON.stringify(jsonSchema(createTenantSchema, "input"));
    requestExamples(jsonSchema(createTenantSchema, "input"), {});
    expect(JSON.stringify(jsonSchema(createTenantSchema, "input"))).toBe(before);
  });
});

/** The tenant example from the registry, for the validation tests. */
const exampleOfTenant = (): Record<string, unknown> => {
  const route = describedRoutes().find((entry) => entry.operationId === "tenants.create");
  return route?.request?.example as Record<string, unknown>;
};

describe("the generated document (spec 43, section 11)", () => {
  const document = buildOpenApiDocument();
  const bodies = describedRoutes().filter((route) => route.request?.body);

  const operationOf = (route: { method: string; path: string }) =>
    document.paths[toOpenApiPath(route.path)]?.[route.method] as
      | { operationId: string; requestBody?: { content: Record<string, { example?: unknown; examples?: Record<string, { value: unknown }> }> } }
      | undefined;

  it("gives every operation with a body an example in each of its media types", () => {
    const missing: string[] = [];
    for (const route of bodies) {
      const operation = operationOf(route);
      const media = operation?.requestBody?.content[route.request?.contentType ?? "application/json"];
      if (!media || (!("example" in media) && !("examples" in media))) missing.push(`${route.method.toUpperCase()} ${route.path}`);
    }
    expect(missing, "operations with a body but no example").toEqual([]);
  });

  it("validates every example against the route's own Zod body (the real validator, not only the JSON Schema)", () => {
    const failures: string[] = [];
    for (const route of bodies) {
      const media = operationOf(route)?.requestBody?.content[route.request?.contentType ?? "application/json"];
      if (!media) continue;
      const values = "examples" in media && media.examples ? Object.entries(media.examples).map(([name, entry]) => [name, entry.value] as const) : [["example", media.example] as const];
      for (const [name, value] of values) {
        const parsed = route.request!.body!.safeParse(value);
        if (!parsed.success) {
          const reason = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
          failures.push(`${route.method.toUpperCase()} ${route.path} [${name}] ${reason}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("has no field override that matches nothing in its body, and no explicit example beside unused overrides", () => {
    const stale: string[] = [];
    for (const route of bodies) {
      if (!route.request?.fieldExamples) continue;
      const media = requestExamples(jsonSchema(route.request.body!, "input"), route.request);
      for (const key of media.unusedOverrides) stale.push(`${route.method.toUpperCase()} ${route.path}: ${key}`);
    }
    expect(stale).toEqual([]);
  });

  it("gives a non-JSON body (CSV) the explicit example its media type needs, since nothing can generate it", () => {
    for (const route of bodies) {
      const contentType = route.request?.contentType ?? "application/json";
      if (contentType === "application/json") continue;
      expect(route.request?.example, `${route.method.toUpperCase()} ${route.path} (${contentType})`).toBeTypeOf("string");
    }
  });

  it("keeps every JSON string readable: no bare \"string\" placeholder, no regex-length value, no email that is not an email", () => {
    const problems: string[] = [];
    for (const route of bodies) {
      // A CSV example is several rows by design; the readability rules are for JSON values.
      if ((route.request?.contentType ?? "application/json") !== "application/json") continue;
      const media = operationOf(route)?.requestBody?.content["application/json"];
      if (!media) continue;
      const values = "examples" in media && media.examples ? Object.values(media.examples).map((entry) => entry.value) : [media.example];
      for (const value of values) {
        for (const text of stringsIn(value)) {
          if (text === "string") problems.push(`${route.operationId}: a bare "string"`);
          if (text.length > 254) problems.push(`${route.operationId}: a ${text.length}-character value`);
        }
        if (value && typeof value === "object" && "email" in value && typeof (value as { email: unknown }).email === "string") {
          if (!EMAIL.test((value as { email: string }).email)) problems.push(`${route.operationId}: email is not an email`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("shows no real secret: passwords are the fictional ones, and no value looks like a key or token", () => {
    const allowedPasswords = new Set([FICTIONAL_PASSWORD, "NewExamplePass#2027"]);
    const suspicious = /-----BEGIN|AKIA[0-9A-Z]{12,}|sk_live_|sk_test_|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/;
    const problems: string[] = [];
    for (const route of bodies) {
      const media = operationOf(route)?.requestBody?.content[route.request?.contentType ?? "application/json"];
      if (!media) continue;
      const values = "examples" in media && media.examples ? Object.values(media.examples).map((entry) => entry.value) : [media.example];
      for (const value of values) {
        for (const text of stringsIn(value)) if (suspicious.test(text)) problems.push(`${route.operationId}: looks like a credential`);
        if (value && typeof value === "object") {
          for (const [key, field] of Object.entries(value)) {
            if (/password/i.test(key) && typeof field === "string" && !allowedPasswords.has(field)) {
              problems.push(`${route.operationId}: ${key} is not a fictional example`);
            }
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("writes examples on the request media type only, so a shared component is never changed", () => {
    const components = document.components as { schemas: Record<string, unknown> };
    expect(Object.keys(components.schemas)).toEqual(["ApiError"]);
    expect(JSON.stringify(components)).not.toContain('"example"');
  });
});
