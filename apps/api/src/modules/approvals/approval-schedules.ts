// The job types and per-tenant schedule rows of spec 38, in a file with no imports so that tenant creation can write
// them without loading the approval engine (the same split as documents/document-type-defaults.ts).

/** Reminders (NT-02) and escalation (NT-03) for steps past their time limit. */
export const SLA_SCAN_JOB_TYPE = "approvals.sla-scan";

/** Closes delegations whose last day has passed. */
export const DELEGATION_END_JOB_TYPE = "approvals.delegation-end";

/** The tenant's schedule row for the SLA scan: every five minutes. Written when a tenant is created. */
export const approvalSlaSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: SLA_SCAN_JOB_TYPE, cron: "*/5 * * * *", timezone });

/** The tenant's schedule row for ending lapsed delegations: 00:10 every day on the tenant's own clock. */
export const delegationEndSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: DELEGATION_END_JOB_TYPE, cron: "10 0 * * *", timezone });
