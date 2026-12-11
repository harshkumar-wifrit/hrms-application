import { z } from "zod";
import { describeRoute } from "../../openapi/registry.js";
import { itemsOf, pageOf, row } from "../../openapi/common.js";
import { adjustmentInput } from "./adjustment-service.js";

const read = { kind: "tenant", module: "attendance", permission: "leave:read" } as const;
const adjust = { kind: "tenant", module: "attendance", permission: "leave:adjust" } as const;
const balance = row({ leaveTypeId: z.string(), code: z.string(), name: z.string(), unit: z.enum(["day", "hour"]),
  opening: z.string(), credited: z.string(), taken: z.string(), adjusted: z.string(), balance: z.string(),
  reserved: z.string(), overdraftAllowance: z.string().nullable(), available: z.string().nullable(), spendableAvailable: z.string().nullable(), expiring: z.string().nullable() });
const balances = itemsOf(balance);
const ledger = pageOf(row({ id: z.string(), employeeId: z.string(), leaveTypeId: z.string(), effectiveDate: z.string(),
  kind: z.string(), amount: z.string(), reason: z.string(), sourceType: z.string(), sourceId: z.string() }));
const listQuery = z.object({ leaveTypeId: z.string().optional(), asOf: z.iso.date().optional(),
  page: z.coerce.number().int().positive().optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() });
const exampleBalance = { items: [{ leaveTypeId: "leave-type-1", code: "ANNUAL", name: "Annual leave", unit: "day",
  opening: "12.00", credited: "1.75", taken: "-2.00", adjusted: "0.50", balance: "12.25", reserved: "0.00",
  overdraftAllowance: "2.00", available: "14.25", spendableAvailable: "14.25", expiring: null }] };
const exampleLedger = { items: [{ id: "ledger-entry-1", employeeId: "employee-1", leaveTypeId: "leave-type-1",
  effectiveDate: "2026-12-10", kind: "adjustment", amount: "1.75", reason: "Approved correction to opening balance",
  sourceType: "manual_adjustment", sourceId: "adjustment-dec-10" }], total: 1, page: 1, pageSize: 50 };

for (const [path, operationId, summary] of [
  ["/api/leave/me/balances", "leave.myBalances", "My leave balances"],
  ["/api/leave/employees/:id/balances", "leave.employeeBalances", "Authorized employee leave balances"],
] as const) describeRoute({ method: "get", path, operationId, summary, tag: "leave", guard: read,
  description: "Balances sum ledger entries through the as-of date. Reserved is zero until Spec 60; expiring is unavailable until Spec 59. The available formula includes the applicable policy overdraft.",
  request: { query: listQuery }, responses: { 200: { description: "Balance breakdown by leave type, including inactive types with history.", schema: balances, example: exampleBalance } }, errors: [400, 404, 409] });
for (const [path, operationId, summary] of [
  ["/api/leave/me/ledger", "leave.myLedger", "My leave ledger history"],
  ["/api/leave/employees/:id/ledger", "leave.employeeLedger", "Authorized employee leave ledger history"],
] as const) describeRoute({ method: "get", path, operationId, summary, tag: "leave", guard: read,
  description: "Read-only, paginated signed entries. An employee outside the caller's scope returns 404.",
  request: { query: listQuery }, responses: { 200: { description: "Ledger entries, newest first.", schema: ledger, example: exampleLedger } }, errors: [400, 404] });
describeRoute({ method: "get", path: "/api/leave/locked/ledger", operationId: "leave.lockedLedger", summary: "Leave ledger entries inside locked attendance periods", tag: "leave",
  guard: { kind: "tenant", module: "attendance", permission: "attendance:read-locked" },
  description: "Only entries dated inside an open attendance lock period, for one employee the caller may reach under attendance:read-locked. No balance totals and no adjustment path.",
  request: { query: listQuery.extend({ employeeId: z.string().min(1), from: z.iso.date(), to: z.iso.date() }) },
  responses: { 200: { description: "Ledger entries in locked periods, newest first; empty when no period covers the range.", schema: ledger, example: exampleLedger } },
  errors: [400, 404] });
describeRoute({ method: "get", path: "/api/leave/employees", operationId: "leave.employees", summary: "Employees in leave read scope", tag: "leave", guard: read,
  request: { query: z.object({ q: z.string().max(100).optional() }) },
  responses: { 200: { description: "Up to 100 employees available in the selector.", schema: itemsOf(row({ id: z.string(), code: z.string(), name: z.string() })),
    example: { items: [{ id: "employee-1", code: "EMP-001", name: "Priya Sharma" }] } } } });
describeRoute({ method: "post", path: "/api/leave/adjustments", operationId: "leave.adjust", summary: "Post a manual leave credit or debit", tag: "leave", guard: adjust,
  description: "The client keeps the same idempotency key when retrying. Debit is refused beyond the applicable overdraft. Ledger and audit rows commit together.",
  request: { body: adjustmentInput, example: { employeeId: "employee-1", leaveTypeId: "leave-type-1", direction: "credit", quantity: "1.75",
    reason: "Approved correction to opening balance", idempotencyKey: "adjustment-dec-10" } },
  responses: { 201: { description: "New adjustment and audit event.", schema: row({ created: z.boolean(), entry: row({ id: z.string(), amount: z.string() }) }) },
    200: { description: "Existing adjustment returned for a valid retry; no second audit row.", schema: row({ created: z.boolean(), entry: row({ id: z.string(), amount: z.string() }) }) } },
  errors: [400, 404, 409] });

const batch = row({ id: z.string(), kind: z.literal("leave_opening_balance"), status: z.string(), totalRows: z.number() });
const issue = row({ rowNumber: z.number(), column: z.string(), message: z.string() });
describeRoute({ method: "get", path: "/api/leave/imports/template.csv", operationId: "leave.importTemplate", summary: "Download opening balance CSV template", tag: "leave", guard: adjust,
  responses: { 200: { description: "CSV columns: employeeCode, leaveTypeCode, balance, asOfDate.", contentType: "text/csv", example: "employeeCode,leaveTypeCode,balance,asOfDate\nEMP-001,ANNUAL,12.00,2026-04-01\n" } } });
describeRoute({ method: "post", path: "/api/leave/imports", operationId: "leave.importUpload", summary: "Upload opening balances for validation", tag: "leave", guard: adjust,
  request: { contentType: "text/csv", example: "employeeCode,leaveTypeCode,balance,asOfDate\nEMP-001,ANNUAL,12.00,2026-04-01\n" },
  responses: { 201: { description: "Encrypted staging batch created; validation runs in a job.", schema: row({ batchId: z.string(), status: z.string(), totalRows: z.number() }),
    example: { batchId: "import-batch-1", status: "validating", totalRows: 1 } } }, errors: [400, 413] });
describeRoute({ method: "get", path: "/api/leave/imports/:id", operationId: "leave.importBatch", summary: "Opening balance import status", tag: "leave", guard: adjust,
  responses: { 200: { description: "Current batch status and counts.", schema: row({ item: batch }), example: { item: { id: "import-batch-1", kind: "leave_opening_balance", status: "validated", totalRows: 1 } } } }, errors: [404] });
describeRoute({ method: "get", path: "/api/leave/imports/:id/preview", operationId: "leave.importPreview", summary: "Opening balance validation preview", tag: "leave", guard: adjust,
  responses: { 200: { description: "Row, column and reason for every invalid row.", schema: row({ batchId: z.string(), status: z.string(), validRows: z.number(), invalidRows: z.number(), issues: z.array(issue) }),
    example: { batchId: "import-batch-1", status: "validated", validRows: 0, invalidRows: 1, issues: [{ rowNumber: 2, column: "leaveTypeCode", message: "Leave type code was not found in this company." }] } },
    202: { description: "Validation is still running.", schema: row({ batchId: z.string(), status: z.literal("validating"), pending: z.boolean() }) } }, errors: [404, 409] });
describeRoute({ method: "post", path: "/api/leave/imports/:id/commit", operationId: "leave.importCommit", summary: "Confirm opening balance import", tag: "leave", guard: adjust,
  request: { body: z.strictObject({ mode: z.enum(["all_or_nothing", "partial"]).default("all_or_nothing") }), example: { mode: "partial" } },
  responses: { 202: { description: "Commit job queued; permissions and rows are revalidated at commit.", schema: row({ batchId: z.string(), status: z.string(), mode: z.string() }),
    example: { batchId: "import-batch-1", status: "committing", mode: "partial" } } }, errors: [400, 404, 409] });
for (const [suffix, operationId, summary] of [
  ["results", "leave.importResults", "Opening balance import results"],
  ["errors.csv", "leave.importErrorsCsv", "Download opening balance row errors"],
  ["reconciliation.csv", "leave.importReconciliationCsv", "Download opening balance reconciliation"],
] as const) describeRoute({ method: "get", path: `/api/leave/imports/:id/${suffix}`, operationId, summary, tag: "leave", guard: adjust,
  responses: { 200: suffix === "results" ? { description: "Committed and skipped rows with reasons.", schema: row({ batchId: z.string(), importedRows: z.number(), skippedRows: z.number() }),
    example: { batchId: "import-batch-1", importedRows: 1, skippedRows: 0 } } : { description: "CSV download with spreadsheet formula neutralization.", contentType: "text/csv", example: "recordType,rowNumber,employeeCode,employeeName,detail\nopening_balance,2,EMP-001,Priya Sharma,committed\n" } }, errors: [404] });
describeRoute({ method: "delete", path: "/api/leave/imports/:id", operationId: "leave.importCancel", summary: "Cancel an uncommitted opening balance import", tag: "leave", guard: adjust,
  responses: { 200: { description: "Staged values erased and batch cancelled.", schema: row({ batchId: z.string(), status: z.string() }), example: { batchId: "import-batch-1", status: "cancelled" } } }, errors: [404, 409] });
