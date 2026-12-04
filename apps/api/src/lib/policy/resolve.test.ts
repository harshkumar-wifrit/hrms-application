import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.js";
import { registerPolicyType } from "./registry.js";
import { resolvePolicy, scopeCandidates } from "./resolve.js";

// A type that allows every scope, so the precedence between all four can be exercised without a database.
const schema = z.strictObject({ schemaVersion: z.literal(1), label: z.string() });
registerPolicyType({
  type: "test_resolve",
  label: "Test resolve",
  scopes: ["none", "entity", "branch", "group"],
  schema,
  defaults: { schemaVersion: 1, label: "defaults" },
  describe: (config) => config.label,
});
registerPolicyType({
  type: "test_resolve_narrow",
  label: "Narrow",
  scopes: ["none"],
  schema,
  defaults: { schemaVersion: 1, label: "defaults" },
  describe: (config) => config.label,
});

const row = (over: Partial<Prisma.PolicyVersionModel>): Prisma.PolicyVersionModel => ({
  id: "v",
  tenantId: "t1",
  policyType: "test_resolve",
  scopeType: "none",
  scopeId: "",
  version: 1,
  effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
  effectiveTo: null,
  config: { schemaVersion: 1, label: "company" },
  status: "active",
  changeReason: "r",
  createdBy: "u",
  approvedBy: "u",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  ...over,
});

const readerOf = (rows: Prisma.PolicyVersionModel[]) => {
  const findMany = vi.fn(async (_args: Prisma.PolicyVersionFindManyArgs) => rows);
  return { reader: { policyVersion: { findMany } }, findMany };
};

describe("scopeCandidates", () => {
  it("always includes the company, and a narrower scope only when the caller names it", () => {
    expect(scopeCandidates({})).toEqual([{ scopeType: "none", scopeId: "" }]);
    expect(scopeCandidates({ entityId: "e", branchId: "b", groupId: "g" })).toEqual([
      { scopeType: "none", scopeId: "" },
      { scopeType: "entity", scopeId: "e" },
      { scopeType: "branch", scopeId: "b" },
      { scopeType: "group", scopeId: "g" },
    ]);
    expect(scopeCandidates({ entityId: null, branchId: undefined })).toHaveLength(1);
  });
});

describe("resolvePolicy", () => {
  it("prefers group over branch over entity over the company", async () => {
    const { reader } = readerOf([
      row({ id: "none", config: { schemaVersion: 1, label: "company" } }),
      row({ id: "entity", scopeType: "entity", scopeId: "e", config: { schemaVersion: 1, label: "entity" } }),
      row({ id: "branch", scopeType: "branch", scopeId: "b", config: { schemaVersion: 1, label: "branch" } }),
      row({ id: "group", scopeType: "group", scopeId: "g", config: { schemaVersion: 1, label: "group" } }),
    ]);
    const label = async (scope: Parameters<typeof resolvePolicy>[2]): Promise<unknown> =>
      (await resolvePolicy("t1", "test_resolve", scope, "2026-06-01", reader)).config.label;

    expect(await label({})).toBe("company");
    expect(await label({ entityId: "e" })).toBe("entity");
    expect(await label({ entityId: "e", branchId: "b" })).toBe("branch");
    expect(await label({ entityId: "e", branchId: "b", groupId: "g" })).toBe("group");
    expect(await label({ groupId: "g" })).toBe("group");
  });

  it("reports which version answered, in the calendar days it covers", async () => {
    const { reader } = readerOf([
      row({
        id: "v1",
        version: 2,
        status: "superseded",
        scopeType: "entity",
        scopeId: "e",
        effectiveFrom: new Date("2026-04-01T00:00:00.000Z"),
        effectiveTo: new Date("2026-10-31T00:00:00.000Z"),
      }),
    ]);
    expect(await resolvePolicy("t1", "test_resolve", { entityId: "e" }, "2026-06-01", reader)).toMatchObject({
      source: "version",
      versionId: "v1",
      version: 2,
      scopeType: "entity",
      scopeId: "e",
      effectiveFrom: "2026-04-01",
      effectiveTo: "2026-10-31",
    });
  });

  it("falls back to the type's defaults when no version covers the date", async () => {
    const { reader } = readerOf([]);
    expect(await resolvePolicy("t1", "test_resolve", {}, "2026-06-01", reader)).toEqual({
      type: "test_resolve",
      config: { schemaVersion: 1, label: "defaults" },
      source: "defaults",
      versionId: null,
      version: null,
      scopeType: null,
      scopeId: null,
      effectiveFrom: null,
      effectiveTo: null,
    });
  });

  it("asks only for published versions of this tenant and type that cover the date", async () => {
    const { reader, findMany } = readerOf([]);
    await resolvePolicy("t1", "test_resolve", { entityId: "e" }, "2026-10-31", reader);
    const where = findMany.mock.calls[0]![0].where!;
    expect(where).toMatchObject({
      tenantId: "t1",
      policyType: "test_resolve",
      status: { in: ["active", "superseded"] },
      effectiveFrom: { lte: new Date("2026-10-31T00:00:00.000Z") },
    });
    expect(JSON.stringify(where.AND)).toContain('"gte":"2026-10-31T00:00:00.000Z"');
  });

  it("ignores a version of a scope the type does not allow", async () => {
    const { reader } = readerOf([row({ policyType: "test_resolve_narrow", scopeType: "entity", scopeId: "e" })]);
    expect((await resolvePolicy("t1", "test_resolve_narrow", { entityId: "e" }, "2026-06-01", reader)).source).toBe("defaults");
  });

  it("takes the date it computes for as a plain YYYY-MM-DD and refuses anything else", async () => {
    const { reader } = readerOf([]);
    for (const bad of ["2026-6-1", "01/06/2026", "2026-06-01T00:00:00Z", "", "now"]) {
      await expect(resolvePolicy("t1", "test_resolve", {}, bad, reader), bad).rejects.toThrow(/YYYY-MM-DD/);
    }
  });

  it("fails loudly on a stored config its type can no longer read", async () => {
    const { reader } = readerOf([row({ id: "old", version: 3, config: { schemaVersion: 0, legacy: true } })]);
    await expect(resolvePolicy("t1", "test_resolve", {}, "2026-06-01", reader)).rejects.toThrow(/test_resolve v3 no longer satisfies its schema/);
  });

  it("rejects a type nobody registered", async () => {
    const { reader } = readerOf([]);
    await expect(resolvePolicy("t1", "no_such_type", {}, "2026-06-01", reader)).rejects.toThrow(/Unknown policy type/);
  });
});
