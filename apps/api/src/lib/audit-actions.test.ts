import { describe, expect, it } from "vitest";
import { AUDIT_EXPORT_ACTION, SENSITIVE_AUDIT_ACTIONS, isAuthAuditAction } from "./audit-actions.js";

describe("audit action names", () => {
  it("accepts the auth events specs 31 and 32 will emit, and any mfa.* event", () => {
    for (const action of ["auth.login", "auth.login_failed", "auth.lockout", "session.revoke", "auth.mfa_verified", "auth.mfa_failed", "mfa.enable", "mfa.disable", "mfa.reset"]) {
      expect(isAuthAuditAction(action), action).toBe(true);
    }
  });

  it("does not mistake another module's action for an auth event", () => {
    expect(isAuthAuditAction("employee.update")).toBe(false);
    expect(isAuthAuditAction("authorize.thing")).toBe(false);
    expect(isAuthAuditAction("")).toBe(false);
  });

  it("pins the strings other code and the Audit tab filter rely on", () => {
    expect(SENSITIVE_AUDIT_ACTIONS).toEqual({ read: "sensitive.read", denied: "sensitive.denied" });
    expect(AUDIT_EXPORT_ACTION).toBe("audit.export");
  });
});
