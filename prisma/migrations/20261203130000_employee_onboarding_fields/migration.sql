-- Add Employee wizard: additive only.
--
-- Employee: Father's name (personal) and disability status (protected, field:medical). Nullable, no default, so every
-- existing row is unchanged.
-- BankAccount: branch, branch address and account type, all nullable. Not secret; the account number and IFSC stay encrypted.
--
-- Not applied to any database by this change. Apply with `prisma migrate deploy` only with separate authorization.

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('savings', 'current');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN "fatherName" TEXT,
ADD COLUMN "disabilityStatus" TEXT;

-- AlterTable
ALTER TABLE "BankAccount" ADD COLUMN "bankBranch" TEXT,
ADD COLUMN "bankBranchAddress" TEXT,
ADD COLUMN "accountType" "AccountType";
