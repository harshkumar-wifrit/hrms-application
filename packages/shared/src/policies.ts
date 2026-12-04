import { z } from "zod";
import { calendarDate, reasonSchema } from "./common.ts";

// ─────────── Policy configuration (spec 33, PLT-007) ───────────
// Policies are admin-editable data that never rewrites history: each change is a new version with an effective date,
// and what applies on a day is read from the dates. The types themselves (their schemas and defaults) are registered
// in the API; the web only ever sees what the API returns, including a JSON Schema it builds the form from.

/** Where a version applies. Mirrors the Prisma `PolicyScopeType`. When several apply on a date the most specific wins: group, branch, entity, none. */
export const POLICY_SCOPE_TYPES = ["none", "entity", "branch", "group"] as const;
export type PolicyScopeType = (typeof POLICY_SCOPE_TYPES)[number];

/** `draft` has no authority; `active` is published and open-ended; `superseded` is published and closed by a later version. */
export const POLICY_VERSION_STATUSES = ["draft", "active", "superseded"] as const;
export type PolicyVersionStatus = (typeof POLICY_VERSION_STATUSES)[number];

export const POLICY_SCOPE_LABELS: Record<PolicyScopeType, string> = {
  none: "Whole company",
  entity: "Legal entity",
  branch: "Branch",
  group: "Group",
};

export const POLICY_SCOPE_ID_MAX_LENGTH = 100;

/** One version of a policy as the screens show it. Dates are calendar days (`YYYY-MM-DD`), not instants. */
export type PolicyVersionItem = {
  id: string;
  policyType: string;
  scopeType: PolicyScopeType;
  /** The entity, branch or group id; null for the whole company. */
  scopeId: string | null;
  /** e.g. "Whole company" or "Legal entity · Acme Textiles". */
  scopeLabel: string;
  version: number;
  effectiveFrom: string;
  /** Null while the version is open-ended (the latest one). */
  effectiveTo: string | null;
  config: Record<string, unknown>;
  /** The type's one-line description of this config, e.g. an example code. */
  summary: string;
  status: PolicyVersionStatus;
  /** Published and its range contains today in the tenant's time zone. */
  inForce: boolean;
  changeReason: string;
  /** Who created it, as a name (the id is not exposed). */
  createdBy: string;
  approvedBy: string | null;
  createdAt: string;
};

export type PolicyTypeSummary = {
  type: string;
  label: string;
  scopes: PolicyScopeType[];
  /** The company-wide version in force today; null when none was ever published, which means `summary` describes the built-in defaults. */
  current: PolicyVersionItem | null;
  /** What applies company-wide today, in words — the published version's or the defaults'. */
  summary: string;
  /** The next company-wide version, published but not yet started. */
  upcoming: PolicyVersionItem | null;
  /** Published versions across every scope. */
  versionCount: number;
  /** A draft is waiting to be published (any scope). */
  hasDraft: boolean;
};

export type PolicyListResponse = {
  items: PolicyTypeSummary[];
  /** Today in the tenant's time zone (`YYYY-MM-DD`) — what "in force" is measured against. */
  today: string;
};

export type PolicyScopeOptions = {
  entities: { id: string; name: string }[];
  branches: { id: string; name: string; legalEntityId: string }[];
};

export type PolicyTypeDetail = {
  type: PolicyTypeSummary;
  /** JSON Schema (draft 2020-12) of the type's config, generated from its Zod schema. The New version form is built from it. */
  jsonSchema: Record<string, unknown>;
  /** The config that applies when nothing was published. A new version starts from the current config, or from this. */
  defaults: Record<string, unknown>;
  /** Every version of this type, all scopes, newest effective date first. */
  versions: PolicyVersionItem[];
  scopeOptions: PolicyScopeOptions;
  today: string;
};

const effectiveDate = z
  .string({ message: "Choose the date this takes effect" })
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date this takes effect")
  .refine((value) => calendarDate.safeParse(value).success, "Choose a real calendar date");

const policyVersionBase = z.object({
  scopeType: z.enum(POLICY_SCOPE_TYPES, { message: "Choose where this applies" }),
  scopeId: z
    .string()
    .trim()
    .max(POLICY_SCOPE_ID_MAX_LENGTH, `Target must be ${POLICY_SCOPE_ID_MAX_LENGTH} characters or fewer`)
    .nullish()
    .transform((value) => (value ? value : null)),
  effectiveFrom: effectiveDate,
  config: z.record(z.string(), z.unknown(), { message: "Fill in the policy settings" }),
  changeReason: reasonSchema,
});

type ScopeFields = { scopeType: PolicyScopeType; scopeId: string | null };

/** A company-wide version names no target; every other scope names exactly one. */
const checkScopeTarget = (value: ScopeFields, ctx: z.RefinementCtx): void => {
  if (value.scopeType === "none" && value.scopeId !== null) {
    ctx.addIssue({ code: "custom", path: ["scopeId"], message: "A company-wide policy has no target" });
  }
  if (value.scopeType !== "none" && value.scopeId === null) {
    ctx.addIssue({ code: "custom", path: ["scopeId"], message: `Choose the ${POLICY_SCOPE_LABELS[value.scopeType].toLowerCase()} this applies to` });
  }
};

/** A new draft: where it applies, from which day, the config, and why. The config itself is checked against the type's own schema by the API. */
export const policyDraftSchema = policyVersionBase.superRefine(checkScopeTarget);
export type PolicyDraftInput = z.infer<typeof policyDraftSchema>;

/** A draft's scope is fixed when it is created; only the date, the config and the reason change. */
export const policyDraftEditSchema = policyVersionBase.pick({ effectiveFrom: true, config: true, changeReason: true });
export type PolicyDraftEditInput = z.infer<typeof policyDraftEditSchema>;

/** Everything a preview needs, without the reason (a preview writes nothing, so there is nothing to justify yet). */
export const policyPreviewSchema = policyVersionBase.omit({ changeReason: true }).superRefine(checkScopeTarget);
export type PolicyPreviewInput = z.infer<typeof policyPreviewSchema>;

export type PolicyDiffEntry = { field: string; from: unknown; to: unknown };

/** The read-only preview of a version (spec 33): what changes against the version it replaces, and from when. */
export type PolicyPreviewResponse = {
  scopeLabel: string;
  effectiveFrom: string;
  /** Where "from" comes from: the version this one will close, or the type's built-in defaults when the scope has none. */
  basis: "version" | "defaults";
  /** The version this one would close the day before it starts; null when it would be the scope's first. */
  replaces: { version: number; effectiveFrom: string; closesOn: string } | null;
  /** Only the settings that differ. Empty means the new version changes nothing. */
  changes: PolicyDiffEntry[];
  /** The new version starts in the past (in the tenant's time zone), so it changes how those days are read. */
  retroactive: boolean;
  /** Days between `effectiveFrom` and today when retroactive, else 0. */
  retroactiveDays: number;
  /** Reasons it could not be published as it stands (a closed period, a later version already starting). Empty when it can. */
  issues: string[];
  canPublish: boolean;
};

export type PolicyVersionResponse = { item: PolicyVersionItem };
