import { describe, expect, it, vi } from "vitest";
import type { FieldGroup } from "@hrms/shared";

// field-protection.ts imports audit.ts, which imports prisma.ts/tenant-scope.ts — both construct a real
// Prisma client at module load. Stub it out exactly like audit.test.ts does; nothing here needs a real
// connection, every test below passes its own fake tx/client.
vi.mock("../prisma.js", () => ({
  appPrisma: { $extends: vi.fn(() => ({})) },
  platformPrisma: {},
}));

import { AppError } from "../errors.js";
import { buildAccess, type Access, type Scope } from "../access/rbac.js";
import {
  loadActiveFieldGrantGroups,
  maskLastCharacters,
  maskProtectedFields,
  PROTECTED_FIELD_SHAPES,
  protectedFieldNames,
  requireFieldAccess,
  resolveFieldAccessLevel,
  shapeFields,
} from "./field-protection.js";
// Side-effecting import: registers the fixture shape onto PROTECTED_FIELD_SHAPES, the one entry this
// spec's generic walk below exercises (a later spec's real entity adds itself the same way).
import "../../test-support/fixtures/field-protection.fixtures.js";
// The employee record's real shapes (spec 34): bank accounts, statutory identifiers, dependents.
import "../../modules/core-hr/employee-record-fields.js";

const NO_GROUPS: ReadonlySet<FieldGroup> = new Set();

const accessWithScope = (permission: string, scope: Scope): Access =>
  buildAccess({
    userId: "user-1",
    employeeId: null,
    assignments: [{ roleStatus: "active", grants: [{ permission, scope }], scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null }],
  });

const NO_ACCESS: Access = buildAccess({ userId: "user-1", employeeId: null, assignments: [] });

const ctx = { actorUserId: "user-1", tenantId: "tenant-1", recordType: "Fixture", recordId: "fixture-1" };

describe("resolveFieldAccessLevel", () => {
  it("is absent at scope none with no grant", () => {
    expect(resolveFieldAccessLevel("none", false)).toBe("absent");
  });
  it("is masked at scope masked with no grant", () => {
    expect(resolveFieldAccessLevel("masked", false)).toBe("masked");
  });
  it("is full at any other scope", () => {
    expect(resolveFieldAccessLevel("all", false)).toBe("full");
    expect(resolveFieldAccessLevel("self", false)).toBe("full");
  });
  it("an active grant always wins to full, even over scope none", () => {
    expect(resolveFieldAccessLevel("none", true)).toBe("full");
    expect(resolveFieldAccessLevel("masked", true)).toBe("full");
  });
});

// Walks every registered shape (today: just the fixture) so a later spec's real entity gets this same
// coverage automatically the moment it registers — see field-protection.ts's PROTECTED_FIELD_SHAPES comment.
describe("shapeFields — every registered protected field shape", () => {
  it("has at least the fixture registered", () => {
    expect(PROTECTED_FIELD_SHAPES.length).toBeGreaterThan(0);
  });

  for (const shape of PROTECTED_FIELD_SHAPES) {
    describe(shape.name, () => {
      for (const field of shape.fields) {
        const permission = `field:${field.group}:read`;

        it(`${field.key}: omits the key entirely without the permission (absent, not hidden)`, async () => {
          const entity = { id: "r1", other: "kept", [field.key]: "SECRET-VALUE" } as Record<string, unknown>;
          const onSensitiveRead = vi.fn().mockResolvedValue(undefined);

          const result = await shapeFields(entity, shape.fields as never, NO_ACCESS, NO_GROUPS, ctx, onSensitiveRead);

          expect(field.key in result).toBe(false);
          expect(JSON.stringify(result)).not.toContain("SECRET-VALUE");
          expect(onSensitiveRead).not.toHaveBeenCalled();
        });

        it(`${field.key}: shows the masked form at scope "masked", never the real value`, async () => {
          const entity = { id: "r1", other: "kept", [field.key]: "SECRET-VALUE" } as Record<string, unknown>;
          const access = accessWithScope(permission, "masked");
          const onSensitiveRead = vi.fn().mockResolvedValue(undefined);

          const result = await shapeFields(entity, shape.fields as never, access, NO_GROUPS, ctx, onSensitiveRead);

          expect(result[field.key]).toBe(field.mask("SECRET-VALUE" as never));
          expect(result[field.key]).not.toBe("SECRET-VALUE");
          expect(onSensitiveRead).not.toHaveBeenCalled();
        });

        it(`${field.key}: shows the real value at a full scope, and fires the sensitive-read hook`, async () => {
          const entity = { id: "r1", other: "kept", [field.key]: "SECRET-VALUE" } as Record<string, unknown>;
          const access = accessWithScope(permission, "all");
          const onSensitiveRead = vi.fn().mockResolvedValue(undefined);

          const result = await shapeFields(entity, shape.fields as never, access, NO_GROUPS, ctx, onSensitiveRead);

          expect(result[field.key]).toBe("SECRET-VALUE");
          expect(onSensitiveRead).toHaveBeenCalledWith({ actor: ctx.actorUserId, tenantId: ctx.tenantId, group: field.group, recordType: ctx.recordType, recordId: ctx.recordId });
        });

        it(`${field.key}: an active field grant lifts scope none to full`, async () => {
          const entity = { id: "r1", other: "kept", [field.key]: "SECRET-VALUE" } as Record<string, unknown>;
          const onSensitiveRead = vi.fn().mockResolvedValue(undefined);

          const result = await shapeFields(entity, shape.fields as never, NO_ACCESS, new Set([field.group]), ctx, onSensitiveRead);

          expect(result[field.key]).toBe("SECRET-VALUE");
          expect(onSensitiveRead).toHaveBeenCalledTimes(1);
        });

        it(`${field.key}: a null value is passed through without firing the hook`, async () => {
          const entity = { id: "r1", other: "kept", [field.key]: null } as Record<string, unknown>;
          const access = accessWithScope(permission, "all");
          const onSensitiveRead = vi.fn().mockResolvedValue(undefined);

          const result = await shapeFields(entity, shape.fields as never, access, NO_GROUPS, ctx, onSensitiveRead);

          expect(result[field.key]).toBeNull();
          expect(onSensitiveRead).not.toHaveBeenCalled();
        });

        it(`${field.key}: a null value stays genuinely absent at scope "masked", never an explicit key: undefined`, async () => {
          const entity = { id: "r1", other: "kept", [field.key]: null } as Record<string, unknown>;
          const access = accessWithScope(permission, "masked");

          const result = await shapeFields(entity, shape.fields as never, access, NO_GROUPS, ctx);

          expect(result[field.key]).toBeNull();
          expect(Object.keys(result)).toContain(field.key); // present (null), not silently dropped
        });

        it(`${field.key}: a key truly missing from the entity is not added back as "key: undefined" at scope "masked"`, async () => {
          const entity = { id: "r1", other: "kept" } as Record<string, unknown>; // field.key genuinely absent

          const access = accessWithScope(permission, "masked");

          const result = await shapeFields(entity, shape.fields as never, access, NO_GROUPS, ctx);

          expect(field.key in result).toBe(false);
        });
      }

      it("never touches a field the shape does not declare", async () => {
        const entity = { id: "r1", other: "kept" } as Record<string, unknown>;
        const result = await shapeFields(entity, shape.fields as never, NO_ACCESS, NO_GROUPS, ctx);
        expect(result.other).toBe("kept");
      });
    });
  }
});

describe("protectedFieldNames", () => {
  it("includes every fixture field and nothing undeclared", () => {
    const names = protectedFieldNames();
    expect(names.has("salaryMonthly")).toBe(true);
    expect(names.has("bankAccountNumber")).toBe(true);
    expect(names.has("panNumber")).toBe(true);
    expect(names.has("medicalNote")).toBe(true);
    expect(names.has("disciplinaryNote")).toBe(true);
    expect(names.has("name")).toBe(false);
    expect(names.has("id")).toBe(false);
  });

  it("includes the employee record's protected fields (spec 34), and none of its ordinary ones", () => {
    const names = protectedFieldNames();
    for (const key of ["accountNumber", "ifsc", "idNumber", "dependents"]) expect(names.has(key), key).toBe(true);
    for (const key of ["accountLast4", "last4", "bankName", "holderName", "emergencyContacts"]) expect(names.has(key), key).toBe(false);
  });
});

describe("maskProtectedFields (spec 34: an employee's own bank and identity numbers)", () => {
  const fields = [{ key: "accountNumber" as const, group: "bank" as FieldGroup, mask: maskLastCharacters(4) }];

  it("masks every protected field whatever the grants, keeps a null and does not add a missing key", () => {
    expect(maskProtectedFields({ id: "a", accountNumber: "123456789012" }, fields)).toEqual({ id: "a", accountNumber: "••••••••9012" });
    expect(maskProtectedFields({ id: "a", accountNumber: null }, fields as never)).toEqual({ id: "a", accountNumber: null });
    expect("accountNumber" in maskProtectedFields({ id: "a" } as { id: string; accountNumber?: string }, fields as never)).toBe(false);
  });
});

describe("requireFieldAccess", () => {
  const baseParams = { group: "salary" as FieldGroup, tenantId: "tenant-1", actorUserId: "user-1", route: "GET /salary" };

  it("403s and records a sensitive.denied event when read access is absent", async () => {
    const onDenied = vi.fn().mockResolvedValue(undefined);
    const access = accessWithScope("field:salary:read", "none");

    await expect(
      requireFieldAccess({ access, activeGrantGroups: NO_GROUPS, mode: "read", onDenied, ...baseParams }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" } satisfies Partial<AppError>);

    expect(onDenied).toHaveBeenCalledWith({ tenantId: "tenant-1", actorUserId: "user-1", group: "salary", route: "GET /salary" });
  });

  it("records the denial BEFORE it throws, so a rolled-back caller cannot lose it", async () => {
    const order: string[] = [];
    const onDenied = vi.fn(async () => {
      order.push("recorded");
    });
    const access = accessWithScope("field:salary:read", "none");

    await requireFieldAccess({ access, activeGrantGroups: NO_GROUPS, mode: "read", onDenied, ...baseParams }).catch(() => order.push("thrown"));

    expect(order).toEqual(["recorded", "thrown"]);
  });

  it("allows a masked read — masking, not refusal, is how scope \"masked\" is enforced", async () => {
    const onDenied = vi.fn();
    const access = accessWithScope("field:salary:read", "masked");

    await expect(requireFieldAccess({ access, activeGrantGroups: NO_GROUPS, mode: "read", onDenied, ...baseParams })).resolves.toBeUndefined();
    expect(onDenied).not.toHaveBeenCalled();
  });

  it("allows a full-scope read with no audit row", async () => {
    const onDenied = vi.fn();
    const access = accessWithScope("field:salary:read", "all");

    await expect(requireFieldAccess({ access, activeGrantGroups: NO_GROUPS, mode: "read", onDenied, ...baseParams })).resolves.toBeUndefined();
    expect(onDenied).not.toHaveBeenCalled();
  });

  it("an active field grant allows a read the role alone would deny", async () => {
    const onDenied = vi.fn();
    const access = accessWithScope("field:salary:read", "none");

    await expect(
      requireFieldAccess({ access, activeGrantGroups: new Set(["salary"]), mode: "read", onDenied, ...baseParams }),
    ).resolves.toBeUndefined();
    expect(onDenied).not.toHaveBeenCalled();
  });

  it("403s a write with no write permission, masked or not", async () => {
    const onDenied = vi.fn().mockResolvedValue(undefined);
    const access = accessWithScope("field:salary:write", "none");

    await expect(
      requireFieldAccess({ access, activeGrantGroups: NO_GROUPS, mode: "write", onDenied, ...baseParams }),
    ).rejects.toMatchObject({ status: 403 });
    expect(onDenied).toHaveBeenCalledTimes(1);
  });

  it("allows a write with the write permission", async () => {
    const onDenied = vi.fn();
    const access = accessWithScope("field:salary:write", "all");

    await expect(requireFieldAccess({ access, activeGrantGroups: NO_GROUPS, mode: "write", onDenied, ...baseParams })).resolves.toBeUndefined();
  });
});

describe("loadActiveFieldGrantGroups", () => {
  it("queries for this user's unexpired grants and returns their groups as a set", async () => {
    const findMany = vi.fn().mockResolvedValue([{ group: "bank" }, { group: "medical" }]);
    const client = { fieldGrant: { findMany } };

    const groups = await loadActiveFieldGrantGroups(client as never, "user-1");

    expect(groups).toEqual(new Set(["bank", "medical"]));
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }] },
      select: { group: true },
    });
  });
});
