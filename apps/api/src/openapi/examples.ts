// Request-body examples for the API description (spec 43). Swagger UI fills an empty body from the schema, and a
// schema that says only `type: string` with a `pattern` gets a random string matching that regex: an unreadable
// email, a password of "string". This file writes a readable example for every JSON request body instead, built
// from the body's own JSON Schema, so no route file changes and a new route gets one with no extra code.
//
// Precedence, per property (the first that applies wins):
//   1. An explicit operation example: `request.example` (the whole body) in the route's registry entry.
//   2. An operation field override: `request.fieldExamples`, keyed by dotted path (`modules[].seatLimit`). Use it
//      for a field whose meaning depends on the route ("name" is a department here, a person there).
//   3. A semantic default for the field's name (SEMANTIC below), used only if it satisfies the field's schema.
//   4. The field's own default, enum or constant, then a type-aware fallback (a readable string, a number in range).
//
// Two rules sit above the precedence. A required reference id gets an obviously illustrative placeholder
// (`example-department-id`), never something that looks like a record. An optional reference id is left out, so
// an example never implies an existing record. Nothing here changes runtime validation: examples are documentation,
// and openapi.test.ts parses each one with the route's Zod body.
export type ExampleOverrides = Record<string, unknown>;

/** The one password any example uses. Fictional; it satisfies the policy and is never a real credential. */
export const FICTIONAL_PASSWORD = "ExamplePass#2026!";

/** Reusable values for common field names. Each is checked against the field it lands in before it is used. */
const SEMANTIC: Record<string, unknown> = {
  // Sign-in and accounts
  email: "admin@example.com",
  adminEmail: "admin@example.com",
  personalEmail: "aarav.sharma@example.com",
  contactEmail: "hr@example.com",
  password: FICTIONAL_PASSWORD,
  currentPassword: FICTIONAL_PASSWORD,
  newPassword: "NewExamplePass#2027",
  token: "example-token-from-the-email-link",
  recoveryCode: "ABCD-EFGH",
  role: "hr",
  permission: "employee:read",
  // People
  firstName: "Aarav",
  lastName: "Sharma",
  fullName: "Aarav Sharma",
  name: "Aarav Sharma",
  adminName: "Priya Mehta",
  holderName: "Aarav Sharma",
  phone: "+91 90000 00001",
  contactPhone: "+91 22 5555 0100",
  dateOfBirth: "1995-06-15",
  joinedAt: "2024-04-01",
  relationship: "Spouse",
  institution: "Example University",
  field: "Computer Science",
  grade: "First class",
  yearFrom: 2016,
  yearTo: 2020,
  // Tenant, company and organisation
  tenantName: "Acme Technologies",
  legalName: "Acme Technologies Private Limited",
  nationality: "Indian",
  tenantSlug: "acme-technologies",
  slug: "acme-technologies",
  timezone: "Asia/Kolkata",
  country: "India",
  currency: "INR",
  fiscalYearStartMonth: 4,
  // Page metadata: `total` must be at least the number of items the example lists (two).
  total: 2,
  page: 1,
  pageSize: 25,
  employeeCode: "EMP001",
  departmentName: "Engineering",
  designationName: "Software Engineer",
  address: "12 MG Road, Bengaluru, Karnataka 560001",
  line1: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  postalCode: "560001",
  seatLimit: 100,
  price: 499,
  plan: "Standard",
  lockoutMinutes: 15,
  idleTimeoutMinutes: 30,
  maxDelegationDays: 14,
  reminderLeadDays: [30, 7],
  sizeBytes: 245760,
  // Bank and statutory identifiers (synthetic: EXMP is not a bank)
  accountNumber: "000123456789",
  ifsc: "EXMP0000001",
  bankName: "Example Bank",
  idNumber: "ABCDE1234F",
  expiresOn: "2030-03-31",
  // Dates. These start in 2027 so they are never "in the past" for a rule that wants a future effective date.
  effectiveFrom: "2027-01-01",
  effectiveTo: "2027-12-31",
  effectiveDate: "2027-01-01",
  fromDate: "2027-01-01",
  toDate: "2027-01-31",
  startDate: "2027-01-01",
  endDate: "2027-12-31",
  startsAt: "2027-01-01T00:00:00.000Z",
  endsAt: "2027-12-31T23:59:59.000Z",
  // Requests, approvals and reasons
  reason: "Request submitted for review",
  changeReason: "Updated after the periodic review",
  comment: "Reviewed. The details match our records.",
  note: "Access is still needed for the current role.",
  slaHours: 48,
  // Devices, documents and messages
  serialNumber: "EXMP-SN-0001",
  label: "Main gate reader",
  model: "Model X1",
  filename: "passport-scan.pdf",
  contentType: "application/pdf",
  subject: "Update on your HRMS request",
  body: "Hello, your request has been updated. Sign in to HRMS to see the details.",
};

/** Identifiers name a record: a foreign key (`departmentId`), a bare `id`, or a list of them. */
const isIdName = (name: string): boolean => name === "id" || /Id$/.test(name);

const humanize = (name: string): string => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
  return words.length > 0 ? words : "value";
};
const snakeCase = (name: string): string => humanize(name).replace(/ /g, "_");
const kebabCase = (name: string): string => humanize(name).replace(/ /g, "-");

/** `departmentId` → `example-department-id`: distinct per field, plainly a placeholder. */
const idPlaceholder = (name: string): string => `example-${kebabCase(name.replace(/Id$/, "") || "record")}-id`;

/** `requestIds` → `requestId`, `modules` → `module`, `reminderLeadDays` → `reminderLeadDay`. */
const singular = (name: string): string => {
  if (/ies$/.test(name)) return `${name.slice(0, -3)}y`;
  if (/[a-z]s$/.test(name)) return name.slice(0, -1);
  return name;
};

type Schema = Record<string, unknown>;

/**
 * `input` describes what a client sends: an optional record reference is left out, and a nullable scalar is null.
 * `output` describes what the API returns: every property is shown, and a nullable value gets a real value, so a
 * response example reads like a record (its nullable fields still say `nullable` in the schema).
 */
type Mode = "input" | "output";

type Context = {
  root: Schema;
  overrides: ExampleOverrides;
  used: Set<string>;
  mode: Mode;
};

const isObject = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);

const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const resolveRef = (schema: Schema, root: Schema): Schema => {
  const ref = schema.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return schema;
  const defs = root.$defs as Record<string, Schema> | undefined;
  return defs?.[ref.slice("#/$defs/".length)] ?? schema;
};

/**
 * Splits a schema into its non-null form and whether null is allowed. For a union, the first non-null branch is the
 * one used; a top-level union of objects is handled separately by `requestExamples`.
 */
const unwrap = (schema: Schema, root: Schema): { schema: Schema; nullable: boolean } => {
  const resolved = resolveRef(schema, root);
  const types = Array.isArray(resolved.type) ? (resolved.type as string[]) : undefined;
  if (types) {
    const nonNull = types.filter((type) => type !== "null");
    const { type: _type, ...rest } = resolved;
    return {
      schema: nonNull.length === 1 ? { ...rest, type: nonNull[0] } : { ...rest, type: nonNull },
      nullable: nonNull.length !== types.length,
    };
  }
  const union = (resolved.anyOf ?? resolved.oneOf) as Schema[] | undefined;
  if (union) {
    const branches = union.map((branch) => resolveRef(branch, root));
    const nonNull = branches.filter((branch) => branch.type !== "null");
    const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = resolved;
    const first = nonNull[0] ?? {};
    return { schema: { ...rest, ...first }, nullable: nonNull.length !== branches.length };
  }
  return { schema: resolved, nullable: false };
};

const typeMatches = (value: unknown, type: string): boolean => {
  switch (type) {
    case "null":
      return value === null;
    case "string":
      return typeof value === "string";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isObject(value);
    default:
      return true;
  }
};

const FORMATS: Record<string, (value: string) => boolean> = {
  email: (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  date: (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)),
  "date-time": (value) => value.includes("T") && !Number.isNaN(Date.parse(value)),
  uuid: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
};

/** Whether `value` meets the constraints of `schema` we can check without Zod. A candidate must pass before use. */
const satisfies = (value: unknown, schema: Schema): boolean => {
  if (schema.const !== undefined && !deepEqual(value, schema.const)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(option, value))) return false;
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((branch) => isObject(branch) && satisfies(value, branch))) return false;
  const types = Array.isArray(schema.type) ? (schema.type as string[]) : typeof schema.type === "string" ? [schema.type] : undefined;
  if (types && !types.some((type) => typeMatches(value, type))) return false;

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) return false;
      } catch {
        return false;
      }
    }
    const format = typeof schema.format === "string" ? FORMATS[schema.format] : undefined;
    if (format && !format(value)) return false;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
    if (typeof schema.maximum === "number" && value > schema.maximum) return false;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return false;
    if (isObject(schema.items) && !value.every((item) => satisfies(item, schema.items as Schema))) return false;
  }
  return true;
};

const stringCandidates = (name: string, schema: Schema): unknown[] => {
  const candidates: unknown[] = [];
  if (isIdName(name)) candidates.push(idPlaceholder(name));
  if (schema.format === "email") candidates.push("admin@example.com");
  if (schema.format === "date") candidates.push("2027-01-01");
  if (schema.format === "date-time") candidates.push("2027-01-01T00:00:00.000Z");
  candidates.push(`Example ${humanize(name)}`, `example_${snakeCase(name)}`, `example-${kebabCase(name)}`, "2027-01-01");
  return candidates;
};

const numberCandidates = (schema: Schema): unknown[] =>
  [1, schema.minimum, schema.maximum, 0].filter((value): value is number => typeof value === "number");

const buildProperty = (schema: Schema, name: string, path: string, ctx: Context): unknown => {
  if (path !== "" && Object.hasOwn(ctx.overrides, path)) {
    ctx.used.add(path);
    return ctx.overrides[path];
  }

  const { schema: body, nullable } = unwrap(schema, ctx.root);
  const semantic = SEMANTIC[name];
  if (name in SEMANTIC && satisfies(semantic, body)) return structuredClone(semantic);
  if (body.default !== undefined && satisfies(body.default, body)) return structuredClone(body.default);

  const type = Array.isArray(body.type) ? body.type[0] : body.type;
  const composite = type === "array" || type === "object" || isObject(body.items) || isObject(body.properties);
  // A nullable scalar with nothing meaningful to show is null. A nullable object is still built: null would
  // leave out the whole address, and the record would then fail its own rules.
  if (nullable && ctx.mode === "input" && !composite && !Array.isArray(body.enum)) return null;
  if (body.const !== undefined) return body.const;
  if (Array.isArray(body.enum)) return body.enum[0];

  if (composite && (type === "array" || isObject(body.items))) return buildArray(body, name, path, ctx);
  if (composite) return buildObject(body, path, ctx);
  if (type === "boolean") return false;

  const candidates =
    type === "string" ? stringCandidates(name, body) : type === "integer" || type === "number" ? numberCandidates(body) : [];
  return candidates.find((candidate) => satisfies(candidate, body)) ?? candidates[0] ?? null;
};

const buildArray = (schema: Schema, name: string, path: string, ctx: Context): unknown[] => {
  const itemSchema = isObject(schema.items) ? (schema.items as Schema) : {};
  const minItems = typeof schema.minItems === "number" ? schema.minItems : 1;
  const count = Math.min(Math.max(1, minItems), 2);
  const itemPath = `${path}[]`;
  const items = Array.from({ length: count }, () => buildProperty(itemSchema, singular(name), itemPath, ctx));
  // Two equal strings fail a "choose each one once" rule, so the second and later copies get a number.
  return items.map((value, index) => {
    if (typeof value !== "string" || index === 0 || !items.slice(0, index).includes(value)) return value;
    const numbered = `${value}-${index + 1}`;
    return satisfies(numbered, itemSchema) ? numbered : value;
  });
};

const buildObject = (schema: Schema, path: string, ctx: Context): Schema => {
  const result: Schema = {};
  const properties = isObject(schema.properties) ? (schema.properties as Record<string, Schema>) : {};
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  for (const [key, child] of Object.entries(properties)) {
    const childPath = path ? `${path}.${key}` : key;
    if (Object.hasOwn(ctx.overrides, childPath)) {
      // An override of `undefined` leaves the field out: a field that must be absent in this case (`permission`
      // on an approvals-only delegation) cannot be expressed by a value.
      ctx.used.add(childPath);
      if (ctx.overrides[childPath] !== undefined) result[key] = ctx.overrides[childPath];
      continue;
    }
    // An optional record reference is left out of a request, so the example never implies that a record exists.
    if (ctx.mode === "input" && !required.has(key) && isIdName(key)) continue;
    result[key] = buildProperty(child, key, childPath, ctx);
  }
  return result;
};

export type GeneratedExamples = {
  /** The one example, or one per branch of a top-level union (`examples`, keyed by the branch's `kind`). */
  media: { example: unknown } | { examples: Record<string, { summary: string; value: unknown }> };
  /** Override keys that matched no path in the schema: a typo, or a field the body no longer has. */
  unusedOverrides: string[];
};

/**
 * Examples for one JSON request body. `explicit` is the route's own example, and wins over everything generated.
 * `overrides` are the route's field overrides. A top-level union of objects gets one named example per branch.
 */
export const requestExamples = (schema: Schema, request: { example?: unknown; fieldExamples?: ExampleOverrides } = {}): GeneratedExamples => {
  const overrides = request.fieldExamples ?? {};
  if (request.example !== undefined) {
    return { media: { example: request.example }, unusedOverrides: unusedKeys(overrides, []) };
  }

  const ctx: Context = { root: schema, overrides, used: new Set(), mode: "input" };
  const union = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined;
  const branches = union?.map((branch) => resolveRef(branch, schema)).filter((branch) => branch.type !== "null") ?? [];
  let media: GeneratedExamples["media"];
  if (branches.length > 1) {
    const named: Record<string, { summary: string; value: unknown }> = {};
    branches.forEach((branch, index) => {
      const value = buildObject(branch, "", ctx);
      const kind = isObject(branch.properties) ? (branch.properties as Record<string, Schema>).kind?.const : undefined;
      const key = typeof kind === "string" ? kind : `variant_${index + 1}`;
      named[key] = { summary: humanize(key).replace(/^./, (char) => char.toUpperCase()), value };
    });
    media = { examples: named };
  } else {
    media = { example: buildObject(unwrap(schema, schema).schema, "", ctx) };
  }
  return { media, unusedOverrides: unusedKeys(overrides, [...ctx.used]) };
};

const unusedKeys = (overrides: ExampleOverrides, used: string[]): string[] =>
  Object.keys(overrides).filter((key) => !used.includes(key));

/**
 * Examples for one JSON response body (spec 43), built from the response's JSON Schema the same way a request body is.
 * `explicit` is the route's own example and wins. A union of objects (`oneOf`/`anyOf`) is shown as its first branch;
 * a route whose variants matter gives them as named examples itself.
 */
export const responseExample = (schema: Schema, explicit?: unknown): unknown => {
  if (explicit !== undefined) return explicit;
  const ctx: Context = { root: schema, overrides: {}, used: new Set(), mode: "output" };
  const body = unwrap(schema, schema).schema;
  // An object is built field by field; a top-level array or scalar is built as one value.
  if (body.type !== "object" && !isObject(body.properties)) return buildProperty(body, "response", "", ctx);
  return buildObject(body, "", ctx);
};
