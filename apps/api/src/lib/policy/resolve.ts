// `resolvePolicy` — the version of a policy in force on a date (spec 33, AC-03).
//
// Calculations must pass the date they compute FOR, never "now": an October payroll run in November reads the
// October version, which is the whole point of effective dating. The date is a plain `YYYY-MM-DD` on purpose — an
// instant would have to be turned into a day in some time zone, and picking the wrong one is how a rule starts to
// apply a day early or late.
//
// Most specific scope wins: group, then branch, then entity, then company-wide, then the type's defaults.
import type { PolicyScopeType } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { dateOfIso, isoDateOf } from "../dates.js";
import { tenantPrisma } from "../tenant-scope.js";
import { getPolicyType, parsePolicyConfig, type PolicyConfig } from "./registry.js";
import "./types/index.js";

/** What the caller is computing for. Each id is optional; a scope with no id here cannot match. */
export type PolicyScope = { entityId?: string | null; branchId?: string | null; groupId?: string | null };

export type ResolvedPolicy<TConfig extends PolicyConfig = PolicyConfig> = {
  type: string;
  config: TConfig;
  /** `defaults` when no published version covers the date in any scope the caller named. */
  source: "version" | "defaults";
  versionId: string | null;
  version: number | null;
  scopeType: PolicyScopeType | null;
  scopeId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
};

type VersionReader = {
  policyVersion: { findMany: (args: Prisma.PolicyVersionFindManyArgs) => PromiseLike<Prisma.PolicyVersionModel[]> };
};

/** Higher wins. */
const SPECIFICITY: Record<PolicyScopeType, number> = { none: 0, entity: 1, branch: 2, group: 3 };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const scopeCandidates = (scope: PolicyScope): { scopeType: PolicyScopeType; scopeId: string }[] => [
  { scopeType: "none", scopeId: "" },
  ...(scope.entityId ? [{ scopeType: "entity" as const, scopeId: scope.entityId }] : []),
  ...(scope.branchId ? [{ scopeType: "branch" as const, scopeId: scope.branchId }] : []),
  ...(scope.groupId ? [{ scopeType: "group" as const, scopeId: scope.groupId }] : []),
];

export const resolvePolicy = async (
  tenantId: string,
  type: string,
  scope: PolicyScope,
  onDate: string,
  db: VersionReader = tenantPrisma,
): Promise<ResolvedPolicy> => {
  const definition = getPolicyType(type);
  if (!definition) throw new Error(`Unknown policy type: ${type}`);
  if (!ISO_DATE.test(onDate)) throw new Error(`resolvePolicy needs the date it computes for as YYYY-MM-DD, got "${onDate}"`);

  const day = dateOfIso(onDate);
  const candidates = scopeCandidates(scope);
  const rows = await db.policyVersion.findMany({
    where: {
      tenantId,
      policyType: type,
      // Only published versions have authority; superseded ones still answer for the days they covered.
      status: { in: ["active", "superseded"] },
      effectiveFrom: { lte: day },
      AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] }, { OR: candidates }],
    },
  });

  // The database forbids two published versions of one scope covering a day, so there is at most one per scope.
  const winner = rows
    // The query already narrowed to these scopes; checking again keeps the precedence below honest whatever the reader returns.
    .filter((row) => candidates.some((c) => c.scopeType === row.scopeType && c.scopeId === row.scopeId))
    .filter((row) => definition.scopes.includes(row.scopeType))
    .sort((a, b) => SPECIFICITY[b.scopeType] - SPECIFICITY[a.scopeType])[0];

  if (!winner) {
    return {
      type,
      config: definition.defaults,
      source: "defaults",
      versionId: null,
      version: null,
      scopeType: null,
      scopeId: null,
      effectiveFrom: null,
      effectiveTo: null,
    };
  }

  // A stored config always parses (strict schema + schemaVersion). If it does not, a type changed its shape without
  // migrating its old versions — fail loudly rather than calculate with something half-understood.
  const parsed = parsePolicyConfig(definition, winner.config);
  if (!parsed.ok) {
    throw new Error(`Stored ${type} v${winner.version} no longer satisfies its schema: ${parsed.message}`);
  }

  return {
    type,
    config: parsed.config,
    source: "version",
    versionId: winner.id,
    version: winner.version,
    scopeType: winner.scopeType,
    scopeId: winner.scopeId === "" ? null : winner.scopeId,
    effectiveFrom: isoDateOf(winner.effectiveFrom),
    effectiveTo: winner.effectiveTo ? isoDateOf(winner.effectiveTo) : null,
  };
};
