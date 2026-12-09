import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ModuleCode, Role, UserStatus, type PermissionKey, type PermissionScope, type Session } from "@hrms/shared";
import { PLATFORM_NAV, TENANT_NAV, visibleNavGroups, withoutNavItem, hidesMyAttendance, type NavGroup } from "./nav-config";

function sessionWith(permissions: Partial<Record<PermissionKey, PermissionScope>>, overrides: Partial<Session["user"]> = {}): Session {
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

const itemIds = (session: Session) => visibleNavGroups(TENANT_NAV, session).flatMap((group) => group.items.map((item) => item.id));

describe("visibleNavGroups — gated on permissions, not the primary role (spec 26a)", () => {
  it("an Organization Admin (label hr): no employee:read, but org:manage opens Organization", () => {
    const session = sessionWith({ "org:manage": "all", "role:assign": "all" }, { role: Role.Hr });

    const ids = itemIds(session);
    expect(ids).toContain("org");
    expect(ids).toContain("settings");
    expect(ids).toContain("dashboard"); // org:manage and role:assign both reach wider than self
    expect(ids).toContain("ess-staff"); // staff keep "My workspace" beside the org Dashboard, never two "Dashboard" entries
    expect(ids).not.toContain("ess");
    expect(ids).not.toContain("employees");
  });

  it("spec 48: holiday:manage opens Attendance settings; nobody else sees it", () => {
    expect(itemIds(sessionWith({ "holiday:manage": "all" }))).toContain("attendance-settings");
    expect(itemIds(sessionWith({ "employee:read": "self", "attendance:read": "all" }))).not.toContain("attendance-settings");
  });

  it("spec 49: shift:manage no longer opens Attendance settings; Shifts & Policies opens for shift:manage, or for those who read others' attendance", () => {
    expect(itemIds(sessionWith({ "shift:manage": "all" }))).not.toContain("attendance-settings");
    expect(itemIds(sessionWith({ "shift:manage": "all" }))).toContain("policies");
    expect(itemIds(sessionWith({ "attendance:read": "team" }))).toContain("policies");
    expect(itemIds(sessionWith({ "attendance:read": "self" }))).not.toContain("policies");
  });

  it("spec 49/50: the Roster has no top-level item; it is a child under Shifts & Policies that needs attendance:read beyond self", () => {
    expect(itemIds(sessionWith({ "attendance:read": "team", "roster:assign": "all", "shift:manage": "all" }))).not.toContain("roster");
    const nav = TENANT_NAV.flatMap((group) => group.items);
    expect(nav.find((item) => item.id === "policies")).toMatchObject({ label: "Shifts & Policies", built: true });
    expect(nav.find((item) => item.id === "policies")?.href).toBeUndefined();
    const roster = (session: Session) => visibleNavGroups(TENANT_NAV, session).flatMap((g) => g.items).find((item) => item.id === "policies")?.children?.find((c) => c.id === "roster");
    expect(roster(sessionWith({ "attendance:read": "team" }))).toMatchObject({ label: "Roster", href: "/attendance/policies?tab=roster" });
    expect(roster(sessionWith({ "roster:assign": "all" }))).toBeUndefined();
    // The contract: reading the roster needs attendance:read, so assign alone opens neither the group nor the Roster (role or individual grant alike).
    expect(itemIds(sessionWith({ "roster:assign": "all" }))).not.toContain("policies");
  });

  it("spec 50: Shifts & Policies lists its five children only where each screen's permission allows", () => {
    const childIds = (session: Session) =>
      visibleNavGroups(TENANT_NAV, session).flatMap((g) => g.items).find((item) => item.id === "policies")?.children?.map((c) => c.id) ?? [];
    expect(childIds(sessionWith({ "shift:manage": "all", "policy:configure": "all", "attendance:read": "all" }))).toEqual([
      "shift-master", "roster", "attendance-rules", "attendance-period", "regularization-rules", "employee-groups",
    ]);
    expect(childIds(sessionWith({ "policy:configure": "all" }))).toEqual(["attendance-rules", "attendance-period", "regularization-rules", "employee-groups"]);
    expect(childIds(sessionWith({ "attendance:read": "team" }))).toEqual(["roster"]);
    expect(itemIds(sessionWith({ "attendance:read": "self" }))).not.toContain("policies");
  });

  it("spec 50: the attendance policy pages sit under Shifts & Policies, not under Settings", () => {
    const children = TENANT_NAV.flatMap((group) => group.items).find((item) => item.id === "policies")?.children ?? [];
    expect(children.map((child) => child.href)).toEqual([
      "/attendance/policies?tab=shifts",
      "/attendance/policies?tab=roster",
      "/attendance/policies/rules",
      "/attendance/policies/period",
      "/attendance/policies/regularization",
      "/attendance/policies/employee-groups",
    ]);
  });

  it("an Auditor (label employee): employee:read at all reaches the directory and the dashboard", () => {
    const session = sessionWith({ "employee:read": "all", "report:view": "all" }, { role: Role.Employee });

    const ids = itemIds(session);
    expect(ids).toContain("employees");
    expect(ids).toContain("dashboard");
    expect(ids).toContain("reports");
  });

  it("a plain Employee: Dashboard, their own notifications, My tasks (spec 46) and Settings (notifications + security), nothing else", () => {
    const session = sessionWith({ "employee:read": "self", "attendance:read": "self" });

    expect(itemIds(session)).toEqual(["ess", "requests", "my-leave", "my-roster", "resignation", "notifications", "tasks", "my-profile", "personal-notifications", "attendance-history"]);
    const dashboard = visibleNavGroups(TENANT_NAV, session).flatMap((group) => group.items).find((item) => item.id === "ess");
    expect(dashboard).toMatchObject({ label: "Dashboard", href: "/employee", icon: "layout-dashboard" });
  });

  it("My Profile sits in My Account just above Personal settings, for an ESS employee with a record only", () => {
    const employee = sessionWith({ "employee:read": "self" });
    const account = visibleNavGroups(TENANT_NAV, employee).find((group) => group.label === "My Account");
    expect(account?.items.map((item) => item.id)).toEqual(["my-profile", "personal-notifications"]);
    expect(account?.items[0]).toMatchObject({ label: "My Profile", href: "/employee/profile", icon: "circle-user-round", built: true });
    expect(itemIds(sessionWith({ "employee:read": "self" }, { employeeId: null }))).not.toContain("my-profile");
    expect(itemIds(sessionWith({ "employee:read": "all" }))).not.toContain("my-profile");
    expect(itemIds(sessionWith({ "employee:read": "team" }, { role: Role.Manager }))).not.toContain("my-profile");
  });

  it("personal settings are open to every role, while administration needs a relevant grant", () => {
    expect(itemIds(sessionWith({}))).toContain("personal-notifications");
    expect(itemIds(sessionWith({}))).not.toContain("settings");
    expect(itemIds(sessionWith({ "employee:read": "team", "leave:approve": "team" }, { role: Role.Manager }))).not.toContain("settings");
    expect(itemIds(sessionWith({ "employee:read": "all", "audit:read": "all" }, { role: Role.Employee }))).toContain("settings");
    expect(itemIds(sessionWith({}))).not.toContain("company-notifications");
    expect(itemIds(sessionWith({ "settings:manage": "all" }))).toContain("company-notifications");
  });

  it("everyone has a notifications inbox (spec 30), even a user whose roles grant nothing at all", () => {
    expect(itemIds(sessionWith({}))).toContain("notifications");
  });

  it("still drops a group whose module the tenant hasn't enabled, even with the permission for it", () => {
    const session = sessionWith({ "employee:read": "all", "report:view": "all" });
    const withReports = itemIds(session);
    expect(withReports).toContain("reports");

    const noReportsModule: Session = { ...session, enabledModules: [ModuleCode.CoreHr, ModuleCode.Ess] };
    expect(itemIds(noReportsModule)).not.toContain("reports");
  });

  it("the platform nav is gated on the platform/tenant split, not a permission", () => {
    const platformSession = sessionWith({}, { role: Role.PlatformAdmin, tenantId: null });
    const ids = visibleNavGroups(PLATFORM_NAV, platformSession).flatMap((group) => group.items.map((item) => item.id));
    expect(ids).toEqual(["tenants", "admin-devices", "admin-jobs", "admin-security", "invoices"]);

    const tenantSession = sessionWith({ "settings:manage": "all" });
    expect(visibleNavGroups(PLATFORM_NAV, tenantSession)).toEqual([]);
  });
});

describe("Documents (spec 36)", () => {
  it("opens for a document:view that reaches beyond the user's own record", () => {
    expect(itemIds(sessionWith({ "document:view": "all" }))).toContain("documents");
    expect(itemIds(sessionWith({ "document:view": "department" }))).toContain("documents");
  });

  it("is not offered to an employee, whose own documents live on their record, nor to a manager without the grant", () => {
    expect(itemIds(sessionWith({ "document:view": "self", "document:upload": "self" }))).not.toContain("documents");
    expect(itemIds(sessionWith({ "employee:read": "team" }, { role: Role.Manager }))).not.toContain("documents");
  });
});

describe("Bulk import (spec 41, PLT-009)", () => {
  const importItem = (session: Session) =>
    visibleNavGroups(TENANT_NAV, session).flatMap((group) => group.items).find((item) => item.id === "import");

  it("is a working link for a holder of employee:import, not a disabled 'Coming soon' item", () => {
    const item = importItem(sessionWith({ "employee:read": "all", "employee:import": "all" }));
    expect(item).toMatchObject({ href: "/core-hr/import", built: true });
  });

  it("is not offered without employee:import", () => {
    expect(importItem(sessionWith({ "employee:read": "all" }))).toBeUndefined();
  });
});

// Spec 46: the nav mirrors the API's pre-joining restriction — the joining form and the inbox, nothing else.
describe("visibleNavGroups — pre-joining (spec 46)", () => {
  it("a joiner before day one sees only the joining form and notifications", () => {
    const session = sessionWith({ "employee:read": "self", "document:upload": "self" }, { role: Role.Employee, joining: { state: "pre_joining", joiningDate: "2026-12-10" } });
    expect(itemIds(session).sort()).toEqual(["joining", "notifications"]);
  });

  it("an unconfirmed joiner after the date is still restricted", () => {
    const session = sessionWith({ "employee:read": "self" }, { role: Role.Employee, joining: { state: "awaiting_confirmation", joiningDate: "2026-11-01" } });
    expect(itemIds(session).sort()).toEqual(["joining", "notifications"]);
  });

  it("everyone else gets My tasks and no joining form; Onboarding follows onboarding:manage", () => {
    const hr = sessionWith({ "employee:read": "all", "onboarding:manage": "all" });
    expect(itemIds(hr)).toEqual(expect.arrayContaining(["tasks", "onboarding"]));
    expect(itemIds(hr)).not.toContain("joining");
    const manager = sessionWith({ "employee:read": "team" }, { role: Role.Manager });
    expect(itemIds(manager)).toContain("tasks");
    expect(itemIds(manager)).not.toContain("onboarding");
  });
});

// A `built` item is a live <Link>: clicking it must reach a page, and production prefetches it on every page view.
// /attendance and /attendance/devices were once marked built with no page behind them — a 404 on every prefetch.
describe("nav items marked built have a page", () => {
  const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "app");
  const routes = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.name === "page.tsx") {
        // Route groups such as (dashboard) are not part of the URL.
        const segments = relative(appDir, dir).split(sep).filter((segment) => segment && !/^\(.*\)$/.test(segment));
        routes.add(`/${segments.join("/")}`);
      }
    }
  };
  walk(appDir);

  // A collapsible parent has no href of its own; its children are the links and are checked here.
  const linkDefs = [...TENANT_NAV, ...PLATFORM_NAV].flatMap((group) => group.items).flatMap((item) => [item, ...(item.children ?? [])]);
  it.each(linkDefs.flatMap((item) => (item.built && item.href ? [[item.id, item.href] as const] : [])))(
    "%s → %s",
    (_id, href) => {
      expect(routes).toContain(href.split("?")[0]);
    },
  );
});

describe("organization owner (decision OWN-1)", () => {
  // What `/me` sends for the owner: every non-personal permission at `all`, and no employee identity.
  const ownerPermissions: Partial<Record<PermissionKey, PermissionScope>> = {
    "employee:read": "all", "employee:write": "all", "org:manage": "all", "settings:manage": "all", "role:manage": "all", "role:assign": "all",
    "shift:manage": "all", "roster:assign": "all", "attendance:read": "all", "attendance:lock": "all", "holiday:manage": "all", "resignation:manage": "all", "audit:read": "all",
    "document:view": "all", "onboarding:manage": "all", "approval:configure": "all",
  };
  const owner = sessionWith(ownerPermissions, { role: Role.TenantAdmin, owner: true, employeeId: null, employeeName: null, employeeCode: null, name: "Rajiv Bansal" });

  it("gets the administration screens and none of the personal employee ones", () => {
    const ids = itemIds(owner);
    for (const id of ["employees", "org", "settings", "attendance-lock"]) expect(ids).toContain(id);
    for (const id of ["ess-staff", "my-leave", "my-roster", "resignation", "my-profile"]) expect(ids).not.toContain(id);
  });

  it("an HR Admin who is an employee keeps their personal employee screens", () => {
    const ids = itemIds(sessionWith({ "employee:read": "all", "employee:write": "all", "roster:assign": "all" }, { role: Role.Hr }));
    for (const id of ["my-leave", "my-roster", "resignation"]) expect(ids).toContain(id);
  });
});

describe("withoutNavItem (spec 51: My Attendance hidden when the policy turns web punch off)", () => {
  const groups: NavGroup[] = [
    { label: "Overview", items: [{ id: "dashboard", label: "Dashboard", href: "/employee", icon: "layout-dashboard" as const, built: true }] },
    { label: "Attendance & Leave", items: [{ id: "my-attendance", label: "My Attendance", href: "/attendance/my", icon: "clock" as const, built: true }] },
  ];
  it("removes the item and a group it leaves empty, so no heading is shown over nothing", () => {
    expect(withoutNavItem(groups, "my-attendance").map((group) => group.label)).toEqual(["Overview"]);
  });
  it("keeps a group that still has other items, and leaves the input untouched", () => {
    const withHolidays: NavGroup[] = [groups[0]!, { ...groups[1]!, items: [...groups[1]!.items, { id: "holidays", label: "Holidays", href: "/holidays", icon: "clock" as const, built: true }] }];
    expect(withoutNavItem(withHolidays, "my-attendance")[1]!.items.map((item) => item.id)).toEqual(["holidays"]);
    expect(withHolidays[1]!.items).toHaveLength(2);
  });
});

describe("hidesMyAttendance (My Attendance stays when the company has not published attendance rules)", () => {
  it("keeps the item when no attendance policy is configured, so the page can explain it", () => {
    expect(hidesMyAttendance({ available: false, reason: "policy_not_configured" })).toBe(false);
  });
  it("keeps the item when web attendance is available", () => {
    expect(hidesMyAttendance({ available: true, reason: null })).toBe(false);
  });
  it("keeps it when the published policy turns web punch off: history stays, only clock-in is withdrawn", () => {
    expect(hidesMyAttendance({ available: true, reason: null, webPunchEnabled: false })).toBe(false);
  });
  it("hides it when the API refused or did not answer", () => {
    expect(hidesMyAttendance(null)).toBe(true);
  });
});
