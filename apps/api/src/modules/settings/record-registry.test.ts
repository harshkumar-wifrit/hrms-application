import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// record-registry.ts imports tenant-scope.ts, which builds a Prisma client at load; nothing here queries.
vi.mock("../../lib/prisma.js", () => ({ appPrisma: { $extends: vi.fn(() => ({})) }, platformPrisma: {} }));

import { describeRecord, registerRecordType, registeredRecordTypes } from "./record-registry.js";

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "generated" || name === "integration" || name === "test-support" ? [] : sourceFiles(full);
    return full.endsWith(".ts") && !full.endsWith(".test.ts") ? [full] : [];
  });

// Written by the platform console with a null tenant, which a tenant's audit reader never returns (see the
// note at the bottom of record-registry.ts) — so there is nothing for a tenant to filter on or name.
const PLATFORM_ONLY = new Set(["TenantModule", "Device", "Job"]);

describe("describeRecord registry (spec 28, todos item 19)", () => {
  it("knows every recordType the API writes — a new audited model cannot be forgotten", () => {
    const written = new Set<string>();
    for (const file of sourceFiles(srcRoot)) {
      for (const match of readFileSync(file, "utf8").matchAll(/recordType:\s*["']([A-Za-z]+)["']/g)) written.add(match[1]!);
    }

    expect(written.size).toBeGreaterThan(10);
    const unregistered = [...written].filter((type) => !PLATFORM_ONLY.has(type) && !describeRecord(type));
    expect(unregistered, `register these in modules/settings/record-registry.ts: ${unregistered.join(", ")}`).toEqual([]);
  });

  it("offers each type once, by label, for the Audit tab's filter", () => {
    const types = registeredRecordTypes();
    expect(new Set(types.map((t) => t.type)).size).toBe(types.length);
    expect(types.map((t) => t.label)).toEqual([...types.map((t) => t.label)].sort((a, b) => a.localeCompare(b)));
    expect(types).toContainEqual({ type: "LegalEntity", label: "Legal entity" });
    expect(types).toContainEqual({ type: "RoleDefinition", label: "Role" });
  });

  it("names records that have no table behind them without a query", async () => {
    expect(await describeRecord("Tenant")!.names(["t1"])).toEqual(new Map([["t1", "Company"]]));
    expect(await describeRecord("FieldGroup")!.names(["statutory_id"])).toEqual(new Map([["statutory_id", "statutory id"]]));
    expect(await describeRecord("Employee")!.names([])).toEqual(new Map());
  });

  it("lets a later spec add its own type, replacing nothing else", async () => {
    registerRecordType({ type: "Document", label: "Document", names: async (ids) => new Map(ids.map((id) => [id, `Doc ${id}`])) });
    expect(await describeRecord("Document")!.names(["d1"])).toEqual(new Map([["d1", "Doc d1"]]));
    expect(describeRecord("Employee")).toBeDefined();
  });

  it("returns undefined for a type nobody registered, so the caller falls back to the raw type", () => {
    expect(describeRecord("NoSuchThing")).toBeUndefined();
  });
});
