ALTER TABLE "PunchLog" ADD CONSTRAINT "PunchLog_web_idempotency_check"
  CHECK ("source" NOT IN ('web', 'mobile') OR "idempotencyKey" IS NOT NULL);
