-- Spec 49 follow-up: default shifts can be corrected or removed, and history is still never rewritten.
--
-- The guard from 20261208100000 refused every DELETE and every change to a default except setting its end date once, so
-- HR could not correct a mistaken scheduled default or cancel a scheduled change. This keeps the rule and adds two exceptions:
--
--   * A default that has NOT STARTED (effectiveFrom > CURRENT_DATE + 1 — the one-day margin covers every timezone, the
--     application itself requires more) may have its shift corrected, or be deleted, while it is the latest default in its
--     scope (a scheduled change being cancelled, or a mistake being corrected).
--   * An ENDED default may be reopened (end date cleared) only while that end is still in the future and it is the latest
--     default in its scope — the case where a cancelled scheduled change had closed it.
--
-- Anything in force or in the past stays immutable: an ended default cannot change, and a started default can only
-- gain an end date once. Nothing here disables the trigger or bypasses a constraint.

CREATE OR REPLACE FUNCTION shift_default_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  later_exists boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM "ShiftDefault" d
    WHERE d."tenantId" = OLD."tenantId"
      AND d."branchId" IS NOT DISTINCT FROM OLD."branchId"
      AND d."effectiveFrom" > OLD."effectiveFrom"
  ) INTO later_exists;

  IF TG_OP = 'DELETE' THEN
    IF OLD."effectiveFrom" > CURRENT_DATE + 1 AND NOT later_exists THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'ShiftDefault_immutable: a default that has started is ended, never deleted' USING ERRCODE = '23514';
  END IF;

  IF OLD."effectiveTo" IS NULL THEN
    IF NEW."shiftId" IS DISTINCT FROM OLD."shiftId" THEN
      -- A correction: only the shift of a default that has not started, and it stays open.
      IF OLD."effectiveFrom" > CURRENT_DATE + 1
         AND NEW."effectiveTo" IS NULL
         AND (to_jsonb(NEW) - 'shiftId') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'shiftId') THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'ShiftDefault_immutable: only a default that has not started can change its shift' USING ERRCODE = '23514';
    END IF;
    -- A started default only gets an end date.
    IF (to_jsonb(NEW) - 'effectiveTo') IS DISTINCT FROM (to_jsonb(OLD) - 'effectiveTo') THEN
      RAISE EXCEPTION 'ShiftDefault_immutable: a default only gets an end date; create a new default to change it' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- An ended default: reopened only when its end is still ahead and nothing later exists in its scope.
  IF NEW."effectiveTo" IS NULL
     AND OLD."effectiveTo" >= CURRENT_DATE + 1
     AND NOT later_exists
     AND (to_jsonb(NEW) - 'effectiveTo') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'effectiveTo') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ShiftDefault_immutable: an ended default cannot change' USING ERRCODE = '23514';
END;
$$;

GRANT DELETE ON "ShiftDefault" TO hrms_app;
