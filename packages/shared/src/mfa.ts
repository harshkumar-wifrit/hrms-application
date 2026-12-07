import { z } from "zod";
import { reasonSchema } from "./common.ts";

// Multi-factor authentication (spec 32, PLT-002). TOTP only. One set of rules for the form and the server.

/** Digits in an authenticator code. */
export const MFA_CODE_LENGTH = 6;
/** Seconds one code is valid for — the RFC 6238 default every authenticator app uses. */
export const MFA_STEP_SECONDS = 30;
/** Codes from this many steps either side of now are accepted, for a phone clock that has drifted. */
export const MFA_DRIFT_STEPS = 1;
/** How long a correct password may wait for its code. */
export const MFA_CHALLENGE_TTL_MINUTES = 5;
/** Wrong codes that void a challenge — the person has to enter their password again. */
export const MFA_MAX_CHALLENGE_ATTEMPTS = 5;
export const MFA_RECOVERY_CODE_COUNT = 10;

/** Roles that require a second factor in every tenant, and cannot be un-required (PLT-002). A role cloned from one counts too. */
export const MANDATORY_MFA_ROLE_CODES: readonly string[] = ["super_admin", "payroll_admin"];

/** The `403` code every route other than set-up answers while a required factor is missing. */
export const MFA_ENROLLMENT_REQUIRED = "MFA_ENROLLMENT_REQUIRED";

/** Where the web app sends a person who must enrol before they can do anything else. */
export const MFA_SETUP_PATH = "/mfa-setup";

/** "123 456", "123456" and "123-456" are all the same code. */
export const normalizeTotpCode = (value: string): string => value.replace(/[\s-]/g, "");

/** Recovery codes are shown as `abcde-fghij`; typed in any case, with or without the dash. */
export const normalizeRecoveryCode = (value: string): string => value.replace(/[\s-]/g, "").toLowerCase();

const totpCodeSchema = z.string().trim().regex(/^\d{3}[\s-]?\d{3}$/, `Enter the ${MFA_CODE_LENGTH}-digit code from your authenticator app`);
const recoveryCodeSchema = z.string().trim().min(8, "Enter a recovery code").max(40, "Enter a recovery code");

const NEEDS_ONE_PROOF = "Enter the code from your authenticator app, or a recovery code";

/** Exactly one of a code and a recovery code. */
const exactlyOneProof = (value: { code?: string; recoveryCode?: string }): boolean => (value.code === undefined) !== (value.recoveryCode === undefined);

/** Second step of sign-in: the code, or a recovery code instead. */
export const mfaVerifySchema = z
  .object({ code: totpCodeSchema.optional(), recoveryCode: recoveryCodeSchema.optional() })
  .refine(exactlyOneProof, NEEDS_ONE_PROOF);
export type MfaVerifyInput = z.infer<typeof mfaVerifySchema>;

/**
 * The first valid code that turns set-up into an active factor. With `replacementToken` (from a replacement set-up, see
 * `mfaSetupSchema`), the same code instead swaps the new authenticator in for the old one in a single step.
 */
export const mfaConfirmSchema = z.object({ code: totpCodeSchema, replacementToken: z.string().min(1).max(4000).optional() });
export type MfaConfirmInput = z.infer<typeof mfaConfirmSchema>;

/** Turning it off, or replacing the recovery codes: the password AND a code, so a stolen session alone cannot. */
export const mfaProofSchema = z
  .object({
    password: z.string().min(1, "Enter your password").max(1000),
    code: totpCodeSchema.optional(),
    recoveryCode: recoveryCodeSchema.optional(),
  })
  .refine(exactlyOneProof, NEEDS_ONE_PROOF);
export type MfaProofInput = z.infer<typeof mfaProofSchema>;

/**
 * `POST /api/auth/mfa/setup`. Empty for a first set-up. To REPLACE an authenticator that is on (a new phone, a lost one),
 * the password and a code or recovery code, exactly as for `mfaProofSchema`: the old factor keeps working until the new
 * one is confirmed, so there is never a moment when the password alone would let someone else enrol.
 */
export const mfaSetupSchema = z
  .object({
    password: z.string().min(1, "Enter your password").max(1000).optional(),
    code: totpCodeSchema.optional(),
    recoveryCode: recoveryCodeSchema.optional(),
  })
  .refine((value) => (value.password === undefined ? value.code === undefined && value.recoveryCode === undefined : exactlyOneProof(value)), NEEDS_ONE_PROOF);
export type MfaSetupInput = z.infer<typeof mfaSetupSchema>;

/** An administrator removing a locked-out person's factor. */
export const mfaResetSchema = z.object({ reason: reasonSchema });
export type MfaResetInput = z.infer<typeof mfaResetSchema>;

/** `GET /api/auth/mfa` — the signed-in user's own state. */
export type MfaStatus = {
  enrolled: boolean;
  confirmedAt: string | null;
  /** Their roles (or, for a platform admin, their account) require a factor. */
  required: boolean;
  recoveryCodesRemaining: number;
  /** False for the organization owner (decision OWN-16): their factor stays on; they replace it instead. */
  canTurnOff: boolean;
};

/** `POST /api/auth/mfa/setup` — shown once, to the person setting up. The secret is not kept anywhere they can read it again. */
export type MfaSetupResponse = {
  /** The base32 key, for typing into an app by hand when the QR code cannot be scanned. */
  secret: string;
  otpauthUri: string;
  /** A PNG data URL of the QR code. */
  qrDataUrl: string;
  /** Replacement only: pass it back to `confirm` with the first code from the new app. Expires in 10 minutes. */
  replacementToken?: string;
};

/** The recovery codes, in the one response that ever carries them. */
export type MfaRecoveryCodesResponse = { recoveryCodes: string[] };

/** What the session says about a second factor, so the web app can send a required-but-missing one to set-up. */
export type SessionMfa = { enrolled: boolean; required: boolean; enrollmentRequired: boolean };
