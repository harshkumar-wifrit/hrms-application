import {
  INVITABLE_ROLES,
  reasonSchema,
  type InvitableRole,
  type OverrideAllowScope,
  type OverrideEligibility,
  type OverrideMode,
  type PermissionScope,
  type SettingsUser,
  type UserPermissionChange,
  type UserPermissionRow,
} from "@hrms/shared";
/**
 * "UTC+5:30" for a zone at `now`. Daylight saving moves a zone's offset through the year, so the label
 * is for the moment it is read.
 */
export function timeZoneOffsetLabel(timeZone: string, now: Date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" })
      .formatToParts(now)
      .find((p) => p.type === "timeZoneName")?.value;
    if (!part) return "";
    // Runtimes spell a zero offset "GMT" or "GMT+0".
    if (part === "GMT" || /^GMT[+-]0$/.test(part)) return "UTC";
    return part.replace("GMT", "UTC");
  } catch {
    return "";
  }
}

// Chromium lists some zones under their legacy alias (India as "Asia/Calcutta"), which nobody would look
// for and which differs from this app's default, "Asia/Kolkata". Offer the current IANA name instead;
// both resolve to the same zone, so `isValidTimeZone` accepts either.
const MODERN_ZONE_NAMES: Readonly<Record<string, string>> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Europe/Kiev": "Europe/Kyiv",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
};

export type TimeZoneChoice = { value: string; label: string };

/** "Asia/Kolkata (UTC+5:30)". */
export function timeZoneLabel(timeZone: string, now: Date = new Date()): string {
  const offset = timeZoneOffsetLabel(timeZone, now);
  return offset ? `${timeZone} (${offset})` : timeZone;
}

/**
 * Every zone the browser knows, plus "UTC" and the tenant's current value (a stored zone may be an
 * alias the runtime does not list, and the select must still be able to show it).
 */
export function timeZoneChoices(current: string, supported: readonly string[], now: Date = new Date()): TimeZoneChoice[] {
  const values = new Set<string>(["UTC", ...supported.map((zone) => MODERN_ZONE_NAMES[zone] ?? zone)]);
  if (current) values.add(current);
  return [...values].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: timeZoneLabel(value, now) }));
}

export function supportedTimeZones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
  return intl.supportedValuesOf?.("timeZone") ?? [];
}

/** "all" in the Users tab's role filter. */
export const ALL_ROLES = "all";

type SearchableUser = { name: string; email: string; roles: { roleId: string }[]; employee: { code: string } | null };

/** Role filter (a role id: does the person hold it?) plus a case-insensitive search over name, email and linked employee code. */
export function matchesUser(user: SearchableUser, search: string, roleId: string): boolean {
  if (roleId !== ALL_ROLES && !user.roles.some((role) => role.roleId === roleId)) return false;
  const term = search.trim().toLowerCase();
  if (!term) return true;
  return [user.name, user.email, user.employee?.code ?? ""].some((value) => value.toLowerCase().includes(term));
}

/** The roles in a Users list, once each and by name — what the role filter offers. */
export function roleFilterOptions(users: readonly { roles: { roleId: string; roleName: string }[] }[]): { id: string; name: string }[] {
  const byId = new Map<string, string>();
  for (const user of users) for (const role of user.roles) byId.set(role.roleId, role.roleName);
  return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

// ─────────── Role administration (spec 26) ───────────

export const SCOPE_LABELS: Record<PermissionScope, string> = {
  all: "All",
  entity: "Legal entity",
  branch: "Branch",
  department: "Department",
  team: "Team",
  self: "Self",
  masked: "Masked",
  none: "None",
};

export const SCOPE_HINTS: Record<PermissionScope, string> = {
  all: "Everyone in the company",
  entity: "The legal entity the role is assigned to",
  branch: "The branch the role is assigned to",
  department: "The department the role is assigned to",
  team: "Direct and indirect reports",
  self: "Their own record only",
  masked: "A redacted form of the value, until granted in full",
  none: "Not allowed",
};

export type GrantChange = { permission: string; from: PermissionScope; to: PermissionScope };

/**
 * What an edit changes, for the summary shown before saving: every permission whose scope now differs
 * from the saved one, in the order the matrix lists them. A permission missing from either side is `none`.
 */
export function diffGrants(
  saved: Readonly<Record<string, PermissionScope>>,
  edited: Readonly<Record<string, PermissionScope>>,
  order: readonly string[],
): GrantChange[] {
  const changes: GrantChange[] = [];
  for (const permission of order) {
    const from = saved[permission] ?? "none";
    const to = edited[permission] ?? "none";
    if (from !== to) changes.push({ permission, from, to });
  }
  return changes;
}

/** A role's saved scopes read out of the roles matrix: one entry per permission, `none` included. */
export function grantsOfRole(rows: readonly { permission: string; scopes: Record<string, PermissionScope> }[], roleCode: string): Record<string, PermissionScope> {
  return Object.fromEntries(rows.map((row) => [row.permission, row.scopes[roleCode] ?? "none"]));
}

/** "Production" out of "Department · Production" — everything after the first separator, so a name containing " · " survives. */
export function scopeTarget(scope: string): string {
  const separator = scope.indexOf(" · ");
  return separator === -1 ? scope : scope.slice(separator + 3);
}

/** The message to show under the reason box, or undefined when the reason is acceptable. Same rule as the API. */
export function reasonError(reason: string): string | undefined {
  const parsed = reasonSchema.safeParse(reason);
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
}

export type ScopeKind = "entity" | "branch" | "department";

export const SCOPE_KIND_LABELS: Record<ScopeKind, string> = { entity: "Legal entity", branch: "Branch", department: "Department" };

/** The body field the API reads each kind of limit from. */
export const SCOPE_KIND_FIELDS = { entity: "scopeEntityId", branch: "scopeBranchId", department: "scopeDepartmentId" } as const satisfies Record<ScopeKind, string>;

/** "any" in the Audit tab's actor and action selects. */
export const ANY = "any";

export type AuditFilters = {
  actorUserId: string;
  action: string;
  recordType: string;
  recordId: string;
  source: string;
  ip: string;
  from: string;
  to: string;
};

export const NO_AUDIT_FILTERS: AuditFilters = { actorUserId: ANY, action: ANY, recordType: ANY, recordId: "", source: ANY, ip: "", from: "", to: "" };

/** Whether any filter narrows the log — drives "Clear filters" and the empty-state wording. */
export function hasAuditFilters(filters: AuditFilters): boolean {
  return (Object.keys(NO_AUDIT_FILTERS) as (keyof AuditFilters)[]).some((key) => filters[key] !== NO_AUDIT_FILTERS[key]);
}

/** The filters as query parameters; "any" and empty values are left out so the server applies no filter. */
function auditParams(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.actorUserId !== ANY) params.set("actorUserId", filters.actorUserId);
  if (filters.action !== ANY) params.set("action", filters.action);
  if (filters.recordType !== ANY) params.set("recordType", filters.recordType);
  if (filters.recordId.trim()) params.set("recordId", filters.recordId.trim());
  if (filters.source !== ANY) params.set("source", filters.source);
  if (filters.ip.trim()) params.set("ip", filters.ip.trim());
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  return params;
}

/** The audit request for a set of filters and a page. */
export function auditPath(filters: AuditFilters, page: number): string {
  const params = auditParams(filters);
  params.set("page", String(page));
  return `/api/settings/audit?${params.toString()}`;
}

/** The CSV export of the same filters — every matching row, not one page. */
export function auditExportPath(filters: AuditFilters): string {
  const query = auditParams(filters).toString();
  return query ? `/api/settings/audit/export?${query}` : "/api/settings/audit/export";
}

// Fix 09 — what the Users tab offers mirrors what the API allows. These are display rules only: the API decides,
// from the live grants of the roles involved, and a refusal it sends back is shown as usual.

/** Main roles whose standard role manages roles (Tenant Admin → Super Admin). Giving or taking one needs `role:manage`. */
const ROLE_MANAGING_MAIN_ROLES: readonly InvitableRole[] = ["tenant_admin"];

/** The main roles this admin may give, at invite or as a change: all of them with `role:manage`, else none that manage roles. */
export function assignableMainRoles(canManageRoles: boolean): InvitableRole[] {
  return INVITABLE_ROLES.filter((role) => canManageRoles || !ROLE_MANAGING_MAIN_ROLES.includes(role));
}

/**
 * Whether to offer "Disable user" on this row: `settings:manage`, and the server's verdict on this person (`canAdminister`,
 * PLT-004). Someone who administers roles or settings is disabled only by an actor with the authority that would take those
 * roles away (Fix 09). The verdict comes from the API, so the screen never names a role to decide it. Missing means no.
 */
export function canDisableUser(user: Pick<SettingsUser, "canAdminister">, authority: { canManageUsers: boolean }): boolean {
  return authority.canManageUsers && user.canAdminister === true;
}

// ─────────── Individual user permissions (spec 78) ───────────
// Display rules only: the API decides eligibility and authority, and sends both with every read.

export const OVERRIDE_MODE_LABELS: Record<OverrideMode, string> = { inherit: "Inherit", allow: "Allow", deny: "Deny" };

/** What the drawer may offer for a permission: Inherit always, Allow and Deny only where the policy allows them. */
export function overrideModeOptions(eligibility: OverrideEligibility): OverrideMode[] {
  return [
    "inherit",
    ...(eligibility.allow && eligibility.allowScopes.length > 0 ? (["allow"] as const) : []),
    ...(eligibility.deny ? (["deny"] as const) : []),
  ];
}

/** One sentence on what may be set per person, or null when both Allow and Deny are open. */
export function eligibilityNote(eligibility: OverrideEligibility): string | null {
  if (eligibility.lockedReason && !eligibility.allow && !eligibility.deny) return eligibility.lockedReason;
  if (!eligibility.allow && eligibility.deny) return "Can only be removed for one person (Deny), not added.";
  if (eligibility.allow && !eligibility.deny) return "Can only be added for one person (Allow), not removed.";
  return null;
}

/** What the drawer holds for one permission: its mode, and for an Allow the scope and target. */
export type PermissionDraft = { mode: OverrideMode; scope: OverrideAllowScope | null; targetId: string | null };

/** The saved state of a row as a draft: Inherit when there is no override. */
export function savedDraft(row: Pick<UserPermissionRow, "override">): PermissionDraft {
  if (!row.override) return { mode: "inherit", scope: null, targetId: null };
  if (row.override.effect === "deny") return { mode: "deny", scope: null, targetId: null };
  return { mode: "allow", scope: row.override.scope, targetId: row.override.target?.id ?? null };
}

const TARGETED: readonly string[] = ["entity", "branch", "department"];
export const isTargetedAllowScope = (scope: string | null): boolean => scope !== null && TARGETED.includes(scope);

const sameDraft = (a: PermissionDraft, b: PermissionDraft): boolean =>
  a.mode === b.mode && (a.mode !== "allow" || (a.scope === b.scope && (isTargetedAllowScope(a.scope) ? a.targetId === b.targetId : true)));

/** Whether a draft can be saved: an Allow needs a scope, and a targeted scope needs its target. */
export function draftComplete(draft: PermissionDraft): boolean {
  if (draft.mode !== "allow") return true;
  if (!draft.scope) return false;
  return !isTargetedAllowScope(draft.scope) || Boolean(draft.targetId);
}

/** The changes a save sends: every edited permission whose draft differs from what is saved, in the order given. */
export function permissionChanges(
  rows: readonly Pick<UserPermissionRow, "permission" | "override">[],
  edits: Readonly<Record<string, PermissionDraft>>,
): UserPermissionChange[] {
  const changes: UserPermissionChange[] = [];
  for (const row of rows) {
    const edited = edits[row.permission];
    if (!edited || sameDraft(edited, savedDraft(row))) continue;
    changes.push({
      permission: row.permission,
      mode: edited.mode,
      scope: edited.mode === "allow" ? edited.scope : null,
      targetId: edited.mode === "allow" && isTargetedAllowScope(edited.scope) ? edited.targetId : null,
    });
  }
  return changes;
}

/**
 * What the effective scope will read after saving this draft — a preview for the drawer, never authority. A Deny is
 * None; Inherit is what the roles give; an Allow adds its scope to the inherited one ("Self + Branch").
 */
export function previewScope(inherited: PermissionScope, draft: PermissionDraft): string {
  if (draft.mode === "deny") return SCOPE_LABELS.none;
  if (draft.mode === "inherit" || !draft.scope) return SCOPE_LABELS[inherited];
  if (inherited === "none" || inherited === draft.scope) return SCOPE_LABELS[draft.scope];
  if (inherited === "all") return SCOPE_LABELS.all;
  return `${SCOPE_LABELS[inherited]} + ${SCOPE_LABELS[draft.scope]}`;
}

/** Case-insensitive search over the key and its description. */
export function matchesPermission(row: Pick<UserPermissionRow, "permission" | "description">, search: string): boolean {
  const term = search.trim().toLowerCase();
  if (!term) return true;
  return row.permission.toLowerCase().includes(term) || row.description.toLowerCase().includes(term);
}

/** "Allow · Branch · Pune Office", "Deny", "Inherit" — how a draft reads in the review step and history. */
export function describeDraft(draft: Pick<PermissionDraft, "mode" | "scope">, targetName?: string | null): string {
  if (draft.mode !== "allow") return OVERRIDE_MODE_LABELS[draft.mode];
  const scope = draft.scope ? SCOPE_LABELS[draft.scope] : "?";
  return targetName ? `Allow · ${scope} · ${targetName}` : `Allow · ${scope}`;
}
