export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "POLICY_NOT_CONFIGURED"
  | "DUPLICATE_SUSPECTED"
  | "MODULE_LOCKED"
  | "PAYLOAD_TOO_LARGE"
  | "TOO_MANY_REQUESTS"
  | "MFA_ENROLLMENT_REQUIRED"
  | "PRE_JOINING_RESTRICTED"
  | "SERVICE_UNAVAILABLE";

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /** Name of the request field a VALIDATION_ERROR is about, so a form can show it under that input. */
  readonly field?: string;
  /** Structured data a client acts on, e.g. the masked matches of a `DUPLICATE_SUSPECTED` (spec 34). Never sensitive values. */
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: ErrorCode, message: string, field?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.details = details;
  }
}
