// The audit action names this codebase writes that are not tied to one module's service, with the shape of
// the row each one produces (spec 28, PLT-006). A module's own actions ("employee.update", "role.clone", …)
// are documented where they are written; these are the cross-cutting ones other specs emit.
//
// Every row: `actorUserId` is who did it, `recordType`/`recordId` what it was done to, `diff` the details,
// and — added by `writeAudit()` from the request, never by the caller — `ip`, `userAgent`, `source` and
// `correlationId`.

/** `sensitive.*` — protected-field access (spec 27 writes the mechanism, spec 28 stores it). */
export const SENSITIVE_AUDIT_ACTIONS = {
  /**
   * A protected value was returned unmasked. recordType/recordId = the record read (e.g. `Employee`/id).
   * diff: `{ group: { from: null, to: "salary" } }`. At most one row per (actor, record, group) per ten
   * minutes; the `throttleKey` column holds `<actor>:<recordType>:<recordId>:<group>`.
   */
  read: "sensitive.read",
  /**
   * A route dedicated to one field group refused the caller. recordType = `FieldGroup`, recordId = the group.
   * diff: `{ route: { from: null, to: "GET /…" } }`.
   */
  denied: "sensitive.denied",
} as const;

/**
 * `audit.export` — someone exported the audit log. recordType `AuditLog`, recordId = the export's correlation id.
 * diff: `{ filter: { from: null, to: <the filters applied> }, rows: { from: null, to: <row count> } }`.
 * Written before the first byte is streamed, so an export that fails half way is still on record.
 */
export const AUDIT_EXPORT_ACTION = "audit.export";

/**
 * `job.replay` / `job.discard` — a platform admin acted on a dead background job (spec 29). tenantId null.
 * recordType `Job`, recordId = the job. diff (never the payload): `jobType` and `tenant` (name, unchanged),
 * `status` (dead → queued / discarded), `attempts` and `lastError`.
 */
export const JOB_AUDIT_ACTIONS = ["job.replay", "job.discard"] as const;

/**
 * Authentication events (specs 31 and 32 emit them; named here so the Audit tab, the export and the
 * filters already know them). recordType `User`, recordId = the account the event is about; `actorUserId`
 * is that same account (or, for `session.revoke` by an admin, the admin).
 *
 * diff by action — only keys listed, never a password, token, one-time code or the submitted email of an
 * unknown account:
 *   auth.login          { method: { from: null, to: "password" | "sso" } }
 *   auth.login_failed   { reason: { from: null, to: "bad_password" | "disabled" | "locked" } }
 *   auth.lockout        { failedAttempts: { from: null, to: number }, lockedUntil: { from: null, to: ISO time } }
 *   session.revoke      { scope: { from: null, to: "one" | "all" }, sessions: { from: null, to: number } }
 *   auth.refresh_reuse  { reason: { from: null, to: "rotated_token_reused" | "concurrent_use" | "session_ended" },
 *                         session: { from: null, to: session id } } — a spent or ended refresh token was presented;
 *                         the session is revoked in the same committed transaction (spec 42 technical closure)
 *   auth.mfa_verified   { method: { from: null, to: "totp" | "recovery_code" } } — the second step of sign-in (spec 32)
 *   auth.mfa_failed     { reason: { from: null, to: "bad_code" | "bad_recovery_code" | "challenge_voided" } }
 *   mfa.enable          { method: { from: null, to: "totp" } }     — set-up confirmed with its first valid code
 *   mfa.disable         { method: { from: "totp", to: null } }     — turned off by the person, with password and code
 *   mfa.reset           { reason: { from: null, to: text }, method: { from: "totp", to: null } } — by an administrator
 *   mfa.recovery_regenerate  { codes: { from: null, to: 10 } }     — the old set stopped working
 *   mfa.replace         { authenticator: { from: "previous", to: "replaced" } } — a new app swapped in for the old one,
 *                         with password and code; new recovery codes issued (decision OWN-16)
 *   (never the secret, a code, or a recovery code)
 *
 * A failed login for an email that matches no account has no user to name and is NOT recorded (spec 31,
 * decisions-made #9); the rate limiters count it.
 */
export const AUTH_AUDIT_ACTIONS = [
  "auth.login",
  "auth.login_failed",
  "auth.lockout",
  "session.revoke",
  "auth.refresh_reuse",
  // Spec 31 — recovery. recordType `User`, no diff unless noted; never the token, the link or either password.
  "auth.password_change",
  "auth.password_reset_request",
  "auth.password_reset",
  "auth.invite_resend", // diff on the admin's resend route: none
  "auth.invite_accept", // { status: { from: "invited", to: "active" } }
  // Spec 32 — the second factor at sign-in. The mfa.* set-up and reset events are matched by prefix below.
  "auth.mfa_verified",
  "auth.mfa_failed",
] as const;

export const MFA_AUDIT_ACTION_PREFIX = "mfa.";

export const isAuthAuditAction = (action: string): boolean =>
  (AUTH_AUDIT_ACTIONS as readonly string[]).includes(action) || action.startsWith(MFA_AUDIT_ACTION_PREFIX);
