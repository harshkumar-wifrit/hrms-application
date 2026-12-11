import { JOINING_FORM_PATH, ModuleCode, Role, type ModuleCode as ModuleCodeType, type Session } from "@hrms/shared";
import { hasAny, hasPermission, reachesOthers } from "./access";
import { ADMIN_DEVICES_ENABLED } from "./platform-features";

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
  /** Absent for a collapsible parent (`children`), which opens nothing itself. */
  href?: string;
  icon: NavIconName;
  visibleWhen: (session: Session) => boolean;
  module?: ModuleCodeType;
  /** Screens not in Increment 1 (or not built yet) render disabled with a "Coming soon" tooltip instead of linking out. */
  built: boolean;
  /** Shows a "Coming Soon" badge beside a disabled (`built: false`) item. */
  comingSoonBadge?: boolean;
  /** Links under a collapsible parent. A parent with no visible child is dropped. */
  children?: NavItemDef[];
};

export type NavGroupDef = {
  label: string;
  module?: ModuleCodeType;
  items: NavItemDef[];
};

/** What's left once `visibleNavGroups` has resolved `visibleWhen` — serializable, safe to pass to a Client Component. */
export type NavItem = Omit<NavItemDef, "visibleWhen" | "children"> & { children?: NavItem[] };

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
      { id: "my-leave", label: "My leave", href: "/ess/leave", icon: "plane", visibleWhen: (s) => !!s.user.employeeId, built: true },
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
      { id: "my-attendance", label: "My Attendance", href: "/attendance/my", icon: "clock", visibleWhen: (s) => !s.user.owner && !!s.user.employeeId && hasPermission(s, "attendance:check-in"), built: true },
      { id: "attendance-history", label: "Attendance history", href: "/ess/attendance", icon: "calendar-check", visibleWhen: (s) => !s.user.owner && !!s.user.employeeId && hasAny(s, ["attendance:read", "attendance:check-in"]), built: true },
      {
        id: "attendance",
        label: "Attendance",
        href: "/attendance",
        icon: "calendar-check",
        visibleWhen: (s) => reachesOthers(s, "attendance:read"),
        built: true,
      },
      { id: "punch-review", label: "Punch review", href: "/attendance/review", icon: "calendar-check", visibleWhen: (s) => hasPermission(s, "attendance:approve"), built: true },
      { id: "attendance-lock", label: "Attendance lock", href: "/attendance/lock", icon: "calendar-check", visibleWhen: (s) => hasPermission(s, "attendance:lock"), built: true },
      { id: "locked-attendance", label: "Locked attendance", href: "/attendance/locked", icon: "calendar-check", visibleWhen: (s) => hasPermission(s, "attendance:read-locked"), built: true },
      { id: "leave-balances", label: "Leave balances", href: "/attendance/leave-balances", icon: "plane", visibleWhen: (s) => reachesOthers(s, "leave:read"), built: true },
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
      // Spec 49/50: Shifts & Policies is a collapsible group. Its links follow each screen's own permission.
      {
        id: "policies",
        label: "Shifts & Policies",
        icon: "clock",
        visibleWhen: () => true,
        built: true,
        children: [
          { id: "shift-master", label: "Shift Master", href: "/attendance/policies?tab=shifts", icon: "clock", visibleWhen: (s) => hasPermission(s, "shift:manage"), built: true },
          { id: "roster", label: "Roster", href: "/attendance/policies?tab=roster", icon: "clock", visibleWhen: (s) => reachesOthers(s, "attendance:read"), built: true },
          { id: "attendance-rules", label: "Attendance Rules", href: "/attendance/policies/rules", icon: "clock", visibleWhen: (s) => hasPermission(s, "policy:configure"), built: true },
          { id: "attendance-period", label: "Attendance Period", href: "/attendance/policies/period", icon: "clock", visibleWhen: (s) => hasPermission(s, "policy:configure"), built: true },
          { id: "regularization-rules", label: "Regularization Rules", href: "/attendance/policies/regularization", icon: "clock", visibleWhen: (s) => hasPermission(s, "policy:configure"), built: true },
          { id: "employee-groups", label: "Employee Groups", href: "/attendance/policies/employee-groups", icon: "clock", visibleWhen: (s) => hasPermission(s, "policy:configure"), built: true },
        ],
      },
      // Spec 48: holiday calendars per location (`holiday:manage`). Shifts moved to Shifts & policies (spec 49).
      {
        id: "attendance-settings",
        label: "Attendance settings",
        href: "/attendance/settings",
        icon: "settings",
        visibleWhen: (s) => hasPermission(s, "holiday:manage") || hasPermission(s, "settings:manage"),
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
        // Temporarily disabled platform-wide: flip ADMIN_DEVICES_ENABLED in lib/platform-features.ts to re-enable.
        built: ADMIN_DEVICES_ENABLED,
        comingSoonBadge: !ADMIN_DEVICES_ENABLED,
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
  const isVisible = (item: NavItemDef): boolean => item.visibleWhen(session) && (!item.module || enabledModules.includes(item.module));
  const toNavItem = (item: NavItemDef): NavItem => {
    const { id, label, href, icon, module, built, comingSoonBadge, children } = item;
    const visibleChildren = children?.filter(isVisible).map(toNavItem);
    return {
      id, label, href, icon, module, built, ...(comingSoonBadge ? { comingSoonBadge } : {}),
      ...(visibleChildren ? { children: visibleChildren } : {}),
    };
  };
  return groups
    .filter((group) => !group.module || enabledModules.includes(group.module))
    .map((group) => ({
      ...group,
      items: group.items
        .filter(isVisible)
        .filter((item) => !isPreJoining(session) || PRE_JOINING_NAV.has(item.id))
        .map(toNavItem)
        .filter((item) => !item.children || item.children.length > 0),
    }))
    .filter((group) => group.items.length > 0);
}

/**
 * Whether My Attendance comes off the sidebar once the API has answered `/api/attendance/me/eligibility` (spec 51).
 * Only an unavailable answer that is not "no policy yet" or no answer at all (the API refused or failed; the page shows its
 * own state) hides it. Web clock-in being off does not hide it: the person's own history stays available. A company that has not published attendance rules yet (`policy_not_configured`) keeps the item: the page
 * says "Attendance is not configured yet" (spec 51 §"end-policy pass"). Hiding it made every employee-linked user of such a
 * company (HR, delegated Super Admin, employee alike) lose the menu with no explanation.
 */
export function hidesMyAttendance(eligibility: { available: boolean; reason: string | null; webPunchEnabled?: boolean } | null): boolean {
  if (!eligibility) return true;
  return !eligibility.available && eligibility.reason !== "policy_not_configured";
}

/**
 * Drops one top-level item after the session-only decision, for a check only the API can make (spec 51: web attendance
 * depends on the attendance policy). A group left with no item is dropped too, so no heading is shown over nothing.
 */
export function withoutNavItem(groups: NavGroup[], id: string): NavGroup[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => item.id !== id) }))
    .filter((group) => group.items.length > 0);
}
