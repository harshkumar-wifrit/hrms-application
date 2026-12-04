-- Spec 46 — basic onboarding: joining form, onboarding templates, joining confirmation / cancellation, module tasks,
-- probation end date (ONB-001, ONB-002, AU-07, TSK-006, NT-19, W-4 steps 5–6).
-- Generated DDL (prisma migrate diff), then hand-edited for the grants, row-level security, constraints and back-fills
-- at the end.
--
-- ADDITIVE ONLY: six enums, six tables, two nullable/defaulted columns on "Employee" ("probationEndDate",
-- "probationEndDateManual"), one defaulted column on "Tenant" ("joiningFormDays" = 30, a placeholder). No existing row
-- is changed or removed except by the INSERT-only back-fills below.
--
-- WHO MAY TOUCH WHAT (spec 23):
--   hrms_app: SELECT, INSERT, UPDATE on every new table; DELETE only on "OnboardingTemplateVersion" (discarding a draft;
--             the trigger refuses deleting a published or superseded version). Tasks, bundles, joinings and form items
--             are never deleted (cancelled instead).
--   hrms_platform: SELECT only. Onboarding runs in the tenant's context, never as the platform.
-- Row-level security is enabled and forced on all six with the standard tenant_isolation policy.
--
-- BACK-FILLS (INSERT only, re-runnable):
--   1. Role grants (spec 46 §Permissions): onboarding:configure → super_admin, hr_admin (all);
--      onboarding:manage → hr_admin, organization_admin (all), hr_executive (department). System roles only, only where
--      missing, so a tenant's own edits to a custom clone are untouched.
--   2. A pending "EmployeeJoining" for every employee whose `join` event is after today on the tenant's clock and who
--      has no joining yet, so a future joiner added before this migration is restricted the same way as one added after.
--   3. One `onboarding.task-scan` JobSchedule per tenant, 00:25 daily in the tenant's zone.
--
-- RECOVERY (see context/spec-46-migration-runbook.md). There is no destructive roll-back script:
--   1. Before applying: take a restorable backup (a Neon branch / point-in-time restore point in hosted environments;
--      `pg_dump -Fc` of the local database) and record it. A failed or unwanted migration is undone by restoring it.
--   2. After applying, prefer rolling the CODE back and leaving this additive schema in place: older code never reads
--      the new tables or columns, the new columns have defaults, and an `onboarding:*` grant the older code does not
--      know is inert. Disable the `onboarding.task-scan` schedules (`enabled = false`) if the worker must stop scanning.
--   3. Never delete "RoleGrant" rows by permission: after this migration a tenant may grant `onboarding:*` to its own
--      roles, and those grants are the tenant's data.
--   4. Never edit `_prisma_migrations` by hand; a schema change after this one is a new forward migration.

-- CreateEnum
CREATE TYPE "OnboardingMatchType" AS ENUM ('all', 'entity', 'department', 'designation');

-- CreateEnum
CREATE TYPE "OnboardingTemplateVersionStatus" AS ENUM ('draft', 'published', 'superseded');

-- CreateEnum
CREATE TYPE "JoiningStatus" AS ENUM ('pending', 'confirmed', 'cancelled');

-- CreateEnum
CREATE TYPE "JoiningItemStatus" AS ENUM ('not_started', 'submitted', 'verified', 'returned');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('open', 'done', 'cancelled');

-- CreateEnum
CREATE TYPE "TaskOwnerType" AS ENUM ('user', 'role_pool', 'joiner');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "probationEndDate" DATE,
ADD COLUMN     "probationEndDateManual" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "joiningFormDays" INTEGER NOT NULL DEFAULT 30;

-- CreateTable
CREATE TABLE "OnboardingTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "matchType" "OnboardingMatchType" NOT NULL,
    "matchId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnboardingTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnboardingTemplateVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "OnboardingTemplateVersionStatus" NOT NULL DEFAULT 'draft',
    "items" JSONB NOT NULL,
    "changeReason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedBy" TEXT,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "OnboardingTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeJoining" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "status" "JoiningStatus" NOT NULL DEFAULT 'pending',
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "cancelReason" TEXT,
    "templateVersionId" TEXT,
    "dayOneAppliedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeJoining_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JoiningFormItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "joiningId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "status" "JoiningItemStatus" NOT NULL DEFAULT 'not_started',
    "pendingBankAccountId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "returnedAt" TIMESTAMP(3),
    "returnedBy" TEXT,
    "returnReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JoiningFormItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskBundle" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "subjectEmployeeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "templateVersionId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskBundle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bundleId" TEXT,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "subjectEmployeeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "ownerType" "TaskOwnerType" NOT NULL,
    "ownerRoleId" TEXT,
    "ownerUserIds" TEXT[],
    "ownerFallback" BOOLEAN NOT NULL DEFAULT false,
    "dueDate" DATE,
    "reminderLeadDays" INTEGER NOT NULL DEFAULT 0,
    "status" "TaskStatus" NOT NULL DEFAULT 'open',
    "completedBy" TEXT,
    "completedAt" TIMESTAMP(3),
    "note" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "cancelReason" TEXT,
    "reminderSentAt" TIMESTAMP(3),
    "overdueNotifiedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OnboardingTemplate_tenantId_matchType_idx" ON "OnboardingTemplate"("tenantId", "matchType");

-- CreateIndex
CREATE INDEX "OnboardingTemplateVersion_tenantId_templateId_status_idx" ON "OnboardingTemplateVersion"("tenantId", "templateId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "OnboardingTemplateVersion_templateId_version_key" ON "OnboardingTemplateVersion"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeJoining_employeeId_key" ON "EmployeeJoining"("employeeId");

-- CreateIndex
CREATE INDEX "EmployeeJoining_tenantId_status_idx" ON "EmployeeJoining"("tenantId", "status");

-- CreateIndex
CREATE INDEX "JoiningFormItem_tenantId_status_idx" ON "JoiningFormItem"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "JoiningFormItem_joiningId_itemKey_key" ON "JoiningFormItem"("joiningId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "TaskBundle_tenantId_sourceType_sourceId_key" ON "TaskBundle"("tenantId", "sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "Task_tenantId_status_dueDate_idx" ON "Task"("tenantId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "Task_tenantId_subjectEmployeeId_idx" ON "Task"("tenantId", "subjectEmployeeId");

-- CreateIndex
CREATE INDEX "Task_bundleId_idx" ON "Task"("bundleId");

-- CreateIndex
CREATE UNIQUE INDEX "Task_tenantId_sourceType_sourceId_itemKey_key" ON "Task"("tenantId", "sourceType", "sourceId", "itemKey");

-- AddForeignKey
ALTER TABLE "OnboardingTemplate" ADD CONSTRAINT "OnboardingTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnboardingTemplateVersion" ADD CONSTRAINT "OnboardingTemplateVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnboardingTemplateVersion" ADD CONSTRAINT "OnboardingTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "OnboardingTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeJoining" ADD CONSTRAINT "EmployeeJoining_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeJoining" ADD CONSTRAINT "EmployeeJoining_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JoiningFormItem" ADD CONSTRAINT "JoiningFormItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JoiningFormItem" ADD CONSTRAINT "JoiningFormItem_joiningId_fkey" FOREIGN KEY ("joiningId") REFERENCES "EmployeeJoining"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskBundle" ADD CONSTRAINT "TaskBundle_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskBundle" ADD CONSTRAINT "TaskBundle_subjectEmployeeId_fkey" FOREIGN KEY ("subjectEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "TaskBundle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_subjectEmployeeId_fkey" FOREIGN KEY ("subjectEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Constraints Prisma cannot express ─────────────

-- The joining form window is a whole number of days, at most a year.
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_joiningFormDays_check" CHECK ("joiningFormDays" BETWEEN 0 AND 365);

-- A company-wide template names no target; the others name exactly one.
ALTER TABLE "OnboardingTemplate" ADD CONSTRAINT "OnboardingTemplate_match_check"
  CHECK (("matchType" = 'all' AND "matchId" IS NULL) OR ("matchType" <> 'all' AND "matchId" IS NOT NULL));

-- One live template per match target (so "the most specific match" is always one template).
CREATE UNIQUE INDEX "OnboardingTemplate_live_match_key"
  ON "OnboardingTemplate"("tenantId", "matchType", COALESCE("matchId", ''))
  WHERE "archivedAt" IS NULL;

-- At most one draft and one published version per template.
CREATE UNIQUE INDEX "OnboardingTemplateVersion_one_draft_key"
  ON "OnboardingTemplateVersion"("templateId") WHERE "status" = 'draft';
CREATE UNIQUE INDEX "OnboardingTemplateVersion_one_published_key"
  ON "OnboardingTemplateVersion"("templateId") WHERE "status" = 'published';

-- A role-pool task names its role; a user task names its users; a joiner task needs neither.
ALTER TABLE "Task" ADD CONSTRAINT "Task_owner_check"
  CHECK (
    ("ownerType" = 'role_pool' AND "ownerRoleId" IS NOT NULL)
    OR ("ownerType" = 'user' AND "ownerRoleId" IS NULL)
    OR ("ownerType" = 'joiner' AND "ownerRoleId" IS NULL)
  );
ALTER TABLE "Task" ADD CONSTRAINT "Task_reminderLeadDays_check" CHECK ("reminderLeadDays" BETWEEN 0 AND 365);

-- "My tasks" looks a user up inside the owner list.
CREATE INDEX "Task_ownerUserIds_idx" ON "Task" USING GIN ("ownerUserIds");

-- ───────────── A published template version is never edited ─────────────
-- For the runtime roles: a version is inserted as a draft; a draft may be edited, published or discarded; a published
-- version may only become superseded, and a superseded one never changes again.
CREATE OR REPLACE FUNCTION onboarding_template_version_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'draft' THEN
      RAISE EXCEPTION 'An onboarding template version is created as a draft';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'A published onboarding template version cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."templateId" IS DISTINCT FROM OLD."templateId"
     OR NEW."version" IS DISTINCT FROM OLD."version" THEN
    RAISE EXCEPTION 'An onboarding template version cannot move to another template or number';
  END IF;
  IF OLD."status" = 'draft' THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'superseded' OR NEW."status" <> 'superseded'
     OR NEW."items" IS DISTINCT FROM OLD."items"
     OR NEW."changeReason" IS DISTINCT FROM OLD."changeReason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."publishedBy" IS DISTINCT FROM OLD."publishedBy"
     OR NEW."publishedAt" IS DISTINCT FROM OLD."publishedAt" THEN
    RAISE EXCEPTION 'A published onboarding template version cannot be edited; publish a new version instead';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS onboarding_template_version_guard ON "OnboardingTemplateVersion";
CREATE TRIGGER onboarding_template_version_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "OnboardingTemplateVersion"
  FOR EACH ROW EXECUTE FUNCTION onboarding_template_version_guard();

-- ───────────── Grants ─────────────

GRANT SELECT, INSERT, UPDATE ON
  "OnboardingTemplate", "OnboardingTemplateVersion", "EmployeeJoining", "JoiningFormItem", "TaskBundle", "Task"
  TO hrms_app;
GRANT DELETE ON "OnboardingTemplateVersion" TO hrms_app;
GRANT SELECT ON
  "OnboardingTemplate", "OnboardingTemplateVersion", "EmployeeJoining", "JoiningFormItem", "TaskBundle", "Task"
  TO hrms_platform;

-- ───────────── Row-level security ─────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'OnboardingTemplate', 'OnboardingTemplateVersion', 'EmployeeJoining', 'JoiningFormItem', 'TaskBundle', 'Task'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app
         USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))
         WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  END LOOP;
END
$$;

-- ───────────── Back-fill 1: role grants (system roles only, where missing) ─────────────

INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g.permission, g.scope::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
  ('super_admin', 'onboarding:configure', 'all'),
  ('hr_admin', 'onboarding:configure', 'all'),
  ('hr_admin', 'onboarding:manage', 'all'),
  ('organization_admin', 'onboarding:manage', 'all'),
  ('hr_executive', 'onboarding:manage', 'department')
) AS g(code, permission, scope) ON g.code = d."code"
WHERE d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g.permission
  );

-- ───────────── Back-fill 2: a pending joining for every employee who has not joined yet ─────────────

INSERT INTO "EmployeeJoining" ("id", "tenantId", "employeeId", "status", "createdBy", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, e."tenantId", e."id", 'pending', 'system', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Employee" e
JOIN "Tenant" t ON t."id" = e."tenantId"
WHERE e."status" = 'active'
  AND EXISTS (
    SELECT 1 FROM "EmploymentEvent" ev
    WHERE ev."employeeId" = e."id" AND ev."type" = 'join'
      AND ev."effectiveDate" > (CURRENT_TIMESTAMP AT TIME ZONE t."timezone")::date
  )
  AND NOT EXISTS (SELECT 1 FROM "EmployeeJoining" j WHERE j."employeeId" = e."id");

-- ───────────── Back-fill 3: the daily onboarding task scan for every tenant ─────────────

INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'onboarding.task-scan', '25 0 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'onboarding.task-scan'
);
