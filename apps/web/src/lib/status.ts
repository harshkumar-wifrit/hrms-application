/**
 * Single source of truth mapping a domain status string to its design token.
 * Covers `AttendanceStatus`, `SubStatus`, `DeviceStatus`, `DeviceHealth`, `JobStatus`, `DocumentStatus` and `TenantStatus` —
 * no screen should pick a status colour by hand (see context/features/03-design-system.md).
 */
export type StatusTone = "success" | "warning" | "destructive" | "info";

const STATUS_TONE: Record<string, StatusTone> = {
  // AttendanceStatus
  present: "success",
  late: "warning",
  half_day: "warning",
  absent: "destructive",
  leave: "info",
  holiday: "info",
  weekly_off: "info",
  // SubStatus / UserStatus / EmployeeStatus / DeviceStatus (shared "active")
  active: "success",
  expiring: "warning",
  grace: "warning", // derived-only (never stored) — see deriveModuleStatus in @hrms/shared
  expired: "destructive",
  suspended: "warning",
  inactive: "destructive",
  // UserStatus ("active" is shared above)
  invited: "warning",
  disabled: "destructive",
  // TenantStatus
  trial: "info",
  offboarding: "destructive",
  // DeviceHealth — derived from lastSeenAt, never stored (see deriveDeviceHealth in @hrms/shared)
  online: "success",
  stale: "warning",
  offline: "destructive",
  // JobStatus (background jobs, spec 29): `failed` is "retry scheduled", `dead` is "out of attempts".
  queued: "info",
  running: "info",
  succeeded: "success",
  // DocumentStatus (spec 36): a scan in progress, an available file, one the scan refused.
  pending_scan: "info",
  clean: "success",
  quarantined: "destructive",
  // NotificationDelivery (spec 30): `queued`, `failed` and `dead` are shared with JobStatus above.
  sent: "success",
  failed: "warning",
  dead: "destructive",
  // Approval/request statuses (specs 37 and 40).
  draft: "warning",
  pending: "info",
  waiting: "info",
  approved: "success",
  rejected: "destructive",
  sent_back: "warning",
  withdrawn: "warning",
  cancelled: "warning",
  escalated: "warning",
  locked: "destructive",
  skipped: "warning",
  // Spec 46: joining-form items, joinings and module tasks ("pending" and "cancelled" are shared above).
  not_started: "info",
  submitted: "info",
  verified: "success",
  returned: "warning",
  confirmed: "success",
  open: "info",
  done: "success",
  overdue: "destructive",
};

export function getStatusTone(status: string): StatusTone {
  return STATUS_TONE[status] ?? "warning";
}

const TONE_BADGE_CLASSNAME: Record<StatusTone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  destructive: "bg-danger-soft text-destructive",
  info: "bg-info-soft text-info",
};

export function getStatusBadgeClassName(status: string): string {
  return TONE_BADGE_CLASSNAME[getStatusTone(status)];
}
