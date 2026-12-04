-- Spec 48: holiday calendars per location (LVE-007, PRD §13). Additive only: four new tenant tables, two composite
-- unique keys on Employee and Branch (targets of the tenant-safe foreign keys), and the `holiday:manage` back-fill.
-- Nothing is seeded: every calendar, holiday, allowance and assignment is the tenant's own configuration.
-- Apply only to a local or isolated test database until the owner authorizes a persistent one.
--
-- Hand-written below the generated part (Prisma cannot express them):
--   * CHECKs: allowance 0..366, a sane year, non-blank names, ordered assignment ranges, consistent pick states;
--   * triggers keeping a holiday's date and an assignment's range inside the calendar's year, the year fixed and a
--     published calendar published;
--   * `HolidayCalendarAssignment_no_overlap`: no two ACTIVE assignments for one branch — or two company defaults
--     (branchId null) — overlap on any day (btree_gist, installed by spec 33);
--   * `EmployeeOptionalHoliday_one_active_per_date`: one active pick per employee and date;
--   * grants and row-level security of the new-model checklist (spec 23); picks and calendars are never deleted.

-- CreateEnum
CREATE TYPE "HolidayCalendarStatus" AS ENUM ('draft', 'published');

-- CreateEnum
CREATE TYPE "HolidayKind" AS ENUM ('mandatory', 'optional');

-- CreateEnum
CREATE TYPE "OptionalHolidayPickStatus" AS ENUM ('active', 'cancelled', 'revoked');

-- CreateTable
CREATE TABLE "HolidayCalendar" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "optionalAllowance" INTEGER NOT NULL DEFAULT 0,
    "status" "HolidayCalendarStatus" NOT NULL DEFAULT 'draft',
    "copiedFromId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedBy" TEXT,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "HolidayCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Holiday" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "HolidayKind" NOT NULL,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Holiday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HolidayCalendarAssignment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "branchId" TEXT,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HolidayCalendarAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeOptionalHoliday" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "holidayId" TEXT NOT NULL,
    "holidayName" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "status" "OptionalHolidayPickStatus" NOT NULL DEFAULT 'active',
    "pickedBy" TEXT NOT NULL,
    "pickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,

    CONSTRAINT "EmployeeOptionalHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HolidayCalendar_tenantId_year_status_idx" ON "HolidayCalendar"("tenantId", "year", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HolidayCalendar_tenantId_year_name_key" ON "HolidayCalendar"("tenantId", "year", "name");

-- CreateIndex
CREATE UNIQUE INDEX "HolidayCalendar_tenantId_id_key" ON "HolidayCalendar"("tenantId", "id");

-- CreateIndex
CREATE INDEX "Holiday_tenantId_date_idx" ON "Holiday"("tenantId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "Holiday_tenantId_calendarId_date_key" ON "Holiday"("tenantId", "calendarId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "Holiday_tenantId_id_key" ON "Holiday"("tenantId", "id");

-- CreateIndex
CREATE INDEX "HolidayCalendarAssignment_tenantId_branchId_effectiveFrom_idx" ON "HolidayCalendarAssignment"("tenantId", "branchId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "HolidayCalendarAssignment_tenantId_calendarId_idx" ON "HolidayCalendarAssignment"("tenantId", "calendarId");

-- CreateIndex
CREATE INDEX "EmployeeOptionalHoliday_tenantId_employeeId_date_idx" ON "EmployeeOptionalHoliday"("tenantId", "employeeId", "date");

-- CreateIndex
CREATE INDEX "EmployeeOptionalHoliday_tenantId_holidayId_status_idx" ON "EmployeeOptionalHoliday"("tenantId", "holidayId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_tenantId_id_key" ON "Employee"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Branch_tenantId_id_key" ON "Branch"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "HolidayCalendar" ADD CONSTRAINT "HolidayCalendar_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Holiday" ADD CONSTRAINT "Holiday_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Holiday" ADD CONSTRAINT "Holiday_tenantId_calendarId_fkey" FOREIGN KEY ("tenantId", "calendarId") REFERENCES "HolidayCalendar"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HolidayCalendarAssignment" ADD CONSTRAINT "HolidayCalendarAssignment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HolidayCalendarAssignment" ADD CONSTRAINT "HolidayCalendarAssignment_tenantId_calendarId_fkey" FOREIGN KEY ("tenantId", "calendarId") REFERENCES "HolidayCalendar"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HolidayCalendarAssignment" ADD CONSTRAINT "HolidayCalendarAssignment_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "Branch"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeOptionalHoliday" ADD CONSTRAINT "EmployeeOptionalHoliday_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeOptionalHoliday" ADD CONSTRAINT "EmployeeOptionalHoliday_tenantId_employeeId_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeOptionalHoliday" ADD CONSTRAINT "EmployeeOptionalHoliday_tenantId_calendarId_fkey" FOREIGN KEY ("tenantId", "calendarId") REFERENCES "HolidayCalendar"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Hand-written constraints ───────────────────────────────────────────────────────────────────

ALTER TABLE "HolidayCalendar"
  ADD CONSTRAINT "HolidayCalendar_optionalAllowance_check" CHECK ("optionalAllowance" BETWEEN 0 AND 366),
  ADD CONSTRAINT "HolidayCalendar_year_check" CHECK ("year" BETWEEN 2000 AND 2100),
  ADD CONSTRAINT "HolidayCalendar_name_check" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "HolidayCalendar_published_check" CHECK ("status" = 'draft' OR ("publishedAt" IS NOT NULL AND "publishedBy" IS NOT NULL));

ALTER TABLE "Holiday"
  ADD CONSTRAINT "Holiday_name_check" CHECK (length(btrim("name")) > 0);

ALTER TABLE "HolidayCalendarAssignment"
  ADD CONSTRAINT "HolidayCalendarAssignment_range_check" CHECK ("effectiveFrom" <= "effectiveTo");

ALTER TABLE "HolidayCalendarAssignment" ADD CONSTRAINT "HolidayCalendarAssignment_no_overlap" EXCLUDE USING gist (
  "tenantId" WITH =,
  (COALESCE("branchId", '')) WITH =,
  daterange("effectiveFrom", "effectiveTo", '[]') WITH &&
) WHERE ("active");

ALTER TABLE "EmployeeOptionalHoliday"
  ADD CONSTRAINT "EmployeeOptionalHoliday_state_check" CHECK (
    ("status" = 'active' AND "cancelledAt" IS NULL AND "cancelledBy" IS NULL)
    OR ("status" = 'cancelled' AND "cancelledAt" IS NOT NULL AND "cancelledBy" IS NOT NULL)
    OR ("status" = 'revoked' AND "cancelledAt" IS NOT NULL AND "cancelledBy" IS NOT NULL AND "cancelReason" IS NOT NULL)
  );

CREATE UNIQUE INDEX "EmployeeOptionalHoliday_one_active_per_date"
  ON "EmployeeOptionalHoliday"("tenantId", "employeeId", "date") WHERE "status" = 'active';

-- A holiday's date, and an assignment's range, belong to the calendar's year. The service checks first and names the
-- field; these are the backstop for any other writer.
CREATE FUNCTION holiday_in_calendar_year() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  calendar_year integer;
BEGIN
  SELECT "year" INTO calendar_year FROM "HolidayCalendar" WHERE "id" = NEW."calendarId" AND "tenantId" = NEW."tenantId";
  IF calendar_year IS NULL THEN
    RAISE EXCEPTION 'Holiday_calendar_missing' USING ERRCODE = '23503';
  END IF;
  IF TG_TABLE_NAME = 'Holiday' THEN
    IF EXTRACT(YEAR FROM NEW."date")::integer <> calendar_year THEN
      RAISE EXCEPTION 'Holiday_outside_calendar_year' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF EXTRACT(YEAR FROM NEW."effectiveFrom")::integer <> calendar_year OR EXTRACT(YEAR FROM NEW."effectiveTo")::integer <> calendar_year THEN
      RAISE EXCEPTION 'HolidayCalendarAssignment_outside_calendar_year' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Holiday_in_calendar_year" BEFORE INSERT OR UPDATE OF "date", "calendarId" ON "Holiday"
  FOR EACH ROW EXECUTE FUNCTION holiday_in_calendar_year();
CREATE TRIGGER "HolidayCalendarAssignment_in_calendar_year" BEFORE INSERT OR UPDATE OF "effectiveFrom", "effectiveTo", "calendarId" ON "HolidayCalendarAssignment"
  FOR EACH ROW EXECUTE FUNCTION holiday_in_calendar_year();

-- A calendar's year never changes once created (its holidays and assignments are dated inside it), and a published
-- calendar never goes back to draft (employees' picks and history depend on it).
CREATE FUNCTION holiday_calendar_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."year" <> OLD."year" THEN
    RAISE EXCEPTION 'HolidayCalendar_year_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'published' AND NEW."status" <> 'published' THEN
    RAISE EXCEPTION 'HolidayCalendar_cannot_unpublish' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "HolidayCalendar_guard" BEFORE UPDATE ON "HolidayCalendar"
  FOR EACH ROW EXECUTE FUNCTION holiday_calendar_guard();

-- ─── Grants and row-level security (spec 23 new-model checklist) ────────────────────────────────

GRANT SELECT, INSERT, UPDATE ON "HolidayCalendar" TO hrms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "Holiday" TO hrms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "HolidayCalendarAssignment" TO hrms_app;
GRANT SELECT, INSERT, UPDATE ON "EmployeeOptionalHoliday" TO hrms_app;
GRANT SELECT ON "HolidayCalendar", "Holiday", "HolidayCalendarAssignment", "EmployeeOptionalHoliday" TO hrms_platform;

ALTER TABLE "HolidayCalendar" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HolidayCalendar" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "HolidayCalendar" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE "Holiday" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Holiday" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Holiday" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE "HolidayCalendarAssignment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HolidayCalendarAssignment" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "HolidayCalendarAssignment" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE "EmployeeOptionalHoliday" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EmployeeOptionalHoliday" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "EmployeeOptionalHoliday" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

-- ─── Permission back-fill ───────────────────────────────────────────────────────────────────────
-- `holiday:manage` ("G (HR policies)", PRD §7) on the system Super Admin and HR Admin roles, only where missing.
-- Tenant-customized grants and cloned roles stay as their admins left them.
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g.permission, g.scope::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
  ('super_admin', 'holiday:manage', 'all'),
  ('hr_admin', 'holiday:manage', 'all')
) AS g(code, permission, scope) ON g.code = d."code"
WHERE d."isSystem" = true AND NOT EXISTS (
  SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g.permission
);
