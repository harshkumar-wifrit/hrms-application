import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";

export const LEAVE_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "leave.adjust": {
    "200": { example: { entry: { id: "cleaveentryopening0000000", employeeId: "cleaveemployee00000000000", leaveTypeId: "cleavetypeannual000000000", leaveYear: 2026, effectiveDate: "2026-12-10T00:00:00.000Z", amount: "1.75", kind: "adjustment", reason: "Carried over from the previous system", sourceType: "manual_adjustment", sourceId: "3f2b8c1e-9a4d-4b7e-8c2a-1d5e6f7a8b9c", idempotencyKey: "3f2b8c1e-9a4d-4b7e-8c2a-1d5e6f7a8b9c", policyVersionId: "cleavepolicyversion000000", createdBy: "cleaveuser000000000000000", createdAt: "2026-12-01T09:00:00.000Z" }, created: false } },
    "201": { example: { entry: { id: "cleaveentryopening0000000", employeeId: "cleaveemployee00000000000", leaveTypeId: "cleavetypeannual000000000", leaveYear: 2026, effectiveDate: "2026-12-10T00:00:00.000Z", amount: "1.75", kind: "adjustment", reason: "Carried over from the previous system", sourceType: "manual_adjustment", sourceId: "3f2b8c1e-9a4d-4b7e-8c2a-1d5e6f7a8b9c", idempotencyKey: "3f2b8c1e-9a4d-4b7e-8c2a-1d5e6f7a8b9c", policyVersionId: "cleavepolicyversion000000", createdBy: "cleaveuser000000000000000", createdAt: "2026-12-01T09:00:00.000Z" }, created: true, balanceBefore: "3.25", balanceAfter: "5.00" } },
    "400": { examples: {
      missingReason: { summary: "A reason is required", value: apiError("VALIDATION_ERROR", "Too small: expected string to have >=1 characters", { field: "reason" }) },
      invalidQuantity: { summary: "Quantity must have at most two decimals", value: apiError("VALIDATION_ERROR", "Invalid string: must match pattern /^(?:0|[1-9]\\d{0,4})(?:\\.\\d{1,2})?$/", { field: "quantity" }) },
    } },
    "403": { example: apiError("FORBIDDEN", "You do not have permission to perform this action") },
    "404": { example: apiError("NOT_FOUND", "Employee not found") },
    "409": { examples: {
      overdraft: { summary: "Debit exceeds policy overdraft", value: apiError("CONFLICT", "This debit exceeds the allowed leave overdraft", { field: "quantity" }) },
      idempotency: { summary: "Key reused for different data", value: apiError("CONFLICT", "Idempotency key belongs to another transaction", { field: "idempotencyKey" }) },
    } },
  },
  "leave.importPreview": {
    "202": { example: { pending: true, batchId: "cleavebatch00000000000000", status: "validating" } },
    "409": { example: apiError("CONFLICT", "This import batch cannot be previewed in its current state") },
  },
  "leave.importCommit": {
    "409": { example: apiError("CONFLICT", "All rows must pass validation before an all-or-nothing import can commit.") },
  },
  "leaveDocumentTypes.list": {
    "200": { example: { items: [{ id: "cleavedocmedical000000000", name: "Medical certificate" }] } },
  },
  "leaveTypes.list": {
    "200": { example: { items: [{ id: "cleavetypeannual000000000", code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day", status: "active", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" }, { id: "cleavetypesick00000000000", code: "SICK", name: "Sick leave", category: "sick", paid: true, unit: "day", status: "active", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" }] } },
  },
  "leaveTypes.create": {
    "201": { example: { item: { id: "cleavetypeannual000000000", code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day", status: "active", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" } } },
  },
  "leaveTypes.update": {
    "200": { example: { item: { id: "cleavetypeannual000000000", code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day", status: "active", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" } } },
  },
  "leaveTypes.activate": {
    "200": { example: { item: { id: "cleavetypeannual000000000", code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day", status: "active", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" } } },
  },
  "leaveTypes.deactivate": {
    "200": { example: { item: { ...{ id: "cleavetypeannual000000000", code: "ANNUAL", name: "Annual leave", category: "earned", paid: true, unit: "day", status: "active", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" }, status: "inactive" } } },
  },
};
