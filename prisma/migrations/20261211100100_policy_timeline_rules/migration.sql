-- Policy timeline rules (spec 33 correction, PLT-007, AC-03).
--   1. A cancelled version does not occupy dates: it is left out of the no-overlap rule.
--   2. Lifecycle changes the service makes to a published row, and only these:
--        active     -> superseded  (closed: a later version starts, or the policy is ended)
--        active     -> cancelled   (a scheduled version is withdrawn before it starts)
--        superseded -> superseded  (its end moves, when a version is placed between it and the next)
--        superseded -> active      (reopened: the version that closed it was cancelled)
--        superseded -> cancelled   (a scheduled version is withdrawn before it starts)
--      A cancelled version never changes again. Identity, config, start date and reason are never changed in place.
-- ROLL-BACK: restore the previous guard function and constraint from migration 20261027100000_policy_versions
--   (rows already set to 'cancelled' must be removed first, as the enum value cannot be dropped).

ALTER TABLE "PolicyVersion" DROP CONSTRAINT "PolicyVersion_no_overlap";
ALTER TABLE "PolicyVersion" ADD CONSTRAINT "PolicyVersion_no_overlap" EXCLUDE USING gist (
  "tenantId" WITH =,
  "policyType" WITH =,
  "scopeType" WITH =,
  "scopeId" WITH =,
  daterange("effectiveFrom", "effectiveTo", '[]') WITH &&
) WHERE ("status" NOT IN ('draft', 'cancelled'));

CREATE OR REPLACE FUNCTION policy_version_guard() RETURNS trigger AS $$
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
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
