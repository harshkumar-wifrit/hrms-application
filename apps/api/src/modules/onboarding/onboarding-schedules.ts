// The onboarding daily scan's schedule (spec 46). Import-free, so the platform's tenant creation and the seed can use it
// without pulling in tenant code — like `document-type-defaults.ts` and `approval-schedules.ts`.

export const ONBOARDING_TASK_SCAN_JOB_TYPE = "onboarding.task-scan";

/** 00:25 every day on the tenant's own clock (after the 00:05 employment-events job applies the day's events). */
export const onboardingTaskScanSchedule = (tenantId: string, timezone: string) => ({
  tenantId,
  type: ONBOARDING_TASK_SCAN_JOB_TYPE,
  cron: "25 0 * * *",
  timezone,
});
