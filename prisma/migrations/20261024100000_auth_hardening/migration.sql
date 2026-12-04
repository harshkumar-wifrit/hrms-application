-- Spec 31 — auth hardening (PLT-002 password part, PLT-003, PLT-008).
-- Generated DDL (prisma migrate diff), then hand-edited: the duplicate-email check, the case-insensitive unique
-- index Prisma cannot express, and the grants and row-level security for the new table.
--
-- ROLL-BACK: drop "PasswordResetToken" and the enum, drop the new columns, drop "User_email_lower_key" and recreate
-- UNIQUE ("tenantId", "email"). No data is rewritten.

-- ───────────── Global, case-insensitive email uniqueness (todos: login email ambiguity) ─────────────
-- Sign-in finds the tenant from the email alone, so two logins may no longer share one — in any tenant, in any case.
-- If they already do, stop BEFORE changing anything and say which, so the data can be fixed by a person.
DO $$
DECLARE
  clashes text;
BEGIN
  SELECT string_agg(format('%s (%s logins in %s)', e, n, t), '; ' ORDER BY e)
    INTO clashes
  FROM (
    SELECT lower("email") AS e, count(*) AS n, string_agg(DISTINCT coalesce("tenantId", 'platform'), ', ') AS t
    FROM "User"
    GROUP BY lower("email")
    HAVING count(*) > 1
  ) duplicates;

  IF clashes IS NOT NULL THEN
    RAISE EXCEPTION 'Spec 31 cannot make User.email unique: these emails are used by more than one login. Rename or remove the extras, then run the migration again. %', clashes;
  END IF;
END
$$;

-- CreateEnum
CREATE TYPE "PasswordResetPurpose" AS ENUM ('reset', 'invite');

-- DropIndex
DROP INDEX "User_tenantId_email_key";

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "idleTimeoutMinutes" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "lockoutMinutes" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "failedLogins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lockedUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "RefreshToken" ADD COLUMN     "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "PasswordResetToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "purpose" "PasswordResetPurpose" NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");

-- CreateIndex
CREATE INDEX "PasswordResetToken_userId_purpose_idx" ON "PasswordResetToken"("userId", "purpose");

-- AddForeignKey
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The unique index Prisma cannot express: one login per email in the whole system, whatever the case.
-- Sign-in looks the email up with `LOWER("email") = LOWER($1)`, which this index serves.
CREATE UNIQUE INDEX "User_email_lower_key" ON "User" (lower("email"));

-- Keep the value sane: a failure count is never negative, and a lock needs a count behind it.
ALTER TABLE "User" ADD CONSTRAINT "User_failedLogins_nonnegative" CHECK ("failedLogins" >= 0);
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_lockoutMinutes_range" CHECK ("lockoutMinutes" BETWEEN 1 AND 1440);
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_idleTimeoutMinutes_range" CHECK ("idleTimeoutMinutes" BETWEEN 5 AND 1440);

-- ───────────── Grants ─────────────
-- hrms_app already holds SELECT, UPDATE on "Tenant", "User" and "RefreshToken". The new table is read and written
-- by a tenant request (a reset or invite link is issued and spent inside the user's own tenant) and by the platform
-- paths (a platform admin has no tenant). Nothing is ever deleted: a spent or expired link just stays.
GRANT SELECT, INSERT, UPDATE ON "PasswordResetToken" TO hrms_app;
-- Signing in now happens inside the user's own tenant transaction (so the sign-in, its audit row and a lock notice
-- commit together), which means hrms_app issues refresh tokens too. The row-level-security policy on "RefreshToken"
-- (FOR ALL, with a WITH CHECK through the user's tenant) already limits it to the tenant's own users.
GRANT INSERT ON "RefreshToken" TO hrms_app;
GRANT SELECT, INSERT, UPDATE ON "PasswordResetToken" TO hrms_platform;

-- ───────────── Row-level security ─────────────
-- "PasswordResetToken" has no "tenantId": a link belongs to a tenant through its user, like "RefreshToken".
ALTER TABLE "PasswordResetToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PasswordResetToken" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "PasswordResetToken";
CREATE POLICY tenant_isolation ON "PasswordResetToken" FOR ALL TO hrms_app
  USING (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "PasswordResetToken"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "PasswordResetToken"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ));
