import { MANDATORY_MFA_ROLE_CODES } from "@hrms/shared";

/** Roles PLT-002 itself makes require a second factor: `super_admin`, `payroll_admin`, and any role cloned from one. They cannot be un-required. */
export const isMfaMandatoryRole = (role: { code: string; basedOn: string | null }): boolean =>
  MANDATORY_MFA_ROLE_CODES.includes(role.code) || (role.basedOn !== null && MANDATORY_MFA_ROLE_CODES.includes(role.basedOn));
