-- Spec 27 — field-level protection and encryption (PLT-005; PRD §7 rule 1, §11).
-- Adds the `masked` scope ahead of the migration that uses it (next migration, `field_protection`): Postgres
-- will not let a transaction use a brand-new enum label in the same transaction that added it, so the value
-- has to land, and commit, on its own first. This migration does nothing else.
--
-- ROLL-BACK: none — Postgres cannot drop a single enum value. Rolling back means recreating the
-- "GrantScope" type without it (and only after every row using it is gone).

-- AlterEnum
ALTER TYPE "GrantScope" ADD VALUE 'masked';
