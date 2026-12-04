// Policy configuration (spec 33, PLT-007, HRO-002): the Settings → Policies tab's service.
//
// A policy type is registered in code (`lib/policy`); what this file manages is its VERSIONS. The rules, in one place:
//   - a published version is never edited. Changing a policy publishes the next version with a later `effectiveFrom`;
//     the previous one is closed the day before (`effectiveTo`, `superseded`) in the same transaction as the audit row;
//   - a draft is the proposed next version: one per (type, scope), editable, discardable, no authority until published;
//   - a change cannot take effect inside, or reach back over, a closed period (`PeriodLock`), and cannot start on or
//     before the day the latest version already started;
//   - what is in force on a date is read from the dates (`resolvePolicy`) — publishing a future-dated version leaves the
//     current one in force until then, with no scheduler.
// The database enforces the two rules that must never break even if this file is wrong: no overlapping published
// ranges for a scope, and no change to a published row by the application's roles (migration `policy_versions`).
import {
  POLICY_SCOPE_LABELS,
  type PolicyDraftEditInput,
  type PolicyDraftInput,
  type PolicyListResponse,
  type PolicyPreviewInput,
  type PolicyPreviewResponse,
  type PolicyScopeOptions,
  type PolicyScopeType,
  type PolicyTypeDetail,
  type PolicyTypeSummary,
  type PolicyVersionItem,
  OrgUnitStatus,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { addDaysToIso, daysBetweenIso, dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { diffConfig, formatDay, lockedPeriodMessage } from "../../lib/policy/diff.js";
import { findLockBlockingChange } from "../../lib/policy/period-lock.js";
import {
  getPolicyType,
  listPolicyTypes,
  parsePolicyConfig,
  policyJsonSchema,
  type PolicyConfig,
  type PolicyReferenceReader,
  type PolicyTypeDefinition,
} from "../../lib/policy/registry.js";
import "../../lib/policy/types/index.js";
import { runPolicyPublishedHooks } from "../../lib/policy/publish-hooks.js";
// Registers the holidays module's publish hook for `optional_holiday_eligibility` (spec 48) wherever policies are published.
import "../holidays/eligibility.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { displayName } from "./user-service.js";

type PolicyContext = { tenantId: string; actorUserId: string };

type Client = Pick<typeof tenantPrisma, "policyVersion" | "periodLock" | "legalEntity" | "branch" | "tenant" | "user">;

type VersionRow = Prisma.PolicyVersionModel;

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Policy not found");
const fieldError = (field: string, message: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

// The exclusion constraint (SQLSTATE 23P01) is the backstop for two publishes racing past the checks below. Under the
// driver adapter it can arrive as a known request error or as a bare driver error carrying the Postgres code.
const isExclusionViolation = (err: unknown): boolean => {
  if (!(err instanceof Error)) return false;
  const cause = err.cause as { originalCode?: unknown } | null | undefined;
  return cause?.originalCode === "23P01" || /PolicyVersion_no_overlap/.test(err.message);
};

const conflict = (message: string, field?: string): AppError => new AppError(409, "CONFLICT", message, field);

const isPublished = (row: Pick<VersionRow, "status">): boolean => row.status !== "draft";

const tenantToday = async (db: Client, tenantId: string): Promise<string> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  return todayInTimeZone(tenant?.timezone ?? "UTC");
};

const requireType = (type: string): PolicyTypeDefinition => {
  const definition = getPolicyType(type);
  if (!definition) throw notFound();
  return definition;
};

// ─── Reading ─────────────────────────────────────────────────────────────────────────────────────

type Labels = { people: Map<string, string>; scopes: Map<string, string> };

const scopeKey = (scopeType: PolicyScopeType, scopeId: string): string => `${scopeType}:${scopeId}`;

const loadLabels = async (db: Client, rows: readonly VersionRow[]): Promise<Labels> => {
  const userIds = [...new Set(rows.flatMap((row) => [row.createdBy, row.approvedBy]).filter((id): id is string => !!id))];
  const entityIds = [...new Set(rows.filter((row) => row.scopeType === "entity").map((row) => row.scopeId))];
  const branchIds = [...new Set(rows.filter((row) => row.scopeType === "branch").map((row) => row.scopeId))];

  const [users, entities, branches] = await Promise.all([
    userIds.length
      ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true, employee: { select: { name: true } } } })
      : [],
    entityIds.length ? db.legalEntity.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } }) : [],
    branchIds.length ? db.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } }) : [],
  ]);

  const scopes = new Map<string, string>();
  for (const entity of entities) scopes.set(scopeKey("entity", entity.id), entity.name);
  for (const branch of branches) scopes.set(scopeKey("branch", branch.id), branch.name);
  return { people: new Map(users.map((user) => [user.id, displayName(user)])), scopes };
};

const scopeLabelOf = (scopeType: PolicyScopeType, scopeId: string, labels: Labels): string => {
  if (scopeType === "none") return POLICY_SCOPE_LABELS.none;
  // A group has no table, so its id is its name; an entity or branch that cannot be named any more shows its kind.
  const name = scopeType === "group" ? scopeId : labels.scopes.get(scopeKey(scopeType, scopeId));
  return `${POLICY_SCOPE_LABELS[scopeType]} · ${name ?? "removed"}`;
};

const describeStored = (definition: PolicyTypeDefinition | undefined, raw: unknown): string => {
  if (!definition) return "Unknown policy";
  const parsed = definition.schema.safeParse(raw);
  return parsed.success ? definition.describe(parsed.data) : "Settings can't be read";
};

const asConfig = (raw: Prisma.JsonValue): Record<string, unknown> =>
  raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

const toItem = (row: VersionRow, today: string, labels: Labels): PolicyVersionItem => {
  const effectiveFrom = isoDateOf(row.effectiveFrom);
  const effectiveTo = row.effectiveTo ? isoDateOf(row.effectiveTo) : null;
  return {
    id: row.id,
    policyType: row.policyType,
    scopeType: row.scopeType,
    scopeId: row.scopeId === "" ? null : row.scopeId,
    scopeLabel: scopeLabelOf(row.scopeType, row.scopeId, labels),
    version: row.version,
    effectiveFrom,
    effectiveTo,
    config: asConfig(row.config),
    summary: describeStored(getPolicyType(row.policyType), row.config),
    status: row.status,
    inForce: isPublished(row) && effectiveFrom <= today && (effectiveTo === null || effectiveTo >= today),
    changeReason: row.changeReason,
    createdBy: labels.people.get(row.createdBy) ?? "Unknown",
    approvedBy: row.approvedBy ? (labels.people.get(row.approvedBy) ?? "Unknown") : null,
    createdAt: row.createdAt.toISOString(),
  };
};

const summarise = (definition: PolicyTypeDefinition, rows: readonly VersionRow[], today: string, labels: Labels): PolicyTypeSummary => {
  const published = rows.filter(isPublished);
  const companyWide = published.filter((row) => row.scopeType === "none");
  const current = companyWide.find((row) => isoDateOf(row.effectiveFrom) <= today && (!row.effectiveTo || isoDateOf(row.effectiveTo) >= today));
  const upcoming = companyWide
    .filter((row) => isoDateOf(row.effectiveFrom) > today)
    .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())[0];

  return {
    type: definition.type,
    label: definition.label,
    scopes: [...definition.scopes],
    current: current ? toItem(current, today, labels) : null,
    summary: current ? describeStored(definition, current.config) : definition.describe(definition.defaults),
    upcoming: upcoming ? toItem(upcoming, today, labels) : null,
    versionCount: published.length,
    hasDraft: rows.some((row) => row.status === "draft"),
  };
};

export const listPolicies = async (ctx: PolicyContext): Promise<PolicyListResponse> => {
  const [today, rows] = await Promise.all([
    tenantToday(tenantPrisma, ctx.tenantId),
    tenantPrisma.policyVersion.findMany({ orderBy: [{ effectiveFrom: "asc" }, { version: "asc" }] }),
  ]);
  const labels = await loadLabels(tenantPrisma, rows);
  return {
    today,
    items: listPolicyTypes().map((definition) =>
      summarise(
        definition,
        rows.filter((row) => row.policyType === definition.type),
        today,
        labels,
      ),
    ),
  };
};

const loadScopeOptions = async (db: Client, definition: PolicyTypeDefinition): Promise<PolicyScopeOptions> => {
  const [entities, branches] = await Promise.all([
    definition.scopes.includes("entity")
      ? db.legalEntity.findMany({ where: { status: OrgUnitStatus.Active }, select: { id: true, name: true }, orderBy: { name: "asc" } })
      : [],
    definition.scopes.includes("branch")
      ? db.branch.findMany({ where: { status: OrgUnitStatus.Active }, select: { id: true, name: true, legalEntityId: true }, orderBy: { name: "asc" } })
      : [],
  ]);
  return { entities, branches };
};

export const getPolicy = async (type: string, ctx: PolicyContext): Promise<PolicyTypeDetail> => {
  const definition = requireType(type);
  const [today, rows, scopeOptions] = await Promise.all([
    tenantToday(tenantPrisma, ctx.tenantId),
    tenantPrisma.policyVersion.findMany({ where: { policyType: type }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }] }),
    loadScopeOptions(tenantPrisma, definition),
  ]);
  const labels = await loadLabels(tenantPrisma, rows);
  return {
    type: summarise(definition, rows, today, labels),
    jsonSchema: policyJsonSchema(definition),
    defaults: definition.defaults,
    versions: rows.map((row) => toItem(row, today, labels)),
    scopeOptions,
    today,
  };
};

// ─── Checks shared by preview, draft and publish ─────────────────────────────────────────────────

type ScopeRef = { scopeType: PolicyScopeType; scopeId: string };

const toScopeRef = (input: { scopeType: PolicyScopeType; scopeId: string | null }): ScopeRef => ({
  scopeType: input.scopeType,
  scopeId: input.scopeId ?? "",
});

/** "Legal entity · Acme Textiles" for a scope that has no version yet (a preview). */
const labelForScope = async (db: Client, scope: ScopeRef): Promise<string> => {
  const scopes = new Map<string, string>();
  if (scope.scopeType === "entity") {
    const entity = await db.legalEntity.findUnique({ where: { id: scope.scopeId }, select: { name: true } });
    if (entity) scopes.set(scopeKey("entity", scope.scopeId), entity.name);
  }
  if (scope.scopeType === "branch") {
    const branch = await db.branch.findUnique({ where: { id: scope.scopeId }, select: { name: true } });
    if (branch) scopes.set(scopeKey("branch", scope.scopeId), branch.name);
  }
  return scopeLabelOf(scope.scopeType, scope.scopeId, { people: new Map(), scopes });
};

/** The type must allow the scope, and an entity or branch target must be one of this tenant's active units. */
const validateScope = async (db: Client, definition: PolicyTypeDefinition, scope: ScopeRef): Promise<void> => {
  if (!definition.scopes.includes(scope.scopeType)) {
    throw fieldError("scopeType", `${definition.label} can't be set ${POLICY_SCOPE_LABELS[scope.scopeType].toLowerCase()}-wide`);
  }
  if (scope.scopeType === "entity") {
    const entity = await db.legalEntity.findUnique({ where: { id: scope.scopeId }, select: { status: true } });
    if (!entity || entity.status !== OrgUnitStatus.Active) throw fieldError("scopeId", "Choose a legal entity from your company");
  }
  if (scope.scopeType === "branch") {
    const branch = await db.branch.findUnique({ where: { id: scope.scopeId }, select: { status: true } });
    if (!branch || branch.status !== OrgUnitStatus.Active) throw fieldError("scopeId", "Choose a branch from your company");
  }
};

const validateConfig = (definition: PolicyTypeDefinition, raw: unknown): PolicyConfig => {
  const parsed = parsePolicyConfig(definition, raw);
  if (!parsed.ok) throw fieldError(parsed.field, parsed.message);
  return parsed.config;
};

/** Ids inside the config must be this tenant's (spec 48): the type's own check, run with the tenant-scoped client. */
const validateReferences = async (db: PolicyReferenceReader, definition: PolicyTypeDefinition, config: PolicyConfig): Promise<void> => {
  const problem = definition.checkReferences ? await definition.checkReferences(db, config) : null;
  if (problem) throw fieldError(problem.field, problem.message);
};

/** Which legal entity's period locks a change at this scope is subject to; null means every entity's. */
const lockEntityOf = async (db: Client, scope: ScopeRef): Promise<string | null> => {
  if (scope.scopeType === "entity") return scope.scopeId;
  if (scope.scopeType === "branch") {
    const branch = await db.branch.findUnique({ where: { id: scope.scopeId }, select: { legalEntityId: true } });
    return branch?.legalEntityId ?? null;
  }
  return null;
};

/** The scope's latest published version — the open-ended one a new version would close. */
const latestPublished = (db: Client, definition: PolicyTypeDefinition, scope: ScopeRef): Promise<VersionRow | null> =>
  db.policyVersion.findFirst({
    where: { policyType: definition.type, scopeType: scope.scopeType, scopeId: scope.scopeId, status: { not: "draft" } },
    orderBy: { version: "desc" },
  });

type Plan = { latest: VersionRow | null; issues: string[] };

/** Everything that would stop `effectiveFrom` from being published for this scope, as sentences a person can act on. */
const planPublish = async (db: Client, ctx: PolicyContext, definition: PolicyTypeDefinition, scope: ScopeRef, effectiveFrom: string): Promise<Plan> => {
  const issues: string[] = [];
  const latest = await latestPublished(db, definition, scope);

  if (latest && effectiveFrom <= isoDateOf(latest.effectiveFrom)) {
    issues.push(
      `Version ${latest.version} already takes effect on ${formatDay(isoDateOf(latest.effectiveFrom))}. A new version has to start after it.`,
    );
  }

  const locked = await findLockBlockingChange(ctx.tenantId, await lockEntityOf(db, scope), effectiveFrom, db);
  if (locked) issues.push(lockedPeriodMessage(locked));

  return { latest, issues };
};

// ─── Preview ─────────────────────────────────────────────────────────────────────────────────────

/** Read-only: validates and compares, writes nothing. A problem a publish would hit is reported as data, not thrown. */
export const previewPolicy = async (type: string, input: PolicyPreviewInput, ctx: PolicyContext): Promise<PolicyPreviewResponse> => {
  const definition = requireType(type);
  const scope = toScopeRef(input);
  const config = validateConfig(definition, input.config);
  await validateScope(tenantPrisma, definition, scope);
  await validateReferences(tenantPrisma, definition, config);

  const [today, plan] = await Promise.all([
    tenantToday(tenantPrisma, ctx.tenantId),
    planPublish(tenantPrisma, ctx, definition, scope, input.effectiveFrom),
  ]);
  const basisConfig = plan.latest ? asConfig(plan.latest.config) : definition.defaults;
  const retroactiveDays = Math.max(0, daysBetweenIso(input.effectiveFrom, today));

  return {
    scopeLabel: await labelForScope(tenantPrisma, scope),
    effectiveFrom: input.effectiveFrom,
    basis: plan.latest ? "version" : "defaults",
    replaces: plan.latest
      ? {
          version: plan.latest.version,
          effectiveFrom: isoDateOf(plan.latest.effectiveFrom),
          closesOn: addDaysToIso(input.effectiveFrom, -1),
        }
      : null,
    changes: diffConfig(basisConfig, config),
    retroactive: retroactiveDays > 0,
    retroactiveDays,
    issues: plan.issues,
    canPublish: plan.issues.length === 0,
  };
};

// ─── Drafts ──────────────────────────────────────────────────────────────────────────────────────

const itemOf = async (db: Client, row: VersionRow, ctx: PolicyContext): Promise<PolicyVersionItem> =>
  toItem(row, await tenantToday(db, ctx.tenantId), await loadLabels(db, [row]));

export const createDraft = async (type: string, input: PolicyDraftInput, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  const definition = requireType(type);
  const scope = toScopeRef(input);
  const config = validateConfig(definition, input.config);

  try {
    return await tenantTransaction(async (tx) => {
    await validateScope(tx, definition, scope);
    await validateReferences(tx, definition, config);

    const existingDraft = await tx.policyVersion.findFirst({
      where: { policyType: type, scopeType: scope.scopeType, scopeId: scope.scopeId, status: "draft" },
      select: { id: true },
    });
    if (existingDraft) throw conflict("A draft for this scope is already waiting. Edit or discard it before starting another.");

    // The next number for the scope, counting every version ever made (a discarded draft frees its number).
    const last = await tx.policyVersion.findFirst({
      where: { policyType: type, scopeType: scope.scopeType, scopeId: scope.scopeId },
      orderBy: { version: "desc" },
      select: { version: true },
    });

    const created = await tx.policyVersion.create({
      data: {
        tenantId: ctx.tenantId,
        policyType: type,
        scopeType: scope.scopeType,
        scopeId: scope.scopeId,
        version: (last?.version ?? 0) + 1,
        effectiveFrom: dateOfIso(input.effectiveFrom),
        config: config as Prisma.InputJsonValue,
        status: "draft",
        changeReason: input.changeReason,
        createdBy: ctx.actorUserId,
      },
    });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "policy.draft_create",
      recordType: "PolicyVersion",
      recordId: created.id,
      diff: {
        version: { from: null, to: created.version },
        scope: { from: null, to: scopeKey(scope.scopeType, scope.scopeId) },
        effectiveFrom: { from: null, to: input.effectiveFrom },
        config: { from: null, to: config },
      },
      reason: input.changeReason,
    });

    return itemOf(tx, created, ctx);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict("A draft for this scope is already waiting. Edit or discard it before starting another.");
    throw err;
  }
};

const loadDraft = async (db: Client, id: string): Promise<VersionRow> => {
  const row = await db.policyVersion.findUnique({ where: { id } });
  if (!row) throw notFound();
  if (row.status !== "draft") {
    throw conflict(`Version ${row.version} is published and can't be changed. Publish a new version instead.`);
  }
  return row;
};

export const updateDraft = async (id: string, input: PolicyDraftEditInput, ctx: PolicyContext): Promise<PolicyVersionItem> =>
  tenantTransaction(async (tx) => {
    const draft = await loadDraft(tx, id);
    const definition = getPolicyType(draft.policyType);
    if (!definition) throw conflict("This policy type is no longer defined.");
    const config = validateConfig(definition, input.config);
    await validateReferences(tx, definition, config);

    const diff: AuditDiff = {};
    const before = isoDateOf(draft.effectiveFrom);
    if (before !== input.effectiveFrom) diff.effectiveFrom = { from: before, to: input.effectiveFrom };
    if (diffConfig(asConfig(draft.config), config).length > 0) diff.config = { from: asConfig(draft.config), to: config };
    if (draft.changeReason !== input.changeReason) diff.changeReason = { from: draft.changeReason, to: input.changeReason };

    // Nothing changed: no write, no audit row.
    if (Object.keys(diff).length === 0) return itemOf(tx, draft, ctx);

    const updated = await tx.policyVersion.update({
      where: { id },
      data: { effectiveFrom: dateOfIso(input.effectiveFrom), config: config as Prisma.InputJsonValue, changeReason: input.changeReason },
    });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "policy.draft_update",
      recordType: "PolicyVersion",
      recordId: id,
      diff,
      reason: input.changeReason,
    });

    return itemOf(tx, updated, ctx);
  });

export const discardDraft = async (id: string, ctx: PolicyContext): Promise<void> =>
  tenantTransaction(async (tx) => {
    const draft = await loadDraft(tx, id);
    await tx.policyVersion.delete({ where: { id } });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "policy.discard",
      recordType: "PolicyVersion",
      recordId: id,
      diff: {
        version: { from: draft.version, to: null },
        config: { from: asConfig(draft.config), to: null },
      },
    });
  });

// ─── Publishing ──────────────────────────────────────────────────────────────────────────────────

/**
 * Serialises publishes of one (type, scope) for the rest of the transaction. Two publishes of the same scope would
 * otherwise both read the same "latest" version and race to close it; of different scopes they do not interact, so
 * they stay concurrent (a SERIALIZABLE transaction would make unrelated scopes of one tenant abort each other).
 */
const lockScope = async (tx: Pick<TenantTransactionClient, "$executeRaw">, tenantId: string, type: string, scope: ScopeRef): Promise<void> => {
  const key = `policy:${tenantId}:${type}:${scopeKey(scope.scopeType, scope.scopeId)}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
};

/**
 * Makes a draft the version in force from its `effectiveFrom`, and closes the scope's previous version the day before.
 * One transaction with the `policy.publish` audit row: if the audit insert fails, nothing is published.
 */
export const publishDraft = async (id: string, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  try {
    return await tenantTransaction(async (tx) => {
        // Find the scope, wait for any publish already under way on it, then read the draft: by then a racing
        // publish has committed, and this one sees the draft as published and refuses.
        const peek = await tx.policyVersion.findUnique({ where: { id }, select: { policyType: true, scopeType: true, scopeId: true } });
        if (!peek) throw notFound();
        await lockScope(tx, ctx.tenantId, peek.policyType, { scopeType: peek.scopeType, scopeId: peek.scopeId });

        const draft = await loadDraft(tx, id);
        const definition = getPolicyType(draft.policyType);
        if (!definition) throw conflict("This policy type is no longer defined.");

        // A draft saved before the type's schema changed must not be published as it is.
        const config = validateConfig(definition, draft.config);
        const scope: ScopeRef = { scopeType: draft.scopeType, scopeId: draft.scopeId };
        const effectiveFrom = isoDateOf(draft.effectiveFrom);

        await validateScope(tx, definition, scope);
        await validateReferences(tx, definition, config);
        const plan = await planPublish(tx, ctx, definition, scope, effectiveFrom);
        if (plan.issues.length > 0) throw conflict(plan.issues[0]!, "effectiveFrom");

        // Close the previous version first: the exclusion constraint checks each statement, and the two ranges must never overlap.
        const closesOn = addDaysToIso(effectiveFrom, -1);
        if (plan.latest) {
          await tx.policyVersion.update({
            where: { id: plan.latest.id },
            data: { effectiveTo: dateOfIso(closesOn), status: "superseded" },
          });
        }

        const published = await tx.policyVersion.update({ where: { id }, data: { status: "active", approvedBy: ctx.actorUserId } });

        const diff: AuditDiff = {
          config: { from: plan.latest ? asConfig(plan.latest.config) : definition.defaults, to: config },
          version: { from: plan.latest?.version ?? null, to: draft.version },
          effectiveFrom: { from: plan.latest ? isoDateOf(plan.latest.effectiveFrom) : null, to: effectiveFrom },
          scope: { from: null, to: scopeKey(scope.scopeType, scope.scopeId) },
        };
        if (plan.latest) diff.previousEffectiveTo = { from: null, to: closesOn };

        await writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.actorUserId,
          action: "policy.publish",
          recordType: "PolicyVersion",
          recordId: id,
          diff,
          reason: draft.changeReason,
        });

        // Records that depend on this type are brought in line in the same transaction (e.g. spec 48's optional picks).
        await runPolicyPublishedHooks(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.actorUserId,
          policyType: draft.policyType,
          versionId: id,
          scopeType: scope.scopeType,
          scopeId: scope.scopeId,
          effectiveFrom,
        });

        return itemOf(tx, published, ctx);
    });
  } catch (err) {
    if (isExclusionViolation(err)) {
      throw conflict("This policy was changed at the same time by someone else. Reload and try again.");
    }
    throw err;
  }
};
