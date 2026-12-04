// The digest's job types and per-tenant schedule (spec 45), with no imports so the seed and the tenant service can use
// them without loading the job module.
export const DIGEST_TICK_JOB_TYPE = "notification.digest";
export const DIGEST_EMAIL_JOB_TYPE = "notification.digest-email";

/** Every 15 minutes in the tenant's zone; the handler decides whether today's digest is due (spec 45 T-2). */
export const digestSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: DIGEST_TICK_JOB_TYPE, cron: "*/15 * * * *", timezone });
