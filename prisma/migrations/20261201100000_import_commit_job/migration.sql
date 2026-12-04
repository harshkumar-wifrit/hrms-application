-- Spec 41: the commit of a validated import runs as a background job (spec 29). While it is queued or running the
-- batch is `committing`; the job ends it `committed`, or `failed` after its last retry. Additive only: no row, grant
-- or row-level-security policy changes (the ImportBatch policies and grants from 20261127120000 still apply).
ALTER TYPE "ImportBatchStatus" ADD VALUE IF NOT EXISTS 'committing' AFTER 'validated';
