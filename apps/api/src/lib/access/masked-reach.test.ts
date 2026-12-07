// Spec 42 (D3a): `masked` reach in the permission engine. `masked` is narrower than every real scope, and it must survive a
// union with a wider role on the same permission: the Auditor's masked view of colleagues must not vanish because the same
// user is also an employee (`self`).
import { describe, expect, it } from "vitest";
import { accessFrom, accessWith, assignment } from "../../test-support/access.js";
import { can, hasPermission, resolvedGrant, widerScope } from "./rbac.js";
import { canReachEmployee } from "./scope.js";
import { runWithTenantContext } from "../tenant-scope.js";
import type { Access } from "./rbac.js";

describe("masked reach", () => {
  it("ranks masked below every real scope and above none", () => {
    expect(widerScope("masked", "none")).toBe("masked");
    expect(widerScope("self", "masked")).toBe("self");
  });

  it("is a grant in its own right, and sets the masked flag", () => {
    const access = accessWith({ "employee:read-personal": "masked" });
    expect(can(access, "employee:read-personal")).toBe("masked");
    expect(hasPermission(access, "employee:read-personal")).toBe(true);
    expect(resolvedGrant(access, "employee:read-personal")).toMatchObject({ scope: "masked", masked: true, self: false, team: false });
  });

  it("keeps the masked flag when a wider role on the same permission is also held", () => {
    // The Auditor plus an employee's own record: the label is `self`, but colleagues are still seen masked.
    const access = accessFrom([assignment({ "employee:read-personal": "masked" }), assignment({ "employee:read-personal": "self" })]);
    expect(can(access, "employee:read-personal")).toBe("self");
    expect(resolvedGrant(access, "employee:read-personal")).toMatchObject({ scope: "self", self: true, masked: true });
  });

  it("does not set the masked flag for a role that gives full reach", () => {
    const access = accessWith({ "employee:read-personal": "all" });
    expect(resolvedGrant(access, "employee:read-personal")).toMatchObject({ scope: "all", masked: false });
  });

  it("never gives a masked grant the full read path: it reaches no employee on its own", async () => {
    // `canReachEmployee` answers the full-reach question the personal section is gated on. A masked grant must be false here
    // for any employee, so the unmasked profile is never returned to the Auditor. Only the redacted view is read from the flag.
    const access: Access = accessWith({ "employee:read-personal": "masked" }, { employeeId: "emp-self" });
    const tx = {
      employee: { findUnique: async () => ({ id: "emp-x", legalEntityId: "le", branchId: null, departmentId: null }) },
      reportingLine: { findFirst: async () => null },
      tenant: { findUnique: async () => ({ timezone: "UTC" }) },
    } as unknown as Parameters<typeof canReachEmployee>[0];
    // A tenant context, as every real call has (decision OWN-1 reads the tenant's legacy owner record — none here).
    expect(await runWithTenantContext("tenant-a", () => canReachEmployee(tx, access, "employee:read-personal", "emp-x"))).toBe(false);
  });
});
