-- Policy lifecycle: a scheduled version can be cancelled (it has not taken effect and is kept for history).
-- Kept in its own migration: a value added by ALTER TYPE cannot be used in the same transaction that adds it.
ALTER TYPE "PolicyVersionStatus" ADD VALUE IF NOT EXISTS 'cancelled';
