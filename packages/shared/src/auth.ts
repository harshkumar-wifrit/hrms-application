import { z } from "zod";

// Password policy, sessions and account recovery (spec 31, PLT-002 / PLT-003 / PLT-008). One set of rules for the
// form and the server: the form only previews what the API enforces again.

/** PRD PLT-002: "strong-password policy". Length, not composition rules, is what makes a password strong. */
export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt reads only the first 72 bytes; a longer password would silently match any other with the same start. */
export const PASSWORD_MAX_BYTES = 72;

/** Consecutive failed sign-ins that lock an account. */
export const MAX_FAILED_LOGINS = 5;
export const DEFAULT_LOCKOUT_MINUTES = 15;
/** PLT-003: "configurable idle timeout (default 30 minutes)". */
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 30;

export const RESET_LINK_TTL_MINUTES = 60;
export const INVITE_LINK_TTL_MINUTES = 7 * 24 * 60;

// UTF-8 length without TextEncoder, which this package's (runtime-free) TypeScript libs do not declare.
const byteLength = (value: string): number => {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
};

const buildNewPasswordSchema = (minLength: number) =>
  z
    .string()
    .min(minLength, `Use at least ${minLength} characters`)
    .refine((value) => byteLength(value) <= PASSWORD_MAX_BYTES, `Use at most ${PASSWORD_MAX_BYTES} bytes (about ${PASSWORD_MAX_BYTES} letters)`);

/** The production rule. Unchanged by the relaxed development policy below. */
export const newPasswordSchema = buildNewPasswordSchema(PASSWORD_MIN_LENGTH);

/**
 * `strict` is the PLT-002 policy above and the only one production ever uses. `relaxed` exists for local development
 * and tests (`AUTH_RELAXED_PASSWORD_POLICY=true`, refused by the API in production and against a non-local database):
 * at least 4 characters, the same 72-byte cap, and none of the extra checks (own name, repeated character, common or
 * breached password). It changes only what a NEW password must be; hashing, sign-in and everything else are the same.
 */
export type PasswordPolicyMode = "strict" | "relaxed";
export const RELAXED_PASSWORD_MIN_LENGTH = 4;

const relaxedNewPasswordSchema = buildNewPasswordSchema(RELAXED_PASSWORD_MIN_LENGTH);

export const passwordMinLength = (mode: PasswordPolicyMode): number =>
  mode === "relaxed" ? RELAXED_PASSWORD_MIN_LENGTH : PASSWORD_MIN_LENGTH;

export const newPasswordSchemaFor = (mode: PasswordPolicyMode) => (mode === "relaxed" ? relaxedNewPasswordSchema : newPasswordSchema);

// Passwords that meet the length rule and are still among the first things anyone tries. Compared after
// lower-casing and removing everything but letters and digits, so "Pass-word 1234" is caught as well. The
// breached-password check (HIBP) is the real net; this list only covers it being unreachable.
const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  "password1234",
  "password12345",
  "passwordpassword",
  "123456789012",
  "1234567890123",
  "12345678901234",
  "qwertyuiop12",
  "qwertyuiopasdf",
  "qwertyuiop123",
  "iloveyou1234",
  "welcome12345",
  "welcome123456",
  "letmein12345",
  "changeme1234",
  "changeme12345",
  "administrator",
  "admin1234567",
  "adminadmin12",
  "abcdefghijkl",
  "abc123abc123",
  "hrmspassword",
  "hrms12345678",
  "companyname12",
]);

const squash = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export type PasswordContext = { email?: string | null; name?: string | null };

/**
 * Why this password may not be used, or null if it may. Length is the schema's job (`newPasswordSchema`); this
 * covers what depends on who is choosing: their own email or name, one repeated character, a well-known password.
 */
export const passwordPolicyIssue = (password: string, context: PasswordContext = {}): string | null => {
  const squashed = squash(password);
  if (squashed.length > 0 && new Set(squashed).size === 1) return "Choose a password that is not one character repeated";

  const own = [context.email, context.email?.split("@")[0], context.name].filter((value): value is string => Boolean(value?.trim()));
  if (own.some((value) => squash(value) === squashed)) return "Choose a password that is not your email address or name";

  if (COMMON_PASSWORDS.has(squashed)) return "That password is too common. Choose something harder to guess";
  return null;
};

export const BREACHED_PASSWORD_MESSAGE = "This password has appeared in a known data breach. Choose a different one";

// ─── Request bodies ──────────────────────────────────────────────────────────────────────────

// The one-time value in a reset or invite link: 64 hex characters today; the bounds only keep junk out.
const linkTokenSchema = z.string().trim().min(20, "This link is not valid").max(200, "This link is not valid");

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
});
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

// The three bodies that set a password, for one policy. The exported constants are the strict (production) ones.
export const passwordRequestSchemas = (mode: PasswordPolicyMode) => {
  const password = newPasswordSchemaFor(mode);
  return {
    resetPassword: z.object({ token: linkTokenSchema, password }),
    acceptInvite: z.object({ token: linkTokenSchema, password }),
    changePassword: z.object({
      currentPassword: z.string().min(1, "Enter your current password").max(1000),
      newPassword: password,
    }),
  };
};

const strictPasswordRequests = passwordRequestSchemas("strict");

export const resetPasswordSchema = strictPasswordRequests.resetPassword;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const acceptInviteSchema = strictPasswordRequests.acceptInvite;
export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;

export const changePasswordSchema = strictPasswordRequests.changePassword;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

// ─── Sessions ────────────────────────────────────────────────────────────────────────────────

/** One signed-in device: the chain of refresh tokens a sign-in started. `id` is the chain's family id. */
export type AuthSession = {
  id: string;
  /** "Chrome on Windows" — from the user agent, never the raw string. */
  device: string;
  ip: string | null;
  signedInAt: string;
  lastUsedAt: string;
  /** The session making this request. */
  current: boolean;
};

export type SessionsResponse = { items: AuthSession[] };

// ─── Tenant security policy ──────────────────────────────────────────────────────────────────

export const securityPolicySchema = z.object({
  lockoutMinutes: z.number().int("Enter whole minutes").min(1, "At least 1 minute").max(1440, "At most 24 hours"),
  idleTimeoutMinutes: z.number().int("Enter whole minutes").min(5, "At least 5 minutes").max(1440, "At most 24 hours"),
  /** The longest a delegation of approvals may run (spec 38; PRD §7 rule 4). */
  maxDelegationDays: z.number().int("Enter whole days").min(1, "At least 1 day").max(365, "At most 365 days"),
});
export type SecurityPolicy = z.infer<typeof securityPolicySchema>;

export type SecurityPolicyResponse = { policy: SecurityPolicy };
