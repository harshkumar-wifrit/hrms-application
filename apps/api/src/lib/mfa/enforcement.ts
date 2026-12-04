// Who must have a second factor, and the gate that holds them to it (spec 32, PLT-002).
//
// Required: the platform admin, and anyone who holds an ACTIVE role that is `super_admin` or `payroll_admin`, was cloned
// from one, or that the tenant marked `requiresMfa`. The rule is read from the live role set on every request — the same
// reads that give a user their access — so granting `payroll_admin` to an existing user applies on their next request,
// and revoking it lifts the requirement. A required user without a confirmed factor has a RESTRICTED session: the gates
// refuse every route with 403 `MFA_ENROLLMENT_REQUIRED`, and only the `/api/auth/mfa/*` set-up routes (which sit behind
// `requireAuth`, not a gate) still answer.
import { MANDATORY_MFA_ROLE_CODES, MFA_ENROLLMENT_REQUIRED, Role } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../errors.js";
import { platformPrisma } from "../prisma.js";
import { mfaPolicy } from "./policy.js";

/** The role rows that make their holders need a factor — shared by the per-request gate and the "who needs it" reads. */
export const requiresMfaRoleWhere = {
  status: "active",
  OR: [{ requiresMfa: true }, { code: { in: [...MANDATORY_MFA_ROLE_CODES] } }, { basedOn: { in: [...MANDATORY_MFA_ROLE_CODES] } }],
} satisfies Prisma.RoleDefinitionWhereInput;

export type MfaState = { required: boolean; enrolled: boolean };

// The two clients that call these — the tenant one (extended, row-level security) and the plain one — have generic
// delegate methods that are not assignable to each other, so each is read through the one call it is used for.
type FactorReader = {
  mfaFactor: { findFirst(args: { where: { userId: string; confirmedAt: { not: null } }; select: { id: true } }): PromiseLike<{ id: string } | null> };
};
type TenantMfaReader = FactorReader & {
  userRole: { findFirst(args: { where: { userId: string; role: typeof requiresMfaRoleWhere }; select: { id: true } }): PromiseLike<{ id: string } | null> };
};

/** Is a confirmed factor on file? An unconfirmed row (set-up abandoned half way) does not count. */
export const hasConfirmedFactor = async (db: FactorReader, userId: string): Promise<boolean> =>
  (await db.mfaFactor.findFirst({ where: { userId, confirmedAt: { not: null } }, select: { id: true } })) !== null;

/** A tenant user's state: whether a role of theirs needs a factor, and whether they have one. */
export const tenantMfaState = async (db: TenantMfaReader, userId: string): Promise<MfaState> => ({
  required: (await db.userRole.findFirst({ where: { userId, role: requiresMfaRoleWhere }, select: { id: true } })) !== null,
  enrolled: await hasConfirmedFactor(db, userId),
});

/** A platform admin always needs one. Their rows are outside every tenant, so this is the platform client. */
export const platformMfaState = async (userId: string): Promise<MfaState> => ({
  required: true,
  enrolled: await hasConfirmedFactor(platformPrisma, userId),
});

export const isEnrollmentBlocking = (state: MfaState): boolean => mfaPolicy.enforceRequired && state.required && !state.enrolled;

const enrollmentRequired = (): AppError =>
  new AppError(403, MFA_ENROLLMENT_REQUIRED, "Set up two-factor authentication to continue");

/** The gate for a tenant route. Runs inside the tenant transaction the other gates already opened. */
export const assertTenantMfaSatisfied = async (db: TenantMfaReader, userId: string): Promise<void> => {
  if (!mfaPolicy.enforceRequired) return;
  const required = (await db.userRole.findFirst({ where: { userId, role: requiresMfaRoleWhere }, select: { id: true } })) !== null;
  if (required && !(await hasConfirmedFactor(db, userId))) throw enrollmentRequired();
};

/** The gate for a platform route. */
export const assertPlatformMfaSatisfied = async (userId: string, role: string): Promise<void> => {
  if (!mfaPolicy.enforceRequired || role !== Role.PlatformAdmin) return;
  if (!(await hasConfirmedFactor(platformPrisma, userId))) throw enrollmentRequired();
};
