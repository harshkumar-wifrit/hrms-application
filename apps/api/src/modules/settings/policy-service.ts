// Policy configuration (spec 33, PLT-007, HRO-002): the Settings → Policies tab's service.
//
// A policy type is registered in code (`lib/policy`); what this file manages is its VERSIONS. The rules, in one place:
//   - a published version is never edited. A version's place on the timeline is its dates: publishing a version closes
//     the one before it the day before it starts, and ends itself the day before the next version starts (if any). So a
//     current policy can be placed before an already-scheduled one, and a version can be inserted between two;
//   - a scheduled (not yet started) version can be cancelled, or corrected by a replacement that cancels it and publishes
//     the new one in the same transaction; a cancelled version keeps its row and never applies;
//   - a draft is the proposed next version: one per (type, scope), editable, discardable, no authority until published;
//   - a change cannot take effect inside, or reach back over, a closed period (`PeriodLock`), and cannot start on the
//     same day as another version of its scope;
//   - what is in force on a date is read from the dates (`resolvePolicy`) — publishing a future-dated version leaves the
//     current one in force until then, with no scheduler.
// The database enforces the two rules that must never break even if this file is wrong: no overlapping published
// ranges for a scope, and no change to a published row by the application's roles (migration `policy_versions`).
import {
  POLICY_SCOPE_LABELS,
  type PolicyCancelInput,
  type PolicyDraftEditInput,
  type PolicyDraftInput,
  type PolicyReplaceInput,
  type PolicyDeactivateInput,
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
import { findLockBlockingChange, holdAttendanceEntityLocks } from "../../lib/policy/period-lock.js";
import {
  getPolicyType,
  listPolicyTypes,
  parsePolicyConfig,
  policyJsonSchema,
  type PolicyConfig,
  type PolicyPublishContext,
  type PolicyReferenceReader,
  type PolicyTypeDefinition,
} from "../../lib/policy/registry.js";
import "../../lib/policy/types/index.js";
import { ATTENDANCE_PERIOD, attendancePeriodSchema } from "../../lib/policy/types/attendance-rules.js";
import { attendanceCyclePreview } from "./attendance-cycle-preview.js";
import { runPolicyPublishedHooks } from "../../lib/policy/publish-hooks.js";
// Registers the holidays module's publish hook for `optional_holiday_eligibility` (spec 48) wherever policies are published.
import "../holidays/eligibility.js";
import "../attendance/policy-publish.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { displayName } from "./user-service.js";

type PolicyContext = { tenantId: string; actorUserId: string };

type Client = Pick<typeof tenantPrisma, "policyVersion" | "periodLock" | "legalEntity" | "branch" | "employeeGroup" | "tenant" | "user">;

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

/** The policy guard trigger refused a change inside a closed period (its message, not every P0001 from that trigger). */
const isLockedPeriodRefusal = (err: unknown): boolean => err instanceof Error && /would (take effect inside|alter) a locked period/.test(err.message);

const conflict = (message: string, field?: string): AppError => new AppError(409, "CONFLICT", message, field);

/** Published and not withdrawn: the versions that occupy dates and can apply. Drafts and cancelled versions never do. */
const isPublished = (row: Pick<VersionRow, "status">): boolean => row.status === "active" || row.status === "superseded";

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
  const groupIds = [...new Set(rows.filter((row) => row.scopeType === "group").map((row) => row.scopeId))];

  const [users, entities, branches, groups] = await Promise.all([
    userIds.length
      ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true, employee: { select: { name: true } } } })
      : [],
    entityIds.length ? db.legalEntity.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } }) : [],
    branchIds.length ? db.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } }) : [],
    groupIds.length ? db.employeeGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, code: true, name: true } }) : [],
  ]);

  const scopes = new Map<string, string>();
  for (const entity of entities) scopes.set(scopeKey("entity", entity.id), entity.name);
  for (const branch of branches) scopes.set(scopeKey("branch", branch.id), branch.name);
  for (const group of groups) scopes.set(scopeKey("group", group.id), `${group.code} · ${group.name}`);
  return { people: new Map(users.map((user) => [user.id, displayName(user)])), scopes };
};

const scopeLabelOf = (scopeType: PolicyScopeType, scopeId: string, labels: Labels): string => {
  if (scopeType === "none") return POLICY_SCOPE_LABELS.none;
  const name = labels.scopes.get(scopeKey(scopeType, scopeId));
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
  const [entities, branches, groups] = await Promise.all([
    definition.scopes.includes("entity")
      ? db.legalEntity.findMany({ where: { status: OrgUnitStatus.Active }, select: { id: true, name: true }, orderBy: { name: "asc" } })
      : [],
    definition.scopes.includes("branch")
      ? db.branch.findMany({ where: { status: OrgUnitStatus.Active }, select: { id: true, name: true, legalEntityId: true }, orderBy: { name: "asc" } })
      : [],
    definition.scopes.includes("group")
      ? db.employeeGroup.findMany({ where: { status: OrgUnitStatus.Active }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } })
      : [],
  ]);
  return { entities, branches, groups };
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
  if (scope.scopeType === "group") {
    const group = await db.employeeGroup.findUnique({ where: { id: scope.scopeId }, select: { code: true, name: true } });
    if (group) scopes.set(scopeKey("group", scope.scopeId), `${group.code} · ${group.name}`);
  }
  return scopeLabelOf(scope.scopeType, scope.scopeId, { people: new Map(), scopes });
};

/** The type must allow the scope, and a target must be one of this tenant's active units or policy groups. */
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
  if (scope.scopeType === "group") {
    const group = await db.employeeGroup.findUnique({ where: { id: scope.scopeId }, select: { status: true } });
    if (!group || group.status !== OrgUnitStatus.Active) throw fieldError("scopeId", "Choose an active employee group from your company");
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

const validateForPublish = async (
  db: PolicyReferenceReader,
  definition: PolicyTypeDefinition,
  config: PolicyConfig,
  scope: ScopeRef,
  effectiveFrom: string,
  context: PolicyPublishContext,
): Promise<{ field: string; message: string } | null> =>
  definition.validateBeforePublish
    ? definition.validateBeforePublish(db, config, scope, effectiveFrom, context)
    : null;

/** Which legal entity's period locks a change at this scope is subject to; null means every entity's. */
const lockEntityOf = async (db: Client, scope: ScopeRef): Promise<string | null> => {
  if (scope.scopeType === "entity") return scope.scopeId;
  if (scope.scopeType === "branch") {
    const branch = await db.branch.findUnique({ where: { id: scope.scopeId }, select: { legalEntityId: true } });
    return branch?.legalEntityId ?? null;
  }
  return null;
};

/** The scope's published versions in date order. A cancelled or draft version is not on the timeline. */
const liveVersions = (db: Client, definition: PolicyTypeDefinition, scope: ScopeRef, exceptId?: string): Promise<VersionRow[]> =>
  db.policyVersion.findMany({
    where: {
      policyType: definition.type,
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      status: { in: ["active", "superseded"] },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    orderBy: [{ effectiveFrom: "asc" }, { version: "asc" }],
  });

/**
 * Where a version starting `effectiveFrom` sits on the scope's timeline: the published version before it (which it ends the day
 * before it starts) and the one after it (which it ends before). Two versions cannot start on the same day.
 */
type Placement = { before: VersionRow | null; after: VersionRow | null; issues: string[] };

const placeVersion = async (
  db: Client,
  ctx: PolicyContext,
  definition: PolicyTypeDefinition,
  scope: ScopeRef,
  effectiveFrom: string,
  exceptId?: string,
): Promise<Placement> => {
  const issues: string[] = [];
  const live = await liveVersions(db, definition, scope, exceptId);
  const sameDay = live.find((row) => isoDateOf(row.effectiveFrom) === effectiveFrom);
  if (sameDay) {
    issues.push(`Version ${sameDay.version} already takes effect on ${formatDay(effectiveFrom)}. Choose a different date.`);
  }
  const before = [...live].reverse().find((row) => isoDateOf(row.effectiveFrom) < effectiveFrom) ?? null;
  const after = live.find((row) => isoDateOf(row.effectiveFrom) > effectiveFrom) ?? null;

  const locked = await findLockBlockingChange(ctx.tenantId, await lockEntityOf(db, scope), effectiveFrom, db);
  if (locked) issues.push(lockedPeriodMessage(locked));

  return { before, after, issues };
};

/** The version before this one is still running on the day this one starts: it has to end the day before. */
const closesBefore = (before: VersionRow | null, effectiveFrom: string): boolean =>
  before !== null && (before.effectiveTo === null || isoDateOf(before.effectiveTo) >= effectiveFrom);

// ─── Preview ─────────────────────────────────────────────────────────────────────────────────────

/** Read-only: validates and compares, writes nothing. A problem a publish would hit is reported as data, not thrown. */
export const previewPolicy = async (type: string, input: PolicyPreviewInput, ctx: PolicyContext): Promise<PolicyPreviewResponse> => {
  const definition = requireType(type);
  const scope = toScopeRef(input);
  const config = validateConfig(definition, input.config);
  await validateScope(tenantPrisma, definition, scope);
  await validateReferences(tenantPrisma, definition, config);

  const exceptId = input.replacingId ?? undefined;
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const publishContext: PolicyPublishContext = { today, replacingId: exceptId ?? null };
  const [placement, validation] = await Promise.all([
    placeVersion(tenantPrisma, ctx, definition, scope, input.effectiveFrom, exceptId),
    validateForPublish(tenantPrisma, definition, config, scope, input.effectiveFrom, publishContext),
  ]);
  const attendancePeriod = definition.type === ATTENDANCE_PERIOD
    ? await attendanceCyclePreview(tenantPrisma, attendancePeriodSchema.parse(config), scope, input.effectiveFrom, exceptId ?? null, today)
    : null;
  const { before, after } = placement;
  const basisConfig = before ? asConfig(before.config) : definition.defaults;
  const retroactiveDays = Math.max(0, daysBetweenIso(input.effectiveFrom, today));
  const closes = closesBefore(before, input.effectiveFrom);
  const endsOn = after ? addDaysToIso(isoDateOf(after.effectiveFrom), -1) : null;

  return {
    scopeLabel: await labelForScope(tenantPrisma, scope),
    effectiveFrom: input.effectiveFrom,
    basis: before ? "version" : "defaults",
    replaces: closes && before
      ? { version: before.version, effectiveFrom: isoDateOf(before.effectiveFrom), closesOn: addDaysToIso(input.effectiveFrom, -1) }
      : null,
    followedBy: after ? { version: after.version, effectiveFrom: isoDateOf(after.effectiveFrom) } : null,
    endsOn,
    changes: diffConfig(basisConfig, config),
    retroactive: retroactiveDays > 0,
    retroactiveDays,
    issues: [...(validation ? [validation.message] : []), ...placement.issues],
    canPublish: placement.issues.length === 0 && validation === null,
    attendancePeriod,
  };
};

// ─── Drafts ──────────────────────────────────────────────────────────────────────────────────────

const itemOf = async (db: Client, row: VersionRow, ctx: PolicyContext): Promise<PolicyVersionItem> =>
  toItem(row, await tenantToday(db, ctx.tenantId), await loadLabels(db, [row]));

/** Inserts a draft for a scope, numbered after every version the scope has ever had, with its `policy.draft_create` audit row. */
const insertDraft = async (
  tx: TenantTransactionClient,
  ctx: PolicyContext,
  type: string,
  scope: ScopeRef,
  effectiveFrom: string,
  config: PolicyConfig,
  changeReason: string,
): Promise<VersionRow> => {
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
      effectiveFrom: dateOfIso(effectiveFrom),
      config: config as Prisma.InputJsonValue,
      status: "draft",
      changeReason,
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
      effectiveFrom: { from: null, to: effectiveFrom },
      config: { from: null, to: config },
    },
    reason: changeReason,
  });
  return created;
};

export const createDraft = async (type: string, input: PolicyDraftInput, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  const definition = requireType(type);
  const scope = toScopeRef(input);
  const config = validateConfig(definition, input.config);

  try {
    return await tenantTransaction(async (tx) => {
      await validateScope(tx, definition, scope);
      await validateReferences(tx, definition, config);
      const created = await insertDraft(tx, ctx, type, scope, input.effectiveFrom, config, input.changeReason);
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
const lockScope = async (tx: TenantTransactionClient, tenantId: string, type: string, scope: ScopeRef): Promise<void> => {
  const key = `policy:${tenantId}:${type}:${scopeKey(scope.scopeType, scope.scopeId)}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  const entityId = await lockEntityOf(tx, scope);
  await holdAttendanceEntityLocks(tx, tenantId, entityId ? [entityId] : null);
};

/** Ends the open published version at an effective date so less-specific policy may apply afterwards. */
export const deactivateVersion = async (id: string, input: PolicyDeactivateInput, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const peek = await tx.policyVersion.findUnique({ where: { id }, select: { policyType: true, scopeType: true, scopeId: true } });
      if (!peek) throw notFound();
      const scope: ScopeRef = { scopeType: peek.scopeType, scopeId: peek.scopeId };
      await lockScope(tx, ctx.tenantId, peek.policyType, scope);

      const version = await tx.policyVersion.findUnique({ where: { id } });
      if (!version) throw notFound();
      if (version.status !== "active") throw conflict("Only the latest published version can be deactivated.");
      const startsOn = isoDateOf(version.effectiveFrom);
      if (input.effectiveFrom <= startsOn) throw fieldError("effectiveFrom", "Choose a date after this version started.");
      // Ending a policy closes the days from the chosen date on. Days already past are history and are never reopened or closed.
      const today = await tenantToday(tx, ctx.tenantId);
      if (input.effectiveFrom <= today) throw fieldError("effectiveFrom", "Choose a date after today. Days that have passed can't be changed by ending a policy.");

      const locked = await findLockBlockingChange(ctx.tenantId, await lockEntityOf(tx, scope), input.effectiveFrom, tx);
      if (locked) throw conflict(lockedPeriodMessage(locked), "effectiveFrom");
      const effectiveTo = addDaysToIso(input.effectiveFrom, -1);
      const closed = await tx.policyVersion.update({
        where: { id },
        data: { status: "superseded", effectiveTo: dateOfIso(effectiveTo) },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "policy.deactivate",
        recordType: "PolicyVersion",
        recordId: id,
        diff: {
          status: { from: "active", to: "superseded" },
          effectiveTo: { from: null, to: effectiveTo },
        },
        reason: input.changeReason,
      });
      return itemOf(tx, closed, ctx);
    });
  } catch (error) {
    if (isExclusionViolation(error)) throw conflict("This policy changed at the same time. Reload and try again.");
    throw error;
  }
};

/**
 * Makes a draft the version in force from its `effectiveFrom`. The version before it is ended the day before (when it is still
 * running then), and the draft ends the day before the next version, if there is one. All in one transaction with the audit
 * rows, so a failure leaves the timeline as it was.
 */
const publishInTx = async (tx: TenantTransactionClient, ctx: PolicyContext, id: string): Promise<VersionRow> => {
  // Find the scope, wait for any publish already under way on it, then read the draft: by then a racing
  // publish has committed, and this one sees the draft as published and refuses.
  const peek = await tx.policyVersion.findUnique({ where: { id }, select: { policyType: true, scopeType: true, scopeId: true } });
  if (!peek) throw notFound();
  const scope: ScopeRef = { scopeType: peek.scopeType, scopeId: peek.scopeId };
  await lockScope(tx, ctx.tenantId, peek.policyType, scope);

  const draft = await loadDraft(tx, id);
  const definition = getPolicyType(draft.policyType);
  if (!definition) throw conflict("This policy type is no longer defined.");

  // A draft saved before the type's schema changed must not be published as it is.
  const config = validateConfig(definition, draft.config);
  const effectiveFrom = isoDateOf(draft.effectiveFrom);

  await validateScope(tx, definition, scope);
  await validateReferences(tx, definition, config);
  const validation = await validateForPublish(tx, definition, config, scope, effectiveFrom, {
    today: await tenantToday(tx, ctx.tenantId),
    replacingId: null,
  });
  if (validation) throw fieldError(validation.field, validation.message);
  const placement = await placeVersion(tx, ctx, definition, scope, effectiveFrom, id);
  if (placement.issues.length > 0) throw conflict(placement.issues[0]!, "effectiveFrom");

  const { before, after } = placement;
  const effectiveTo = after ? addDaysToIso(isoDateOf(after.effectiveFrom), -1) : null;
  const closesOn = addDaysToIso(effectiveFrom, -1);

  // Close the previous version first: the exclusion constraint checks each statement, and the two ranges must never overlap.
  if (before && closesBefore(before, effectiveFrom)) {
    await tx.policyVersion.update({
      where: { id: before.id },
      data: { effectiveTo: dateOfIso(closesOn), status: "superseded" },
    });
  }

  const published = await tx.policyVersion.update({
    where: { id },
    data: {
      status: effectiveTo ? "superseded" : "active",
      effectiveTo: effectiveTo ? dateOfIso(effectiveTo) : null,
      approvedBy: ctx.actorUserId,
    },
  });

  const diff: AuditDiff = {
    config: { from: before ? asConfig(before.config) : definition.defaults, to: config },
    version: { from: before?.version ?? null, to: draft.version },
    effectiveFrom: { from: before ? isoDateOf(before.effectiveFrom) : null, to: effectiveFrom },
    scope: { from: null, to: scopeKey(scope.scopeType, scope.scopeId) },
  };
  if (before && closesBefore(before, effectiveFrom)) diff.previousEffectiveTo = { from: before.effectiveTo ? isoDateOf(before.effectiveTo) : null, to: closesOn };
  if (effectiveTo) diff.effectiveTo = { from: null, to: effectiveTo };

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

  return published;
};

export const publishDraft = async (id: string, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  try {
    return await tenantTransaction(async (tx) => itemOf(tx, await publishInTx(tx, ctx, id), ctx));
  } catch (err) {
    if (isExclusionViolation(err)) {
      throw conflict("This policy was changed at the same time by someone else. Reload and try again.");
    }
    // A period locked after the service's own check: the database refuses it (migration policy_lock_entity_scope). A conflict, not a 500.
    if (isLockedPeriodRefusal(err)) {
      throw conflict("This policy would take effect inside a closed period. Choose a later date or reopen the period first.", "effectiveFrom");
    }
    throw err;
  }
};

// ─── Cancelling and correcting scheduled versions ────────────────────────────────────────────────

/**
 * Withdraws a published version that has not started yet. It keeps its row, its number and its audit history and stops occupying
 * dates. If the version before it ended exactly where it began, that version runs again up to the next version (or open-ended).
 */
const cancelInTx = async (tx: TenantTransactionClient, ctx: PolicyContext, row: VersionRow, changeReason: string): Promise<VersionRow> => {
  const today = await tenantToday(tx, ctx.tenantId);
  const startsOn = isoDateOf(row.effectiveFrom);
  if (row.status === "draft" || row.status === "cancelled") throw conflict("Only a published version can be cancelled.");
  if (startsOn <= today) {
    throw conflict("This policy has already started, so it can't be cancelled. End it instead, or publish a new version from a later date.", "effectiveFrom");
  }
  const scope: ScopeRef = { scopeType: row.scopeType, scopeId: row.scopeId };
  const locked = await findLockBlockingChange(ctx.tenantId, await lockEntityOf(tx, scope), startsOn, tx);
  if (locked) throw conflict(lockedPeriodMessage(locked), "effectiveFrom");

  const sameScope: Prisma.PolicyVersionWhereInput = { policyType: row.policyType, scopeType: row.scopeType, scopeId: row.scopeId, status: { in: ["active", "superseded"] } };
  const before = await tx.policyVersion.findFirst({ where: { ...sameScope, effectiveFrom: { lt: row.effectiveFrom } }, orderBy: { effectiveFrom: "desc" } });
  const after = await tx.policyVersion.findFirst({ where: { ...sameScope, effectiveFrom: { gt: row.effectiveFrom } }, orderBy: { effectiveFrom: "asc" } });

  const cancelled = await tx.policyVersion.update({ where: { id: row.id }, data: { status: "cancelled", effectiveTo: null } });
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.actorUserId,
    action: "policy.cancel",
    recordType: "PolicyVersion",
    recordId: row.id,
    diff: {
      status: { from: row.status, to: "cancelled" },
      version: { from: row.version, to: row.version },
      effectiveFrom: { from: startsOn, to: startsOn },
    },
    reason: changeReason,
  });

  // The version before this one ran up to its start; it runs again up to the next version (or without end).
  const endedAtStart = before?.effectiveTo ? isoDateOf(before.effectiveTo) === addDaysToIso(startsOn, -1) : false;
  if (before && endedAtStart) {
    const nextEnd = after ? addDaysToIso(isoDateOf(after.effectiveFrom), -1) : null;
    await tx.policyVersion.update({
      where: { id: before.id },
      data: { status: nextEnd ? "superseded" : "active", effectiveTo: nextEnd ? dateOfIso(nextEnd) : null },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "policy.deactivate",
      recordType: "PolicyVersion",
      recordId: before.id,
      diff: {
        status: { from: "superseded", to: nextEnd ? "superseded" : "active" },
        effectiveTo: { from: before.effectiveTo ? isoDateOf(before.effectiveTo) : null, to: nextEnd },
      },
      reason: `Version ${row.version} was cancelled`,
    });
  }
  return cancelled;
};

/** Refuses anything that is not a live (published, not cancelled) version: the operations below act on the timeline only. */
const loadLiveVersion = async (db: Client, id: string): Promise<VersionRow> => {
  const row = await db.policyVersion.findUnique({ where: { id } });
  if (!row) throw notFound();
  if (row.status !== "active" && row.status !== "superseded") {
    throw conflict(`Version ${row.version} is ${row.status === "cancelled" ? "cancelled" : "a draft"} and can't be changed this way.`);
  }
  return row;
};

export const cancelVersion = async (id: string, input: PolicyCancelInput, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const peek = await tx.policyVersion.findUnique({ where: { id }, select: { policyType: true, scopeType: true, scopeId: true } });
      if (!peek) throw notFound();
      await lockScope(tx, ctx.tenantId, peek.policyType, { scopeType: peek.scopeType, scopeId: peek.scopeId });
      const row = await loadLiveVersion(tx, id);
      const cancelled = await cancelInTx(tx, ctx, row, input.changeReason);
      return itemOf(tx, cancelled, ctx);
    });
  } catch (error) {
    if (isExclusionViolation(error)) throw conflict("This policy changed at the same time. Reload and try again.");
    throw error;
  }
};

/**
 * Corrects a scheduled version (its settings, its start date or both): cancels it and publishes the replacement in one
 * transaction. If the replacement is refused, the original stays in force exactly as it was.
 */
export const replaceVersion = async (id: string, input: PolicyReplaceInput, ctx: PolicyContext): Promise<PolicyVersionItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const peek = await tx.policyVersion.findUnique({ where: { id }, select: { policyType: true, scopeType: true, scopeId: true } });
      if (!peek) throw notFound();
      const scope: ScopeRef = { scopeType: peek.scopeType, scopeId: peek.scopeId };
      await lockScope(tx, ctx.tenantId, peek.policyType, scope);

      const original = await loadLiveVersion(tx, id);
      const definition = requireType(original.policyType);
      const config = validateConfig(definition, input.config);
      await validateScope(tx, definition, scope);
      await validateReferences(tx, definition, config);

      await cancelInTx(tx, ctx, original, input.changeReason);
      const draft = await insertDraft(tx, ctx, original.policyType, scope, input.effectiveFrom, config, input.changeReason);
      const published = await publishInTx(tx, ctx, draft.id);
      return itemOf(tx, published, ctx);
    });
  } catch (error) {
    if (isExclusionViolation(error)) throw conflict("This policy changed at the same time. Reload and try again.");
    throw error;
  }
};
