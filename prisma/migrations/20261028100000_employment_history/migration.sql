-- Spec 35 — employment history and reporting lines, effective-dated (EMP-002, EMP-007; PRD §11 constraints).
-- Generated DDL (prisma migrate diff), then hand-edited for what Prisma cannot express:
--   1. CHECK constraints: a manager is never the employee, and a line never ends before it starts;
--   2. NO OVERLAPPING PRIMARY LINES per employee (PRD §11: "Reporting lines for one employee cannot overlap in time"),
--      and no dotted line to the same manager twice at once — GiST exclusion constraints over an inclusive date range
--      (btree_gist, installed by spec 33);
--   3. NO PRIMARY REPORTING LOOP ON ANY DATE: a trigger walks up from the new line's manager through the primary lines
--      that overlap the new line's dates and refuses the row if the walk comes back to the employee while some day is
--      still common to every hop. It binds every role (it is data integrity, not access control), and it takes a
--      per-tenant transaction advisory lock first, so two transactions that would close a loop together are checked
--      one after the other — the second sees the first's committed line;
--   4. EVENTS ARE NEVER EDITED OR DELETED: a trigger lets the runtime roles insert an event and set its `appliedAt`
--      once (null → a time), nothing else. Like spec 33's guard it binds only the application's roles, so the schema
--      owner can still do maintenance and the integration harness can clean up;
--   5. table grants for the two runtime roles and row-level security, in the shape spec 23 gave the other tenant tables.
--      EmploymentEvent has no DELETE grant at all. ReportingLine may be deleted: primary lines are derived from the
--      events (the service rebuilds an employee's lines when a manager change is recorded), and the events are the history;
--   6. BACK-FILL (spec 35): one `join` event per employee, effective on `joinedAt`, carrying today's projected values,
--      and one primary line from today's `managerId` starting on `joinedAt`. Exited employees get no `exit` event —
--      the date is not known and is not invented. Nothing on `Employee` changes;
--   7. the daily `employment.apply-due-events` schedule (00:05 in each tenant's time zone), one row per existing tenant.
--      New tenants get theirs when they are created (modules/tenants/service.ts, prisma/seed.ts).
--
-- ROLL-BACK (additive; nothing existing is changed):
--   DELETE FROM "JobSchedule" WHERE "type" = 'employment.apply-due-events';
--   DROP TABLE "ReportingLine", "EmploymentEvent";
--   DROP FUNCTION reporting_line_no_loop(), employment_event_guard();
--   DROP TYPE "ReportingLineKind", "EmploymentEventType";

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "EmploymentEventType" AS ENUM ('join', 'transfer', 'promotion', 'confirmation', 'designation_change', 'manager_change', 'exit', 'rejoin');

-- CreateEnum
CREATE TYPE "ReportingLineKind" AS ENUM ('primary', 'dotted');

-- CreateTable
CREATE TABLE "EmploymentEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "type" "EmploymentEventType" NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "changes" JSONB NOT NULL,
    "reason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),

    CONSTRAINT "EmploymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportingLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "managerEmployeeId" TEXT NOT NULL,
    "kind" "ReportingLineKind" NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportingLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReportingLine_not_self_check" CHECK ("managerEmployeeId" <> "employeeId"),
    CONSTRAINT "ReportingLine_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);

-- CreateIndex
CREATE INDEX "EmploymentEvent_tenantId_employeeId_effectiveDate_idx" ON "EmploymentEvent"("tenantId", "employeeId", "effectiveDate");

-- CreateIndex
CREATE INDEX "ReportingLine_tenantId_employeeId_idx" ON "ReportingLine"("tenantId", "employeeId");

-- CreateIndex
CREATE INDEX "ReportingLine_tenantId_managerEmployeeId_idx" ON "ReportingLine"("tenantId", "managerEmployeeId");

-- AddForeignKey
ALTER TABLE "EmploymentEvent" ADD CONSTRAINT "EmploymentEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmploymentEvent" ADD CONSTRAINT "EmploymentEvent_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportingLine" ADD CONSTRAINT "ReportingLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportingLine" ADD CONSTRAINT "ReportingLine_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportingLine" ADD CONSTRAINT "ReportingLine_managerEmployeeId_fkey" FOREIGN KEY ("managerEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The daily job looks for events not applied yet; there are few of them at any time.
CREATE INDEX "EmploymentEvent_unapplied_idx" ON "EmploymentEvent"("tenantId", "effectiveDate") WHERE "appliedAt" IS NULL;

-- ───────────── One primary manager at a time (PRD §11) ─────────────
-- `effectiveTo` is the last day in force, so the range is closed at both ends; an open line has an unbounded range.
ALTER TABLE "ReportingLine" ADD CONSTRAINT "ReportingLine_primary_no_overlap" EXCLUDE USING gist (
  "tenantId" WITH =,
  "employeeId" WITH =,
  daterange("effectiveFrom", "effectiveTo", '[]') WITH &&
) WHERE ("kind" = 'primary');

ALTER TABLE "ReportingLine" ADD CONSTRAINT "ReportingLine_dotted_no_overlap" EXCLUDE USING gist (
  "tenantId" WITH =,
  "employeeId" WITH =,
  "managerEmployeeId" WITH =,
  daterange("effectiveFrom", "effectiveTo", '[]') WITH &&
) WHERE ("kind" = 'dotted');

-- ───────────── No primary reporting loop on any date ─────────────
-- From the new line's manager, follow the primary lines whose dates overlap what is still common to every hop so far.
-- Reaching the employee with a non-empty common range means that, on those days, the employee would (indirectly)
-- manage their own manager. The depth bound keeps already-broken data from turning this into an endless walk.
CREATE OR REPLACE FUNCTION reporting_line_no_loop() RETURNS trigger AS $$
DECLARE
  looped boolean;
BEGIN
  IF NEW."kind" <> 'primary' THEN
    RETURN NEW;
  END IF;

  -- Serialise reporting-line changes per tenant until commit, so the walk below sees any line another transaction
  -- has just written (each statement of a VOLATILE plpgsql function takes a fresh snapshot under READ COMMITTED).
  PERFORM pg_advisory_xact_lock(hashtextextended('reporting_line:' || NEW."tenantId", 0));

  WITH RECURSIVE chain("employeeId", "span", "depth") AS (
    SELECT NEW."managerEmployeeId", daterange(NEW."effectiveFrom", NEW."effectiveTo", '[]'), 0
    UNION ALL
    SELECT line."managerEmployeeId", chain."span" * daterange(line."effectiveFrom", line."effectiveTo", '[]'), chain."depth" + 1
    FROM chain
    JOIN "ReportingLine" line
      ON line."tenantId" = NEW."tenantId"
     AND line."employeeId" = chain."employeeId"
     AND line."kind" = 'primary'
     AND line."id" <> NEW."id"
     AND daterange(line."effectiveFrom", line."effectiveTo", '[]') && chain."span"
    WHERE chain."depth" < 500 AND chain."employeeId" <> NEW."employeeId"
  )
  SELECT EXISTS (SELECT 1 FROM chain WHERE "employeeId" = NEW."employeeId" AND NOT isempty("span")) INTO looped;

  IF looped THEN
    RAISE EXCEPTION 'ReportingLine_no_loop: this line would create a reporting loop'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS reporting_line_no_loop ON "ReportingLine";
CREATE TRIGGER reporting_line_no_loop
  BEFORE INSERT OR UPDATE ON "ReportingLine"
  FOR EACH ROW EXECUTE FUNCTION reporting_line_no_loop();

-- ───────────── An event is never edited or deleted ─────────────
-- For the runtime roles only. INSERT is free; UPDATE may only set `appliedAt` (null → a time) and change nothing else;
-- DELETE is refused (and not granted either).
CREATE OR REPLACE FUNCTION employment_event_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An employment event cannot be deleted; record a correcting event instead';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId"
     OR NEW."type" IS DISTINCT FROM OLD."type"
     OR NEW."effectiveDate" IS DISTINCT FROM OLD."effectiveDate"
     OR NEW."changes" IS DISTINCT FROM OLD."changes"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR OLD."appliedAt" IS NOT NULL
     OR NEW."appliedAt" IS NULL THEN
    RAISE EXCEPTION 'An employment event cannot be edited; record a correcting event instead';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS employment_event_guard ON "EmploymentEvent";
CREATE TRIGGER employment_event_guard
  BEFORE UPDATE OR DELETE ON "EmploymentEvent"
  FOR EACH ROW EXECUTE FUNCTION employment_event_guard();

-- ───────────── Grants and row-level security (spec 23) ─────────────
GRANT SELECT, INSERT, UPDATE ON "EmploymentEvent" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON "ReportingLine" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['EmploymentEvent', 'ReportingLine'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app '
      || 'USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''')) '
      || 'WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  END LOOP;
END
$$;

-- ───────────── Back-fill: one join event and one primary line per employee ─────────────
-- `status` is what a join makes someone: active. An employee exited today without a known date keeps no exit event;
-- reading their status "as of" a date falls back to the record for want of one (decisions-made.md, Spec 35).
INSERT INTO "EmploymentEvent" ("id", "tenantId", "employeeId", "type", "effectiveDate", "changes", "reason", "createdBy", "createdAt", "appliedAt")
SELECT
  gen_random_uuid()::text,
  e."tenantId",
  e."id",
  'join',
  e."joinedAt"::date,
  jsonb_build_object(
    'departmentId', jsonb_build_object('from', NULL, 'to', e."departmentId"),
    'designationId', jsonb_build_object('from', NULL, 'to', e."designationId"),
    'legalEntityId', jsonb_build_object('from', NULL, 'to', e."legalEntityId"),
    'branchId', jsonb_build_object('from', NULL, 'to', e."branchId"),
    'managerId', jsonb_build_object('from', NULL, 'to', e."managerId"),
    'status', jsonb_build_object('from', NULL, 'to', 'active')
  ),
  'Recorded from the employee record when employment history began',
  'system',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Employee" e;

INSERT INTO "ReportingLine" ("id", "tenantId", "employeeId", "managerEmployeeId", "kind", "effectiveFrom", "effectiveTo", "createdAt")
SELECT gen_random_uuid()::text, e."tenantId", e."id", e."managerId", 'primary', e."joinedAt"::date, NULL, CURRENT_TIMESTAMP
FROM "Employee" e
WHERE e."managerId" IS NOT NULL AND e."managerId" <> e."id";

-- ───────────── The daily job that applies future-dated events on their date ─────────────
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'employment.apply-due-events', '5 0 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'employment.apply-due-events'
);
