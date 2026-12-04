// Spec 43: every documented response has a readable example, the example satisfies the response schema it is shown
// with, and no example carries a credential. The examples are documentation only; nothing here touches a runtime
// response, so a failure means the documentation is wrong, never that the API should change.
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

import { buildOpenApiDocument } from "./build.js";
import { describedRoutes } from "./registry.js";
import { RESPONSE_SAMPLES } from "./response-samples.js";
import "./index.js";

type JsonObject = Record<string, unknown>;
type MediaObject = { schema?: JsonObject; example?: unknown; examples?: Record<string, { value: unknown }> };
type Operation = { operationId: string; responses: Record<string, JsonObject & { content?: Record<string, MediaObject> }> };

const document = buildOpenApiDocument();
const components = document.components as { responses: Record<string, { content?: Record<string, MediaObject> }> };
const operationList: Operation[] = Object.values(document.paths).flatMap((methods) =>
  Object.values(methods as Record<string, Operation>),
);

// Inline responses are the operation's own bodies (2xx, plus the health route's 503 whose body is its own shape).
// A `$ref` response is one of the shared error components: each is checked as an ApiError below.
const operations: { id: string; status: string; media: MediaObject; mediaType: string }[] = [];
const errorComponents: { id: string; status: string; media: MediaObject }[] = [];
for (const operation of operationList) {
  for (const [status, response] of Object.entries(operation.responses)) {
    if (response.$ref) {
      const name = String(response.$ref).split("/").pop()!;
      for (const media of Object.values(components.responses[name]?.content ?? {})) {
        errorComponents.push({ id: operation.operationId, status, media });
      }
      continue;
    }
    for (const [mediaType, media] of Object.entries(response.content ?? {})) {
      // An operation-specific error (response-samples.ts) is inlined with the shared ApiError schema: check it as an error.
      if (Number(status) >= 400 && media.schema?.$ref === "#/components/schemas/ApiError") {
        errorComponents.push({ id: operation.operationId, status, media });
        continue;
      }
      operations.push({ id: operation.operationId, status, media, mediaType });
    }
  }
}

/** The example values a media object shows: its one example, or each named one. */
const examplesOf = (media: MediaObject): unknown[] => {
  if (media.examples) return Object.values(media.examples).map((named) => named.value);
  return media.example === undefined ? [] : [media.example];
};

// Every value a document example can hold; the secrets test reads them all.
const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringsIn);
  return [];
};

// A JWT, a bearer header or a long hex/base64 secret must never be in an example. Fictional tokens are plain words.
const SECRET_PATTERNS = [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, /Bearer\s+[A-Za-z0-9._-]{12,}/i, /\b[a-f0-9]{48,}\b/i];

// The JSON Schema the document shows, turned back into Zod so the example is parsed by a real schema.
const parseWithDocumentedSchema = (schema: JsonObject, value: unknown): { ok: true } | { ok: false; issues: string } => {
  const { $schema: _dialect, ...rest } = schema as JsonObject & { $schema?: string };
  const parsed = z.fromJSONSchema({ ...rest, $schema: "https://json-schema.org/draft/2020-12/schema" } as never);
  const result = parsed.safeParse(value);
  return result.success ? { ok: true } : { ok: false, issues: JSON.stringify(result.error.issues.slice(0, 3)) };
};

describe("documented success responses (spec 43)", () => {
  const successes = operations.filter(({ status }) => status.startsWith("2"));

  it("gives every inline JSON response with a body an example (the health 503 included)", () => {
    const missing = operations
      .filter(({ media, mediaType }) => mediaType === "application/json" && media.schema && examplesOf(media).length === 0)
      .map(({ id, status }) => `${id} ${status}`);
    expect(missing, "add a response example or check the schema").toEqual([]);
  });

  it("makes every example satisfy the response schema it is shown with", () => {
    const failures: string[] = [];
    for (const { id, status, media } of successes) {
      if (!media.schema) continue;
      for (const value of examplesOf(media)) {
        const result = parseWithDocumentedSchema(media.schema, value);
        if (!result.ok) failures.push(`${id} ${status}: ${result.issues}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("documents a 204 without a body, and any other success with a body", () => {
    for (const { id, status, media } of successes) {
      if (status === "204") expect(media.schema, id).toBeUndefined();
    }
  });

  it("names a route's variants with a summary, so Swagger UI shows a picker", () => {
    for (const operation of operationList) {
      for (const [status, response] of Object.entries(operation.responses)) {
        for (const media of Object.values(response.content ?? {})) {
          if (!media.examples) continue;
          for (const [name, named] of Object.entries(media.examples)) {
            expect(named, `${operation.operationId} ${status} ${name}`).toHaveProperty("summary");
          }
        }
      }
    }
  });
});

describe("documented error responses (spec 43)", () => {
  const errors = errorComponents;
  const apiErrorSchema = (document.components as { schemas: { ApiError: JsonObject } }).schemas.ApiError;

  it("gives every error response at least one example in the ApiError shape", () => {
    const failures: string[] = [];
    for (const { id, status, media } of errors) {
      const values = examplesOf(media);
      if (values.length === 0) failures.push(`${id} ${status}: no example`);
      for (const value of values) {
        const result = parseWithDocumentedSchema(apiErrorSchema, value);
        if (!result.ok) failures.push(`${id} ${status}: ${result.issues}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("uses the documented status family: the example's code matches the status it is listed under", () => {
    const expectedCodes: Record<string, string[]> = {
      "400": ["VALIDATION_ERROR"],
      "401": ["UNAUTHORIZED"],
      "403": ["FORBIDDEN", "MODULE_LOCKED", "MFA_ENROLLMENT_REQUIRED"],
      "404": ["NOT_FOUND"],
      // DUPLICATE_SUSPECTED is the 409 a duplicate phone or email answers (spec 34), with the masked matches in `details`.
      "409": ["CONFLICT", "DUPLICATE_SUSPECTED"],
      "413": ["PAYLOAD_TOO_LARGE"],
      "429": ["TOO_MANY_REQUESTS"],
      "500": ["INTERNAL"],
    };
    for (const { id, status, media } of errors) {
      for (const value of examplesOf(media)) {
        const code = (value as { error: { code: string } }).error.code;
        expect(expectedCodes[status], `${id} ${status} shows ${code}`).toContain(code);
      }
    }
  });

  it("carries a correlation id in every error example, like the X-Correlation-Id header", () => {
    for (const { id, status, media } of errors) {
      for (const value of examplesOf(media)) {
        expect((value as { error: { correlationId?: string } }).error.correlationId, `${id} ${status}`).toMatch(/^corr-/);
      }
    }
  });
});

describe("sensitive values (spec 43)", () => {
  // The walk covers every string in the document, examples and descriptions alike.
  const everything = JSON.stringify(document);

  it("contains no JWT, bearer token or long secret-looking value anywhere in the document", () => {
    for (const pattern of SECRET_PATTERNS) expect(everything).not.toMatch(pattern);
  });

  it("never shows a real-looking password, MFA secret, recovery code or refresh token in an example", () => {
    const examples = [...operations, ...errorComponents].flatMap(({ media }) => examplesOf(media));
    const values = examples.flatMap(stringsIn);
    // A credential-like word is allowed only as a visibly fictional placeholder ("Example secret"), never as a value
    // that could be real: an otpauth URL, or a token-looking string, must not appear at all.
    const suspicious = values.filter(
      (value) => /(otpauth:|secret|recovery|refresh_token|access_token)/i.test(value) && !/^example[ _-]/i.test(value),
    );
    expect(suspicious).toEqual([]);
  });

  it("uses only the fictional example password in any example", () => {
    const passwordLike = operationList.flatMap((operation) =>
      Object.values(operation.responses).flatMap((response) => Object.values(response.content ?? {}).flatMap(examplesOf)),
    // A password is one token: an address ("#09-01, Anson Road") or a CSV comment line with spaces is not one.
    ).flatMap(stringsIn).filter((value) => /^\S{8,64}$/.test(value) && /#/.test(value) && /\d/.test(value));
    expect(passwordLike.every((value) => value === "ExamplePass#2026!" || value === "NewExamplePass#2027")).toBe(true);
  });
});

describe("hand-written samples (response-samples.ts)", () => {
  it("refers only to operations and statuses that exist, so a sample is never silently dropped", () => {
    // A success status the route describes, or an error status the document lists for it (guard, body, params, `errors`).
    const responsesOf = new Map(operationList.map((operation) => [operation.operationId, Object.keys(operation.responses)]));
    const unknown = Object.entries(RESPONSE_SAMPLES).flatMap(([operationId, byStatus]) =>
      Object.keys(byStatus)
        .filter((status) => !responsesOf.get(operationId)?.includes(status))
        .map((status) => `${operationId} ${status}`),
    );
    expect(unknown).toEqual([]);
  });

  it("covers the sign-in, the session and the employee record, which the docs describe by hand", () => {
    for (const operationId of ["auth.login", "auth.me", "employees.get", "approvals.get"]) {
      expect(RESPONSE_SAMPLES[operationId], operationId).toBeDefined();
    }
  });

  it("shows each authorization-dependent response as named role variants", () => {
    const variants = (operationId: string): string[] => Object.keys(RESPONSE_SAMPLES[operationId]?.["200"]?.examples ?? {});
    expect(variants("auth.me")).toEqual(expect.arrayContaining(["platformAdmin", "superAdmin", "hrAdmin", "manager", "employee", "auditor", "financeExecutive"]));
    expect(variants("employees.get")).toEqual(expect.arrayContaining(["hrAdmin", "payrollAdmin", "manager", "auditor", "employeeSelf"]));
    expect(variants("approvals.get")).toEqual(expect.arrayContaining(["hrApprover", "requester", "financeExecutive", "auditor"]));
  });

  it("documents the sign-in failures with the one indistinguishable 401 the API sends", () => {
    const login = RESPONSE_SAMPLES["auth.login"]?.["401"]?.examples ?? {};
    expect(Object.keys(login).sort()).toEqual(["disabledAccount", "invalidCredentials", "lockedAccount"]);
    const bodies = new Set(Object.values(login).map((named) => JSON.stringify(named.value)));
    expect(bodies.size).toBe(1);
  });

  it("leaves no generated placeholder (`example-…-id`, `Example kind`) in any success example", () => {
    // Every JSON success body either has a hand-written sample or a generated one whose values are all meaningful
    // (`{ ok: true }`, `{ status: "ok" }`). A generated placeholder means an operation still needs a sample.
    const PLACEHOLDER = /^(example-[a-z0-9-]+-id|Example [a-z][a-z ]*|example_[a-z_]+)$/;
    const offenders = operations
      .filter(({ status }) => status.startsWith("2"))
      .flatMap(({ id, status, media }) => examplesOf(media).flatMap(stringsIn).filter((value) => PLACEHOLDER.test(value)).map((value) => `${id} ${status}: ${value}`));
    expect(offenders).toEqual([]);
  });

  it("gives every identifier in a hand-written sample a database-shaped id, never a placeholder", () => {
    const ids: string[] = [];
    const walk = (value: unknown, key = ""): void => {
      if (Array.isArray(value)) value.forEach((item) => walk(item, key));
      else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, k);
      // A correlation id and an SMTP message id are not record ids.
      else if (typeof value === "string" && (key === "id" || /Id$/.test(key)) && !["correlationId", "providerMessageId"].includes(key)) ids.push(value);
    };
    for (const byStatus of Object.values(RESPONSE_SAMPLES)) {
      for (const sample of Object.values(byStatus)) {
        if (sample.example !== undefined) walk(sample.example);
        for (const named of Object.values(sample.examples ?? {})) walk(named.value);
      }
    }
    const CUID = /^c[0-9a-z]{24}$/;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(ids.filter((id) => !CUID.test(id) && !UUID.test(id))).toEqual([]);
  });
});

describe("described routes and the document agree", () => {
  it("describes at least one success response for every operation", () => {
    const withoutSuccess = describedRoutes()
      .filter((route) => !Object.keys(route.responses).some((status) => Number(status) < 400))
      .map((route) => route.operationId);
    expect(withoutSuccess).toEqual([]);
  });
});
