import type { EffectiveModuleStatus, TenantModuleDetail } from "@hrms/shared";

const MODULE_STATUS_LABELS: Record<EffectiveModuleStatus, string> = {
  active: "Active",
  expiring: "Expiring",
  grace: "Grace",
  expired: "Expired",
  suspended: "Suspended",
};

/** "Grace · 3 days left" while in grace; the plain label otherwise. */
export function moduleStatusLabel(module: Pick<TenantModuleDetail, "effectiveStatus" | "graceDaysLeft">): string {
  const label = MODULE_STATUS_LABELS[module.effectiveStatus];
  if (module.effectiveStatus !== "grace") return label;
  return `${label} · ${module.graceDaysLeft} ${module.graceDaysLeft === 1 ? "day" : "days"} left`;
}

export const BILLING_BASIS_LABELS = {
  per_employee_month: "Per employee / month",
  flat_month: "Flat / month",
} as const;

// Subscription dates are date-only values stored as UTC midnight, so they are shown and edited in
// UTC — converting to the browser's zone could shift the day.
export function formatSubscriptionDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function toDateInputValue(iso: string): string {
  return iso.slice(0, 10);
}
