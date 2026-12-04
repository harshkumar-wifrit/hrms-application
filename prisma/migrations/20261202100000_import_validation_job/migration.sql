-- Spec 41: validation of an uploaded import runs as a background job (spec 29), like the commit. While the job is
-- queued or running the batch is `validating`; the job ends it `validated`, or `failed` after its last retry.
-- Additive only: no row, grant or row-level-security policy changes.
ALTER TYPE "ImportBatchStatus" ADD VALUE IF NOT EXISTS 'validating' AFTER 'uploaded';
