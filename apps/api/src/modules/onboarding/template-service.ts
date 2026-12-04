// Onboarding templates (spec 46, ONB-002 [Config]) — each tenant's own, edited in Settings → Onboarding by
// `onboarding:configure`. Versioned the spec 33 way: the items of a version in use are never edited (a database trigger
// refuses it); a change is a draft, previewed, then published as the next version, and every bundle already created
// keeps its own task rows. The most specific live template with a published version wins: designation, department,
// legal entity, then the company-wide one — never a merge.
import {
  ONBOARDING_MATCH_LABELS,
  ONBOARDING_MATCH_PRIORITY,
  onboardingTemplateItemsSchema,
  type OnboardingDraftInput,
  type OnboardingMatchType,
  type OnboardingOptions,
  type OnboardingPreview,
  type OnboardingPreviewInput,
  type OnboardingSettingsInput,
  type OnboardingTemplateCreateInput,
  type OnboardingTemplateDetail,
  type OnboardingTemplateItem,
  type OnboardingTemplateListResponse,
  type OnboardingTemplateSummary,
  type OnboardingTemplateVersionView,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import type { Access } from "../../lib/access/rbac.js";
import { writeAudit } from "../../lib/audit.js";
import { addDaysToIso } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";

type Tx = TenantTransactionClient;
export type OnboardingContext = { tenantId: string; actorUserId: string; access: Access };

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Onboarding template not found");
const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const TEMPLATE_INCLUDE = { versions: { orderBy: { version: "desc" } } } as const satisfies Prisma.OnboardingTemplateInclude;
type TemplateRow = Prisma.OnboardingTemplateGetPayload<{ include: typeof TEMPLATE_INCLUDE }>;

/** Stored items always parse (they were validated on save); a row that does not is reported, never half-used. */
export const parseItems = (raw: unknown): OnboardingTemplateItem[] => {
  const parsed = onboardingTemplateItemsSchema.safeParse(raw);
  if (!parsed.success) throw new Error("A stored onboarding template version no longer matches its schema");
  return parsed.data;
};

const matchNames = async (db: Pick<Tx, "legalEntity" | "department" | "designation">, rows: readonly { matchType: OnboardingMatchType; matchId: string | null }[]) => {
  const ids = (type: OnboardingMatchType) => rows.filter((row) => row.matchType === type && row.matchId).map((row) => row.matchId!);
  const [entities, departments, designations] = await Promise.all([
    db.legalEntity.findMany({ where: { id: { in: ids("entity") } }, select: { id: true, name: true } }),
    db.department.findMany({ where: { id: { in: ids("department") } }, select: { id: true, name: true } }),
    db.designation.findMany({ where: { id: { in: ids("designation") } }, select: { id: true, name: true } }),
  ]);
  const names = new Map([...entities, ...departments, ...designations].map((row) => [row.id, row.name]));
  return (row: { matchType: OnboardingMatchType; matchId: string | null }): string =>
    row.matchType === "all" ? ONBOARDING_MATCH_LABELS.all : `${ONBOARDING_MATCH_LABELS[row.matchType]} · ${names.get(row.matchId ?? "") ?? "Unknown"}`;
};

const userNames = async (db: Pick<Tx, "user">, ids: readonly string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(ids)].filter((id) => id !== "system");
  if (unique.length === 0) return new Map([["system", "System"]]);
  const rows = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true, employee: { select: { name: true } } } });
  return new Map([["system", "System"], ...rows.map((row) => [row.id, row.employee?.name ?? row.name ?? row.email] as [string, string])]);
};

const toVersionView = (row: TemplateRow["versions"][number], names: Map<string, string>): OnboardingTemplateVersionView => ({
  id: row.id,
  version: row.version,
  status: row.status,
  items: parseItems(row.items),
  changeReason: row.changeReason,
  createdBy: names.get(row.createdBy) ?? "Former user",
  createdAt: row.createdAt.toISOString(),
  publishedBy: row.publishedBy ? (names.get(row.publishedBy) ?? "Former user") : null,
  publishedAt: row.publishedAt?.toISOString() ?? null,
});

const toSummary = (row: TemplateRow, label: string): OnboardingTemplateSummary => {
  const published = row.versions.find((version) => version.status === "published") ?? null;
  return {
    id: row.id,
    name: row.name,
    matchType: row.matchType,
    matchId: row.matchId,
    matchLabel: label,
    publishedVersion: published?.version ?? null,
    itemCount: published ? parseItems(published.items).length : 0,
    hasDraft: row.versions.some((version) => version.status === "draft"),
    archived: row.archivedAt !== null,
  };
};

const loadOptions = async (db: Tx): Promise<OnboardingOptions> => {
  const [entities, departments, designations, roles, users] = await Promise.all([
    db.legalEntity.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.designation.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.roleDefinition.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.user.findMany({
      where: { status: { not: "disabled" } },
      select: { id: true, name: true, email: true, employee: { select: { name: true } } },
      orderBy: { email: "asc" },
    }),
  ]);
  return {
    entities,
    departments,
    designations,
    roles,
    users: users.map((user) => ({ id: user.id, name: user.employee?.name ?? user.name ?? user.email })),
  };
};

export const listTemplates = async (ctx: Pick<OnboardingContext, "tenantId">): Promise<OnboardingTemplateListResponse> =>
  tenantTransaction(async (tx) => {
    const rows = await tx.onboardingTemplate.findMany({ include: TEMPLATE_INCLUDE, orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { name: "asc" }] });
    const label = await matchNames(tx, rows);
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { joiningFormDays: true } });
    return {
      items: rows
        .map((row) => toSummary(row, label(row)))
        .sort((a, b) => Number(a.archived) - Number(b.archived) || ONBOARDING_MATCH_PRIORITY[b.matchType] - ONBOARDING_MATCH_PRIORITY[a.matchType] || a.name.localeCompare(b.name)),
      options: await loadOptions(tx),
      joiningFormDays: tenant.joiningFormDays,
    };
  });

const detailOf = async (tx: Tx, id: string): Promise<OnboardingTemplateDetail> => {
  const row = await tx.onboardingTemplate.findUnique({ where: { id }, include: TEMPLATE_INCLUDE });
  if (!row) throw notFound();
  const label = await matchNames(tx, [row]);
  const names = await userNames(tx, row.versions.flatMap((version) => [version.createdBy, ...(version.publishedBy ? [version.publishedBy] : [])]));
  return { ...toSummary(row, label(row)), versions: row.versions.map((version) => toVersionView(version, names)) };
};

export const getTemplate = (id: string): Promise<OnboardingTemplateDetail> => tenantTransaction((tx) => detailOf(tx, id));

/** The match target must be one of this tenant's units (the scoped client makes another tenant's id "missing"). */
const assertMatchTarget = async (tx: Tx, matchType: OnboardingMatchType, matchId: string | null): Promise<void> => {
  if (matchType === "all") return;
  const found =
    matchType === "entity"
      ? await tx.legalEntity.findUnique({ where: { id: matchId! }, select: { id: true } })
      : matchType === "department"
        ? await tx.department.findUnique({ where: { id: matchId! }, select: { id: true } })
        : await tx.designation.findUnique({ where: { id: matchId! }, select: { id: true } });
  if (!found) throw new AppError(400, "VALIDATION_ERROR", `Choose a ${ONBOARDING_MATCH_LABELS[matchType].toLowerCase()} of this company`, "matchId");
};

/** Every role and named user an item points at must exist in this tenant (and be usable). */
const assertItemReferences = async (tx: Tx, items: readonly OnboardingTemplateItem[]): Promise<void> => {
  const roleIds = [...new Set(items.flatMap((item) => (item.owner.type === "role" ? [item.owner.roleId] : [])))];
  const userIds = [...new Set(items.flatMap((item) => (item.owner.type === "user" ? [item.owner.userId] : [])))];
  if (roleIds.length) {
    const found = await tx.roleDefinition.findMany({ where: { id: { in: roleIds }, status: "active" }, select: { id: true } });
    if (found.length !== roleIds.length) throw new AppError(400, "VALIDATION_ERROR", "An item names a role that does not exist or is inactive", "items");
  }
  if (userIds.length) {
    const found = await tx.user.findMany({ where: { id: { in: userIds }, status: { not: "disabled" } }, select: { id: true } });
    if (found.length !== userIds.length) throw new AppError(400, "VALIDATION_ERROR", "An item names a person who does not exist or is disabled", "items");
  }
};

export const createTemplate = async (input: OnboardingTemplateCreateInput, ctx: OnboardingContext): Promise<OnboardingTemplateDetail> => {
  try {
    return await tenantTransaction(async (tx) => {
      await assertMatchTarget(tx, input.matchType, input.matchId);
      const template = await tx.onboardingTemplate.create({
        data: { tenantId: ctx.tenantId, name: input.name, matchType: input.matchType, matchId: input.matchId, createdBy: ctx.actorUserId },
      });
      await tx.onboardingTemplateVersion.create({
        data: { tenantId: ctx.tenantId, templateId: template.id, version: 1, status: "draft", items: [], createdBy: ctx.actorUserId },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "onboarding_template.create",
        recordType: "OnboardingTemplate",
        recordId: template.id,
        diff: { name: { from: null, to: input.name }, matchType: { from: null, to: input.matchType }, matchId: { from: null, to: input.matchId } },
      });
      return detailOf(tx, template.id);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "There is already a template for that match. Edit it instead.", "matchType");
    throw err;
  }
};

const lockTemplate = async (tx: Tx, id: string): Promise<void> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "OnboardingTemplate" WHERE "id" = ${id} FOR UPDATE`;
  if (rows.length === 0) throw notFound();
};

/** Saves the draft — the only editable version. With no draft, one is started from the published items. */
export const saveDraft = async (id: string, input: OnboardingDraftInput, ctx: OnboardingContext): Promise<OnboardingTemplateDetail> =>
  tenantTransaction(async (tx) => {
    await lockTemplate(tx, id);
    const template = await tx.onboardingTemplate.findUniqueOrThrow({ where: { id }, include: TEMPLATE_INCLUDE });
    if (template.archivedAt) throw new AppError(409, "CONFLICT", "This template is archived.");
    await assertItemReferences(tx, input.items);

    const draft = template.versions.find((version) => version.status === "draft");
    const items = input.items as unknown as Prisma.InputJsonValue;
    let versionId: string;
    if (draft) {
      await tx.onboardingTemplateVersion.update({ where: { id: draft.id }, data: { items, changeReason: input.changeReason } });
      versionId = draft.id;
    } else {
      const next = (template.versions[0]?.version ?? 0) + 1;
      versionId = (
        await tx.onboardingTemplateVersion.create({
          data: { tenantId: ctx.tenantId, templateId: id, version: next, status: "draft", items, changeReason: input.changeReason, createdBy: ctx.actorUserId },
        })
      ).id;
    }
    if (input.name && input.name !== template.name) await tx.onboardingTemplate.update({ where: { id }, data: { name: input.name } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "onboarding_template.draft_save",
      recordType: "OnboardingTemplate",
      recordId: id,
      diff: {
        draftVersionId: { from: draft?.id ?? null, to: versionId },
        itemCount: { from: draft ? parseItems(draft.items).length : null, to: input.items.length },
        ...(input.name && input.name !== template.name ? { name: { from: template.name, to: input.name } } : {}),
      },
    });
    return detailOf(tx, id);
  });

export const discardDraft = async (id: string, ctx: OnboardingContext): Promise<OnboardingTemplateDetail> =>
  tenantTransaction(async (tx) => {
    await lockTemplate(tx, id);
    const draft = await tx.onboardingTemplateVersion.findFirst({ where: { templateId: id, status: "draft" } });
    if (!draft) throw new AppError(409, "CONFLICT", "There is no draft to discard.");
    await tx.onboardingTemplateVersion.delete({ where: { id: draft.id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "onboarding_template.draft_discard",
      recordType: "OnboardingTemplate",
      recordId: id,
      diff: { draftVersion: { from: draft.version, to: null } },
    });
    return detailOf(tx, id);
  });

/** The draft becomes the version in use; the previous one is kept as superseded. Bundles already created are untouched. */
export const publishDraft = async (id: string, changeReason: string, ctx: OnboardingContext): Promise<OnboardingTemplateDetail> =>
  tenantTransaction(async (tx) => {
    await lockTemplate(tx, id);
    const template = await tx.onboardingTemplate.findUniqueOrThrow({ where: { id }, include: TEMPLATE_INCLUDE });
    if (template.archivedAt) throw new AppError(409, "CONFLICT", "This template is archived.");
    const draft = template.versions.find((version) => version.status === "draft");
    if (!draft) throw new AppError(409, "CONFLICT", "There is no draft to publish. Save your changes first.");
    const items = parseItems(draft.items);
    if (items.length === 0) throw new AppError(400, "VALIDATION_ERROR", "Add at least one item before publishing", "items");
    await assertItemReferences(tx, items);

    const previous = template.versions.find((version) => version.status === "published");
    if (previous) await tx.onboardingTemplateVersion.update({ where: { id: previous.id }, data: { status: "superseded" } });
    await tx.onboardingTemplateVersion.update({
      where: { id: draft.id },
      data: { status: "published", changeReason, publishedBy: ctx.actorUserId, publishedAt: new Date() },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "onboarding_template.publish",
      recordType: "OnboardingTemplate",
      recordId: id,
      diff: { publishedVersion: { from: previous?.version ?? null, to: draft.version }, itemCount: { from: previous ? parseItems(previous.items).length : null, to: items.length } },
      reason: changeReason,
    });
    return detailOf(tx, id);
  });

/** Takes a template out of matching. Its versions and every bundle made from it stay. */
export const archiveTemplate = async (id: string, reason: string, ctx: OnboardingContext): Promise<OnboardingTemplateDetail> =>
  tenantTransaction(async (tx) => {
    await lockTemplate(tx, id);
    const template = await tx.onboardingTemplate.findUniqueOrThrow({ where: { id } });
    if (template.archivedAt) return detailOf(tx, id);
    await tx.onboardingTemplate.update({ where: { id }, data: { archivedAt: new Date() } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "onboarding_template.archive",
      recordType: "OnboardingTemplate",
      recordId: id,
      diff: { archived: { from: false, to: true } },
      reason,
    });
    return detailOf(tx, id);
  });

// ─── Matching and preview ────────────────────────────────────────────────────────────────────────

export type TemplatePlacement = { legalEntityId: string | null; departmentId: string | null; designationId: string | null };

export type ResolvedTemplate = {
  templateId: string;
  name: string;
  matchType: OnboardingMatchType;
  matchId: string | null;
  versionId: string;
  version: number;
  items: OnboardingTemplateItem[];
};

/** The most specific live template with a published version for this placement, or null. */
export const resolveTemplateFor = async (db: Pick<Tx, "onboardingTemplate">, placement: TemplatePlacement): Promise<ResolvedTemplate | null> => {
  const rows = await db.onboardingTemplate.findMany({
    where: {
      archivedAt: null,
      OR: [
        { matchType: "all" },
        ...(placement.legalEntityId ? [{ matchType: "entity" as const, matchId: placement.legalEntityId }] : []),
        ...(placement.departmentId ? [{ matchType: "department" as const, matchId: placement.departmentId }] : []),
        ...(placement.designationId ? [{ matchType: "designation" as const, matchId: placement.designationId }] : []),
      ],
    },
    include: { versions: { where: { status: "published" } } },
  });
  const winner = rows
    .filter((row) => row.versions.length > 0)
    .sort((a, b) => ONBOARDING_MATCH_PRIORITY[b.matchType] - ONBOARDING_MATCH_PRIORITY[a.matchType])[0];
  if (!winner) return null;
  const version = winner.versions[0]!;
  return {
    templateId: winner.id,
    name: winner.name,
    matchType: winner.matchType,
    matchId: winner.matchId,
    versionId: version.id,
    version: version.version,
    items: parseItems(version.items),
  };
};

/** Due and reminder days of one item for a joining date. */
export const itemDates = (item: Pick<OnboardingTemplateItem, "dueOffsetDays" | "reminderLeadDays">, joiningDate: string) => {
  const dueDate = addDaysToIso(joiningDate, item.dueOffsetDays);
  return { dueDate, reminderOn: item.reminderLeadDays > 0 ? addDaysToIso(dueDate, -item.reminderLeadDays) : null };
};

/** Owner as words, for the preview (no person is resolved: a sample joiner has no manager). */
export const ownerLabels = async (db: Pick<Tx, "roleDefinition" | "user">, items: readonly OnboardingTemplateItem[]) => {
  const roleIds = items.flatMap((item) => (item.owner.type === "role" ? [item.owner.roleId] : []));
  const userIds = items.flatMap((item) => (item.owner.type === "user" ? [item.owner.userId] : []));
  const roles = new Map((await db.roleDefinition.findMany({ where: { id: { in: roleIds } }, select: { id: true, name: true } })).map((row) => [row.id, row.name]));
  const users = await userNames(db, userIds);
  return (item: OnboardingTemplateItem): string => {
    switch (item.owner.type) {
      case "manager":
        return "The joiner's manager";
      case "joiner":
        return "The joiner";
      case "role":
        return `Everyone holding ${roles.get(item.owner.roleId) ?? "a removed role"}`;
      case "user":
        return users.get(item.owner.userId) ?? "A removed user";
    }
  };
};

export const previewFor = async (db: Tx, template: ResolvedTemplate | null, items: readonly OnboardingTemplateItem[], joiningDate: string, matchLabel: string): Promise<OnboardingPreview> => {
  const label = await ownerLabels(db, items);
  return {
    template: template ? { id: template.templateId, name: template.name, version: template.version, matchLabel } : null,
    tasks: items.map((item) => ({ key: item.key, title: item.title, ownerLabel: label(item), ...itemDates(item, joiningDate) })),
  };
};

/** Settings → Onboarding: what a sample joiner would get. Writes nothing. */
export const previewTemplate = async (input: OnboardingPreviewInput): Promise<OnboardingPreview> =>
  tenantTransaction(async (tx) => {
    if (input.templateId) {
      const row = await tx.onboardingTemplate.findUnique({ where: { id: input.templateId }, include: TEMPLATE_INCLUDE });
      if (!row) throw notFound();
      const source = row.versions.find((version) => version.status === "draft") ?? row.versions.find((version) => version.status === "published");
      const items = input.items ?? (source ? parseItems(source.items) : []);
      const label = (await matchNames(tx, [row]))(row);
      return previewFor(
        tx,
        { templateId: row.id, name: row.name, matchType: row.matchType, matchId: row.matchId, versionId: source?.id ?? "", version: source?.version ?? 0, items },
        items,
        input.sample.joiningDate,
        label,
      );
    }
    const resolved = await resolveTemplateFor(tx, {
      legalEntityId: input.sample.legalEntityId,
      departmentId: input.sample.departmentId,
      designationId: input.sample.designationId,
    });
    if (!resolved) return { template: null, tasks: [] };
    const label = (await matchNames(tx, [resolved]))(resolved);
    return previewFor(tx, resolved, resolved.items, input.sample.joiningDate, label);
  });

// ─── Tenant setting ──────────────────────────────────────────────────────────────────────────────

export const updateOnboardingSettings = async (input: OnboardingSettingsInput, ctx: OnboardingContext): Promise<{ joiningFormDays: number }> =>
  tenantTransaction(async (tx) => {
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { joiningFormDays: true } });
    if (tenant.joiningFormDays !== input.joiningFormDays) {
      await tx.tenant.update({ where: { id: ctx.tenantId }, data: { joiningFormDays: input.joiningFormDays } });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "tenant.joining_form_days_update",
        recordType: "Tenant",
        recordId: ctx.tenantId,
        diff: { joiningFormDays: { from: tenant.joiningFormDays, to: input.joiningFormDays } },
        reason: input.reason,
      });
    }
    return { joiningFormDays: input.joiningFormDays };
  });
