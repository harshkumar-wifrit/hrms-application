-- AlterTable
ALTER TABLE "RoleDefinition" ADD COLUMN     "requiresMfa" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MfaFactor" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'totp',
    "secret" JSONB NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "lastUsedStep" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaFactor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MfaRecoveryCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaRecoveryCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MfaChallenge" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MfaFactor_userId_key" ON "MfaFactor"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MfaRecoveryCode_codeHash_key" ON "MfaRecoveryCode"("codeHash");

-- CreateIndex
CREATE INDEX "MfaRecoveryCode_userId_idx" ON "MfaRecoveryCode"("userId");

-- CreateIndex
CREATE INDEX "MfaChallenge_userId_idx" ON "MfaChallenge"("userId");

-- AddForeignKey
ALTER TABLE "MfaFactor" ADD CONSTRAINT "MfaFactor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MfaRecoveryCode" ADD CONSTRAINT "MfaRecoveryCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MfaChallenge" ADD CONSTRAINT "MfaChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written (spec 32) ─────────────
-- ROLL-BACK: drop "MfaChallenge", "MfaRecoveryCode", "MfaFactor" and the "RoleDefinition"."requiresMfa" column. Nothing
-- else reads them; a user who had enrolled simply signs in with a password again.

-- A wrong-code count is never negative.
ALTER TABLE "MfaChallenge" ADD CONSTRAINT "MfaChallenge_attempts_nonnegative" CHECK ("attempts" >= 0);

-- The two roles PLT-002 makes mandatory. The rule is also derived from the role's code (and the template a clone was
-- made from) on every request, so this flag only keeps the Roles screen honest for roles that already exist.
UPDATE "RoleDefinition" SET "requiresMfa" = true WHERE "code" IN ('super_admin', 'payroll_admin');

-- ───────────── Grants ─────────────
-- A tenant request reads and writes these for the signed-in user (set-up, sign-in, an admin's reset); the platform paths
-- do the same for a platform admin, who has no tenant. Nothing in the challenge table is ever deleted.
GRANT SELECT, INSERT, UPDATE, DELETE ON "MfaFactor" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON "MfaRecoveryCode" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "MfaChallenge" TO hrms_app, hrms_platform;

-- ───────────── Row-level security ─────────────
-- None of the three has a "tenantId": each belongs to a tenant through its user, like "RefreshToken" and
-- "PasswordResetToken". A platform admin's rows match no tenant, so hrms_app can never see them.
ALTER TABLE "MfaFactor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MfaFactor" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "MfaFactor";
CREATE POLICY tenant_isolation ON "MfaFactor" FOR ALL TO hrms_app
  USING (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "MfaFactor"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "MfaFactor"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ));

ALTER TABLE "MfaRecoveryCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MfaRecoveryCode" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "MfaRecoveryCode";
CREATE POLICY tenant_isolation ON "MfaRecoveryCode" FOR ALL TO hrms_app
  USING (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "MfaRecoveryCode"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "MfaRecoveryCode"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ));

ALTER TABLE "MfaChallenge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MfaChallenge" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "MfaChallenge";
CREATE POLICY tenant_isolation ON "MfaChallenge" FOR ALL TO hrms_app
  USING (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "MfaChallenge"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "MfaChallenge"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ));
