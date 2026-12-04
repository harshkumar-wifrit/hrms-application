import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  getPolicyType,
  listPolicyTypes,
  parsePolicyConfig,
  policyJsonSchema,
  registerPolicyType,
  type PolicyTypeDefinition,
} from "./registry.js";
import { EMPLOYEE_ID_FORMAT, EMPLOYEE_ID_FORMAT_DEFAULTS, formatEmployeeId } from "./types/employee-id-format.js";
import "./types/index.js";

const schema = z.strictObject({ schemaVersion: z.literal(1), days: z.number().int().min(1, "Use at least 1 day") });
type TestConfig = z.infer<typeof schema>;

const definition = (over: Partial<PolicyTypeDefinition<TestConfig>> = {}): PolicyTypeDefinition<TestConfig> => ({
  type: "test_registry_ok",
  label: "Test type",
  scopes: ["none", "entity"],
  schema,
  defaults: { schemaVersion: 1, days: 5 },
  describe: (config) => `${config.days} days`,
  ...over,
});

describe("registerPolicyType (PLT-007: typed, registered in code)", () => {
  it("registers a type once and finds it again", () => {
    registerPolicyType(definition({ type: "test_registry_a" }));
    expect(getPolicyType("test_registry_a")?.label).toBe("Test type");
    expect(() => registerPolicyType(definition({ type: "test_registry_a" }))).toThrow(/already registered/);
  });

  it("refuses a name that is not lower snake case", () => {
    for (const type of ["Test", "test-type", "1test", "", "test type"]) {
      expect(() => registerPolicyType(definition({ type })), type).toThrow(/lower snake case/);
    }
  });

  it("requires the company-wide scope", () => {
    expect(() => registerPolicyType(definition({ type: "test_registry_b", scopes: ["entity"] }))).toThrow(/"none"/);
  });

  it("requires defaults that carry a schemaVersion and satisfy the schema", () => {
    expect(() => registerPolicyType(definition({ type: "test_registry_c", defaults: { days: 5 } as unknown as TestConfig }))).toThrow(
      /schemaVersion/,
    );
    expect(() => registerPolicyType(definition({ type: "test_registry_d", defaults: { schemaVersion: 1, days: 0 } }))).toThrow(
      /defaults do not satisfy/,
    );
  });

  it("registers the product's real types: employee_id_format (spec 33), notice_period (spec 47), probation_period (spec 46) and optional_holiday_eligibility (spec 48)", () => {
    // The test types above are registered by this file only; the product's own list is this one (sorted by label).
    expect(getPolicyType(EMPLOYEE_ID_FORMAT)?.label).toBe("Employee ID format");
    expect(listPolicyTypes().filter((type) => !type.type.startsWith("test_")).map((type) => type.type)).toEqual([EMPLOYEE_ID_FORMAT, "notice_period", "optional_holiday_eligibility", "probation_period"]);
  });
});

describe("parsePolicyConfig", () => {
  const registered = (): PolicyTypeDefinition => {
    if (!getPolicyType("test_registry_p")) registerPolicyType(definition({ type: "test_registry_p" }));
    return getPolicyType("test_registry_p")!;
  };

  it("returns the parsed config", () => {
    expect(parsePolicyConfig(registered(), { schemaVersion: 1, days: 3 })).toEqual({ ok: true, config: { schemaVersion: 1, days: 3 } });
  });

  it("names the setting and carries Zod's message", () => {
    expect(parsePolicyConfig(registered(), { schemaVersion: 1, days: 0 })).toEqual({ ok: false, field: "config.days", message: "Use at least 1 day" });
  });

  it("rejects a setting the schema does not know (strict)", () => {
    expect(parsePolicyConfig(registered(), { schemaVersion: 1, days: 3, surprise: true })).toMatchObject({ ok: false, field: "config" });
  });

  it("names the whole config when the input is not an object", () => {
    expect(parsePolicyConfig(registered(), "nope")).toMatchObject({ ok: false, field: "config" });
  });
});

describe("policyJsonSchema", () => {
  it("describes the type's fields in order, with titles the form can show", () => {
    const json = policyJsonSchema(getPolicyType(EMPLOYEE_ID_FORMAT)!) as {
      properties: Record<string, { title?: string; type?: string; const?: unknown }>;
      additionalProperties: boolean;
    };
    expect(json.additionalProperties).toBe(false);
    expect(Object.keys(json.properties)).toEqual(["schemaVersion", "prefix", "separator", "padLength", "startAt", "allowManualCodes"]);
    expect(json.properties.schemaVersion).toMatchObject({ const: 1 });
    expect(json.properties.prefix).toMatchObject({ type: "string", title: "Prefix" });
    expect(json.properties.padLength).toMatchObject({ type: "integer", title: "Digits" });
    expect(json.properties.allowManualCodes).toMatchObject({ type: "boolean", title: "Allow typed codes" });
  });

  it("spec 34: a version published before allowManualCodes existed still parses", () => {
    const type = getPolicyType(EMPLOYEE_ID_FORMAT)!;
    expect(type.schema.safeParse({ schemaVersion: 1, prefix: "ACM", separator: "-", padLength: 4, startAt: 1 }).success).toBe(true);
  });
});

describe("employee_id_format", () => {
  const type = getPolicyType(EMPLOYEE_ID_FORMAT)!;

  it("writes codes as prefix, separator and a zero-padded number", () => {
    expect(formatEmployeeId(EMPLOYEE_ID_FORMAT_DEFAULTS, 42)).toBe("EMP-0042");
    expect(formatEmployeeId({ ...EMPLOYEE_ID_FORMAT_DEFAULTS, prefix: "", separator: "", padLength: 6 }, 7)).toBe("000007");
    expect(formatEmployeeId({ ...EMPLOYEE_ID_FORMAT_DEFAULTS, padLength: 2 }, 12345)).toBe("EMP-12345");
  });

  it("describes a config by its first code", () => {
    expect(type.describe({ ...EMPLOYEE_ID_FORMAT_DEFAULTS, prefix: "ACM", startAt: 100 })).toBe("Codes look like ACM-0100");
  });

  it("allows the company, an entity or a branch, but not a group", () => {
    expect(type.scopes).toEqual(["none", "entity", "branch"]);
  });

  it("accepts the defaults and rejects every out-of-range setting", () => {
    expect(parsePolicyConfig(type, EMPLOYEE_ID_FORMAT_DEFAULTS).ok).toBe(true);
    const ok = (over: Record<string, unknown>): boolean => parsePolicyConfig(type, { ...EMPLOYEE_ID_FORMAT_DEFAULTS, ...over }).ok;
    expect(ok({ padLength: 0 })).toBe(false);
    expect(ok({ padLength: 11 })).toBe(false);
    expect(ok({ startAt: 0 })).toBe(false);
    expect(ok({ prefix: "ABCDEFGHIJK" })).toBe(false);
    expect(ok({ prefix: "A-B" })).toBe(false);
    expect(ok({ separator: "--" })).toBe(false);
    expect(ok({ separator: "#" })).toBe(false);
    expect(ok({ schemaVersion: 2 })).toBe(false);
    expect(ok({ prefix: "" })).toBe(true);
    expect(ok({ separator: "" })).toBe(true);
  });
});
