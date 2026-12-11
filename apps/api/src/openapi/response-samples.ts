// Hand-written response examples (spec 43), keyed by operationId, then by status code.
//
// The samples live in `samples/`, one file per domain, all drawn from one synthetic company (`samples/world.ts`): the
// same person, department, role or request has the same id and name in every sample. Where the API derives a value
// from code — a role's permissions, the permission matrix, the notification catalogue, the policy form schema, CSV
// quoting — the sample derives it from that same code, so it cannot drift.
//
// Precedence, per response: the route's own `example` / `examples` in its registry entry, then this file, then the
// example generated from the schema (examples.ts). A success sample must satisfy its response schema; an error sample
// (400/401/409/429 …) must be an `ApiError` whose code matches the status. response-examples.test.ts checks every one
// and fails on a sample for an operation or status that does not exist.
//
// Everything is fictional. Domains end in `.example`, identifiers are invented, and no value is, or resembles, a real
// credential, token, account number or production record.
import type { NamedExample } from "./registry.js";
import { APPROVAL_SAMPLES } from "./samples/approvals.js";
import { ATTENDANCE_SAMPLES } from "./samples/attendance.js";
import { AUTH_SAMPLES } from "./samples/auth.js";
import { CORE_HR_SAMPLES } from "./samples/core-hr.js";
import { DOCUMENT_SAMPLES } from "./samples/documents.js";
import { NOTIFICATION_SAMPLES } from "./samples/notifications.js";
import { PLATFORM_SAMPLES } from "./samples/platform.js";
import { ONBOARDING_SAMPLES } from "./samples/onboarding.js";
import { SELF_SERVICE_SAMPLES } from "./samples/self-service.js";
import { SETTINGS_SAMPLES } from "./samples/settings.js";
import { RESIGNATION_SAMPLES } from "./samples/resignations.js";
import { HOLIDAY_SAMPLES } from "./samples/holidays.js";
import { SHIFT_SAMPLES } from "./samples/shifts.js";
import { LEAVE_SAMPLES } from "./samples/leave.js";

export type ResponseSample = { example?: unknown; examples?: Record<string, NamedExample> };

type SampleMap = Record<string, Record<string, ResponseSample>>;

/** Merges the domain maps; an operation described by two domains is a mistake, so it fails loudly at load. */
const merge = (...maps: SampleMap[]): SampleMap => {
  const merged: SampleMap = {};
  for (const map of maps) {
    for (const [operationId, byStatus] of Object.entries(map)) {
      if (merged[operationId]) throw new Error(`Response samples for ${operationId} are defined twice`);
      merged[operationId] = byStatus;
    }
  }
  return merged;
};

export const RESPONSE_SAMPLES: Readonly<Record<string, Readonly<Record<string, ResponseSample>>>> = merge(
  AUTH_SAMPLES,
  PLATFORM_SAMPLES,
  CORE_HR_SAMPLES,
  DOCUMENT_SAMPLES,
  SETTINGS_SAMPLES,
  NOTIFICATION_SAMPLES,
  APPROVAL_SAMPLES,
  SELF_SERVICE_SAMPLES,
  ONBOARDING_SAMPLES,
  RESIGNATION_SAMPLES,
  HOLIDAY_SAMPLES,
  SHIFT_SAMPLES,
  ATTENDANCE_SAMPLES,
  LEAVE_SAMPLES,
);
