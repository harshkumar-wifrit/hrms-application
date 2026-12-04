import type { NotificationCategory } from "@hrms/shared";

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  security: "Security",
  approval: "Approvals",
  payroll: "Payroll",
  policy: "Policy",
  general: "General",
};

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "just now", "5 min ago", "3 h ago", "2 d ago", and after a week the date — in the tenant's timezone, never the
 * browser's. `now` is a parameter so the wording is testable.
 */
export function formatRelativeTime(iso: string, timeZone: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const elapsed = now.getTime() - then.getTime();

  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)} d ago`;
  return then.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone });
}

/** The badge on the bell: a number up to 99, then "99+". Nothing for zero. */
export function badgeText(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

/**
 * The link to open from a notification, or null. The server only stores paths inside the app, but a link is
 * followed by the browser, so anything that is not a single-slash path is refused here as well.
 */
export function safeAppPath(link: string | null): string | null {
  if (!link) return null;
  return /^\/(?!\/)[^\s]*$/.test(link) ? link : null;
}

/** Where a click on a notification goes: its own link, else the inbox. */
export function destinationOf(link: string | null): string {
  return safeAppPath(link) ?? "/notifications";
}
