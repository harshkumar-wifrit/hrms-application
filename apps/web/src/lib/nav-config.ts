import { JOINING_FORM_PATH, ModuleCode, Role, type ModuleCode as ModuleCodeType, type Session } from "@hrms/shared";
import { hasAny, hasPermission, reachesOthers } from "./access";

// Icons are resolved client-side (see NavList's ICONS map) — a component reference can't cross
// the server/client boundary as a prop, so nav data only carries this string identifier.
export type NavIconName =
  | "layout-dashboard"
  | "circle-user-round"
  | "users"
  | "network"
  | "file-up"
  | "file-text"
  | "calendar-check"
  | "plane"
  | "fingerprint"
  | "clock"
  | "chart-column"
  | "settings"
  | "building-2"
  | "list-checks"
  | "receipt-indian-rupee"
  | "bell"
  | "shield-check"
  | "clipboard-check"
  | "user-plus";

/**
 * The definition-time shape, with the permission check attached (spec 26a). `visibleWhen` is a function,
 * so it can only live here on the server — `visibleNavGroups` below evaluates and strips it before the
 * result ever reaches a Client Component; a function in a prop crossing that boundary is a hard RSC error.
 */
export type NavItemDef = {
  id: string;
  label: string;
  href: string;
  icon: NavIconName;
  visibleWhen: (session: Session) => boolean;
  module?: ModuleCodeType;
  /** Screens not in Increment 1 (or not built yet) render disabled with a "Coming soon" tooltip instead of linking out. */
  built: boolean;
};

export type NavGroupDef = {
  label: string;
  module?: ModuleCodeType;
  items: NavItemDef[];
};

/** What's left once `visibleNavGroups` has resolved `visibleWhen` — serializable, safe to pass to a Client Component. */
export type NavItem = Omit<NavItemDef, "visibleWhen">;

export type NavGroup = {
  label: string;
  module?: ModuleCodeType;
  items: NavItem[];
};

export const TENANT_NAV: NavGroupDef[] = [
  {
    label: "Overview",
    items: [
      { id: "dashboard", label: "Dashboard", href: "/dashboard", icon: "layout-dashboard", visibleWhen: (s) => reachesOthers(s), built: true },
      // Ordinary employees get one "Dashboard" (their own page, /employee); staff keep "My workspace" beside the org Dashboard.
      { id: "ess", label: "Dashboard", href: "/employee", icon: "layout-dashboard", visibleWhen: (s) => !reachesOthers(s), module: ModuleCode.Ess, built: true },
      // The employee workspace needs an employee record: the organization owner (decision OWN-1) is not an employee.
      { id: "ess-staff", label: "My workspace", href: "/employee", icon: "circle-user-round", visibleWhen: (s) => reachesOthers(s) && !!s.user.employeeId, module: ModuleCode.Ess, built: true },
      // Everyone has an inbox (spec 30): it holds only their own notifications, so it needs no permission and no module.
      { id: "requests", label: "Requests", href: "/requests", icon: "list-checks", visibleWhen: () => true, built: true },
      // Spec 48: the employee's own holiday calendar and optional picks (no permission: their own data only).
      { id: "my-leave", label: "Holidays", href: "/ess/leave", icon: "plane", visibleWhen: (s) => !!s.user.employeeId, built: true },
      // Spec 49: the employee's own shift and roster (read only, their own data only).
      { id: "my-roster", label: "My Shift & Roster", href: "/ess/roster", icon: "clock", visibleWhen: (s) => !!s.user.employeeId, built: true },
      { id: "resignation", label: "Resignation", href: "/ess/resignation", icon: "file-text", visibleWhen: (s) => !!s.user.employeeId, built: true },
      { id: "notifications", label: "Notifications", href: "/notifications", icon: "bell", visibleWhen: () => true, built: true },
      // Spec 46: the joiner's own form (before and just after day one), and every module task the user owns (TSK-006).
      { id: "joining", label: "Joining form", href: JOINING_FORM_PATH, icon: "user-plus", visibleWhen: (s) => hasJoiningForm(s), built: true },
      { id: "tasks", label: "My tasks", href: "/tasks", icon: "clipboard-check", visibleWhen: () => true, built: true },
    ],
  },
  {
    label: "My Account",
    items: [
      // The ESS employee's own record (/employee/profile resolves it from the session); staff reach it from "My workspace".
      { id: "my-profile", label: "My Profile", href: "/employee/profile", icon: "circle-user-round", visibleWhen: (s) => !!s.user.employeeId && !reachesOthers(s), built: true },
      { id: "personal-notifications", label: "Personal settings", href: "/account/notifications", icon: "settings", visibleWhen: () => true, built: true },
    ],
  },
  {
    label: "Core HR",
    module: ModuleCode.CoreHr,
    items: [
      {
        id: "employees",
        label: "Employees",
        href: "/core-hr/employees",
        icon: "users",
        visibleWhen: (s) => reachesOthers(s, "employee:read"),
        built: true,
      },
      {
        id: "org",
        label: "Organization",
        href: "/core-hr/org",
        icon: "network",
        visibleWhen: (s) => hasPermission(s, "org:manage"),
        built: true,
      },
      {
        // Spec 36: the expiring list (anyone whose document:view reaches beyond themselves) and, for document:manage,
        // quarantined documents and the document types.
        id: "documents",
        label: "Documents",
        href: "/core-hr/documents",
        icon: "file-text",
        visibleWhen: (s) => reachesOthers(s, "document:view"),
        built: true,
      },
      {
        // Spec 46: joinings to verify, confirm or cancel, with their task bundles.
        id: "onboarding",
        label: "Onboarding",
        href: "/core-hr/onboarding",
        icon: "user-plus",
        visibleWhen: (s) => hasPermission(s, "onboarding:manage"),
        built: true,
      },
      {
        id: "import",
        label: "Bulk import",
        href: "/core-hr/import",
        icon: "file-up",
        visibleWhen: (s) => hasPermission(s, "employee:import"),
        built: true, // spec 41 — the import page is built; `false` rendered it as a disabled "Coming soon" item

      },
      { id: "exits", label: "Exits", href: "/core-hr/exits", icon: "file-text", visibleWhen: (s) => hasPermission(s, "resignation:manage"), built: true },
    ],
  },
  {
    label: "Attendance & Leave",
    module: ModuleCode.Attendance,
    items: [
      {
        id: "attendance",
        label: "Attendance",
        href: "/attendance",
        icon: "calendar-check",
        visibleWhen: (s) => reachesOthers(s, "attendance:read"),
        // No /attendance pages exist yet (specs 16–20 paused, PRD-1): a live link here was a 404, and prefetched on every page.
        built: false,
      },
      { id: "leave", label: "Leave", href: "/leave", icon: "plane", visibleWhen: (s) => hasPermission(s, "leave:approve"), built: false },
      {
        id: "devices",
        label: "Devices & mapping",
        href: "/attendance/devices",
        icon: "fingerprint",
        visibleWhen: (s) => hasPermission(s, "device:map-users"),
        // No /attendance pages exist yet (specs 16–20 paused, PRD-1): a live link here was a 404, and prefetched on every page.
        built: false,
      },
      // Spec 49: Shifts & policies holds the Shifts tab (`shift:manage`) and the Roster (anyone who reads others' attendance, or assigns shifts).
      {
        id: "policies",
        label: "Shifts & policies",
        href: "/attendance/policies",
        icon: "clock",
        visibleWhen: (s) => hasPermission(s, "shift:manage") || reachesOthers(s, "attendance:read") || hasPermission(s, "roster:assign"),
        built: true,
      },
      // Spec 48: holiday calendars per location (`holiday:manage`). Shifts moved to Shifts & policies (spec 49).
      {
        id: "attendance-settings",
        label: "Attendance settings",
        href: "/attendance/settings",
        icon: "settings",
        visibleWhen: (s) => hasPermission(s, "holiday:manage"),
        built: true,
      },
    ],
  },
  {
    label: "Insights",
    module: ModuleCode.Reports,
    items: [
      { id: "reports", label: "Reports", href: "/reports", icon: "chart-column", visibleWhen: (s) => hasPermission(s, "report:view"), built: false },
    ],
  },
  {
    label: "Administration",
    items: [
      { id: "settings", label: "Settings", href: "/settings", icon: "settings", visibleWhen: (s) =>
        hasAny(s, ["settings:manage", "role:assign", "role:manage", "policy:configure", "audit:read", "approval:configure", "onboarding:configure"]), built: true },
      { id: "company-notifications", label: "Company notifications", href: "/settings/notifications", icon: "bell", visibleWhen: (s) => hasPermission(s, "settings:manage"), built: true },
    ],
  },
];

export const PLATFORM_NAV: NavGroupDef[] = [
  {
    label: "Platform",
    items: [
      { id: "tenants", label: "Tenants", href: "/admin/tenants", icon: "building-2", visibleWhen: (s) => s.user.role === Role.PlatformAdmin, built: true },
      {
        id: "admin-devices",
        label: "Devices",
        href: "/admin/devices",
        icon: "fingerprint",
        visibleWhen: (s) => s.user.role === Role.PlatformAdmin,
        built: true,
      },
      {
        id: "admin-jobs",
        label: "Background jobs",
        href: "/admin/jobs",
        icon: "list-checks",
        visibleWhen: (s) => s.user.role === Role.PlatformAdmin,
        built: true,
      },
      {
        id: "admin-security",
        label: "Security",
        href: "/admin/security",
        icon: "shield-check",
        visibleWhen: (s) => s.user.role === Role.PlatformAdmin,
        built: true,
      },
      // Billing is manual-only for the MVP and has no spec in Increment 1 yet — same "not built" treatment as the tenant-side items above.
      {
        id: "invoices",
        label: "Invoices",
        href: "/admin/invoices",
        icon: "receipt-indian-rupee",
        visibleWhen: (s) => s.user.role === Role.PlatformAdmin,
        built: false,
      },
    ],
  },
];

/** Spec 46: a joiner not yet admitted (before day one, or unconfirmed) — the API refuses them everything else. */
export const isPreJoining = (session: Session): boolean => Boolean(session.user.joining && session.user.joining.state !== "full");

/** The form stays reachable while a joining is open; it disappears for everyone else. */
const hasJoiningForm = (session: Session): boolean => isPreJoining(session);

/** The only nav a restricted joiner sees — the same two places the API lets them reach. */
const PRE_JOINING_NAV = new Set(["joining", "notifications"]);

/**
 * Drops modules the tenant hasn't subscribed to and items the session can't see — server-side, before any
 * markup reaches the browser — and strips `visibleWhen` itself on the way out: a function can't cross into
 * a Client Component, and the decision it made is the only thing downstream components need.
 */
export function visibleNavGroups(groups: NavGroupDef[], session: Session): NavGroup[] {
  const enabledModules = session.enabledModules;
  return groups
    .filter((group) => !group.module || enabledModules.includes(group.module))
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => item.visibleWhen(session) && (!item.module || enabledModules.includes(item.module)))
        .filter((item) => !isPreJoining(session) || PRE_JOINING_NAV.has(item.id))
        .map(({ id, label, href, icon, module, built }): NavItem => ({ id, label, href, icon, module, built })),
    }))
    .filter((group) => group.items.length > 0);
}
