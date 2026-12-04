-- Renames the vendor-side role (decision PRD-2). RENAME VALUE keeps every existing row; Prisma would
-- otherwise generate a drop-and-recreate of the enum.
ALTER TYPE "Role" RENAME VALUE 'super_admin' TO 'platform_admin';
