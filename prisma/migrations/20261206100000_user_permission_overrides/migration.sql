-- Spec 78 (RBAC-OVR-1): individual user permission overrides.
--
-- Additive only: two enums, one table, two prerequisite unique indexes on existing tables. RoleDefinition, RoleGrant and
-- UserRole are untouched. What this adds beyond Prisma's DDL:
--   * same-tenant composite foreign keys to User, LegalEntity, Branch and Department ("User" and "LegalEntity" gain the
--     (tenantId, id) unique index they need; Branch and Department already have one);
--   * CHECKs: a Deny carries no scope or target; an Allow carries an Allow scope and exactly one target when targeted;
--     a non-blank reason; the revocation columns are all unset or set together;
--   * at most one ACTIVE override per (tenant, user, permission) — a partial unique index (decision D-78-6);
--   * row-level security (spec 23): tenant policy on app.tenant_id, forced;
--   * grants: hrms_app may SELECT and INSERT, and UPDATE only the four revocation columns; no DELETE, no TRUNCATE.
--     hrms_platform may SELECT (sign-in reads MFA state);
--   * a trigger that keeps history append-only for every role, owner included: no DELETE, no TRUNCATE, and an UPDATE
--     may only end an active row once, touching nothing but the revocation columns.
--
-- Rollback (only after deploying code that no longer reads the table — `loadAccess` reads it on every request):
--   DROP TABLE "UserPermissionOverride"; DROP FUNCTION user_permission_override_guard();
--   DROP TYPE "PermissionOverrideEffect"; DROP TYPE "PermissionOverrideEndReason";
--   DROP INDEX "User_tenantId_id_key"; DROP INDEX "LegalEntity_tenantId_id_key";
-- Dropping loses the override history rows; every change is also in the immutable AuditLog.

-- CreateEnum
CREATE TYPE "PermissionOverrideEffect" AS ENUM ('allow', 'deny');

-- CreateEnum
CREATE TYPE "PermissionOverrideEndReason" AS ENUM ('changed', 'reset', 'revoked', 'access_review', 'revalidation');

-- CreateTable
CREATE TABLE "UserPermissionOverride" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "effect" "PermissionOverrideEffect" NOT NULL,
    "scope" "GrantScope",
    "scopeEntityId" TEXT,
    "scopeBranchId" TEXT,
    "scopeDepartmentId" TEXT,
    "reason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    "endReason" "PermissionOverrideEndReason",

    CONSTRAINT "UserPermissionOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserPermissionOverride_tenantId_userId_idx" ON "UserPermissionOverride"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "UserPermissionOverride_tenantId_permission_idx" ON "UserPermissionOverride"("tenantId", "permission");

-- CreateIndex (prerequisite for the same-tenant composite foreign key)
CREATE UNIQUE INDEX "User_tenantId_id_key" ON "User"("tenantId", "id");

-- CreateIndex (prerequisite for the same-tenant composite foreign key)
CREATE UNIQUE INDEX "LegalEntity_tenantId_id_key" ON "LegalEntity"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "UserPermissionOverride" ADD CONSTRAINT "UserPermissionOverride_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermissionOverride" ADD CONSTRAINT "UserPermissionOverride_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermissionOverride" ADD CONSTRAINT "UserPermissionOverride_tenantId_scopeEntityId_fkey" FOREIGN KEY ("tenantId", "scopeEntityId") REFERENCES "LegalEntity"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermissionOverride" ADD CONSTRAINT "UserPermissionOverride_tenantId_scopeBranchId_fkey" FOREIGN KEY ("tenantId", "scopeBranchId") REFERENCES "Branch"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermissionOverride" ADD CONSTRAINT "UserPermissionOverride_tenantId_scopeDepartmentId_fkey" FOREIGN KEY ("tenantId", "scopeDepartmentId") REFERENCES "Department"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Checks ──────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE "UserPermissionOverride"
  ADD CONSTRAINT "UserPermissionOverride_effect_scope_check" CHECK (
    ("effect" = 'deny'
      AND "scope" IS NULL AND "scopeEntityId" IS NULL AND "scopeBranchId" IS NULL AND "scopeDepartmentId" IS NULL)
    OR
    ("effect" = 'allow' AND (
      ("scope" = 'entity' AND "scopeEntityId" IS NOT NULL AND "scopeBranchId" IS NULL AND "scopeDepartmentId" IS NULL)
      OR ("scope" = 'branch' AND "scopeBranchId" IS NOT NULL AND "scopeEntityId" IS NULL AND "scopeDepartmentId" IS NULL)
      OR ("scope" = 'department' AND "scopeDepartmentId" IS NOT NULL AND "scopeEntityId" IS NULL AND "scopeBranchId" IS NULL)
      OR ("scope" IN ('all', 'team', 'self') AND "scopeEntityId" IS NULL AND "scopeBranchId" IS NULL AND "scopeDepartmentId" IS NULL)
    ))
  ),
  ADD CONSTRAINT "UserPermissionOverride_reason_check" CHECK (length(btrim("reason")) >= 3),
  ADD CONSTRAINT "UserPermissionOverride_permission_check" CHECK (length(btrim("permission")) > 0),
  ADD CONSTRAINT "UserPermissionOverride_revocation_check" CHECK (
    ("revokedAt" IS NULL AND "revokedBy" IS NULL AND "revokeReason" IS NULL AND "endReason" IS NULL)
    OR ("revokedAt" IS NOT NULL AND "revokedBy" IS NOT NULL AND "endReason" IS NOT NULL)
  );

-- One active override per (tenant, user, permission) — decision D-78-6. Also the hot-path read on every request.
CREATE UNIQUE INDEX "UserPermissionOverride_one_active"
  ON "UserPermissionOverride"("tenantId", "userId", "permission") WHERE "revokedAt" IS NULL;

-- ─── Append-only history ─────────────────────────────────────────────────────────────────────────

CREATE FUNCTION user_permission_override_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'UserPermissionOverride is append-only: % is not allowed', TG_OP USING ERRCODE = '42501';
  END IF;
  -- UPDATE: only ending an active row, once, and nothing but the revocation columns.
  IF OLD."revokedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'UserPermissionOverride_already_revoked' USING ERRCODE = '23514';
  END IF;
  IF NEW."revokedAt" IS NULL THEN
    RAISE EXCEPTION 'UserPermissionOverride_update_must_revoke' USING ERRCODE = '23514';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."permission" IS DISTINCT FROM OLD."permission"
     OR NEW."effect" IS DISTINCT FROM OLD."effect"
     OR NEW."scope" IS DISTINCT FROM OLD."scope"
     OR NEW."scopeEntityId" IS DISTINCT FROM OLD."scopeEntityId"
     OR NEW."scopeBranchId" IS DISTINCT FROM OLD."scopeBranchId"
     OR NEW."scopeDepartmentId" IS DISTINCT FROM OLD."scopeDepartmentId"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'UserPermissionOverride_history_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "UserPermissionOverride_guard_row" BEFORE UPDATE OR DELETE ON "UserPermissionOverride"
  FOR EACH ROW EXECUTE FUNCTION user_permission_override_guard();
CREATE TRIGGER "UserPermissionOverride_guard_truncate" BEFORE TRUNCATE ON "UserPermissionOverride"
  FOR EACH STATEMENT EXECUTE FUNCTION user_permission_override_guard();

-- ─── Grants and row-level security ───────────────────────────────────────────────────────────────

REVOKE ALL ON "UserPermissionOverride" FROM PUBLIC;
GRANT SELECT, INSERT ON "UserPermissionOverride" TO hrms_app;
GRANT UPDATE ("revokedAt", "revokedBy", "revokeReason", "endReason") ON "UserPermissionOverride" TO hrms_app;
GRANT SELECT ON "UserPermissionOverride" TO hrms_platform;

ALTER TABLE "UserPermissionOverride" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserPermissionOverride" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "UserPermissionOverride" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));
