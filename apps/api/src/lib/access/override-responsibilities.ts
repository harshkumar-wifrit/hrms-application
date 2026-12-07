// Open responsibilities a permission change must not strand (spec 78 §8.5, decision D-78-3).
//
// A change to someone's access — an individual Allow removed, a Deny added, a reset, an access-review revocation, or a
// role change that revalidates their overrides — must not leave open work with nobody eligible to do it. P0 refuses
// such a change (409, naming what blocks it) and never re-routes the work itself.
//
// Two phases, both inside the caller's transaction: `capture` BEFORE the change records what the people are eligible
// for now; `verify` AFTER the change (and before commit) re-reads the same work with the post-change access. Only work
// that was covered before and is no longer covered blocks, so an unrelated change to someone who was already
// ineligible for a step (they left, for instance) is not refused. Later modules (leave approvals, regularisation)
// register their own check with `registerOverrideResponsibilityCheck` instead of editing this file.
import { AppError } from "../errors.js";
import { buildRoutingContext, stillEligible } from "../approvals/routing.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

type Tx = TenantTransactionClient;

export type ResponsibilityCheck = {
  /** What the people are responsible for and still eligible to do: opaque keys, compared before and after. */
  capture: (tx: Tx, tenantId: string, userIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Of the captured keys, those still covered. Called after the change, in the same transaction. */
  stillCovered: (tx: Tx, tenantId: string, keys: ReadonlySet<string>) => Promise<ReadonlySet<string>>;
  /** The refusal for the keys that lost cover. */
  message: (lost: readonly string[]) => string;
};

const checks = new Map<string, ResponsibilityCheck>();

/** Registers a check under a unique name. Registering the same name twice replaces it (hot reload, tests). */
export const registerOverrideResponsibilityCheck = (name: string, check: ResponsibilityCheck): void => {
  checks.set(name, check);
};

export type ResponsibilitySnapshot = { tenantId: string; captured: Map<string, ReadonlySet<string>> };

export const captureResponsibilities = async (tx: Tx, tenantId: string, userIds: readonly string[]): Promise<ResponsibilitySnapshot> => {
  const captured = new Map<string, ReadonlySet<string>>();
  if (userIds.length === 0) return { tenantId, captured };
  for (const [name, check] of checks) {
    const keys = await check.capture(tx, tenantId, userIds);
    if (keys.size > 0) captured.set(name, keys);
  }
  return { tenantId, captured };
};

/** Refuses (409) when work captured before the change is no longer covered after it. Rolls the caller's change back. */
export const assertResponsibilitiesKept = async (tx: Tx, snapshot: ResponsibilitySnapshot): Promise<void> => {
  for (const [name, keys] of snapshot.captured) {
    const check = checks.get(name);
    if (!check) continue;
    const covered = await check.stillCovered(tx, snapshot.tenantId, keys);
    const lost = [...keys].filter((key) => !covered.has(key));
    if (lost.length > 0) throw new AppError(409, "CONFLICT", check.message(lost));
  }
};

// ─── Built-in: pending approval steps (spec 37) ─────────────────────────────────────────────────

type StepRow = {
  id: string;
  round: number;
  status: string;
  resolvedApproverUserId: string | null;
  actedByUserId: string | null;
  delegatedFromUserId: string | null;
};

/** The engine's "taken" rule (engine.ts `takenInRound`): who already holds or decided another step of the round. */
const takenInRound = (steps: readonly StepRow[], round: number, except: string): Set<string> => {
  const taken = new Set<string>();
  for (const step of steps) {
    if (step.round !== round || step.id === except) continue;
    if (step.status === "approved" && step.actedByUserId) taken.add(step.actedByUserId);
    if (step.status === "approved" && step.delegatedFromUserId) taken.add(step.delegatedFromUserId);
    if ((step.status === "waiting" || step.status === "pending") && step.resolvedApproverUserId) taken.add(step.resolvedApproverUserId);
  }
  return taken;
};

const STEP_SELECT = { id: true, round: true, status: true, resolvedApproverUserId: true, actedByUserId: true, delegatedFromUserId: true } as const;

/** The pending steps (the ones a request waits on) whose approver is still eligible, keyed `requestId:stepId`. */
const eligiblePendingSteps = async (tx: Tx, tenantId: string, where: { userIds?: readonly string[]; stepIds?: readonly string[] }): Promise<Set<string>> => {
  const steps = await tx.approvalStep.findMany({
    where: {
      status: "pending",
      request: { status: "pending" },
      ...(where.userIds ? { resolvedApproverUserId: { in: [...where.userIds] } } : {}),
      ...(where.stepIds ? { id: { in: [...where.stepIds] } } : {}),
    },
    select: {
      ...STEP_SELECT,
      request: { select: { id: true, requesterUserId: true, requesterEmployeeId: true, steps: { select: STEP_SELECT } } },
    },
  });
  const covered = new Set<string>();
  for (const step of steps) {
    if (!step.resolvedApproverUserId) continue;
    const rc = await buildRoutingContext(tx, tenantId, { userId: step.request.requesterUserId, employeeId: step.request.requesterEmployeeId });
    const why = await stillEligible(rc, step.resolvedApproverUserId, takenInRound(step.request.steps, step.round, step.id));
    if (!why) covered.add(`${step.request.id}:${step.id}`);
  }
  return covered;
};

registerOverrideResponsibilityCheck("approvals.pending-steps", {
  capture: (tx, tenantId, userIds) => eligiblePendingSteps(tx, tenantId, { userIds }),
  stillCovered: (tx, tenantId, keys) => eligiblePendingSteps(tx, tenantId, { stepIds: [...keys].map((key) => key.split(":")[1]!) }),
  message: (lost) => {
    const requests = [...new Set(lost.map((key) => key.split(":")[0]!))];
    const count = requests.length;
    const listed = requests.slice(0, 5).join(", ") + (count > 5 ? ", …" : "");
    return (
      `This change would leave ${count} open approval ${count === 1 ? "request" : "requests"} waiting on someone who could no longer approve ` +
      `${count === 1 ? "it" : "them"} (${listed}). Reassign ${count === 1 ? "it" : "them"} under Approvals first, then try again.`
    );
  },
});
