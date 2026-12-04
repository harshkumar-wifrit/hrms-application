-- Spec 47. Additive schema only; apply only after owner authorization for a persistent database.
CREATE TYPE "ResignationStatus" AS ENUM ('pending', 'sent_back', 'accepted', 'rejected', 'withdrawn');
CREATE TYPE "ResignationDecision" AS ENUM ('none', 'waiver', 'buyout', 'declined');

ALTER TABLE "Employee" ADD COLUMN "noticePeriodOverride" JSONB;

CREATE TABLE "Resignation" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "requesterUserId" TEXT NOT NULL,
  "submittedOn" DATE NOT NULL,
  "category" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "preferredLastWorkingDay" DATE,
  "proposedLastWorkingDay" DATE NOT NULL,
  "agreedLastWorkingDay" DATE,
  "noticeLength" INTEGER NOT NULL,
  "noticeUnit" TEXT NOT NULL,
  "noticeSource" TEXT NOT NULL,
  "policyVersionId" TEXT,
  "policyVersion" INTEGER,
  "shortfallDays" INTEGER NOT NULL DEFAULT 0,
  "requestedDecision" "ResignationDecision" NOT NULL DEFAULT 'none',
  "finalDecision" "ResignationDecision",
  "adjustmentReason" TEXT,
  "status" "ResignationStatus" NOT NULL DEFAULT 'pending',
  "approvalRequestId" TEXT,
  "exitEmploymentEventId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "decidedAt" TIMESTAMP(3),
  CONSTRAINT "Resignation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Resignation_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Resignation_noticeLength_check" CHECK ("noticeLength" > 0),
  CONSTRAINT "Resignation_noticeUnit_check" CHECK ("noticeUnit" IN ('days', 'months')),
  CONSTRAINT "Resignation_noticeSource_check" CHECK ("noticeSource" IN ('contract', 'policy')),
  CONSTRAINT "Resignation_shortfallDays_check" CHECK ("shortfallDays" >= 0),
  CONSTRAINT "Resignation_policy_source_check" CHECK (("noticeSource" = 'contract' AND "policyVersionId" IS NULL AND "policyVersion" IS NULL) OR ("noticeSource" = 'policy' AND "policyVersionId" IS NOT NULL AND "policyVersion" IS NOT NULL))
);
CREATE UNIQUE INDEX "Resignation_approvalRequestId_key" ON "Resignation"("approvalRequestId");
CREATE UNIQUE INDEX "Resignation_exitEmploymentEventId_key" ON "Resignation"("exitEmploymentEventId");
CREATE INDEX "Resignation_tenantId_status_submittedOn_idx" ON "Resignation"("tenantId", "status", "submittedOn");
CREATE INDEX "Resignation_tenantId_employeeId_createdAt_idx" ON "Resignation"("tenantId", "employeeId", "createdAt");
CREATE UNIQUE INDEX "Resignation_one_open_per_employee" ON "Resignation"("tenantId", "employeeId") WHERE "status" IN ('pending', 'sent_back');

GRANT SELECT, INSERT, UPDATE ON "Resignation" TO hrms_app;
GRANT SELECT ON "Resignation" TO hrms_platform;
ALTER TABLE "Resignation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Resignation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Resignation" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

-- Only tenants without any resignation chain receive the initial version. Existing drafts and custom chains are untouched.
INSERT INTO "ApprovalChain" ("id", "tenantId", "requestType", "version", "steps", "status", "effectiveFrom", "changeReason", "createdBy", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'resignation', 1,
  '[{"kind":"reporting_manager","level":1},{"kind":"role","roleCode":"hr_admin"}]'::jsonb,
  'active', DATE '2000-01-01', 'Spec 47 default manager then HR acceptance', 'system', CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (
  SELECT 1 FROM "ApprovalChain" c WHERE c."tenantId" = t."id" AND c."requestType" = 'resignation'
);

-- Backfill only missing grants on system templates. Tenant-customized grants remain authoritative.
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g.permission, g.scope::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
  ('super_admin', 'resignation:submit', 'self'),
  ('organization_admin', 'resignation:submit', 'self'),
  ('hr_admin', 'resignation:submit', 'self'),
  ('hr_executive', 'resignation:submit', 'self'),
  ('payroll_admin', 'resignation:submit', 'self'),
  ('finance_executive', 'resignation:submit', 'self'),
  ('department_head', 'resignation:submit', 'self'),
  ('manager', 'resignation:submit', 'self'),
  ('team_lead', 'resignation:submit', 'self'),
  ('recruiter', 'resignation:submit', 'self'),
  ('it_asset_manager', 'resignation:submit', 'self'),
  ('employee', 'resignation:submit', 'self'),
  ('hr_admin', 'resignation:manage', 'all'),
  ('organization_admin', 'resignation:manage', 'all'),
  ('hr_executive', 'resignation:manage', 'department')
) AS g(code, permission, scope) ON g.code = d."code"
WHERE d."isSystem" = true AND NOT EXISTS (
  SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g.permission
);
