import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ModuleCode, Role, UserStatus, type PermissionKey, type PermissionScope, type Session } from "@hrms/shared";
import { PLATFORM_NAV, TENANT_NAV, visibleNavGroups } from "./nav-config";

function sessionWith(permissions: Partial<Record<PermissionKey, PermissionScope>>, overrides: Partial<Session["user"]> = {}): Session {
  return {
    user: {
      id: "u1",
      name: "Person",
      email: "person@example.test",
      role: Role.Hr,
      status: UserStatus.Active,
      tenantId: "tenant-1",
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

  it("an Auditor (label employee): employee:read at all reaches the directory and the dashboard", () => {
    const session = sessionWith({ "employee:read": "all", "report:view": "all" }, { role: Role.Employee });

    const ids = itemIds(session);
    expect(ids).toContain("employees");
    expect(ids).toContain("dashboard");
    expect(ids).toContain("reports");
  });

  it("a plain Employee: Dashboard, their own notifications, My tasks (spec 46) and Settings (notifications + security), nothing else", () => {
    const session = sessionWith({ "employee:read": "self", "attendance:read": "self" });

    expect(itemIds(session)).toEqual(["ess", "requests", "my-leave", "resignation", "notifications", "tasks", "personal-notifications"]);
    const dashboard = visibleNavGroups(TENANT_NAV, session).flatMap((group) => group.items).find((item) => item.id === "ess");
    expect(dashboard).toMatchObject({ label: "Dashboard", href: "/employee", icon: "layout-dashboard" });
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

  it.each([...TENANT_NAV, ...PLATFORM_NAV].flatMap((group) => group.items).filter((item) => item.built).map((item) => [item.id, item.href]))(
    "%s → %s",
    (_id, href) => {
      expect(routes).toContain(href.split("?")[0]);
    },
  );
});
