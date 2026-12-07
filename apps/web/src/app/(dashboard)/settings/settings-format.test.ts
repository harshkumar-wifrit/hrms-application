import { describe, expect, it } from "vitest";
import {
  describeDraft as describeOverrideDraft,
  draftComplete,
  eligibilityNote,
  matchesPermission,
  overrideModeOptions,
  permissionChanges,
  previewScope,
  savedDraft,
  ALL_ROLES,
  assignableMainRoles,
  canDisableUser,
  auditExportPath,
  auditPath,
  hasAuditFilters,
  NO_AUDIT_FILTERS,
  diffGrants,
  grantsOfRole,
  matchesUser,
  reasonError,
  roleFilterOptions,
  scopeTarget,
  SCOPE_KIND_FIELDS,
  timeZoneChoices,
  timeZoneLabel,
  timeZoneOffsetLabel,
} from "./settings-format";

const WINTER = new Date("2026-01-15T12:00:00Z");
const SUMMER = new Date("2026-07-15T12:00:00Z");

describe("timeZoneOffsetLabel", () => {
  it("shows half-hour offsets", () => {
    expect(timeZoneOffsetLabel("Asia/Kolkata", WINTER)).toBe("UTC+5:30");
  });

  it("shows whole-hour offsets without minutes", () => {
    expect(timeZoneOffsetLabel("Asia/Dubai", WINTER)).toBe("UTC+4");
  });

  it("calls zero offset plain UTC", () => {
    expect(timeZoneOffsetLabel("UTC", WINTER)).toBe("UTC");
  });

  it("follows daylight saving for the date asked about", () => {
    expect(timeZoneOffsetLabel("America/New_York", WINTER)).toBe("UTC-5");
    expect(timeZoneOffsetLabel("America/New_York", SUMMER)).toBe("UTC-4");
  });

  it("is empty for a zone the runtime rejects instead of throwing", () => {
    expect(timeZoneOffsetLabel("Not/AZone", WINTER)).toBe("");
  });
});

describe("timeZoneLabel", () => {
  it("joins the name and offset", () => {
    expect(timeZoneLabel("Asia/Kolkata", WINTER)).toBe("Asia/Kolkata (UTC+5:30)");
  });

  it("falls back to the bare name when there is no offset to show", () => {
    expect(timeZoneLabel("Not/AZone", WINTER)).toBe("Not/AZone");
  });
});

describe("timeZoneChoices", () => {
  it("always includes UTC and the current zone, even if the runtime does not list it", () => {
    const choices = timeZoneChoices("Asia/Calcutta", ["Asia/Kolkata"], WINTER).map((c) => c.value);
    expect(choices).toContain("UTC");
    expect(choices).toContain("Asia/Calcutta");
    expect(choices).toContain("Asia/Kolkata");
  });

  it("offers Asia/Kolkata even when the runtime only lists its legacy alias Asia/Calcutta", () => {
    const values = timeZoneChoices("Asia/Dubai", ["Asia/Calcutta", "Asia/Dubai"], WINTER).map((c) => c.value);
    expect(values).toContain("Asia/Kolkata");
    expect(values).not.toContain("Asia/Calcutta");
  });

  it("keeps a stored legacy name selectable so the select can still show it", () => {
    const values = timeZoneChoices("Asia/Calcutta", ["Asia/Calcutta"], WINTER).map((c) => c.value);
    expect(values).toContain("Asia/Calcutta");
    expect(values).toContain("Asia/Kolkata");
  });

  it("does not list a zone twice and is sorted", () => {
    const values = timeZoneChoices("Asia/Kolkata", ["Asia/Kolkata", "Asia/Dubai"], WINTER).map((c) => c.value);
    expect(values).toEqual(["Asia/Dubai", "Asia/Kolkata", "UTC"]);
  });
});

describe("matchesUser", () => {
  const priya = { name: "Priya Sharma", email: "priya@acme.in", roles: [{ roleId: "r-hr" }, { roleId: "r-dh" }], employee: { code: "ACM-0011" } };
  const accountant = { name: "Ext Accountant", email: "acct@firm.in", roles: [{ roleId: "r-mgr" }], employee: null };

  it("matches everything when nothing is filtered", () => {
    expect(matchesUser(priya, "", ALL_ROLES)).toBe(true);
    expect(matchesUser(accountant, "  ", ALL_ROLES)).toBe(true);
  });

  it("searches name, email and employee code without regard to case", () => {
    expect(matchesUser(priya, "SHARMA", ALL_ROLES)).toBe(true);
    expect(matchesUser(priya, "@acme", ALL_ROLES)).toBe(true);
    expect(matchesUser(priya, "acm-0011", ALL_ROLES)).toBe(true);
    expect(matchesUser(priya, "rahul", ALL_ROLES)).toBe(false);
  });

  it("does not match an employee code for a user who has no employee", () => {
    expect(matchesUser(accountant, "acm", ALL_ROLES)).toBe(false);
  });

  it("filters by a role the person holds — any of several — and combines it with the search", () => {
    expect(matchesUser(priya, "", "r-hr")).toBe(true);
    expect(matchesUser(priya, "", "r-dh")).toBe(true);
    expect(matchesUser(priya, "", "r-mgr")).toBe(false);
    expect(matchesUser(priya, "priya", "r-mgr")).toBe(false);
  });
});

describe("roleFilterOptions", () => {
  it("lists each role held by anyone once, by name", () => {
    const users = [
      { roles: [{ roleId: "r2", roleName: "Manager" }, { roleId: "r1", roleName: "HR Admin" }] },
      { roles: [{ roleId: "r2", roleName: "Manager" }] },
      { roles: [] },
    ];

    expect(roleFilterOptions(users)).toEqual([
      { id: "r1", name: "HR Admin" },
      { id: "r2", name: "Manager" },
    ]);
  });
});

describe("grantsOfRole", () => {
  it("reads one role's scope for every permission out of the matrix, none when absent", () => {
    const rows = [
      { permission: "employee:read", scopes: { hr_admin: "all", manager: "team" } },
      { permission: "org:manage", scopes: { hr_admin: "all" } },
    ];

    expect(grantsOfRole(rows as never, "manager")).toEqual({ "employee:read": "team", "org:manage": "none" });
  });
});

describe("diffGrants", () => {
  const order = ["employee:read", "org:manage", "report:view"];

  it("lists only what changed, in matrix order, with none standing in for a missing grant", () => {
    const saved = { "employee:read": "all", "org:manage": "all" } as const;
    const edited = { "employee:read": "team", "org:manage": "all", "report:view": "self" } as const;

    expect(diffGrants(saved, edited, order)).toEqual([
      { permission: "employee:read", from: "all", to: "team" },
      { permission: "report:view", from: "none", to: "self" },
    ]);
  });

  it("is empty when an edit is put back the way it was", () => {
    expect(diffGrants({ "org:manage": "all" }, { "org:manage": "all" }, order)).toEqual([]);
  });

  it("shows a removed grant as a change to none", () => {
    expect(diffGrants({ "org:manage": "all" }, { "org:manage": "none" }, order)).toEqual([{ permission: "org:manage", from: "all", to: "none" }]);
  });
});

describe("scopeTarget", () => {
  it("is what follows the kind, even when the name itself contains the separator", () => {
    expect(scopeTarget("Department · Production")).toBe("Production");
    expect(scopeTarget("Branch · Pune · North")).toBe("Pune · North");
    expect(scopeTarget("Plain")).toBe("Plain");
  });
});

describe("reasonError", () => {
  it("asks for a reason, and for more than a couple of characters", () => {
    expect(reasonError("")).toMatch(/reason/i);
    expect(reasonError("  ")).toMatch(/reason/i);
    expect(reasonError("ab")).toMatch(/at least 3/);
  });

  it("accepts a real reason", () => {
    expect(reasonError("Covering for a colleague on leave")).toBeUndefined();
  });
});

describe("SCOPE_KIND_FIELDS", () => {
  it("names the body field the API reads each limit from", () => {
    expect(SCOPE_KIND_FIELDS).toEqual({ entity: "scopeEntityId", branch: "scopeBranchId", department: "scopeDepartmentId" });
  });
});

describe("auditPath", () => {
  it("sends only the page when nothing is filtered", () => {
    expect(auditPath(NO_AUDIT_FILTERS, 1)).toBe("/api/settings/audit?page=1");
  });

  it("sends each active filter and the page", () => {
    const path = auditPath(
      {
        actorUserId: "u1",
        action: "user.disable",
        recordType: "Employee",
        recordId: " emp-1 ",
        source: "web",
        ip: "203.0.113.7",
        from: "2026-10-01",
        to: "2026-10-10",
      },
      3,
    );
    const params = new URL(path, "http://x").searchParams;
    expect(Object.fromEntries(params)).toEqual({
      page: "3",
      actorUserId: "u1",
      action: "user.disable",
      recordType: "Employee",
      recordId: "emp-1",
      source: "web",
      ip: "203.0.113.7",
      from: "2026-10-01",
      to: "2026-10-10",
    });
  });
});

describe("auditExportPath", () => {
  it("is the bare export route with no filters, and carries the same filters as the list but no page", () => {
    expect(auditExportPath(NO_AUDIT_FILTERS)).toBe("/api/settings/audit/export");
    const path = auditExportPath({ ...NO_AUDIT_FILTERS, source: "job", from: "2026-10-01" });
    expect(Object.fromEntries(new URL(path, "http://x").searchParams)).toEqual({ source: "job", from: "2026-10-01" });
  });
});

describe("hasAuditFilters", () => {
  it("is false for the defaults and true as soon as one filter is set", () => {
    expect(hasAuditFilters(NO_AUDIT_FILTERS)).toBe(false);
    expect(hasAuditFilters({ ...NO_AUDIT_FILTERS, ip: "10.0.0.1" })).toBe(true);
    expect(hasAuditFilters({ ...NO_AUDIT_FILTERS, recordType: "Branch" })).toBe(true);
  });
});

describe("fix 09: what the Users tab offers mirrors the API's role-administration rules", () => {
  const superAdmin = { canManageUsers: true, canAssignRoles: true, canManageRoles: true };

  it("offers Tenant Admin as a main role only to someone who can manage roles", () => {
    expect(assignableMainRoles(true)).toContain("tenant_admin");
    expect(assignableMainRoles(false)).not.toContain("tenant_admin");
    expect(assignableMainRoles(false)).toEqual(expect.arrayContaining(["hr", "manager", "employee"]));
  });

  it("offers Disable only where the server says the viewer may administer this person (PLT-004)", () => {
    const may = { canAdminister: true };
    const mayNot = { canAdminister: false };
    expect(canDisableUser(may, { canManageUsers: true })).toBe(true);
    expect(canDisableUser(mayNot, { canManageUsers: true })).toBe(false);
    expect(canDisableUser(mayNot, { canManageUsers: false })).toBe(false);
    // The flag missing (an older response) fails closed.
    expect(canDisableUser({} as { canAdminister: boolean }, superAdmin)).toBe(false);
  });
});

// ─────────── Spec 78: individual user permissions ───────────

describe("individual permission helpers (spec 78)", () => {
  const both = { allow: true, deny: true, allowScopes: ["all", "self"] as ("all" | "self")[], lockedReason: null };
  const denyOnly = { allow: false, deny: true, allowScopes: [], lockedReason: null };
  const allowOnly = { allow: true, deny: false, allowScopes: ["self"] as "self"[], lockedReason: null };
  const locked = { allow: false, deny: false, allowScopes: [], lockedReason: "Role administration cannot be set per person." };

  it("offers only the modes the policy allows", () => {
    expect(overrideModeOptions(both)).toEqual(["inherit", "allow", "deny"]);
    expect(overrideModeOptions(denyOnly)).toEqual(["inherit", "deny"]);
    expect(overrideModeOptions(allowOnly)).toEqual(["inherit", "allow"]);
    expect(overrideModeOptions(locked)).toEqual(["inherit"]);
  });

  it("explains restricted and locked permissions", () => {
    expect(eligibilityNote(both)).toBeNull();
    expect(eligibilityNote(denyOnly)).toMatch(/only be removed/);
    expect(eligibilityNote(allowOnly)).toMatch(/only be added/);
    expect(eligibilityNote(locked)).toBe("Role administration cannot be set per person.");
  });

  it("reads the saved state and sends only real changes", () => {
    const rows: Parameters<typeof permissionChanges>[0] = [
      { permission: "document:upload", override: { id: "o1", effect: "deny" as const, scope: null, target: null, reason: "r", createdBy: "A", createdAt: "x" } },
      { permission: "employee:write", override: null },
      { permission: "report:view", override: null },
    ];
    expect(savedDraft(rows[0]!)).toEqual({ mode: "deny", scope: null, targetId: null });
    const changes = permissionChanges(rows, {
      "document:upload": { mode: "deny", scope: null, targetId: null }, // unchanged
      "employee:write": { mode: "allow", scope: "self", targetId: null },
      "report:view": { mode: "inherit", scope: null, targetId: null }, // unchanged
    });
    expect(changes).toEqual([{ permission: "employee:write", mode: "allow", scope: "self", targetId: null }]);
  });

  it("requires a scope and a target for a targeted Allow", () => {
    expect(draftComplete({ mode: "allow", scope: null, targetId: null })).toBe(false);
    expect(draftComplete({ mode: "allow", scope: "branch", targetId: null })).toBe(false);
    expect(draftComplete({ mode: "allow", scope: "branch", targetId: "b1" })).toBe(true);
    expect(draftComplete({ mode: "deny", scope: null, targetId: null })).toBe(true);
  });

  it("previews the effective scope", () => {
    expect(previewScope("self", { mode: "deny", scope: null, targetId: null })).toBe("None");
    expect(previewScope("self", { mode: "inherit", scope: null, targetId: null })).toBe("Self");
    expect(previewScope("none", { mode: "allow", scope: "self", targetId: null })).toBe("Self");
    expect(previewScope("team", { mode: "allow", scope: "branch", targetId: "b1" })).toBe("Team + Branch");
  });

  it("searches key and description, and describes drafts", () => {
    expect(matchesPermission({ permission: "document:upload", description: "Upload employee documents" }, "UPLOAD")).toBe(true);
    expect(matchesPermission({ permission: "document:upload", description: "Upload employee documents" }, "payroll")).toBe(false);
    expect(describeOverrideDraft({ mode: "allow", scope: "branch" }, "Pune")).toBe("Allow · Branch · Pune");
    expect(describeOverrideDraft({ mode: "deny", scope: null })).toBe("Deny");
  });
});
