// The jobs behind approval time limits and delegations (spec 38; spec 29 runs them). Each tenant has two schedules,
// created with the tenant:
//   - `approvals.sla-scan`, every five minutes: sends the 50 % and 90 % reminders (NT-02) and escalates a step whose
//     time has run out (NT-03, AU-04);
//   - `approvals.delegation-end`, at 00:10 on the tenant's own clock: closes the delegations whose last day has passed.
// Both run inside the tenant's context and are idempotent: a rerun — a retry after a failure, a tick that fires twice —
// finds nothing left to do, because every reminder and escalation is recorded in the same transaction as its notice.
import { SYSTEM_ACTOR } from "../../lib/audit.js";
import { endLapsedDelegations } from "../../lib/approvals/delegation.js";
import { processSlaStep } from "../../lib/approvals/engine.js";
import { slaAction } from "../../lib/approvals/sla-rules.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export { DELEGATION_END_JOB_TYPE, SLA_SCAN_JOB_TYPE, approvalSlaSchedule, delegationEndSchedule } from "./approval-schedules.js";

export type SlaScanResult = { examined: number; reminded: number; escalated: number; stuck: number };

/**
 * Looks at every pending step that has a time limit and does what its progress calls for, one transaction per step —
 * one bad request never holds up the rest. A step that fails is reported at the end by throwing, so the queue retries
 * the scan (the steps already handled are no longer due).
 */
export const runSlaScan = async (now: Date = new Date()): Promise<SlaScanResult> => {
  if (!getTenantContext()?.tenantId) throw new Error("The SLA scan must run inside its tenant's context");

  const steps = await tenantPrisma.approvalStep.findMany({
    where: { status: "pending", dueAt: { not: null }, request: { closedAt: null, status: "pending" } },
    select: { id: true, requestId: true, kind: true, activatedAt: true, dueAt: true, reminded50At: true, reminded90At: true },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
  });

  const result: SlaScanResult = { examined: steps.length, reminded: 0, escalated: 0, stuck: 0 };
  const failures: string[] = [];
  for (const step of steps) {
    if (slaAction(step, now).kind === "none") continue;
    try {
      const outcome = await tenantTransaction((tx) => processSlaStep(tx, step.requestId, step.id, now));
      if (outcome.kind === "reminded") result.reminded += 1;
      else if (outcome.kind === "escalated") result.escalated += 1;
      else if (outcome.kind === "stuck") result.stuck += 1;
    } catch (err) {
      failures.push(`${step.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0) throw new Error(`${failures.length} approval step(s) could not be processed — ${failures.slice(0, 3).join("; ")}`);
  return result;
};

/** Ends the tenant's delegations whose last day has passed. Returns how many it ended. */
export const runDelegationEnd = async (): Promise<number> => tenantTransaction((tx) => endLapsedDelegations(tx, SYSTEM_ACTOR));
