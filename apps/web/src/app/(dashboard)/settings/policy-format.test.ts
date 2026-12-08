import { describe, expect, it } from "vitest";
import type { PolicyVersionItem } from "@hrms/shared";
import {
  buildConfig,
  configFieldOf,
  describeValue,
  fixedValues,
  formatDay,
  labelOfField,
  nextMonthStart,
  parseScopeValue,
  policyFields,
  scopeChoices,
  scopeValue,
  startingConfig,
  toFormValues,
  versionRange,
  versionState,
} from "./policy-format";

// What the API generates for employee_id_format (Zod 4's z.toJSONSchema), trimmed to what the form reads.
const schema = {
  type: "object",
  properties: {
    schemaVersion: { type: "number", const: 1 },
    prefix: { type: "string", title: "Prefix", description: "Letters at the start", maxLength: 10 },
    separator: { type: "string", title: "Separator", maxLength: 1 },
    padLength: { type: "integer", title: "Digits", minimum: 1, maximum: 10 },
    startAt: { type: "integer", title: "First number" },
    enabled: { type: "boolean" },
    mode: { type: "string", enum: ["a", "b"] },
    nested: { type: "object" },
  },
  additionalProperties: false,
};

const version = (over: Partial<PolicyVersionItem>): PolicyVersionItem => ({
  id: "v1",
  policyType: "employee_id_format",
  scopeType: "none",
  scopeId: null,
  scopeLabel: "Whole company",
  version: 1,
  effectiveFrom: "2026-04-01",
  effectiveTo: null,
  config: { prefix: "EMP" },
  summary: "",
  status: "active",
  inForce: true,
  changeReason: "r",
  createdBy: "Asha",
  approvedBy: "Asha",
  createdAt: "2026-04-01T00:00:00.000Z",
  ...over,
});

describe("policyFields", () => {
  it("lists the settings a person fills in, in schema order, with the type's own words", () => {
    const fields = policyFields(schema);
    expect(fields.map((field) => [field.name, field.kind, field.label])).toEqual([
      ["prefix", "text", "Prefix"],
      ["separator", "text", "Separator"],
      ["padLength", "integer", "Digits"],
      ["startAt", "integer", "First number"],
      ["enabled", "boolean", "Enabled"],
      ["mode", "choice", "Mode"],
    ]);
    expect(fields[0]).toMatchObject({ description: "Letters at the start", maxLength: 10 });
    expect(fields[2]).toMatchObject({ min: 1, max: 10 });
    expect(fields[5]!.options).toEqual(["a", "b"]);
  });

  it("leaves out fixed values and shapes it cannot draw", () => {
    const names = policyFields(schema).map((field) => field.name);
    expect(names).not.toContain("schemaVersion");
    expect(names).not.toContain("nested");
    expect(fixedValues(schema)).toEqual({ schemaVersion: 1 });
  });

  it("copes with a schema that has no properties", () => {
    expect(policyFields({})).toEqual([]);
    expect(fixedValues({})).toEqual({});
  });
});

describe("form values and the config they build", () => {
  const fields = policyFields(schema);
  const config = { schemaVersion: 1, prefix: "EMP", separator: "-", padLength: 4, startAt: 1, enabled: true, mode: "a" };

  it("round-trips a config through the form", () => {
    expect(buildConfig(schema, fields, toFormValues(fields, config))).toEqual(config);
  });

  it("shows a missing setting as empty text and a missing flag as off", () => {
    expect(toFormValues(fields, {})).toMatchObject({ prefix: "", padLength: "", enabled: false });
  });

  it("converts numbers, and passes on what it cannot convert for the server to explain", () => {
    const values = toFormValues(fields, config);
    expect(buildConfig(schema, fields, { ...values, padLength: " 6 " }).padLength).toBe(6);
    expect(buildConfig(schema, fields, { ...values, padLength: "" }).padLength).toBe("");
    expect(buildConfig(schema, fields, { ...values, padLength: "abc" }).padLength).toBe("abc");
    expect(buildConfig(schema, fields, { ...values, padLength: "2.5" }).padLength).toBe(2.5);
  });

  it("always carries the fixed values", () => {
    expect(buildConfig(schema, fields, toFormValues(fields, {})).schemaVersion).toBe(1);
  });
});

describe("configFieldOf", () => {
  it("maps a server field to a setting", () => {
    expect(configFieldOf("config.padLength")).toBe("padLength");
    expect(configFieldOf("config")).toBeNull();
    expect(configFieldOf("effectiveFrom")).toBeNull();
    expect(configFieldOf(undefined)).toBeNull();
  });
});

describe("scope", () => {
  it("round-trips a scope through the select's single value", () => {
    expect(scopeValue("none", null)).toBe("none");
    expect(scopeValue("entity", "e1")).toBe("entity:e1");
    expect(parseScopeValue("none")).toEqual({ scopeType: "none", scopeId: null });
    expect(parseScopeValue("branch:b1")).toEqual({ scopeType: "branch", scopeId: "b1" });
    expect(parseScopeValue("garbage")).toEqual({ scopeType: "none", scopeId: null });
  });

  it("offers the company plus only the units the type allows", () => {
    const options = { entities: [{ id: "e1", name: "Acme" }], branches: [{ id: "b1", name: "Pune", legalEntityId: "e1" }], groups: [{ id: "g1", code: "NIGHT", name: "Night Team" }] };
    const typeOf = (scopes: ("none" | "entity" | "branch" | "group")[]) => ({ scopes }) as never;
    expect(scopeChoices({ type: typeOf(["none"]), scopeOptions: options }).map((choice) => choice.value)).toEqual(["none"]);
    expect(scopeChoices({ type: typeOf(["none", "entity", "branch"]), scopeOptions: options })).toEqual([
      { value: "none", label: "Whole company" },
      { value: "entity:e1", label: "Legal entity · Acme" },
      { value: "branch:b1", label: "Branch · Pune" },
    ]);
    expect(scopeChoices({ type: typeOf(["none", "group"]), scopeOptions: options })).toEqual([
      { value: "none", label: "Whole company" },
      { value: "group:g1", label: "Employee group · NIGHT · Night Team" },
    ]);
  });

  it("starts a new version from the scope's own latest, then the company's, then the defaults", () => {
    const detail = {
      defaults: { prefix: "DEF" },
      versions: [
        version({ id: "old", status: "superseded", config: { prefix: "OLD" } }),
        version({ id: "company", config: { prefix: "ALL" } }),
        version({ id: "entity", scopeType: "entity", scopeId: "e1", config: { prefix: "ENT" } }),
        version({ id: "draft", status: "draft", scopeType: "branch", scopeId: "b1", config: { prefix: "DRAFT" } }),
      ],
    };
    expect(startingConfig(detail, "entity:e1")).toEqual({ prefix: "ENT" });
    expect(startingConfig(detail, "entity:other")).toEqual({ prefix: "ALL" });
    expect(startingConfig(detail, "branch:b1")).toEqual({ prefix: "ALL" });
    expect(startingConfig({ ...detail, versions: [] }, "none")).toEqual({ prefix: "DEF" });
  });
});

describe("dates and states", () => {
  it("writes a calendar day the same way everywhere", () => {
    expect(formatDay("2026-11-01")).toBe("1 Nov 2026");
    expect(formatDay("nonsense")).toBe("nonsense");
  });

  it("starts a new version on the first of next month", () => {
    expect(nextMonthStart("2026-10-27")).toBe("2026-11-01");
    expect(nextMonthStart("2026-12-15")).toBe("2027-01-01");
    expect(nextMonthStart("2026-01-01")).toBe("2026-02-01");
  });

  it("names a version's state against today", () => {
    expect(versionState(version({ status: "draft", inForce: false }), "2026-10-27")).toBe("draft");
    expect(versionState(version({ inForce: true }), "2026-10-27")).toBe("active");
    expect(versionState(version({ inForce: false, effectiveFrom: "2026-11-01" }), "2026-10-27")).toBe("upcoming");
    expect(versionState(version({ inForce: false, status: "superseded", effectiveFrom: "2026-04-01" }), "2026-10-27")).toBe("ended");
  });

  it("writes the range a version covers", () => {
    expect(versionRange(version({ effectiveFrom: "2026-11-01" }))).toBe("1 Nov 2026 – Ongoing");
    expect(versionRange(version({ status: "superseded", effectiveFrom: "2026-04-01", effectiveTo: "2026-10-31" }))).toBe("1 Apr 2026 – 31 Oct 2026");
    expect(versionRange(version({ status: "draft", effectiveFrom: "2026-11-01" }))).toBe("Would start 1 Nov 2026");
  });
});

describe("describeValue and labelOfField", () => {
  it("reads values for a before/after comparison", () => {
    expect(describeValue(null)).toBe("—");
    expect(describeValue(undefined)).toBe("—");
    expect(describeValue("")).toBe("(empty)");
    expect(describeValue(4)).toBe("4");
    expect(describeValue(true)).toBe("Yes");
    expect(describeValue("EMP")).toBe("EMP");
  });

  it("labels a setting in the type's words, or tidies its name", () => {
    expect(labelOfField(schema, "padLength")).toBe("Digits");
    expect(labelOfField(schema, "enabled")).toBe("Enabled");
    expect(labelOfField(schema, "someUnknownThing")).toBe("Some Unknown Thing");
  });
});
