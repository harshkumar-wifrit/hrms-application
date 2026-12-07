import { z } from "zod";
import { Role } from "./enums.ts";
import type { EffectiveModuleStatus, ModuleCode, UserStatus } from "./enums.ts";
import { optionalId, optionalText, reasonSchema } from "./common.ts";

// ─────────── Tenant settings (spec 14) ───────────

// platform_admin is a platform account, never created or assigned from inside a tenant.
export const INVITABLE_ROLES = [Role.TenantAdmin, Role.Hr, Role.Manager, Role.Employee] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  platform_admin: "Platform Admin",
  tenant_admin: "Tenant Admin",
  hr: "HR",
  manager: "Manager",
  employee: "Employee",
};

// `Intl` rejects a name it doesn't know, so this accepts every real IANA zone (and its aliases)
// without shipping a list that would drift from the runtime's tz database.
export const isValidTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Email must be 254 characters or fewer")
  .nullish()
  .transform((value) => (value ? value : null))
  .refine((value) => value === null || z.email().safeParse(value).success, { message: "Enter a valid email address" });

export const updateCompanySchema = z.object({
  name: z.string().trim().min(2, "Enter the company name").max(200, "Name must be 200 characters or fewer"),
  timezone: z.string().trim().min(1, "Choose a timezone").refine(isValidTimeZone, { message: "Choose a valid timezone" }),
  address: optionalText(500, "Address must be 500 characters or fewer"),
  contactEmail: optionalEmail,
  contactPhone: optionalText(30, "Phone must be 30 characters or fewer"),
});

export type UpdateCompanyInput = z.infer<typeof updateCompanySchema>;
/** What the company form holds before parsing. */
export type CompanyFormInput = z.input<typeof updateCompanySchema>;

export type CompanySettings = {
  name: string;
  slug: string;
  timezone: string;
  address: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  /** Active legal entities. Shown read-only here; they are managed under Core HR → Organization. */
  legalEntityCount: number;
};

export type CompanySettingsResponse = { company: CompanySettings };

export const inviteUserSchema = z.object({
  name: z.string().trim().min(1, "Enter the person's name").max(200, "Name must be 200 characters or fewer"),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Enter an email address")
    .max(254, "Email must be 254 characters or fewer")
    .email("Enter a valid email address"),
  role: z.enum(INVITABLE_ROLES, { message: "Choose a role" }),
  employeeId: optionalId,
});

export type InviteUserInput = z.infer<typeof inviteUserSchema>;
export type InviteUserFormInput = z.input<typeof inviteUserSchema>;

export const changeUserRoleSchema = z.object({
  role: z.enum(INVITABLE_ROLES, { message: "Choose a role" }),
  reason: reasonSchema,
});

export type ChangeUserRoleInput = z.infer<typeof changeUserRoleSchema>;

/** One role a user holds, as a chip on the Users tab. `scope` names the part of the company it is limited to. */
export type UserRoleChip = {
  id: string;
  roleId: string;
  roleCode: string;
  roleName: string;
  /** e.g. "Department · Production"; null when the role is not limited to part of the company. */
  scope: string | null;
};

export type SettingsUser = {
  id: string;
  /** The linked employee's name when there is one, else the name given at invite, else the email. */
  name: string;
  email: string;
  /** The primary role: home page and label. What the user may do is `roles`. */
  role: Role;
  status: UserStatus;
  employee: { id: string; code: string; name: string } | null;
  /** ISO timestamp, or null if they have never signed in. */
  lastSignIn: string | null;
  /** Every role the user holds (spec 26). */
  roles: UserRoleChip[];
  /** Has a second factor on (spec 32). Only the users list fills it. */
  mfaEnrolled?: boolean;
  /**
   * May the viewer change this person's roles, permissions, sessions and sign-in (PLT-004: a protected administrator needs
   * authority over them). Only the users list fills it; the API refuses the write whatever the screen shows.
   */
  canAdminister?: boolean;
};

export type SettingsUsersResponse = { items: SettingsUser[] };
export type SettingsUserResponse = { item: SettingsUser };

/** A tenant's own view of one subscription — deliberately without plan or price (billing is off-platform). */
export type SubscriptionModule = {
  moduleCode: ModuleCode;
  moduleName: string;
  effectiveStatus: EffectiveModuleStatus;
  graceDaysLeft: number;
  endsAt: string;
  seatLimit: number | null;
  seatsUsed: number;
};

export type SubscriptionResponse = { modules: SubscriptionModule[] };
