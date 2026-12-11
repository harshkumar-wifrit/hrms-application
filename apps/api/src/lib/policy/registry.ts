// The policy type registry (spec 33, PLT-007): "configure, don't hardcode" with a typed schema for every type.
//
// A policy type is registered IN CODE by the spec that owns it — it is not a generic key-value store. Registering
// gives the framework everything it needs: the Zod schema a stored config must satisfy (strict, so a stored version
// always parses), the defaults that apply when nothing was published, which scopes the type may be narrowed to, and a
// one-line description of a config for the screens. Versions of a type are then data (`PolicyVersion` rows).
//
// To add a type: write `types/<name>.ts` that calls `registerPolicyType()` and import it from `types/index.ts`.
// Phase 1 registers exactly one real type, `employee_id_format`; there are no placeholders.
import { z, type ZodType } from "zod";
import type { PolicyScopeType } from "@hrms/shared";
import type { TenantTransactionClient } from "../tenant-scope.js";

export type PolicyConfig = Record<string, unknown>;

export type PolicyTypeDefinition<TConfig extends PolicyConfig = PolicyConfig> = {
  /** Stored on every version as `policyType`. Lower snake case; never renamed once a version exists. */
  type: string;
  /** What the screens call it. */
  label: string;
  /** Where a version of this type may be narrowed to. Must include `none`: a company-wide answer always exists. */
  scopes: readonly PolicyScopeType[];
  /** Permission needed to publish or replace a published version. */
  publishPermission?: "policy:configure" | "leave:policy";
  /**
   * What a stored config must satisfy. Use `z.strictObject` and carry a `schemaVersion` so a later change to the
   * shape can migrate old versions instead of orphaning them.
   */
  schema: ZodType<TConfig>;
  /** What applies when no version was published (and what a first version starts from). Must satisfy `schema`. */
  defaults: TConfig;
  /** One line about a config, for the list and the timeline. */
  describe: (config: TConfig) => string;
  /**
   * Optional: ids inside a config that must name this tenant's records (departments, designations…). Called with the
   * tenant-scoped client whenever a draft is saved or published, so another tenant's id is simply "not found". Returns
   * the first problem (the field as `config.<path>`), or null.
   */
  checkReferences?: (db: PolicyReferenceReader, config: TConfig) => Promise<{ field: string; message: string } | null>;
  /** Effective-date checks that can vary with the selected policy scope or scheduled work. */
  validateBeforePublish?: (
    db: PolicyReferenceReader,
    config: TConfig,
    scope: { scopeType: PolicyScopeType; scopeId: string },
    effectiveFrom: string,
    context: PolicyPublishContext,
  ) => Promise<{ field: string; message: string } | null>;
};

/** Facts the publish path knows and a type check may need: today in the tenant's time zone, and a version being replaced. */
export type PolicyPublishContext = { today: string; replacingId: string | null };

/** What `checkReferences` may read: the tenant-scoped client or a transaction of it. */
export type PolicyReferenceReader = Pick<TenantTransactionClient, "department" | "designation" | "branch" | "legalEntity" | "employeeGroup" | "shiftVersion" | "policyVersion" | "leaveType" | "documentType">;

const TYPE_NAME = /^[a-z][a-z0-9_]*$/;

const registry = new Map<string, PolicyTypeDefinition>();

export const registerPolicyType = <TConfig extends PolicyConfig>(definition: PolicyTypeDefinition<TConfig>): void => {
  if (!TYPE_NAME.test(definition.type)) {
    throw new Error(`Policy type "${definition.type}" must be lower snake case`);
  }
  if (registry.has(definition.type)) {
    throw new Error(`Policy type "${definition.type}" is already registered`);
  }
  if (!definition.scopes.includes("none")) {
    throw new Error(`Policy type "${definition.type}" must allow the "none" (company-wide) scope`);
  }
  if (typeof definition.defaults.schemaVersion !== "number") {
    throw new Error(`Policy type "${definition.type}": defaults must carry a numeric schemaVersion`);
  }
  const defaults = definition.schema.safeParse(definition.defaults);
  if (!defaults.success) {
    throw new Error(`Policy type "${definition.type}": defaults do not satisfy its own schema (${defaults.error.issues[0]?.message})`);
  }
  registry.set(definition.type, definition as unknown as PolicyTypeDefinition);
};

export const getPolicyType = (type: string): PolicyTypeDefinition | undefined => registry.get(type);

/** Registered types, by label. */
export const listPolicyTypes = (): PolicyTypeDefinition[] =>
  [...registry.values()].sort((a, b) => a.label.localeCompare(b.label));

export type ParsedConfig = { ok: true; config: PolicyConfig } | { ok: false; field: string; message: string };

/** Validates a config against the type's schema. The failure names the setting (`config.prefix`) and carries Zod's message. */
export const parsePolicyConfig = (definition: PolicyTypeDefinition, raw: unknown): ParsedConfig => {
  const parsed = definition.schema.safeParse(raw);
  if (parsed.success) return { ok: true, config: parsed.data };
  const issue = parsed.error.issues[0];
  const path = issue?.path.join(".");
  return { ok: false, field: path ? `config.${path}` : "config", message: issue?.message ?? "Check the policy settings" };
};

/** The type's config as JSON Schema, for the form (the web builds its inputs from this, so a new type needs no new screen). */
export const policyJsonSchema = (definition: PolicyTypeDefinition): Record<string, unknown> =>
  z.toJSONSchema(definition.schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
