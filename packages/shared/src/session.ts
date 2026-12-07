import { z } from "zod";
import type { ModuleCode, Role, UserStatus } from "./enums.ts";
import type { SessionMfa } from "./mfa.ts";
import type { SessionJoining } from "./onboarding.ts";
import type { PermissionKey, PermissionScope } from "./roles.ts";

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

export type LoginInput = z.infer<typeof loginSchema>;

// The `GET /api/auth/me` response shape — the only way the web app learns who is signed in.
export type SessionUser = {
  id: string;
  /** The name to show: the employee record's, else the name given at invite (a platform admin), else the email. */
  name: string;
  email: string;
  role: Role;
  status: UserStatus;
  tenantId: string | null;
  /**
   * The organization owner — the company's initial Super Admin (decision OWN-1). Not an employee: `employeeId`,
   * `employeeName` and `employeeCode` are always null for the owner, so no self-service screen is offered. Display only;
   * the API decides everything from the database.
   */
  owner: boolean;
  employeeId: string | null;
  employeeName: string | null;
  employeeCode: string | null;
  /**
   * The widest scope per permission the user's roles give them right now (spec 26a) — exactly what
   * `can(access, permission)` returns on the API, minus any permission at `none`. `role` above is only
   * the display label; this is what the web gates menus, pages and buttons on. Empty for a platform admin.
   */
  permissions: Partial<Record<PermissionKey, PermissionScope>>;
  /** Second factor (spec 32): a user who needs one and has none is sent to set-up before anything else. */
  mfa: SessionMfa;
  /**
   * Spec 46: where the user's joining stands. Anything but `full` keeps them on the joining form (the API refuses every
   * other tenant route with 403 `PRE_JOINING_RESTRICTED`). Absent for a platform admin and a user with no employee.
   */
  joining?: SessionJoining;
};

export type SessionTenant = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
};

export type Session = {
  user: SessionUser;
  tenant: SessionTenant | null;
  enabledModules: ModuleCode[];
};

/**
 * `POST /api/auth/login` and `POST /api/auth/mfa/verify` once a session has started: who signed in and into which
 * tenant, read the same way as `/me`. No token is ever in the body (they are httpOnly cookies). `permissions` and
 * `enabledModules` are not repeated here: they are re-read on every request, so `GET /api/auth/me` is where they live.
 */
export type SignInResponse = {
  ok: true;
  mfaRequired: false;
  user: Omit<SessionUser, "permissions">;
  tenant: SessionTenant | null;
};

/** The password was right and the account has a second factor: no session yet, and nothing about the account. */
export type MfaChallengeResponse = { mfaRequired: true };

export type LoginResponse = SignInResponse | MfaChallengeResponse;
