// The approval engine's `generic` source type (spec 37) — registered for the suite only, never in the product — and
// helpers to publish a chain and submit a request through the real engine, as the app role.
//
// The handlers are fixed at registration (a source type registers once); a test changes what they do through
// `genericOutcomes`, and reads what they saw from `genericCalls`.
import type { ApprovalChainStep } from "@hrms/shared";
import { publishApprovalChain } from "../lib/approvals/chains.js";
import { submitApproval, type SubmittedApproval } from "../lib/approvals/engine.js";
import { isApprovalSourceRegistered, registerApprovalOutcome, type ApprovalOutcomeContext, type ApprovalOutcomeHandlers } from "../lib/approvals/registry.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import type { TestTenant, TestUser } from "./factories.js";
import { inTenant } from "./tenant-context.js";

export const GENERIC_SOURCE = "generic";

type Outcome = keyof ApprovalOutcomeHandlers;

/** Every outcome the generic handlers ran, in order. */
export const genericCalls: { outcome: Outcome; requestId: string; actorUserId: string; comment: string | null }[] = [];

/** Set one to make that outcome do something else — throw, say. Reset with `resetGenericOutcomes()`. */
export const genericOutcomes: Partial<Record<Outcome, (context: ApprovalOutcomeContext) => Promise<void>>> = {};

export const resetGenericOutcomes = (): void => {
  for (const key of Object.keys(genericOutcomes) as Outcome[]) delete genericOutcomes[key];
};

const handler =
  (outcome: Outcome) =>
  async (context: ApprovalOutcomeContext): Promise<void> => {
    await genericOutcomes[outcome]?.(context);
    genericCalls.push({ outcome, requestId: context.request.id, actorUserId: context.actorUserId, comment: context.comment });
  };

/** Idempotent: every test file that needs it calls it; the source type registers once per process. */
export const registerGenericApprovalSource = (): void => {
  if (isApprovalSourceRegistered(GENERIC_SOURCE)) return;
  registerApprovalOutcome(GENERIC_SOURCE, {
    onApproved: handler("onApproved"),
    onRejected: handler("onRejected"),
    onSentBack: handler("onSentBack"),
    onWithdrawn: handler("onWithdrawn"),
  }, { lowRisk: true });
};

/** Publishes the next version of `requestType`'s chain in `tenant`, through the engine (as hrms_app). */
export const publishChain = (
  tenant: TestTenant,
  requestType: string,
  steps: ApprovalChainStep[],
  options: { effectiveFrom?: string; actorUserId?: string } = {},
) =>
  inTenant(tenant.id, () =>
    tenantTransaction((tx) =>
      publishApprovalChain(tx, { tenantId: tenant.id, actorUserId: options.actorUserId ?? "system" }, {
        requestType,
        steps,
        effectiveFrom: options.effectiveFrom ?? "2020-01-01",
        changeReason: "Integration test chain",
      }),
    ),
  );

let sourceSeq = 0;

/** Submits a `generic` request from `requester` (a user with an employee) through the real engine. */
export const submitGeneric = (
  tenant: TestTenant,
  requester: Pick<TestUser, "id" | "employeeId">,
  options: { requestType?: string; payload?: Record<string, unknown>; sourceId?: string } = {},
): Promise<SubmittedApproval> => {
  if (!requester.employeeId) throw new Error("A requester needs an employee record");
  sourceSeq += 1;
  return inTenant(tenant.id, () =>
    tenantTransaction((tx) =>
      submitApproval(tx, {
        requestType: options.requestType ?? GENERIC_SOURCE,
        sourceType: GENERIC_SOURCE,
        sourceId: options.sourceId ?? `generic-${Date.now()}-${sourceSeq}`,
        requester: { userId: requester.id, employeeId: requester.employeeId! },
        payload: options.payload ?? {},
      }),
    ),
  );
};
