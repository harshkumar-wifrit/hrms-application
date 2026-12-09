import {
  OrgUnitStatus,
  type BranchCreateInput,
  type BranchEditInput,
  type BranchItem,
  type CostCentreInput,
  type CostCentreItem,
  type LegalEntityInput,
  type LegalEntityItem,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { lockRoleAdministration } from "../../lib/access/role-guards.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { beginOverrideRevalidation, finishOverrideRevalidation, type RevalidationToken } from "../settings/override-revalidation.js";

// Legal entities, branches and cost centres (spec 24, PLT-001 / HRO-001). Unlike departments they are
// deactivated, never deleted. Every function runs inside the tenant context withTenant sets up, and
// every write goes through tenantTransaction so the audit row commits or rolls back with the change.

type OrgContext = { tenantId: string; actorUserId: string };

// What the list screens count and what blocks a deactivation: employees who are still active. Exited
// employees keep their historical assignment and don't hold a unit open.
const ACTIVE_EMPLOYEES = { _count: { select: { employees: { where: { status: "active" as const } } } } } as const;

const BRANCH_INCLUDE = { ...ACTIVE_EMPLOYEES, legalEntity: { select: { id: true, name: true } } } as const;

type LegalEntityRow = Prisma.LegalEntityGetPayload<{ include: typeof ACTIVE_EMPLOYEES }>;
type BranchRow = Prisma.BranchGetPayload<{ include: typeof BRANCH_INCLUDE }>;
type CostCentreRow = Prisma.CostCentreGetPayload<{ include: typeof ACTIVE_EMPLOYEES }>;

type OrgUnitTable = "LegalEntity" | "Branch" | "CostCentre";

const compareText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base" });

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const fieldError = (field: string, message: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

const inUseError = (noun: string, count: number): AppError =>
  new AppError(
    409,
    "CONFLICT",
    `This ${noun} has ${plural(count, "active employee")}. Move them elsewhere or mark them exited before deactivating it.`,
  );

const toLegalEntityItem = (row: LegalEntityRow): LegalEntityItem => ({
  id: row.id,
  name: row.name,
  legalName: row.legalName,
  fiscalYearStartMonth: row.fiscalYearStartMonth,
  status: row.status,
  employeeCount: row._count.employees,
});

const toBranchItem = (row: BranchRow): BranchItem => ({
  id: row.id,
  name: row.name,
  code: row.code,
  address: row.address,
  latitude: row.latitude,
  longitude: row.longitude,
  geofenceRadiusMeters: row.geofenceRadiusMeters,
  maxAccuracyMeters: row.maxAccuracyMeters,
  status: row.status,
  legalEntity: row.legalEntity,
  employeeCount: row._count.employees,
});

const toCostCentreItem = (row: CostCentreRow): CostCentreItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  status: row.status,
  employeeCount: row._count.employees,
});

/**
 * Takes a row lock on a unit inside the caller's transaction. Deactivation locks FOR UPDATE and then
 * counts employees; an employee assignment locks FOR SHARE and then reads the status. Whichever
 * transaction comes second waits for the first to commit and then sees its result — so an employee can
 * never be assigned to a unit that a concurrent deactivation has just passed the "no active employees"
 * check on. Returns the row's status, or null when the id isn't this tenant's.
 */
export const lockOrgUnit = async (
  tx: TenantTransactionClient,
  table: OrgUnitTable,
  id: string,
  tenantId: string,
  mode: "UPDATE" | "SHARE",
): Promise<OrgUnitStatus | null> => {
  // `table` and `mode` are closed unions written in this codebase, never request input.
  const rows = await tx.$queryRaw<{ status: OrgUnitStatus }[]>(
    Prisma.sql`SELECT "status"::text AS status FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR ${Prisma.raw(mode)}`,
  );
  return rows[0]?.status ?? null;
};

/**
 * Spec 78 §10 ("Allow target inactive → revoke"): before a legal entity or branch is deactivated, find who holds an
 * active individual Allow targeted at it, so `finishOverrideRevalidation` (after the status write, same transaction)
 * ends those rows — revoked with end reason `revalidation`, audited, the user told — and reactivating the place does not
 * silently restore them. Read time already ignores them (`loadAccess`). Takes the role-administration lock first, as the
 * override service does, and only then the unit's row lock (no path takes them the other way round), so an Allow being
 * granted at this place either commits first and is ended here, or waits and then finds the place inactive.
 */
const beginTargetRevalidation = async (
  tx: TenantTransactionClient,
  tenantId: string,
  target: { scopeEntityId: string } | { scopeBranchId: string },
): Promise<RevalidationToken> => {
  const holders = await tx.userPermissionOverride.findMany({ where: { ...target, effect: "allow", revokedAt: null }, select: { userId: true } });
  return beginOverrideRevalidation(tx, tenantId, [...new Set(holders.map((row) => row.userId))]);
};

// ---------------------------------------------------------------------------------------------
// Legal entities
// ---------------------------------------------------------------------------------------------

const legalEntityNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Legal entity not found");
const legalEntityNameTaken = (): AppError => fieldError("name", "A legal entity with this name already exists");

const LEGAL_ENTITY_FIELDS = ["name", "legalName", "fiscalYearStartMonth"] as const satisfies readonly (keyof LegalEntityInput)[];

const legalEntitySnapshot = (row: LegalEntityRow): LegalEntityInput => ({
  name: row.name,
  legalName: row.legalName,
  fiscalYearStartMonth: row.fiscalYearStartMonth,
});

/** Changed fields only, as `{ from, to }` pairs. */
export const diffLegalEntity = (current: LegalEntityInput, next: LegalEntityInput): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of LEGAL_ENTITY_FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// Case-insensitive on purpose (same rule as spec 11): "acme india" next to "Acme India" is a duplicate to
// any human; the DB's @@unique([tenantId, name]) is the backstop for two requests passing this together.
const assertLegalEntityNameAvailable = async (tx: TenantTransactionClient, name: string, excludeId?: string): Promise<void> => {
  const clash = await tx.legalEntity.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
    select: { id: true },
  });
  if (clash) throw legalEntityNameTaken();
};

export const listLegalEntities = async (): Promise<LegalEntityItem[]> => {
  const rows = await tenantPrisma.legalEntity.findMany({ include: ACTIVE_EMPLOYEES });
  return rows.map(toLegalEntityItem).sort((a, b) => compareText(a.name, b.name));
};

export const createLegalEntity = async (input: LegalEntityInput, ctx: OrgContext): Promise<LegalEntityItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      await assertLegalEntityNameAvailable(tx, input.name);

      const created = await tx.legalEntity.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          legalName: input.legalName,
          fiscalYearStartMonth: input.fiscalYearStartMonth,
        },
        include: ACTIVE_EMPLOYEES,
      });

      const diff: AuditDiff = {};
      for (const field of LEGAL_ENTITY_FIELDS) {
        if (input[field] !== null) diff[field] = { from: null, to: input[field] };
      }
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "legal_entity.create",
        recordType: "LegalEntity",
        recordId: created.id,
        diff,
      });

      return toLegalEntityItem(created);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw legalEntityNameTaken();
    throw err;
  }
};

export const updateLegalEntity = async (id: string, input: LegalEntityInput, ctx: OrgContext): Promise<LegalEntityItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      // The scoped client adds tenantId to this lookup, so another tenant's id resolves to null → 404.
      const current = await tx.legalEntity.findUnique({ where: { id }, include: ACTIVE_EMPLOYEES });
      if (!current) throw legalEntityNotFound();

      const diff = diffLegalEntity(legalEntitySnapshot(current), input);
      // Nothing changed: no write, no audit row.
      if (Object.keys(diff).length === 0) return toLegalEntityItem(current);

      if (diff.name) await assertLegalEntityNameAvailable(tx, input.name, id);

      const updated = await tx.legalEntity.update({
        where: { id },
        data: {
          ...(diff.name ? { name: input.name } : {}),
          ...(diff.legalName ? { legalName: input.legalName } : {}),
          ...(diff.fiscalYearStartMonth ? { fiscalYearStartMonth: input.fiscalYearStartMonth } : {}),
        },
        include: ACTIVE_EMPLOYEES,
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "legal_entity.update",
        recordType: "LegalEntity",
        recordId: id,
        diff,
      });

      return toLegalEntityItem(updated);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw legalEntityNameTaken();
    throw err;
  }
};

/** Deactivate (409 while active employees remain) or reactivate. Setting the status it already has is a no-op. */
export const setLegalEntityStatus = async (id: string, status: OrgUnitStatus, ctx: OrgContext): Promise<LegalEntityItem> =>
  tenantTransaction(async (tx) => {
    const current = await tx.legalEntity.findUnique({ where: { id }, include: ACTIVE_EMPLOYEES });
    if (!current) throw legalEntityNotFound();
    if (current.status === status) return toLegalEntityItem(current);

    let revalidation: RevalidationToken | null = null;
    if (status === OrgUnitStatus.Inactive) {
      await lockRoleAdministration(tx, ctx.tenantId);
      await lockOrgUnit(tx, "LegalEntity", id, ctx.tenantId, "UPDATE");
      const active = await tx.employee.count({ where: { legalEntityId: id, status: "active" } });
      if (active > 0) throw inUseError("legal entity", active);
      revalidation = await beginTargetRevalidation(tx, ctx.tenantId, { scopeEntityId: id });
    }

    const updated = await tx.legalEntity.update({ where: { id }, data: { status }, include: ACTIVE_EMPLOYEES });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: status === OrgUnitStatus.Inactive ? "legal_entity.deactivate" : "legal_entity.reactivate",
      recordType: "LegalEntity",
      recordId: id,
      diff: { status: { from: current.status, to: status } },
    });
    if (revalidation) await finishOverrideRevalidation(tx, revalidation, "a legal entity was deactivated", ctx.actorUserId);
    return toLegalEntityItem(updated);
  });

// ---------------------------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------------------------

const branchNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Branch not found");
const branchNameTaken = (): AppError => fieldError("name", "This legal entity already has a branch with this name");

const BRANCH_FIELDS = ["name", "code", "address", "latitude", "longitude", "geofenceRadiusMeters", "maxAccuracyMeters"] as const satisfies readonly (keyof BranchEditInput)[];

const branchSnapshot = (row: BranchRow): BranchEditInput => ({ name: row.name, code: row.code, address: row.address, latitude: row.latitude, longitude: row.longitude, geofenceRadiusMeters: row.geofenceRadiusMeters, maxAccuracyMeters: row.maxAccuracyMeters });

export const diffBranch = (current: BranchEditInput, next: BranchEditInput): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of BRANCH_FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// Unique per legal entity, not per company: two entities may each have a "Head Office".
const assertBranchNameAvailable = async (
  tx: TenantTransactionClient,
  legalEntityId: string,
  name: string,
  excludeId?: string,
): Promise<void> => {
  const clash = await tx.branch.findFirst({
    where: { legalEntityId, name: { equals: name, mode: "insensitive" }, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
    select: { id: true },
  });
  if (clash) throw branchNameTaken();
};

export const listBranches = async (): Promise<BranchItem[]> => {
  const rows = await tenantPrisma.branch.findMany({ include: BRANCH_INCLUDE });
  return rows
    .map(toBranchItem)
    .sort((a, b) => compareText(a.legalEntity.name, b.legalEntity.name) || compareText(a.name, b.name));
};

export const createBranch = async (input: BranchCreateInput, ctx: OrgContext): Promise<BranchItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      // Another tenant's entity is invisible to the scoped client, so it reads as "not in the list".
      const entity = await tx.legalEntity.findUnique({ where: { id: input.legalEntityId }, select: { id: true } });
      if (!entity) throw fieldError("legalEntityId", "Choose a legal entity from the list");
      const status = await lockOrgUnit(tx, "LegalEntity", input.legalEntityId, ctx.tenantId, "SHARE");
      if (status !== OrgUnitStatus.Active) throw fieldError("legalEntityId", "That legal entity is inactive");

      await assertBranchNameAvailable(tx, input.legalEntityId, input.name);

      const created = await tx.branch.create({
        data: {
          tenantId: ctx.tenantId,
          legalEntityId: input.legalEntityId,
          name: input.name,
          code: input.code,
          address: input.address,
          latitude: input.latitude,
          longitude: input.longitude,
          geofenceRadiusMeters: input.geofenceRadiusMeters,
          maxAccuracyMeters: input.maxAccuracyMeters,
        },
        include: BRANCH_INCLUDE,
      });

      const diff: AuditDiff = { legalEntityId: { from: null, to: created.legalEntityId } };
      for (const field of BRANCH_FIELDS) {
        if (input[field] !== null) diff[field] = { from: null, to: input[field] };
      }
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "branch.create",
        recordType: "Branch",
        recordId: created.id,
        diff,
      });

      return toBranchItem(created);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw branchNameTaken();
    throw err;
  }
};

export const updateBranch = async (id: string, input: BranchEditInput, ctx: OrgContext): Promise<BranchItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const current = await tx.branch.findUnique({ where: { id }, include: BRANCH_INCLUDE });
      if (!current) throw branchNotFound();

      const diff = diffBranch(branchSnapshot(current), input);
      if (Object.keys(diff).length === 0) return toBranchItem(current);

      if (diff.name) await assertBranchNameAvailable(tx, current.legalEntityId, input.name, id);

      const updated = await tx.branch.update({
        where: { id },
        data: {
          ...(diff.name ? { name: input.name } : {}),
          ...(diff.code ? { code: input.code } : {}),
          ...(diff.address ? { address: input.address } : {}),
          ...(diff.latitude ? { latitude: input.latitude } : {}),
          ...(diff.longitude ? { longitude: input.longitude } : {}),
          ...(diff.geofenceRadiusMeters ? { geofenceRadiusMeters: input.geofenceRadiusMeters } : {}),
          ...(diff.maxAccuracyMeters ? { maxAccuracyMeters: input.maxAccuracyMeters } : {}),
        },
        include: BRANCH_INCLUDE,
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "branch.update",
        recordType: "Branch",
        recordId: id,
        diff,
      });

      return toBranchItem(updated);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw branchNameTaken();
    throw err;
  }
};

export const setBranchStatus = async (id: string, status: OrgUnitStatus, ctx: OrgContext): Promise<BranchItem> =>
  tenantTransaction(async (tx) => {
    const current = await tx.branch.findUnique({ where: { id }, include: BRANCH_INCLUDE });
    if (!current) throw branchNotFound();
    if (current.status === status) return toBranchItem(current);

    let revalidation: RevalidationToken | null = null;
    if (status === OrgUnitStatus.Inactive) {
      await lockRoleAdministration(tx, ctx.tenantId);
      await lockOrgUnit(tx, "Branch", id, ctx.tenantId, "UPDATE");
      const active = await tx.employee.count({ where: { branchId: id, status: "active" } });
      if (active > 0) throw inUseError("branch", active);
      revalidation = await beginTargetRevalidation(tx, ctx.tenantId, { scopeBranchId: id });
    }

    const updated = await tx.branch.update({ where: { id }, data: { status }, include: BRANCH_INCLUDE });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: status === OrgUnitStatus.Inactive ? "branch.deactivate" : "branch.reactivate",
      recordType: "Branch",
      recordId: id,
      diff: { status: { from: current.status, to: status } },
    });
    if (revalidation) await finishOverrideRevalidation(tx, revalidation, "a branch was deactivated", ctx.actorUserId);
    return toBranchItem(updated);
  });

// ---------------------------------------------------------------------------------------------
// Cost centres
// ---------------------------------------------------------------------------------------------

const costCentreNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Cost centre not found");
const costCentreCodeTaken = (): AppError => fieldError("code", "A cost centre with this code already exists");

const COST_CENTRE_FIELDS = ["code", "name"] as const satisfies readonly (keyof CostCentreInput)[];

const costCentreSnapshot = (row: CostCentreRow): CostCentreInput => ({ code: row.code, name: row.name });

export const diffCostCentre = (current: CostCentreInput, next: CostCentreInput): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of COST_CENTRE_FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// The code is a cost centre's identity (unique per tenant, DB-enforced); its name may repeat.
const assertCostCentreCodeAvailable = async (tx: TenantTransactionClient, code: string, excludeId?: string): Promise<void> => {
  const clash = await tx.costCentre.findFirst({
    where: { code: { equals: code, mode: "insensitive" }, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
    select: { id: true },
  });
  if (clash) throw costCentreCodeTaken();
};

export const listCostCentres = async (): Promise<CostCentreItem[]> => {
  const rows = await tenantPrisma.costCentre.findMany({ include: ACTIVE_EMPLOYEES });
  return rows.map(toCostCentreItem).sort((a, b) => compareText(a.code, b.code));
};

export const createCostCentre = async (input: CostCentreInput, ctx: OrgContext): Promise<CostCentreItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      await assertCostCentreCodeAvailable(tx, input.code);

      const created = await tx.costCentre.create({
        data: { tenantId: ctx.tenantId, code: input.code, name: input.name },
        include: ACTIVE_EMPLOYEES,
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "cost_centre.create",
        recordType: "CostCentre",
        recordId: created.id,
        diff: { code: { from: null, to: input.code }, name: { from: null, to: input.name } },
      });

      return toCostCentreItem(created);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw costCentreCodeTaken();
    throw err;
  }
};

export const updateCostCentre = async (id: string, input: CostCentreInput, ctx: OrgContext): Promise<CostCentreItem> => {
  try {
    return await tenantTransaction(async (tx) => {
      const current = await tx.costCentre.findUnique({ where: { id }, include: ACTIVE_EMPLOYEES });
      if (!current) throw costCentreNotFound();

      const diff = diffCostCentre(costCentreSnapshot(current), input);
      if (Object.keys(diff).length === 0) return toCostCentreItem(current);

      if (diff.code) await assertCostCentreCodeAvailable(tx, input.code, id);

      const updated = await tx.costCentre.update({
        where: { id },
        data: { ...(diff.code ? { code: input.code } : {}), ...(diff.name ? { name: input.name } : {}) },
        include: ACTIVE_EMPLOYEES,
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "cost_centre.update",
        recordType: "CostCentre",
        recordId: id,
        diff,
      });

      return toCostCentreItem(updated);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw costCentreCodeTaken();
    throw err;
  }
};

export const setCostCentreStatus = async (id: string, status: OrgUnitStatus, ctx: OrgContext): Promise<CostCentreItem> =>
  tenantTransaction(async (tx) => {
    const current = await tx.costCentre.findUnique({ where: { id }, include: ACTIVE_EMPLOYEES });
    if (!current) throw costCentreNotFound();
    if (current.status === status) return toCostCentreItem(current);

    if (status === OrgUnitStatus.Inactive) {
      await lockOrgUnit(tx, "CostCentre", id, ctx.tenantId, "UPDATE");
      const active = await tx.employee.count({ where: { costCentreId: id, status: "active" } });
      if (active > 0) throw inUseError("cost centre", active);
    }

    const updated = await tx.costCentre.update({ where: { id }, data: { status }, include: ACTIVE_EMPLOYEES });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: status === OrgUnitStatus.Inactive ? "cost_centre.deactivate" : "cost_centre.reactivate",
      recordType: "CostCentre",
      recordId: id,
      diff: { status: { from: current.status, to: status } },
    });
    return toCostCentreItem(updated);
  });
