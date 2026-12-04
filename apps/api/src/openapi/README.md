# Documenting an API route

Every route is described once, in its module's `openapi.ts`, with `describeRoute()`. The document at `/api/docs`
(and `/api/openapi.json`) is built from those entries. A route handler is never touched.

## What you write

```ts
describeRoute({
  method: "get",
  path: "/api/core-hr/employees/:id",
  operationId: "employees.get",        // <resource>.<action>, unique
  summary: "One employee",
  tag: "employees",
  guard: employeeReadGuard,            // must match the guard the route enforces (tested)
  request: { params: { id: "The employee's id" } },
  responses: {
    200: { description: "The record.", schema: z.object({ item: employeeDetail }) },
  },
  errors: [403],                       // only the errors beyond the automatic ones
});
```

## Responses: what is generated, and what you may add

| You give | Swagger shows |
|---|---|
| `schema` only | A realistic example generated from the schema (`examples.ts`). Enough for most routes. |
| `schema` and an entry in `response-samples.ts` | The hand-written sample for that operation and status. |
| `example` on the response | That exact value. |
| `examples` on the response | Named variants, for a response that differs by caller (role, result). Each needs a `summary`. |
| `contentType: "text/csv"` and `schema: z.string()` | Only the example you wrote. A CSV is never generated. |

Precedence per response: the route's own `example`/`examples`, then `response-samples.ts`, then the generated example.

Samples live in `samples/`, one file per domain, all drawn from one synthetic company (`samples/world.ts`): the same
person, department, role or request has the same cuid-shaped id everywhere. Where the API derives a value from code (a
role's permissions, the permission matrix, the notification catalogue, the policy form schema, CSV quoting), the sample
derives it from the same code. Every JSON success response needs a sample unless its generated example is already
exact (`{ ok: true }`); generated values are structural placeholders (`example-…-id`, `Example kind`), and a test fails
if one shows up in a success example.

A sample may also give an error status the operation lists (`401`, `409`, …): the response is then inlined with the
shared `ApiError` schema and the sample's named examples, e.g. the login's wrong-password / locked / disabled 401s,
which are deliberately the same body. Take the message from the service that throws it.

Every example must satisfy its schema. `response-examples.test.ts` checks each one by parsing it with the documented
JSON Schema, so an example that drifts from the schema fails the build.

## Errors

Errors come from the shared components in `build.ts` (400, 401, 403, 404, 409, 413, 429, 500). Each shows named examples
in the `ApiError` shape the error handler writes. Do not add an error example to a route file: add the status to
`errors:`, and put operation-specific error examples in `samples/` (see above).
The code in the example must match the status: `tests` check this.

## Never in an example

- A real token, password, MFA secret, recovery code or bank/tax number. Use the fictional values in `examples.ts`
  (`ExamplePass#2026!`, `EXMP0000001`, `example-…-id`) or a masked value (bullets and the last four characters).
- A stack trace, SQL text, or an internal field the API does not return. Check the service before you document a field.
- A field a caller would not see. Document what the role actually gets (field protection, spec 27).

## Checks that run

- `openapi.test.ts`: every mounted route has an entry, the guard matches, the document is valid OpenAPI 3.1.
- `response-examples.test.ts`: every response has an example, each example satisfies its schema, errors use the
  `ApiError` shape, no credential-like value appears, samples point at operations that exist.
- `examples.test.ts`: request-body examples.
- `integration/openapi-responses.int.test.ts`: read-only routes run against real Postgres and their actual bodies must
  satisfy the documented schema; the samples are also checked against runtime (the login 401s, each role's `/me`
  permissions and record sections, the permission matrix, the notification catalogue, the policy form schema). Run it
  with `npm run test:integration`.

When a route's response changes, update its schema (and its sample, if it has one) in the same commit.
