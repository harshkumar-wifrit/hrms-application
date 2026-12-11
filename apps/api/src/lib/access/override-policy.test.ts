import { describe, expect, it } from "vitest";
import { OVERRIDE_ALLOW_SCOPES, PERMISSION_KEYS } from "@hrms/shared";
import { NON_DELEGABLE_PERMISSIONS } from "./non-delegable.js";
import { isAllowEligible, isDenyEligible, MFA_ON_ALLOW_PERMISSIONS, overrideEligibility, PERMISSION_OVERRIDE_POLICY } from "./override-policy.js";
import { RESERVED_PERMISSIONS } from "./rbac.js";
import { ROLE_TEMPLATES } from "./role-templates.js";
import { SOD_CONFLICTS } from "./sod.js";

const policy = PERMISSION_OVERRIDE_POLICY;
const keysOfClass = (cls: string) => PERMISSION_KEYS.filter((key) => policy[key].class === cls);

describe("RBAC-OVR-1 / D-78-1 the eligibility policy", () => {
  it("classifies every one of the permission keys, and nothing else", () => {
    expect(Object.keys(policy).sort()).toEqual([...PERMISSION_KEYS].sort());
    expect(PERMISSION_KEYS).toHaveLength(54);
  });

  // Spec 49 added `roster:assign` (A, like attendance:correct) and `shift:manage` (B, like holiday:manage); see decisions D-49.
  // Spec 52-56 added five attendance keys, classified in code but not yet approved: approval is protected (D); locked
  // reads, lock and location are deny-only (B); regularization is Allow and Deny (A). See decisions-made.md.
  // Spec 57-58 added leave:read (A, like attendance:read) and leave:adjust (B, Deny only: it changes an entitlement
  // balance, so granting it is a role decision); see decisions LV-ADJ-1 in decisions-made.md.
  it("matches the approved matrix plus the proposed Spec 52-58 keys: A 17 · B 15 · C 2 · D 11 · E 9", () => {
    expect({ A: keysOfClass("A").length, B: keysOfClass("B").length, C: keysOfClass("C").length, D: keysOfClass("D").length, E: keysOfClass("E").length }).toEqual({
      A: 17,
      B: 15,
      C: 2,
      D: 11,
      E: 9,
    });
  });

  it("lets an individual Deny remove leave:adjust but never lets an individual Allow grant it (LV-ADJ-1)", () => {
    expect(policy["leave:adjust"].class).toBe("B");
    expect(overrideEligibility("leave:adjust")).toMatchObject({ allow: false, deny: true, allowScopes: [] });
    for (const scope of ["all", "entity", "branch", "department", "team", "self"] as const) expect(isAllowEligible("leave:adjust", scope), scope).toBe(false);
    expect(isDenyEligible("leave:adjust")).toBe(true);
  });

  it("gives each class exactly its modes", () => {
    for (const key of PERMISSION_KEYS) {
      const entry = policy[key];
      const expected = { A: [true, true], B: [false, true], C: [true, false], D: [false, false], E: [false, false] }[entry.class];
      expect([entry.allow, entry.deny], key).toEqual(expected);
      if (!entry.allow) expect(entry.allowScopes, key).toEqual([]);
      if (entry.allow) expect(entry.allowScopes.length, key).toBeGreaterThan(0);
      if (entry.class === "D" || entry.class === "E") expect(entry.lockedReason, key).toBeTruthy();
    }
  });

  it("never offers masked or none as an Allow scope", () => {
    for (const key of PERMISSION_KEYS) {
      for (const scope of policy[key].allowScopes) expect(OVERRIDE_ALLOW_SCOPES as readonly string[], `${key}:${scope}`).toContain(scope);
      expect(isAllowEligible(key, "masked"), key).toBe(false);
      expect(isAllowEligible(key, "none"), key).toBe(false);
    }
  });

  it("protects role administration, security administration, audit, payroll, bank changes and protected fields from any override", () => {
    const protectedKeys = ["role:manage", "role:assign", "settings:manage", "audit:read", "audit:export", "payroll:prepare", "payroll:approve", "bank_change:create", "bank_change:approve"];
    for (const key of protectedKeys) expect(overrideEligibility(key), key).toMatchObject({ allow: false, deny: false });
    for (const key of PERMISSION_KEYS.filter((k) => k.startsWith("field:"))) expect(overrideEligibility(key), key).toMatchObject({ allow: false, deny: false });
  });

  it("gives no Allow to any reserved, non-delegable or segregation-of-duties key", () => {
    const mustNotAllow = new Set<string>([...RESERVED_PERMISSIONS, ...NON_DELEGABLE_PERMISSIONS, ...SOD_CONFLICTS.flatMap((rule) => rule.permissions)]);
    for (const key of mustNotAllow) expect(isAllowEligible(key, "all"), key).toBe(false);
  });

  it("treats unknown and retired keys as fully locked (a new key is never grantable by default)", () => {
    expect(isAllowEligible("payroll:run", "all")).toBe(false);
    expect(isDenyEligible("payroll:run")).toBe(false);
    expect(overrideEligibility("payroll:run")).toMatchObject({ allow: false, deny: false, lockedReason: expect.any(String) });
    expect(isAllowEligible("__proto__", "all")).toBe(false);
  });

  it("allows employee:write at self (owner acceptance case, Employee A) and the approved Deny-only / Allow-only keys", () => {
    expect(isAllowEligible("employee:write", "self")).toBe(true);
    expect(isDenyEligible("document:upload")).toBe(true);
    for (const key of ["employee:import", "employee:export", "report:export"]) {
      expect(isDenyEligible(key), key).toBe(true);
      expect(isAllowEligible(key, "all"), key).toBe(false);
    }
    for (const key of ["leave:apply", "resignation:submit"]) {
      expect(isAllowEligible(key, "self"), key).toBe(true);
      expect(isDenyEligible(key), key).toBe(false);
    }
  });

  it("does not let attendance:correct be allowed at self (correcting your own attendance)", () => {
    expect(isAllowEligible("attendance:correct", "self")).toBe(false);
  });
});

describe("D-78-5 MFA-protected capabilities", () => {
  // A capability only an MFA-mandatory template (Super Admin, Payroll Admin) holds is MFA-protected. If one of those
  // ever becomes Allow-eligible, it must be marked requiresMfaOnAllow — this test fails until it is.
  const MFA_TEMPLATES = new Set(["super_admin", "payroll_admin"]);
  const heldOutsideMfaTemplates = new Set(
    ROLE_TEMPLATES.filter((template) => !MFA_TEMPLATES.has(template.code)).flatMap((template) => template.grants.filter((grant) => grant.scope !== "none").map((grant) => grant.permission)),
  );

  it("marks every Allow-eligible key that only an MFA-mandatory template holds", () => {
    for (const key of PERMISSION_KEYS) {
      if (!policy[key].allow || heldOutsideMfaTemplates.has(key)) continue;
      expect(policy[key].requiresMfaOnAllow, key).toBe(true);
    }
  });

  it("has no MFA-protected Allow-eligible key in P0", () => {
    expect(MFA_ON_ALLOW_PERMISSIONS).toEqual([]);
  });
});
