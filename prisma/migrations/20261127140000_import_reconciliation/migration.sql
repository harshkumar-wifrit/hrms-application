ALTER TABLE "ImportBatch"
  ADD COLUMN "nullCounts" JSONB NOT NULL DEFAULT '{}'::jsonb;
