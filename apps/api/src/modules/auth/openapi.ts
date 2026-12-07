import { z } from "zod";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemsOf, okBody } from "../../openapi/common.js";
import {
  acceptInviteSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaConfirmSchema,
  mfaProofSchema,
  mfaSetupSchema,
  mfaVerifySchema,
  resetPasswordSchema,
} from "./schema.js";

const sessionMfa = z.object({
  enrolled: z.boolean(),
  required: z.boolean(),
  enrollmentRequired: z.boolean().describe("Required and not set up: every route but set-up answers 403 `MFA_ENROLLMENT_REQUIRED`."),
});
const sessionTenant = z.object({ id: z.string(), name: z.string(), slug: z.string(), timezone: z.string() });
const sessionIdentity = {
  id: z.string(),
  name: z.string().describe("The name to show: the employee record's, else the name given at invite (a platform admin), else the email."),
  email: z.string(),
  role: z.string().describe("The primary role label (landing page, display). Grants nothing: authority is read from the database on every request."),
  status: z.string(),
  tenantId: z.string().nullable(),
  owner: z
    .boolean()
    .describe("The organization owner — the company's initial Super Admin (decision OWN-1). Not an employee: `employeeId`, `employeeName` and `employeeCode` are always null for the owner. Display only."),
  employeeId: z.string().nullable().describe("The employee record behind the login; null for a login with none, the organization owner included."),
  employeeName: z.string().nullable(),
  employeeCode: z.string().nullable(),
  mfa: sessionMfa,
};

/** A started session: who signed in and into which tenant. No token is in the body — they are httpOnly cookies. */
const signedIn = z.object({
  ok: z.literal(true),
  mfaRequired: z.literal(false),
  user: z.object(sessionIdentity),
  tenant: sessionTenant.nullable().describe("`null` for a platform admin, who belongs to no tenant."),
});

describeRoute({
  method: "post",
  path: "/api/auth/login",
  operationId: "auth.login",
  summary: "Sign in",
  description:
    "Sets the `access_token` (about 15 minutes) and `refresh_token` (about 30 days) httpOnly cookies and answers who signed in: the user's id, email, name, role label, status, two-factor state and tenant. " +
    "No token is ever in the body. Permissions and enabled modules are not repeated here: `GET /api/auth/me` returns them, re-read on every request. " +
    "If the account has a second factor, the password alone starts no session and reveals nothing about the account: the answer is `{ mfaRequired: true }` with a five-minute `mfa_challenge` cookie, and `POST /api/auth/mfa/verify` finishes the sign-in. " +
    "A wrong password, an unknown email and a disabled account all answer the same 401, in the same time. " +
    "Rate limited per IP and per email.",
  tag: "auth",
  guard: { kind: "public" },
  request: { body: loginSchema },
  responses: {
    200: {
      description: "Signed in (cookies set, the identity in the body), or `mfaRequired: true` when a code is still needed.",
      schema: z.union([signedIn, z.object({ mfaRequired: z.literal(true) })]),
    },
  },
  errors: [401, 429],
});

describeRoute({
  method: "post",
  path: "/api/auth/refresh",
  operationId: "auth.refresh",
  summary: "Rotate the session",
  description:
    "Reads the `refresh_token` cookie and replaces both cookies. A refresh token is single-use: presenting one that was " +
    "already used revokes the whole session family.",
  tag: "auth",
  guard: { kind: "public" },
  responses: { 200: { description: "Cookies replaced.", schema: okBody } },
  errors: [401],
});

describeRoute({
  method: "post",
  path: "/api/auth/logout",
  operationId: "auth.logout",
  summary: "Sign out",
  description: "Revokes the refresh token and clears both cookies. Succeeds even when nobody is signed in.",
  tag: "auth",
  guard: { kind: "public" },
  responses: { 200: { description: "Signed out.", schema: okBody } },
});

describeRoute({
  method: "get",
  path: "/api/auth/me",
  operationId: "auth.me",
  summary: "The current session",
  description:
    "Who is signed in, their tenant, the modules usable right now, and `permissions`: every permission above `none`, " +
    "at the widest scope their roles give it. `user.role` is only the display label and grants nothing.",
  tag: "auth",
  guard: { kind: "session" },
  responses: {
    200: {
      description: "The session.",
      schema: z.object({
        user: z.looseObject({ ...sessionIdentity, permissions: z.record(z.string(), z.string()) }),
        tenant: sessionTenant.nullable(),
        enabledModules: z.array(z.string()),
      }),
    },
  },
});

// ─── Recovery, invites and sessions (spec 31) ────────────────────────────────────────────────

describeRoute({
  method: "post",
  path: "/api/auth/forgot-password",
  operationId: "auth.forgotPassword",
  summary: "Ask for a password-reset email",
  description:
    "Always answers 200 with the same body, whether or not the email has an account, so it cannot be used to find out who does. " +
    "If an active account exists it is emailed a single-use link (valid 1 hour); an invited account is sent a fresh invite instead. " +
    "A locked account can still use it. Rate limited per IP and per email.",
  tag: "auth",
  guard: { kind: "public" },
  request: { body: forgotPasswordSchema },
  responses: { 200: { description: "Accepted, whatever the email.", schema: okBody } },
  errors: [429],
});

// The schemas below are the production policy. The development-only relaxed policy is described in words, not schema.
const PASSWORD_POLICY_NOTE =
  " Password policy (production): 12 to 72 bytes, not the person's email or name, not one repeated character, not a common " +
  "password and not in a known breach — e.g. `correct horse battery staple`. Local development only: with " +
  "`AUTH_RELAXED_PASSWORD_POLICY=true` (refused in production and against a non-local database) any 4 to 72 bytes is accepted, e.g. `test`.";

describeRoute({
  method: "post",
  path: "/api/auth/reset-password",
  operationId: "auth.resetPassword",
  summary: "Set a new password from a reset link",
  description:
    "The link is single use. Sets the password, ends every session of the account, clears any lock, audits `auth.password_reset` and " +
    "notifies the person and HR. A weak or breached password is refused (400 on `password`) without spending the link. " +
    "An unknown, used or expired link is 400 on `token`." +
    PASSWORD_POLICY_NOTE,
  tag: "auth",
  guard: { kind: "public" },
  request: { body: resetPasswordSchema },
  responses: { 200: { description: "Password set; sign in again.", schema: okBody } },
  errors: [429],
});

describeRoute({
  method: "post",
  path: "/api/auth/accept-invite",
  operationId: "auth.acceptInvite",
  summary: "Choose a password from an invite link",
  description:
    "The link is single use and valid 7 days. Sets the first password and changes the account from `invited` to `active`; " +
    "the person then signs in as usual. Same refusals as reset-password." +
    PASSWORD_POLICY_NOTE,
  tag: "auth",
  guard: { kind: "public" },
  request: { body: acceptInviteSchema },
  responses: { 200: { description: "Account active; sign in.", schema: okBody } },
  errors: [429],
});

describeRoute({
  method: "post",
  path: "/api/auth/change-password",
  operationId: "auth.changePassword",
  summary: "Change your own password",
  description:
    "Needs the current password (a wrong one is 400 on `currentPassword`, not 401). Signs out every OTHER device and keeps this one. " +
    "Rate limited to five tries per user." +
    PASSWORD_POLICY_NOTE,
  tag: "auth",
  guard: { kind: "session" },
  request: { body: changePasswordSchema },
  responses: { 200: { description: "Changed.", schema: okBody } },
  errors: [429],
});

const sessionItem = z.object({
  id: z.string(),
  device: z.string(),
  ip: z.string().nullable(),
  signedInAt: isoTimestamp,
  lastUsedAt: isoTimestamp,
  current: z.boolean(),
});

describeRoute({
  method: "get",
  path: "/api/auth/sessions",
  operationId: "auth.listSessions",
  summary: "Your signed-in devices",
  description:
    "One entry per live session, newest activity first, with `current` on the device making the request. " +
    "A session idle past the company's timeout is already over and not listed.",
  tag: "auth",
  guard: { kind: "session" },
  responses: { 200: { description: "The sessions.", schema: itemsOf(sessionItem) } },
});

describeRoute({
  method: "delete",
  path: "/api/auth/sessions",
  operationId: "auth.revokeAllSessions",
  summary: "Sign out everywhere",
  description: "Revokes every session of the signed-in user, this one included, and clears its cookies.",
  tag: "auth",
  guard: { kind: "session" },
  responses: { 200: { description: "All sessions revoked.", schema: okBody } },
});

describeRoute({
  method: "delete",
  path: "/api/auth/sessions/:id",
  operationId: "auth.revokeSession",
  summary: "Sign one device out",
  description:
    "Another user's session id is a 404, like one that does not exist. If it was the device making the request, its cookies are cleared and `signedOut` is true.",
  tag: "auth",
  guard: { kind: "session" },
  request: { params: { id: "The session id from the list" } },
  responses: { 200: { description: "Revoked.", schema: z.object({ ok: z.literal(true), signedOut: z.boolean() }) } },
});

// ─── Two-factor authentication (spec 32) ─────────────────────────────────────────────────────

const recoveryCodes = z.object({ recoveryCodes: z.array(z.string()).describe("Shown once, here only. Stored only as a keyed hash.") });

describeRoute({
  method: "post",
  path: "/api/auth/mfa/verify",
  operationId: "auth.mfaVerify",
  summary: "Finish sign-in with a code",
  description:
    "Reads the `mfa_challenge` cookie set by `POST /api/auth/login`. Send `{ code }` (the 6 digits from the authenticator app) or `{ recoveryCode }`. " +
    "On success the normal `access_token` and `refresh_token` cookies are set, the challenge is spent, and the body is the same identity as a password-only sign-in. " +
    "A TOTP step can be used once, and a code from one step either side of now is accepted. " +
    "Five wrong codes void the challenge (sign in again), and a wrong code counts toward the account lock. Rate limited per user and per IP.",
  tag: "auth",
  guard: { kind: "public" },
  // One of `code` or `recoveryCode`; the example shows the authenticator code.
  request: { body: mfaVerifySchema, fieldExamples: { code: "123456", recoveryCode: undefined } },
  responses: { 200: { description: "Signed in; cookies set, the identity in the body.", schema: signedIn } },
  errors: [401, 429],
});

describeRoute({
  method: "get",
  path: "/api/auth/mfa",
  operationId: "auth.mfaStatus",
  summary: "Your two-factor status",
  description: "Whether a factor is on, whether your roles require one, and how many recovery codes are left. Reachable with a restricted session.",
  tag: "auth",
  guard: { kind: "session" },
  responses: {
    200: {
      description: "Status.",
      schema: z.object({ enrolled: z.boolean(), confirmedAt: isoTimestamp.nullable(), required: z.boolean(), recoveryCodesRemaining: z.number().int(), canTurnOff: z.boolean().describe("False for the organization owner (OWN-16), who replaces the factor instead.") }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/auth/mfa/setup",
  operationId: "auth.mfaSetup",
  summary: "Start setting up an authenticator app",
  description:
    "Generates a secret (replacing an unconfirmed earlier one) and returns it as a QR code and as the key to type in. " +
    "Nothing is active until `confirm` succeeds. The secret is returned here and nowhere else. Rate limited per user. " +
    "With an empty body this is a first set-up, refused (409) while a factor is already on. " +
    "To REPLACE the authenticator that is on (decision OWN-16), send your password and a code or recovery code: the new secret is not stored, " +
    "it comes back sealed in `replacementToken` (10 minutes), and the old factor keeps working until `confirm` swaps them — the account is never without a factor.",
  tag: "auth",
  guard: { kind: "session" },
  request: { body: mfaSetupSchema, fieldExamples: { code: "123456", recoveryCode: undefined } },
  responses: {
    200: {
      description: "The secret to scan or type.",
      schema: z.object({ secret: z.string(), otpauthUri: z.string(), qrDataUrl: z.string(), replacementToken: z.string().optional() }),
    },
  },
  errors: [409, 429],
});

describeRoute({
  method: "post",
  path: "/api/auth/mfa/confirm",
  operationId: "auth.mfaConfirm",
  summary: "Confirm set-up with the first code",
  description:
    "A wrong code (400 on `code`) leaves the factor unconfirmed. The right one turns it on, audits `mfa.enable`, notifies you and returns the 10 recovery codes — the only time they are shown. Rate limited per user. " +
    "With the `replacementToken` from a replacement set-up, the first code from the NEW app swaps it in for the old one (audited `mfa.replace`) and returns new recovery codes; " +
    "an expired or already-used token, or a factor that changed meanwhile, is a 409.",
  tag: "auth",
  guard: { kind: "session" },
  request: { body: mfaConfirmSchema, fieldExamples: { code: "123456" } },
  responses: { 200: { description: "Turned on.", schema: recoveryCodes } },
  errors: [409, 429],
});

describeRoute({
  method: "post",
  path: "/api/auth/mfa/disable",
  operationId: "auth.mfaDisable",
  summary: "Turn two-factor authentication off",
  description:
    "Needs your password AND a valid code (or a recovery code). A required role still needs a factor afterwards: you will be held to the set-up page. Audits `mfa.disable` and notifies you. Rate limited per user. " +
    "Refused (409) for the organization owner (decision OWN-16), whose factor must stay on: the owner replaces it through `setup` with proof instead.",
  tag: "auth",
  guard: { kind: "session" },
  request: { body: mfaProofSchema, fieldExamples: { code: "123456", recoveryCode: undefined } },
  responses: { 200: { description: "Turned off.", schema: okBody } },
  errors: [409, 429],
});

describeRoute({
  method: "post",
  path: "/api/auth/mfa/recovery-codes",
  operationId: "auth.mfaRegenerateRecoveryCodes",
  summary: "Replace the recovery codes",
  description: "Needs your password and a valid code. The old codes stop working at once; the new ones are shown once. Audits `mfa.recovery_regenerate`. Rate limited per user.",
  tag: "auth",
  guard: { kind: "session" },
  request: { body: mfaProofSchema, fieldExamples: { code: "123456", recoveryCode: undefined } },
  responses: { 200: { description: "The new codes.", schema: recoveryCodes } },
  errors: [409, 429],
});
