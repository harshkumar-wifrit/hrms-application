import { z } from "zod";
import {
  bankAccountCreateSchema,
  bankAccountUpdateSchema,
  branchCreateSchema,
  branchEditSchema,
  costCentreInputSchema,
  dependentsInputSchema,
  dottedLineEndSchema,
  dottedLineInputSchema,
  EDUCATION_LEVELS,
  educationInputSchema,
  emergencyContactsInputSchema,
  employeeAsOfQuerySchema,
  employeeCodePreviewQuerySchema,
  employeeInputSchema,
  employeeListQuerySchema,
  employeeOnboardingInputSchema,
  employeePersonalInputSchema,
  EMPLOYMENT_EVENT_TYPES,
  employmentEventInputSchema,
  GENDERS,
  legalEntityInputSchema,
  MARITAL_STATUSES,
  orgNameSchema,
  departmentInputSchema,
  STATUTORY_ID_TYPES,
  statutoryIdInputSchema,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { describeRoute, type RouteDescription } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, okBody, pageOf, row } from "../../openapi/common.js";

const orgGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "org:manage" };
const unitStatus = z.enum(["active", "inactive"]);
const ref = z.object({ id: z.string(), name: z.string() });

// ─── Departments and designations ────────────────────────────────────────────────────────────────
// Identical in shape, so one description serves both.

const orgItem = row({ id: z.string(), name: z.string(), employeeCount: z.number().int() });
// Feature 47: a department also carries its head (who a resignation chain's "Department head" step routes to).
const departmentItem = row({ id: z.string(), name: z.string(), employeeCount: z.number().int(), head: ref.nullable() });

const describeNamedList = (resource: "departments" | "designations", singular: string, path: string, exampleName: string): void => {
  const isDepartment = resource === "departments";
  const item = isDepartment ? departmentItem : orgItem;
  const body = isDepartment ? departmentInputSchema : orgNameSchema;
  const headNote = isDepartment
    ? " `headEmployeeId` (optional; null clears it) sets the department head: an employee of this tenant who has not left and has joined, " +
      "else a 400 on `headEmployeeId`. Assigning a head grants no permission. Audited with the head change."
    : "";
  describeRoute({
    method: "get",
    path,
    operationId: `${resource}.list`,
    summary: `List ${resource}`,
    description: `Alphabetical, with the number of employees on each${isDepartment ? " and the department head" : ""}.`,
    tag: "organization",
    guard: orgGuard,
    responses: { 200: { description: `The tenant's ${resource}.`, schema: itemsOf(item) } },
  });
  describeRoute({
    method: "post",
    path,
    operationId: `${resource}.create`,
    summary: `Add a ${singular}`,
    description: `Names are trimmed and unique per tenant, ignoring case; a duplicate is a 400 on \`name\`.${headNote}`,
    tag: "organization",
    guard: orgGuard,
    request: { body, fieldExamples: { name: exampleName } },
    responses: { 201: { description: "Created.", schema: itemOf(item) } },
  });
  describeRoute({
    method: "patch",
    path: `${path}/:id`,
    operationId: `${resource}.rename`,
    summary: isDepartment ? "Rename a department or change its head" : `Rename a ${singular}`,
    ...(isDepartment ? { description: headNote.trim() } : {}),
    tag: "organization",
    guard: orgGuard,
    request: { params: { id: `The ${singular}'s id` }, body, fieldExamples: { name: exampleName } },
    responses: { 200: { description: "Renamed.", schema: itemOf(item) } },
  });
  describeRoute({
    method: "delete",
    path: `${path}/:id`,
    operationId: `${resource}.delete`,
    summary: `Delete a ${singular}`,
    description: `A ${singular} that employees still use cannot be deleted: 409 with the count.${
      isDepartment ? " So is one with its own resignation approval workflow or its history (feature 47): 409." : ""
    }`,
    tag: "organization",
    guard: orgGuard,
    request: { params: { id: `The ${singular}'s id` } },
    responses: { 200: { description: "Deleted.", schema: okBody } },
    errors: [409],
  });
};

describeNamedList("departments", "department", "/api/core-hr/departments", "Engineering");
describeNamedList("designations", "designation", "/api/core-hr/designations", "Software Engineer");

// ─── Legal entities, branches, cost centres ──────────────────────────────────────────────────────
// Deactivated, never deleted.

type UnitDescription = {
  resource: string;
  singular: string;
  path: string;
  item: z.ZodType;
  createBody: z.ZodType;
  editBody: z.ZodType;
  notes: string;
  /** Context for the example body: a legal entity is named one thing here, a cost centre has a code. */
  fieldExamples: Record<string, unknown>;
};

const describeOrgUnit = ({ resource, singular, path, item, createBody, editBody, notes, fieldExamples }: UnitDescription): void => {
  const base = { tag: "organization", guard: orgGuard } satisfies Pick<RouteDescription, "tag" | "guard">;
  const id = { id: `The ${singular}'s id` };

  describeRoute({
    ...base,
    method: "get",
    path,
    operationId: `${resource}.list`,
    summary: `List ${resource}`,
    description: "Inactive ones are included. `employeeCount` is active employees only — the number that blocks a deactivation.",
    responses: { 200: { description: `The tenant's ${resource}.`, schema: itemsOf(item) } },
  });
  describeRoute({
    ...base,
    method: "post",
    path,
    operationId: `${resource}.create`,
    summary: `Add a ${singular}`,
    description: notes,
    request: { body: createBody, fieldExamples },
    responses: { 201: { description: "Created.", schema: itemOf(item) } },
  });
  describeRoute({
    ...base,
    method: "patch",
    path: `${path}/:id`,
    operationId: `${resource}.update`,
    summary: `Edit a ${singular}`,
    description: "Never changes `status`; use deactivate and reactivate. A no-op writes no audit row.",
    request: { params: id, body: editBody, fieldExamples },
    responses: { 200: { description: "Saved.", schema: itemOf(item) } },
  });
  describeRoute({
    ...base,
    method: "post",
    path: `${path}/:id/deactivate`,
    operationId: `${resource}.deactivate`,
    summary: `Deactivate a ${singular}`,
    description: "Refused with a 409 naming the count while active employees are still on it.",
    request: { params: id },
    responses: { 200: { description: "Deactivated.", schema: itemOf(item) } },
    errors: [409],
  });
  describeRoute({
    ...base,
    method: "post",
    path: `${path}/:id/reactivate`,
    operationId: `${resource}.reactivate`,
    summary: `Reactivate a ${singular}`,
    request: { params: id },
    responses: { 200: { description: "Active again.", schema: itemOf(item) } },
  });
};

describeOrgUnit({
  resource: "legalEntities",
  singular: "legal entity",
  path: "/api/core-hr/legal-entities",
  item: row({
    id: z.string(),
    name: z.string(),
    legalName: z.string().nullable(),
    fiscalYearStartMonth: z.number().int().min(1).max(12),
    status: unitStatus,
    employeeCount: z.number().int(),
  }),
  createBody: legalEntityInputSchema,
  editBody: legalEntityInputSchema,
  notes: "Names are unique per tenant, ignoring case.",
  fieldExamples: { name: "Acme Technologies India" },
});

describeOrgUnit({
  resource: "branches",
  singular: "branch",
  path: "/api/core-hr/branches",
  item: row({
    id: z.string(),
    name: z.string(),
    code: z.string().nullable(),
    address: z.string().nullable(),
    status: unitStatus,
    legalEntity: ref,
    employeeCount: z.number().int(),
  }),
  createBody: branchCreateSchema,
  editBody: branchEditSchema,
  notes: "A branch belongs to one legal entity, chosen here and never changed afterwards. Names are unique within the entity.",
  fieldExamples: { name: "Bengaluru HQ", code: "BLR-HQ" },
});

describeOrgUnit({
  resource: "costCentres",
  singular: "cost centre",
  path: "/api/core-hr/cost-centres",
  item: row({ id: z.string(), code: z.string(), name: z.string(), status: unitStatus, employeeCount: z.number().int() }),
  createBody: costCentreInputSchema,
  editBody: costCentreInputSchema,
  notes: "Codes are unique per tenant, ignoring case.",
  fieldExamples: { code: "CC-100", name: "Operations" },
});

// ─── Employees ───────────────────────────────────────────────────────────────────────────────────

const readGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "employee:read" };
const writeGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "employee:write" };
const exportGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "employee:export" };
const importGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "employee:import" };
const reach =
  "What the caller sees depends on the scope their roles give the permission (all, entity, branch, department, team): " +
  "a record outside it is a 404. A grant that reaches only the caller's own record does not open the directory (403).";

const employee = row({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  joinedAt: z.string().describe("Calendar date, `YYYY-MM-DD`."),
  status: z.enum(["active", "exited"]),
  department: ref.nullable(),
  designation: ref.nullable(),
  legalEntity: ref,
  branch: ref.nullable(),
  costCentre: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  manager: ref
    .extend({
      organizationOwner: z
        .literal(true)
        .optional()
        .describe("Employee detail only (decision OWN-9): the reporting authority is the organization owner, who is not an employee — there is no profile to open."),
    })
    .nullable(),
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/options",
  operationId: "employees.options",
  summary: "Choices for the list filters and the employee form",
  description: `Departments, designations, legal entities, branches and cost centres. Inactive units are included so a filter can still find employees on them. ${reach}`,
  tag: "employees",
  guard: readGuard,
  responses: {
    200: {
      description: "The choices.",
      schema: z.object({
        departments: z.array(ref),
        designations: z.array(ref),
        legalEntities: z.array(row({ id: z.string(), name: z.string(), active: z.boolean() })),
        branches: z.array(row({ id: z.string(), name: z.string(), legalEntityId: z.string(), active: z.boolean() })),
        costCentres: z.array(row({ id: z.string(), code: z.string(), name: z.string(), active: z.boolean() })),
      }),
    },
  },
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/managers",
  operationId: "employees.searchManagers",
  summary: "Type-ahead for the reporting-manager field",
  tag: "employees",
  guard: writeGuard,
  request: { query: z.object({ q: z.string().max(100).optional().describe("Matches name or code.") }) },
  responses: { 200: { description: "Up to a handful of matches.", schema: itemsOf(row({ id: z.string(), code: z.string(), name: z.string() })) } },
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees",
  operationId: "employees.list",
  summary: "List employees",
  description:
    `Paged, sorted and filtered on the server. Every query parameter is optional: an unknown or stale value falls back to its default instead of failing the request (default \`status=active\`; \`pageSize\` is one of 10, 25, 50, 100). ` +
    "With `asOf` (a date) the list is read-only history: department, designation, manager, entity, branch and status as they were in force " +
    `that day, among the employees who had joined by then; who you may see is decided by today's access. ${reach}`,
  tag: "employees",
  guard: readGuard,
  request: { query: employeeListQuerySchema },
  responses: { 200: { description: "One page.", schema: pageOf(employee) } },
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/export",
  operationId: "employees.export",
  summary: "Export the employee directory as CSV",
  description: "Exports up to 5,000 directory rows within the caller's employee:read scope. Protected employee record sections are excluded.",
  tag: "employees",
  guard: exportGuard,
  request: { query: employeeListQuerySchema.omit({ page: true, pageSize: true, asOf: true }) },
  responses: { 200: { description: "CSV containing permitted directory columns (`Content-Disposition: attachment`).", schema: z.string(), contentType: "text/csv" } },
});

describeRoute({
  method: "post",
  path: "/api/core-hr/imports",
  operationId: "employees.importUpload",
  summary: "Upload an employee CSV for validation",
  tag: "employees",
  guard: importGuard,
  request: {
    query: z.object({ kind: z.enum(["employees", "employment_history"]).default("employees") }),
    body: z.string().describe("Raw CSV request body. Include an optional X-File-Name header."),
    contentType: "text/csv",
    // Header row plus one employee. Legal entity, branch and cost centre are names from this tenant's lists.
    example:
      "code,name,email,phone,joinedAt,department,designation,legalEntity,branch,costCentre,managerCode,status,pan\n" +
      "EMP001,Aarav Sharma,aarav.sharma@example.com,+91 90000 00001,2024-04-01,Engineering,Software Engineer,Acme Technologies India,Bengaluru HQ,CC-100,,active,ABCDE1234F",
  },
  responses: {
    201: { description: "Encrypted staged batch created with status `validating`; the validation job is queued in the same transaction. No employee records were changed.", schema: z.object({ batchId: z.string(), status: z.string(), totalRows: z.number().int(), warnings: z.array(z.string()) }) },
  },
  errors: [413],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/imports/templates/:kind",
  operationId: "employees.importTemplate",
  summary: "Download an employee or employment-history CSV template",
  description: "Returns tenant-specific allowed organizational values in comment rows followed by uploadable CSV headers.",
  tag: "employees",
  guard: importGuard,
  request: { params: { kind: "`employees` or `employment_history`" } },
  responses: { 200: { description: "A formula-safe CSV template.", schema: z.string(), contentType: "text/csv" } },
  errors: [400],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/imports/:id/preview",
  operationId: "employees.importPreview",
  summary: "Read the validation result for staged employee rows",
  description: "Validation runs in the `core-hr.import.validate` job, never in this request. While the batch is `validating` the response is 202 with `status: validating`; poll `GET /api/core-hr/imports/:id` and ask again once it is `validated`.",
  tag: "employees",
  guard: importGuard,
  responses: {
    200: { description: "Row-level validation results with no uploaded field values.", schema: z.object({ batchId: z.string(), status: z.literal("validated"), totalRows: z.number().int(), validRows: z.number().int(), invalidRows: z.number().int(), warnings: z.array(z.string()), issues: z.array(z.object({ rowNumber: z.number().int(), column: z.string(), message: z.string() })) }) },
    202: { description: "Validation is still queued or running.", schema: z.object({ batchId: z.string(), status: z.literal("validating") }) },
  },
  errors: [404, 409],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/imports/:id",
  operationId: "employees.importStatus",
  summary: "Read import batch status and counts",
  description: "Status is `validating` (the validation job is queued or running), `validated`, `committing` (the commit job is queued or running), `committed`, `failed` (with a `failureMessage` that carries no row values) or `cancelled`. `uploaded` is no longer produced; it is kept for batches created before the validation job.",
  tag: "employees",
  guard: importGuard,
  responses: {
    200: { description: "The batch's status and row counts.", schema: z.object({ item: z.object({ id: z.string(), fileName: z.string(), kind: z.string(), status: z.enum(["uploaded", "validating", "validated", "committing", "committed", "failed", "cancelled"]), mode: z.string(), totalRows: z.number().int(), validRows: z.number().int(), invalidRows: z.number().int(), importedRows: z.number().int(), skippedRows: z.number().int(), nullCounts: z.record(z.string(), z.number()), failureMessage: z.string().nullable(), createdAt: isoTimestamp, validatedAt: isoTimestamp.nullable(), committedAt: isoTimestamp.nullable() }) }) },
  },
  errors: [404],
});

describeRoute({
  method: "post",
  path: "/api/core-hr/imports/:id/commit",
  operationId: "employees.importCommit",
  summary: "Commit a validated employee import",
  description:
    "Marks the batch `committing` and enqueues the commit job (spec 29) in the same transaction; nothing is imported by this request. The job serializes commits by batch and revalidates employee business rules inside one all-or-nothing transaction. All-or-nothing is the default; partial mode explicitly skips preview-invalid rows. Poll `GET /api/core-hr/imports/:id` until the status is `committed` (then read `/results`) or `failed` (`failureMessage` says why; nothing was committed and the uploader is notified, NT-24).",
  tag: "employees",
  guard: importGuard,
  request: { body: z.object({ mode: z.enum(["all_or_nothing", "partial"]).default("all_or_nothing") }) },
  responses: { 202: { description: "Commit accepted and queued.", schema: z.object({ batchId: z.string(), kind: z.enum(["employees", "employment_history"]), status: z.literal("committing"), mode: z.enum(["all_or_nothing", "partial"]), totalRows: z.number().int() }) } },
  errors: [404, 409],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/imports/:id/results",
  operationId: "employees.importResults",
  summary: "Read employee import reconciliation results",
  tag: "employees",
  guard: importGuard,
  responses: { 200: { description: "Created or affected employees and skipped rows with safe validation explanations.", schema: z.object({ batchId: z.string(), kind: z.enum(["employees", "employment_history"]), status: z.string(), mode: z.string(), totalRows: z.number().int(), importedRows: z.number().int(), skippedRows: z.number().int(), nullCounts: z.record(z.string(), z.number()), created: z.array(row({ id: z.string(), code: z.string(), name: z.string() })), affectedEmployees: z.array(row({ id: z.string(), code: z.string(), name: z.string() })), skipped: z.array(z.object({ rowNumber: z.number().int(), errors: z.unknown() })) }) } },
  errors: [404],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/imports/:id/errors.csv",
  operationId: "employees.importErrorsCsv",
  summary: "Download row-level import errors",
  description: "Returns formula-safe row, column and reason details; staged source values are included only while still retained.",
  tag: "employees",
  guard: importGuard,
  request: { params: { id: "The import batch id" } },
  responses: { 200: { description: "CSV error report.", schema: z.string(), contentType: "text/csv" } },
  errors: [404],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/imports/:id/reconciliation.csv",
  operationId: "employees.importReconciliationCsv",
  summary: "Download import reconciliation",
  description: "Reports committed and skipped rows and the verified created or affected employee references.",
  tag: "employees",
  guard: importGuard,
  request: { params: { id: "The import batch id" } },
  responses: { 200: { description: "CSV reconciliation report.", schema: z.string(), contentType: "text/csv" } },
  errors: [404],
});

describeRoute({
  method: "delete",
  path: "/api/core-hr/imports/:id",
  operationId: "employees.importCancel",
  summary: "Cancel an uncommitted employee import",
  description: "Cancels an uploaded or validated batch and immediately erases its encrypted staged employee rows.",
  tag: "employees",
  guard: importGuard,
  responses: { 200: { description: "Cancelled.", schema: z.object({ batchId: z.string(), status: z.literal("cancelled") }) } },
  errors: [404, 409],
});

// ─── The record beyond the directory fields (spec 34) ───────────────────────────────────────────

const address = z.object({
  line1: z.string(),
  line2: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  postalCode: z.string(),
  country: z.string(),
});

const employeeDetail = employee.extend({
  personal: z
    .object({
      dateOfBirth: z.string().nullable(),
      gender: z.enum(GENDERS).nullable(),
      personalEmail: z.string().nullable(),
      maritalStatus: z.enum(MARITAL_STATUSES).nullable(),
      nationality: z.string().nullable(),
      fatherName: z.string().nullable(),
      currentAddress: address.nullable(),
      permanentAddress: address.nullable(),
    })
    .optional()
    .describe("Absent without `employee:read-personal`. Present but redacted at `masked` (the Auditor): every value that is set reads as the redaction mark, and gender and marital status are null."),
  education: z
    .array(row({ id: z.string(), level: z.enum(EDUCATION_LEVELS), institution: z.string(), field: z.string().nullable(), yearFrom: z.number().int().nullable(), yearTo: z.number().int().nullable(), grade: z.string().nullable() }))
    .optional()
    .describe("Absent without `employee:read-personal`."),
  emergencyContacts: z
    .array(row({ id: z.string(), name: z.string(), relationship: z.string(), phone: z.string().nullable() }))
    .optional()
    .describe("Absent without `employee:read-personal`."),
  dependents: z
    .array(row({ id: z.string(), name: z.string(), relationship: z.string(), phone: z.string().nullable(), dateOfBirth: z.string().nullable(), isMedicalRelevant: z.boolean().nullable() }))
    .optional()
    .describe("`field:medical`: absent without it; masked (initials and relationship only) at the `masked` scope."),
  disabilityStatus: z
    .string()
    .nullable()
    .optional()
    .describe("`field:medical` (the Add Employee wizard): absent without it, and absent when no value is recorded; masked to the redaction mark at the `masked` scope."),
  bankAccounts: z
    .array(
      row({
        id: z.string(),
        accountNumber: z.string().describe("Full with `field:bank:read`, otherwise bullets and the last four."),
        ifsc: z.string(),
        accountLast4: z.string(),
        bankName: z.string(),
        holderName: z.string(),
        isPrimary: z.boolean(),
        status: z.enum(["active", "pending", "replaced"]),
        effectiveFrom: z.string(),
        bankBranch: z.string().nullable(),
        bankBranchAddress: z.string().nullable(),
        accountType: z.enum(["savings", "current"]).nullable(),
      }),
    )
    .optional()
    .describe("`field:bank`: absent without it; the employee's own record shows the last four."),
  statutoryIds: z
    .array(row({ id: z.string(), type: z.enum(STATUTORY_ID_TYPES), idNumber: z.string(), last4: z.string(), expiresOn: z.string().nullable() }))
    .optional()
    .describe("`field:statutory_id`: absent without it; the employee's own record shows the last four."),
  fieldVisibility: z.object({
    bank: z.enum(["full", "masked"]).optional(),
    statutory_id: z.enum(["full", "masked"]).optional(),
    medical: z.enum(["full", "masked"]).optional(),
  }),
  canEdit: z.object({
    core: z.boolean(),
    notice: z.boolean(),
    personal: z.boolean(),
    education: z.boolean(),
    emergencyContacts: z.boolean(),
    dependents: z.boolean(),
    bank: z.boolean(),
    statutory: z.boolean(),
  }),
  isSelf: z.boolean(),
});

const recordShape =
  "Each section the caller's roles do not reach is absent from the JSON, not empty. Every unmasked protected value read writes a `sensitive.read` audit row (throttled per viewer, record and group).";

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/:id",
  operationId: "employees.get",
  summary: "One employee",
  description:
    `${recordShape} Unlike the list, \`employee:read\` at \`self\` opens this route for the caller's own record (bank and identity numbers masked to the last four); any other id is then a 404. ` +
    "What the caller may see depends on the scope their roles give the permission; a record outside it is a 404.",
  tag: "employees",
  guard: readGuard,
  request: { params: { id: "The employee's id" } },
  responses: { 200: { description: "The employee, shaped for the caller.", schema: itemOf(employeeDetail) } },
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/code-preview",
  operationId: "employees.codePreview",
  summary: "The next employee code for a new hire",
  description:
    "Resolves the `employee_id_format` policy for the legal entity, branch and joining date given. Nothing is reserved: another hire may take the code first. " +
    "`manualAllowed` says whether a typed code will be accepted (always, while no format has been published).",
  tag: "employees",
  guard: writeGuard,
  request: { query: employeeCodePreviewQuerySchema },
  responses: {
    200: {
      description: "The preview.",
      schema: z.object({ manualAllowed: z.boolean(), nextCode: z.string(), fromPolicy: z.boolean() }),
    },
  },
});

const sectionNote = "Answers with the whole record as the caller may now see it. A save that changes nothing writes no audit row.";
const id = { id: "The employee's id" };
const duplicateNote =
  "A personal email another employee already uses is a `409 DUPLICATE_SUSPECTED` whose `error.details.matches` names them by code and masked name; send the same request with `acknowledgeDuplicate: true` and a `duplicateReason` to save anyway (the reason is kept on the audit row).";

describeRoute({
  method: "put",
  path: "/api/core-hr/employees/:id/personal",
  operationId: "employees.updatePersonal",
  summary: "Save the personal section",
  description: `Date of birth, gender, personal email, marital status, nationality and the two structured addresses. Optional \`phone\` is the mobile number (for example \`+91 98450 12345\` or \`+44 20 7946 0958\`): left out, it is unchanged; sent blank, it is cleared. ${duplicateNote} ${sectionNote}`,
  tag: "employees",
  guard: writeGuard,
  request: { params: id, body: employeePersonalInputSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeDetail) } },
  errors: [409],
});

describeRoute({
  method: "put",
  path: "/api/core-hr/employees/:id/education",
  operationId: "employees.replaceEducation",
  summary: "Replace the education list",
  description: `The list sent is the list stored, in that order. ${sectionNote}`,
  tag: "employees",
  guard: writeGuard,
  request: { params: id, body: educationInputSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeDetail) } },
});

describeRoute({
  method: "put",
  path: "/api/core-hr/employees/:id/emergency-contacts",
  operationId: "employees.replaceEmergencyContacts",
  summary: "Replace the emergency contacts",
  description: `The list sent is the list stored. ${sectionNote}`,
  tag: "employees",
  guard: writeGuard,
  request: { params: id, body: emergencyContactsInputSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeDetail) } },
});

const fieldWriteNote = (permission: string): string =>
  `Also needs \`${permission}\` reaching this employee: without it the answer is 403 and a \`sensitive.denied\` audit row is written. A field grant lifts reads only, never writes.`;

describeRoute({
  method: "put",
  path: "/api/core-hr/employees/:id/dependents",
  operationId: "employees.replaceDependents",
  summary: "Replace the dependents",
  description: `${fieldWriteNote("field:medical:write")} The audit row records that the list changed and how many there are, never its contents. ${sectionNote}`,
  tag: "employees",
  guard: readGuard,
  request: { params: id, body: dependentsInputSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeDetail) } },
});

describeRoute({
  method: "post",
  path: "/api/core-hr/employees/:id/bank-accounts",
  operationId: "employees.addBankAccount",
  summary: "Add a bank account",
  description:
    `${fieldWriteNote("field:bank:write")} The new account becomes the primary one and the previous primary is kept, marked \`replaced\`. ` +
    "The number and IFSC are encrypted; the audit row keeps only the last four. Two accounts added at once: one gets a 409. " +
    sectionNote,
  tag: "employees",
  guard: readGuard,
  request: { params: id, body: bankAccountCreateSchema },
  responses: { 201: { description: "Added.", schema: itemOf(employeeDetail) } },
  errors: [409],
});

describeRoute({
  method: "patch",
  path: "/api/core-hr/employees/:id/bank-accounts/:accountId",
  operationId: "employees.updateBankAccount",
  summary: "Correct a bank account",
  description: `${fieldWriteNote("field:bank:write")} Only an active account can be corrected (409 otherwise). A blank number or IFSC keeps the stored one. ${sectionNote}`,
  tag: "employees",
  guard: readGuard,
  request: { params: { ...id, accountId: "The bank account's id" }, body: bankAccountUpdateSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeDetail) } },
  errors: [409],
});

describeRoute({
  method: "put",
  path: "/api/core-hr/employees/:id/statutory-ids/:type",
  operationId: "employees.saveStatutoryId",
  summary: "Add or correct a PAN, UAN or passport number",
  description:
    `${fieldWriteNote("field:statutory_id:write")} The number is checked for its type's format (400 on \`idNumber\`). ` +
    "The same number on another employee of this company is refused with a 409 on `idNumber` that names them by code and masked name (EMP-006); another company may hold it. " +
    `Aadhaar is not collected. ${sectionNote}`,
  tag: "employees",
  guard: readGuard,
  request: { params: { ...id, type: "`pan`, `uan` or `passport`" }, body: statutoryIdInputSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeDetail) } },
  errors: [409],
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/:id/audit",
  operationId: "employees.audit",
  summary: "An employee's change history",
  description: `The latest 100 audit rows, oldest first, with ids resolved to names. The employee is looked up first, so an id the caller cannot see is a 404, not an empty list. ${reach}`,
  tag: "employees",
  guard: readGuard,
  request: { params: { id: "The employee's id" } },
  responses: {
    200: {
      description: "The trail. `total` can exceed `items.length`.",
      schema: z.object({
        items: z.array(
          row({
            id: z.string(),
            createdAt: isoTimestamp,
            action: z.string(),
            actor: z.string(),
            changes: z.array(z.object({ label: z.string(), from: z.string().nullable(), to: z.string().nullable() })),
          }),
        ),
        total: z.number().int(),
      }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/core-hr/employees",
  operationId: "employees.create",
  summary: "Add an employee",
  description:
    "Leave `code` empty to take the next one from the `employee_id_format` policy in force for the employee's entity, branch and joining date; " +
    "a typed code is accepted only while no format is published or the format allows typed codes (a 400 on `code` otherwise). " +
    "The code is unique per tenant, ignoring case (a 400 on `code`). " +
    "The employee's history starts with a `join` event and, with a manager, a primary reporting line (spec 35). " +
    "A phone or work email another employee already uses is a `409 DUPLICATE_SUSPECTED` (see `error.details.matches`); resend with `acknowledgeDuplicate: true` and a `duplicateReason`. " +
    "A writer limited to part of the company can only place people inside it (403 otherwise).",
  tag: "employees",
  guard: writeGuard,
  request: { body: employeeInputSchema, fieldExamples: { code: "EMP001" } },
  responses: { 201: { description: "Created.", schema: itemOf(employee) } },
  errors: [409],
});

describeRoute({
  method: "patch",
  path: "/api/core-hr/employees/:id",
  operationId: "employees.update",
  summary: "Edit an employee",
  description:
    "Send the whole record: the server diffs it against the stored one, and an unchanged save writes nothing. There is no delete. " +
    "The job fields (legal entity, branch, department, designation, manager) and the status change only through an effective-dated event " +
    "(`POST /api/core-hr/employees/:id/events`); a different value here is a 400 on that field. An empty `code` keeps the stored one; changing it needs a format that allows typed codes. " +
    "A changed phone or work email that another employee uses is a `409 DUPLICATE_SUSPECTED`, as on create. Two edits that race can leave one with a retryable 409.",
  tag: "employees",
  guard: writeGuard,
  request: { params: { id: "The employee's id" }, body: employeeInputSchema, fieldExamples: { code: "EMP001" } },
  responses: { 200: { description: "Saved.", schema: itemOf(employee) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/core-hr/employees/onboarding",
  operationId: "employees.onboard",
  summary: "Add an employee with their sections in one step",
  description:
    "The Add Employee wizard's submission. Creates the employee and, when sent, the personal section, disability status, one primary bank account and any PAN, UAN or passport in one transaction: " +
    "if any part is refused or fails, nothing is created. Each section is checked before anything is written: `personal` needs `employee:write`, `disabilityStatus` needs `field:medical:write`, " +
    "`bank` needs `field:bank:write` and each identifier needs `field:statutory_id:write`. A refused section is a 403 with the field group named, and the employee is not created. " +
    "Each section keeps its own audit row and encryption, exactly as on its own route. Duplicate phone or email is a `409 DUPLICATE_SUSPECTED`, as on create; a PAN, UAN or passport another employee holds is a 409 naming them.",
  tag: "employees",
  guard: writeGuard,
  request: { body: employeeOnboardingInputSchema },
  responses: { 201: { description: "Created, with every section that was sent.", schema: itemOf(employee) } },
  errors: [409],
});

// ─── Employment history and reporting lines (spec 35) ───────────────────────────────────────────

const calendarDay = z.string().meta({ format: "date" });

const historyChange = z.object({ label: z.string(), from: z.string().nullable(), to: z.string().nullable() });

const employmentEvent = row({
  id: z.string(),
  type: z.enum(EMPLOYMENT_EVENT_TYPES),
  effectiveDate: calendarDay,
  changes: z.array(historyChange),
  reason: z.string().nullable(),
  recordedBy: z.string(),
  recordedAt: isoTimestamp,
  applied: z.boolean(),
});

const reportingLine = row({
  id: z.string(),
  kind: z.enum(["primary", "dotted"]),
  manager: ref,
  effectiveFrom: calendarDay,
  effectiveTo: calendarDay.nullable(),
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/:id/history",
  operationId: "employees.history",
  summary: "An employee's employment history",
  description:
    "Every employment event, newest first — joins, transfers, promotions, designation and manager changes, confirmations, exits and rejoins — " +
    "with ids resolved to names, and the dotted-line managers, current and past. An event not applied yet (dated after today) has `applied: false`. " +
    "Readable by whoever may read the record, the employee's own included — but an event's `reason` is HR's note: it is null for a " +
    `viewer whose \`employee:write\` does not reach this employee (the employee themselves, their managers). ${reach}`,
  tag: "employees",
  guard: readGuard,
  request: { params: id },
  responses: {
    200: { description: "The history.", schema: z.object({ events: z.array(employmentEvent), dottedLines: z.array(reportingLine) }) },
  },
});

describeRoute({
  method: "get",
  path: "/api/core-hr/employees/:id/as-of",
  operationId: "employees.asOf",
  summary: "An employee as they stood on a date",
  description:
    "The directory fields with the department, designation, manager, legal entity, branch and status in force on `date` — what " +
    "\"Change job details\" starts from, so a back-dated change compares with that day's values. A date before the employee joined is a 404, " +
    `as is an employee the caller cannot see. ${reach}`,
  tag: "employees",
  guard: readGuard,
  request: { params: id, query: employeeAsOfQuerySchema },
  responses: { 200: { description: "The employee on that date.", schema: itemOf(employee) } },
});

describeRoute({
  method: "post",
  path: "/api/core-hr/employees/:id/events",
  operationId: "employees.recordEvent",
  summary: "Change job details, effective on a date",
  description:
    "Records a transfer, promotion, designation or manager change, confirmation, exit or rejoin. `changes` holds only the fields that change; " +
    "a value already in force on the date is dropped, and an event that changes nothing is a 400. A date up to today applies at once; a later one " +
    "is applied on its date by the daily job. A date before joining is a 400 on `effectiveDate`. A date inside a locked attendance or payroll period " +
    "is a 409 on `effectiveDate` naming the period (`error.details.lockedPeriod`, `error.details.nextOpenDate`), unless `applyFromNextOpenPeriod` " +
    "is true — then the event takes the first open day and the audit row keeps the date asked for. A manager change that would make a reporting loop " +
    "on any date is a 400 on `managerId` (the database refuses it). A writer limited to part of the company can only move people inside it (403). " +
    "Events are never edited or deleted: a correction is a new event with a reason.",
  tag: "employees",
  guard: writeGuard,
  // A transfer names a legal entity; the example does not change the branch, department or manager.
  request: { params: id, body: employmentEventInputSchema, fieldExamples: { "changes.legalEntityId": "example-legal-entity-id" } },
  responses: {
    201: {
      description: "Recorded.",
      schema: z.object({
        item: employmentEvent,
        movedFrom: z
          .object({
            requestedDate: calendarDay,
            lockedPeriod: z.object({ kind: z.enum(["attendance", "payroll"]), periodStart: calendarDay, periodEnd: calendarDay }),
          })
          .nullable(),
      }),
    },
  },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/core-hr/employees/:id/dotted-lines",
  operationId: "employees.addDottedLine",
  summary: "Add a dotted-line manager",
  description:
    "A secondary manager for display and feedback (EMP-007). A dotted line grants the manager no access to the employee's data. " +
    "The same person as a dotted-line manager twice at once is a 400 on `managerEmployeeId`.",
  tag: "employees",
  guard: writeGuard,
  request: { params: id, body: dottedLineInputSchema },
  responses: { 201: { description: "Added.", schema: itemOf(reportingLine) } },
});

describeRoute({
  method: "post",
  path: "/api/core-hr/employees/:id/dotted-lines/:lineId/end",
  operationId: "employees.endDottedLine",
  summary: "End a dotted-line manager",
  description: "`effectiveTo` is the last day the line is in force. A line can be ended earlier than planned, never extended or deleted.",
  tag: "employees",
  guard: writeGuard,
  request: { params: { ...id, lineId: "The dotted line's id" }, body: dottedLineEndSchema },
  responses: { 200: { description: "Ended.", schema: itemOf(reportingLine) } },
});
