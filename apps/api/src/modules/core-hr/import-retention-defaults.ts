// The staging-retention job type and its per-tenant schedule row (spec 42, Phase 1 retention). In a file with no imports
// so that tenant creation can write the schedule without loading the import services (the same split as
// approvals/approval-schedules.ts).

/** Erases encrypted import staging that has outlived its retention window. Registered in `jobs/handlers.ts`. */
export const IMPORT_STAGING_PURGE_JOB_TYPE = "core-hr.import.staging-purge";

/** The tenant's schedule row: 00:20 every day on the tenant's own clock. Written when a tenant is created and by the migration that added it. */
export const importStagingPurgeSchedule = (tenantId: string, timezone: string) => ({
  tenantId,
  type: IMPORT_STAGING_PURGE_JOB_TYPE,
  cron: "20 0 * * *",
  timezone,
});
