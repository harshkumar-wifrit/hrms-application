// Turns the registry into the OpenAPI 3.1 document (spec 43). Pure: it reads the registry and the shared Zod
// schemas, never the database or a request.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { ACCESS_TOKEN_COOKIE } from "../lib/cookies.js";
import { describeGuard } from "../lib/route-guard.js";
import { requestExamples, responseExample } from "./examples.js";
import { RESPONSE_SAMPLES, type ResponseSample } from "./response-samples.js";
import { describedRoutes, TAGS, type NamedExample, type RouteDescription, type SuccessResponse } from "./registry.js";

type JsonObject = Record<string, unknown>;

export type OpenApiDocument = {
  openapi: "3.1.0";
  info: JsonObject;
  servers: JsonObject[];
  tags: JsonObject[];
  paths: Record<string, Record<string, JsonObject>>;
  components: JsonObject;
};

// apps/api/package.json is two levels up from both src/openapi (dev, tests) and dist/openapi (built).
const apiVersion = (): string => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
};

/** `/api/employees/:id` → `/api/employees/{id}`. Registry entries keep the Express form so tests compare literally. */
export const toOpenApiPath = (path: string): string => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

const pathParamNames = (path: string): string[] => [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!);

// 2020-12 is what OpenAPI 3.1 speaks. `io: "input"` documents what a client sends (before transforms and
// `.catch()` fallbacks); `"output"` what comes back.
export const jsonSchema = (schema: z.ZodType, io: "input" | "output"): JsonObject => {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    // A transform or a `z.date()` has no JSON form; document it as "anything" rather than failing the build.
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema: json }) => {
      if (zodSchema._zod.def.type === "date") {
        json.type = "string";
        json.format = "date-time";
      }
      // Zod bounds every integer to the safe range; that is noise in a document people read.
      if (json.maximum === Number.MAX_SAFE_INTEGER) delete json.maximum;
      if (json.minimum === Number.MIN_SAFE_INTEGER) delete json.minimum;
    },
  }) as JsonObject;
  return rest;
};

/** The correlation id every example shows. It is the same value the `X-Correlation-Id` header would carry. */
const EXAMPLE_CORRELATION_ID = "corr-7f3a9c2e1b";

/** One error body, in the shape error-handler.ts writes. */
const errorExample = (code: string, message: string, extra: Record<string, unknown> = {}): JsonObject => ({
  error: { code, message, ...extra, correlationId: EXAMPLE_CORRELATION_ID },
});

type ErrorResponse = { name: string; description: string; examples: Record<string, NamedExample> };

const ERROR_RESPONSES: Record<number, ErrorResponse> = {
  400: {
    name: "BadRequest",
    description: "The request is invalid. `VALIDATION_ERROR`; `error.field` names the input when there is one.",
    examples: {
      invalidField: { summary: "A field fails its rule", value: errorExample("VALIDATION_ERROR", "Enter a valid email address.", { field: "email" }) },
    },
  },
  401: {
    name: "Unauthorized",
    description: "Not signed in, or the session has expired or been revoked. `UNAUTHORIZED`.",
    examples: {
      notSignedIn: { summary: "No session cookie", value: errorExample("UNAUTHORIZED", "Not signed in") },
      sessionExpired: { summary: "Session expired or revoked", value: errorExample("UNAUTHORIZED", "Session expired") },
    },
  },
  403: {
    name: "Forbidden",
    description:
      "`FORBIDDEN` — the caller lacks the permission, or is the wrong kind of account. " +
      "`MODULE_LOCKED` — the tenant's module is suspended or expired. " +
      "`MFA_ENROLLMENT_REQUIRED` — the account's roles require two-factor authentication and none is set up yet; only the `/api/auth/mfa` set-up routes answer until it is.",
    examples: {
      permission: { summary: "Missing permission", value: errorExample("FORBIDDEN", "You do not have permission to perform this action") },
      platformOnTenantRoute: { summary: "Platform admin calling a tenant route", value: errorExample("FORBIDDEN", "Platform Admin accounts cannot access tenant routes") },
      moduleLocked: { summary: "The tenant's module is suspended or expired", value: errorExample("MODULE_LOCKED", "The core_hr module is not active for this tenant") },
      mfaEnrollmentRequired: { summary: "Two-factor authentication is required but not set up", value: errorExample("MFA_ENROLLMENT_REQUIRED", "Set up two-factor authentication to continue") },
    },
  },
  404: {
    name: "NotFound",
    description: "`NOT_FOUND`. Another tenant's record is 404, never 403: its existence is not revealed.",
    examples: {
      notFound: { summary: "No such record in this organization", value: errorExample("NOT_FOUND", "Request not found") },
    },
  },
  409: {
    name: "Conflict",
    description: "`CONFLICT` — the change clashes with the current state (in use, duplicate, a rule such as segregation of duties). The message says which.",
    examples: {
      stateClash: { summary: "The request is already decided", value: errorExample("CONFLICT", "This request is not waiting on you — it may already have been decided") },
    },
  },
  413: {
    name: "PayloadTooLarge",
    description: "`PAYLOAD_TOO_LARGE` — narrow the filters.",
    examples: {
      tooLarge: { summary: "The export matches too many rows", value: errorExample("PAYLOAD_TOO_LARGE", "Too many rows to export. Narrow the filters and try again.") },
    },
  },
  429: {
    name: "TooManyRequests",
    description: "`TOO_MANY_REQUESTS` — rate limited. Try again later.",
    examples: {
      rateLimited: { summary: "Too many attempts", value: errorExample("TOO_MANY_REQUESTS", "Too many attempts. Try again later.") },
    },
  },
};

const errorRef = (status: number): JsonObject => ({ $ref: `#/components/responses/${ERROR_RESPONSES[status]!.name}` });

/**
 * An error status with operation-specific examples from response-samples.ts (a login's three 401 causes, a reset
 * link's 400s). Same description, header and `ApiError` schema as the shared component; only the examples differ.
 */
const operationErrorOf = (status: number, sample: ResponseSample): JsonObject => {
  const shared = ERROR_RESPONSES[status]!;
  const examples = sample.examples ?? { example: { summary: shared.description, value: sample.example } };
  return {
    description: shared.description,
    headers: { "X-Correlation-Id": { $ref: "#/components/headers/CorrelationId" } },
    content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" }, examples } },
  };
};

const errorStatuses = (route: RouteDescription): number[] => {
  const statuses = new Set<number>(route.errors ?? []);
  if (route.guard.kind !== "public") statuses.add(401);
  if (route.guard.kind === "tenant" || route.guard.kind === "tenant-session" || route.guard.kind === "platform") statuses.add(403);
  if (route.request?.body) statuses.add(400);
  if (pathParamNames(route.path).length > 0) statuses.add(404);
  return [...statuses].sort((a, b) => a - b);
};

const parametersOf = (route: RouteDescription): JsonObject[] => {
  const names = pathParamNames(route.path);
  const documented = Object.keys(route.request?.params ?? {});
  const unknown = documented.filter((name) => !names.includes(name));
  if (unknown.length > 0) {
    throw new Error(`${route.method.toUpperCase()} ${route.path} documents path params it does not have: ${unknown.join(", ")}`);
  }

  const parameters: JsonObject[] = names.map((name) => ({
    name,
    in: "path",
    required: true,
    ...(route.request?.params?.[name] ? { description: route.request.params[name] } : {}),
    schema: { type: "string" },
  }));

  if (route.request?.query) {
    const { properties = {}, required = [] } = jsonSchema(route.request.query, "input") as {
      properties?: Record<string, JsonObject>;
      required?: string[];
    };
    for (const [name, schema] of Object.entries(properties)) {
      const { description, ...rest } = schema;
      parameters.push({
        name,
        in: "query",
        // A `.catch(default)` field is listed as required by Zod but is never required of a client.
        required: required.includes(name) && !("default" in rest),
        ...(typeof description === "string" ? { description } : {}),
        schema: rest,
      });
    }
  }

  return parameters;
};

/**
 * The request body with its example. JSON gets a generated one (examples.ts). Any other media type gets only the
 * route's own example, because nothing can generate a CSV that the importer accepts.
 */
const requestBodyOf = (request: NonNullable<RouteDescription["request"]>): JsonObject => {
  const contentType = request.contentType ?? "application/json";
  const schema = jsonSchema(request.body!, "input");
  const isJson = contentType === "application/json" || contentType.endsWith("+json");
  const examples = isJson ? requestExamples(schema, request).media : request.example !== undefined ? { example: request.example } : {};
  return { required: true, content: { [contentType]: { schema, ...examples } } };
};

/**
 * The media object of a success response: its schema and examples. The route's own example wins, then the hand-written
 * sample for this operation and status (response-samples.ts), then a generated one (examples.ts), so a new route is
 * documented without extra code. A non-JSON body (CSV) is never generated: it shows only an example that was written.
 */
const responseMediaOf = (response: SuccessResponse, contentType: string, sample: ResponseSample | undefined): JsonObject => {
  const schema = jsonSchema(response.schema!, "output");
  if (response.examples) return { schema, examples: response.examples };
  if (response.example !== undefined) return { schema, example: response.example };
  if (sample?.examples) return { schema, examples: sample.examples };
  if (sample?.example !== undefined) return { schema, example: sample.example };
  const isJson = contentType === "application/json" || contentType.endsWith("+json");
  return isJson ? { schema, example: responseExample(schema) } : { schema };
};

const operationOf = (route: RouteDescription): JsonObject => {
  const parameters = parametersOf(route);

  const responses: Record<string, JsonObject> = {};
  for (const [status, response] of Object.entries(route.responses)) {
    const contentType = response.contentType ?? "application/json";
    const sample = RESPONSE_SAMPLES[route.operationId]?.[status];
    responses[status] = {
      description: response.description,
      ...(response.schema ? { content: { [contentType]: responseMediaOf(response, contentType, sample) } } : {}),
    };
  }
  for (const status of errorStatuses(route)) {
    const sample = RESPONSE_SAMPLES[route.operationId]?.[String(status)];
    responses[String(status)] = sample ? operationErrorOf(status, sample) : errorRef(status);
  }
  responses["500"] = { $ref: "#/components/responses/InternalError" };

  return {
    operationId: route.operationId,
    tags: [route.tag],
    summary: route.summary,
    description: [describeGuard(route.guard), route.description].filter(Boolean).join("\n\n"),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(route.request?.body ? { requestBody: requestBodyOf(route.request) } : {}),
    responses,
    // An empty list is how OpenAPI says "no authentication", overriding nothing global: there is no global default.
    security: route.guard.kind === "public" ? [] : [{ cookieAuth: [] }],
  };
};

const componentResponses = (): JsonObject => {
  const result: JsonObject = {};
  for (const { name, description, examples } of Object.values(ERROR_RESPONSES)) {
    result[name] = {
      description,
      headers: { "X-Correlation-Id": { $ref: "#/components/headers/CorrelationId" } },
      content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" }, examples } },
    };
  }
  result.InternalError = {
    description: "`INTERNAL` — something went wrong on our side. Quote `error.correlationId` to support.",
    headers: { "X-Correlation-Id": { $ref: "#/components/headers/CorrelationId" } },
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/ApiError" },
        examples: { internal: { summary: "An unexpected failure (the cause is logged, never returned)", value: errorExample("INTERNAL", "Something went wrong") } },
      },
    },
  };
  return result;
};

// The body `error-handler.ts` returns. Declared once; every 4xx/5xx refers to it.
const apiErrorSchema: JsonObject = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: { type: "string", description: "Stable, machine-readable: `VALIDATION_ERROR`, `FORBIDDEN`, `MODULE_LOCKED`, `NOT_FOUND`, `CONFLICT`, …" },
        message: { type: "string", description: "Safe to show to the person using the app." },
        field: { type: "string", description: "The input the message belongs to, when it belongs to one." },
        details: { type: "object", description: "Safe, structured context for a few errors (for example the records a duplicate matched). Absent otherwise." },
        correlationId: { type: "string", description: "Same value as the `X-Correlation-Id` response header." },
      },
    },
  },
};

/** The whole document. Throws if an entry is malformed, so a bad registry fails loudly rather than shipping. */
export const buildOpenApiDocument = (): OpenApiDocument => {
  const paths: OpenApiDocument["paths"] = {};

  const routes = [...describedRoutes()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  for (const route of routes) {
    const path = toOpenApiPath(route.path);
    (paths[path] ??= {})[route.method] = operationOf(route);
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "HRMS API",
      version: apiVersion(),
      description: [
        "The API behind the HRMS web app. Paths are unversioned (`/api/...`).",
        "",
        "**Signing in.** `POST /api/auth/login` sets httpOnly cookies; later calls carry them. In Swagger UI, run login once and then try any route.",
        "",
        "**Tenancy.** A tenant is never named in a request: it comes from the session. No path, query or body field selects a tenant on a tenant route, and another tenant's record is a 404.",
        "",
        "**Access.** Each operation states its guard. Tenant routes name a permission key, not a role: what a user may do is the union of the grants of the roles they hold.",
        "",
        "**Errors.** Every failure has the `ApiError` body and an `X-Correlation-Id` header.",
      ].join("\n"),
    },
    servers: [{ url: "/" }],
    tags: Object.entries(TAGS).map(([name, description]) => ({ name, description })),
    paths,
    components: {
      securitySchemes: {
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: ACCESS_TOKEN_COOKIE,
          description: "Set by `POST /api/auth/login` (httpOnly). A refresh token cookie, used by `POST /api/auth/refresh`, travels alongside it.",
        },
      },
      schemas: { ApiError: apiErrorSchema },
      responses: componentResponses(),
      headers: {
        CorrelationId: { description: "Identifies this request in logs and audit rows.", schema: { type: "string" } },
      },
    },
  };
};

