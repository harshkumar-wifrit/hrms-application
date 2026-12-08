-- Policy timeline history guard (spec 33 correction, PLT-007, AC-03; spec 50 cycle transitions).
-- Same lifecycle rules as 20261211100100_policy_timeline_rules, plus two database-level protections the service already
-- relies on but the trigger did not enforce:
--   1. Coverage of a closed period cannot change. Any change to a published version's coverage (its end date, its status,
--      or the start of a newly published version) is refused when it would alter a day inside an unreopened PeriodLock.
--      Retroactive changes to unlocked days stay allowed (the product's existing retroactive-publish behaviour).
--   2. A version that has already started cannot be cancelled, and an end date cannot precede its start.
-- Both checks run only for the application roles (hrms_app, hrms_platform). The schema owner is unchanged.
-- ROLL-BACK: restore the function body from migration 20261211100100_policy_timeline_rules.

CREATE OR REPLACE FUNCTION policy_version_guard() RETURNS trigger AS $$
DECLARE
  changed_from date;
  changed_to date;
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'draft' THEN
      RAISE EXCEPTION 'A policy version is created as a draft and then published (got %)', NEW."status";
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'A published policy version cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE
  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'active', 'superseded') THEN
      RAISE EXCEPTION 'A draft can only be edited or published';
    END IF;
    -- Publishing a draft starts coverage on its effective date: that day onward must not be inside a closed period.
    IF NEW."status" IN ('active', 'superseded') THEN
      IF EXISTS (
        SELECT 1 FROM "PeriodLock" pl
        WHERE pl."tenantId" = NEW."tenantId" AND pl."reopenedAt" IS NULL
          AND pl."periodEnd" >= NEW."effectiveFrom"
          AND (NEW."effectiveTo" IS NULL OR pl."periodStart" <= NEW."effectiveTo")
      ) THEN
        RAISE EXCEPTION 'This policy would take effect inside a locked period';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."policyType" IS DISTINCT FROM OLD."policyType"
     OR NEW."scopeType" IS DISTINCT FROM OLD."scopeType"
     OR NEW."scopeId" IS DISTINCT FROM OLD."scopeId"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom"
     OR NEW."config" IS DISTINCT FROM OLD."config"
     OR NEW."changeReason" IS DISTINCT FROM OLD."changeReason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."approvedBy" IS DISTINCT FROM OLD."approvedBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A published policy version cannot be edited; publish a new version instead';
  END IF;

  IF OLD."status" = 'cancelled' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'A cancelled policy version cannot be changed';
    END IF;
    RETURN NEW;
  END IF;

  -- OLD is active or superseded: only its lifecycle (status and end date) may move.
  IF NEW."status" NOT IN ('active', 'superseded', 'cancelled') THEN
    RAISE EXCEPTION 'A published policy version cannot return to draft';
  END IF;
  IF NEW."effectiveTo" IS NOT NULL AND NEW."effectiveTo" < NEW."effectiveFrom" THEN
    RAISE EXCEPTION 'A policy version cannot end before it starts';
  END IF;

  -- A one-day margin covers time zones ahead of the database clock; the service applies the exact tenant-date rule.
  IF NEW."status" = 'cancelled' AND OLD."effectiveFrom" < CURRENT_DATE - 1 THEN
    RAISE EXCEPTION 'A policy version that has already started cannot be cancelled';
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" OR NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo" THEN
    IF NEW."status" = 'cancelled' THEN
      -- A withdrawn version stops covering every day from its start.
      changed_from := OLD."effectiveFrom";
      changed_to := 'infinity'::date;
    ELSE
      -- Otherwise the days whose coverage moves are those between the old and the new end date.
      changed_from := LEAST(COALESCE(OLD."effectiveTo", 'infinity'::date), COALESCE(NEW."effectiveTo", 'infinity'::date)) + 1;
      changed_to := GREATEST(COALESCE(OLD."effectiveTo", 'infinity'::date), COALESCE(NEW."effectiveTo", 'infinity'::date));
    END IF;

    IF changed_from <= changed_to AND EXISTS (
      SELECT 1 FROM "PeriodLock" pl
      WHERE pl."tenantId" = NEW."tenantId" AND pl."reopenedAt" IS NULL
        AND pl."periodEnd" >= changed_from AND pl."periodStart" <= changed_to
    ) THEN
      RAISE EXCEPTION 'This change would alter a locked period';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
