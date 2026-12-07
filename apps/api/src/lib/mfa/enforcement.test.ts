// Spec 78 (RBAC-OVR-1), decision D-78-5: the recipient side of MFA for individual overrides. A role that requires a
// factor still requires it; an active individual Allow of an MFA-protected capability makes the holder need one too; a
// Deny never lifts a requirement. P0 marks no eligible key MFA-protected (override-policy.test.ts derives that from the
// templates), so the Allow path is exercised here with an explicit list.
import { describe, expect, it } from "vitest";
import { MFA_ON_ALLOW_PERMISSIONS } from "../access/override-policy.js";
import { isMfaRequired } from "./enforcement.js";

type OverrideWhere = { userId: string; revokedAt: null; effect: "allow"; permission: { in: string[] } };
type Row = { userId: string; permission: string; effect: "allow" | "deny"; revokedAt: Date | null };

/** A reader with `roleRequires` users whose roles need a factor and `overrides` rows, filtered like the query would. */
const reader = (roleRequires: readonly string[], overrides: readonly Row[]) => {
  const overrideQueries: OverrideWhere[] = [];
  return {
    overrideQueries,
    db: {
      mfaFactor: { findFirst: async () => null },
      userRole: { findFirst: async ({ where }: { where: { userId: string } }) => (roleRequires.includes(where.userId) ? { id: "ur-1" } : null) },
      userPermissionOverride: {
        findFirst: async ({ where }: { where: OverrideWhere }) => {
          overrideQueries.push(where);
          const hit = overrides.find(
            (row) => row.userId === where.userId && row.revokedAt === null && row.effect === where.effect && where.permission.in.includes(row.permission),
          );
          return hit ? { id: "upo-1" } : null;
        },
      },
    },
  };
};

describe("D-78-5 recipient MFA (isMfaRequired)", () => {
  it("P0: no eligible key is MFA-protected, so overrides are not even read", async () => {
    expect(MFA_ON_ALLOW_PERMISSIONS).toEqual([]);
    const { db, overrideQueries } = reader([], [{ userId: "u1", permission: "employee:read", effect: "allow", revokedAt: null }]);
    expect(await isMfaRequired(db, "u1")).toBe(false);
    expect(overrideQueries).toHaveLength(0);
  });

  it("an active Allow of an MFA-protected capability makes the holder need a factor", async () => {
    const { db } = reader([], [{ userId: "u1", permission: "protected:key", effect: "allow", revokedAt: null }]);
    expect(await isMfaRequired(db, "u1", ["protected:key"])).toBe(true);
  });

  it("only the selected user is affected", async () => {
    const { db } = reader([], [{ userId: "u1", permission: "protected:key", effect: "allow", revokedAt: null }]);
    expect(await isMfaRequired(db, "u2", ["protected:key"])).toBe(false);
  });

  it("a revoked Allow, an Allow of an unprotected key and a Deny add nothing", async () => {
    const { db } = reader(
      [],
      [
        { userId: "u1", permission: "protected:key", effect: "allow", revokedAt: new Date() },
        { userId: "u1", permission: "plain:key", effect: "allow", revokedAt: null },
        { userId: "u2", permission: "protected:key", effect: "deny", revokedAt: null },
      ],
    );
    expect(await isMfaRequired(db, "u1", ["protected:key"])).toBe(false);
    expect(await isMfaRequired(db, "u2", ["protected:key"])).toBe(false);
  });

  it("a Deny never lifts a role's requirement", async () => {
    const { db } = reader(["u1"], [{ userId: "u1", permission: "protected:key", effect: "deny", revokedAt: null }]);
    expect(await isMfaRequired(db, "u1", ["protected:key"])).toBe(true);
    expect(await isMfaRequired(db, "u1")).toBe(true);
  });
});
