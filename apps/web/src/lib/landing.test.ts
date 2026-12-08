import { describe, expect, it } from "vitest";
import { JOINING_FORM_PATH, ModuleCode, Role, UserStatus, type PermissionKey, type PermissionScope, type Session } from "@hrms/shared";
import { defaultLanding, landingAfterSignIn } from "./landing";

function tenantSession(permissions: Partial<Record<PermissionKey, PermissionScope>>, overrides: Partial<Session["user"]> = {}): Session {
  return {
    user: {
      id: "u1",
      name: "Person",
      email: "person@example.test",
      role: Role.Hr,
      status: UserStatus.Active,
      tenantId: "tenant-1",
      owner: false,
      employeeId: "emp-1",
      employeeName: "Person",
      employeeCode: "E-1",
      permissions,
      mfa: { enrolled: true, required: false, enrollmentRequired: false },
      ...overrides,
    },
    tenant: { id: "tenant-1", name: "Acme", slug: "acme", timezone: "Asia/Kolkata" },
    enabledModules: [ModuleCode.CoreHr, ModuleCode.Attendance, ModuleCode.Ess, ModuleCode.Reports],
  };
}

const platformAdmin: Session = {
  ...tenantSession({}, { role: Role.PlatformAdmin, tenantId: null, employeeId: null, employeeName: null, employeeCode: null }),
  tenant: null,
  enabledModules: [],
};
const superAdmin = tenantSession({ "settings:manage": "all", "employee:read": "all", "role:assign": "all" }, { role: Role.TenantAdmin });
const employee = tenantSession({ "employee:read": "self" }, { role: Role.Employee });

describe("landingAfterSignIn — the page after sign-in belongs to the account that signed in", () => {
  it("sends the platform admin to the platform console, not a tenant page left in `next` (the Chrome 403)", () => {
    expect(landingAfterSignIn(platformAdmin, "/settings")).toBe("/admin/tenants");
    expect(landingAfterSignIn(platformAdmin, "/core-hr/employees")).toBe("/admin/tenants");
    expect(landingAfterSignIn(platformAdmin, "/dashboard")).toBe("/admin/tenants");
  });

  it("keeps a platform-console `next` for the platform admin", () => {
    expect(landingAfterSignIn(platformAdmin, "/admin/jobs")).toBe("/admin/jobs");
    expect(landingAfterSignIn(platformAdmin, "/admin/tenants/t-1?tab=modules")).toBe("/admin/tenants/t-1?tab=modules");
  });

  it("never sends a tenant user into the platform console", () => {
    expect(landingAfterSignIn(superAdmin, "/admin/tenants")).toBe("/dashboard");
    expect(landingAfterSignIn(employee, "/admin")).toBe("/employee");
  });

  it("keeps a tenant page the session's permissions open", () => {
    expect(landingAfterSignIn(superAdmin, "/settings")).toBe("/settings");
    expect(landingAfterSignIn(superAdmin, "/settings/notifications")).toBe("/settings/notifications");
    expect(landingAfterSignIn(superAdmin, "/core-hr/employees/e-9")).toBe("/core-hr/employees/e-9");
    expect(landingAfterSignIn(employee, "/notifications")).toBe("/notifications");
  });

  it("refuses a tenant page the session's menu would hide, using the most specific menu entry", () => {
    expect(landingAfterSignIn(employee, "/settings")).toBe("/employee");
    expect(landingAfterSignIn(employee, "/core-hr/employees")).toBe("/employee");
    const auditor = tenantSession({ "audit:read": "all" });
    // /settings is open to an auditor; /settings/notifications needs settings:manage.
    expect(landingAfterSignIn(auditor, "/settings")).toBe("/settings");
    expect(landingAfterSignIn(auditor, "/settings/notifications")).toBe(defaultLanding(auditor));
  });

  it("holds a joiner not yet admitted to what their menu shows", () => {
    const joiner = tenantSession({}, { role: Role.Employee, joining: { state: "pre_joining", joiningDate: null } });
    expect(landingAfterSignIn(joiner, "/notifications")).toBe("/notifications");
    expect(landingAfterSignIn(joiner, "/requests")).toBe(JOINING_FORM_PATH);
    expect(landingAfterSignIn(joiner, "/some/detail/page")).toBe(JOINING_FORM_PATH);
  });

  it("ignores a missing, off-site or signed-out-page `next`", () => {
    expect(landingAfterSignIn(superAdmin, null)).toBe("/dashboard");
    expect(landingAfterSignIn(superAdmin, "")).toBe("/dashboard");
    expect(landingAfterSignIn(superAdmin, "https://evil.example/")).toBe("/dashboard");
    expect(landingAfterSignIn(superAdmin, "//evil.example/settings")).toBe("/dashboard");
    expect(landingAfterSignIn(superAdmin, "/\\evil.example/settings")).toBe("/dashboard");
    expect(landingAfterSignIn(superAdmin, "/login?next=/settings")).toBe("/dashboard");
    expect(landingAfterSignIn(platformAdmin, "/admin/../settings")).toBe("/admin/tenants");
  });
});

describe("landingAfterSignIn — attendance policy pages under Shifts & Policies (spec 50)", () => {
  const policyEditor = tenantSession({ "policy:configure": "all", "attendance:read": "all" }, { role: Role.Hr });
  const rosterOnly = tenantSession({ "attendance:read": "team" }, { role: Role.Manager });

  it("keeps the attendance rules, period and groups pages for a holder of policy:configure", () => {
    expect(landingAfterSignIn(policyEditor, "/attendance/policies/rules")).toBe("/attendance/policies/rules");
    expect(landingAfterSignIn(policyEditor, "/attendance/policies/period")).toBe("/attendance/policies/period");
    expect(landingAfterSignIn(policyEditor, "/attendance/policies/employee-groups")).toBe("/attendance/policies/employee-groups");
  });

  it("refuses those pages to someone whose menu does not show them", () => {
    expect(landingAfterSignIn(rosterOnly, "/attendance/policies/rules")).not.toBe("/attendance/policies/rules");
  });

  it("keeps the Shifts & Policies page for someone who may see its roster", () => {
    expect(landingAfterSignIn(rosterOnly, "/attendance/policies")).toBe("/attendance/policies");
  });
});
