// What happens to the record behind a request when the request is decided (spec 37). A module that sends its records
// through approval registers its source type here once, at load, with the handlers the engine runs INSIDE the
// transaction that records the final decision: the downstream change (a profile update, later a leave balance) and the
// decision commit together or not at all. A handler that throws rolls the decision back — the request stays pending.
//
// Phase 1 has one real source type, `profile_change`, registered by spec 40. The suite registers a `generic` one
// (test-support/approvals.ts). A source type nobody registered cannot be submitted.
import type { TenantTransactionClient } from "../tenant-scope.js";
import type { ApprovalPayload } from "./conditions.js";
import { isApprovalTypeName } from "./conditions.js";

export type ApprovalOutcomeContext = {
  tx: TenantTransactionClient;
  tenantId: string;
  request: {
    id: string;
    requestType: string;
    sourceType: string;
    sourceId: string;
    requesterEmployeeId: string;
    requesterUserId: string;
    payload: ApprovalPayload;
  };
  /** Who decided — or the requester, for a withdrawal. */
  actorUserId: string;
  comment: string | null;
};

export type ApprovalOutcomeHandler = (context: ApprovalOutcomeContext) => Promise<void>;

export type ApprovalOutcomeHandlers = {
  /** The last step approved: apply the change. */
  onApproved: ApprovalOutcomeHandler;
  /** Rejected: nothing changes; clean up anything held for the request (a pending bank account, say). */
  onRejected: ApprovalOutcomeHandler;
  /** Sent back to the requester: they edit and resubmit the same request. */
  onSentBack: ApprovalOutcomeHandler;
  /** Withdrawn by the requester. */
  onWithdrawn: ApprovalOutcomeHandler;
};

const registry = new Map<string, { handlers: ApprovalOutcomeHandlers; lowRisk: boolean }>();

export const registerApprovalOutcome = (sourceType: string, handlers: ApprovalOutcomeHandlers, options: { lowRisk?: boolean } = {}): void => {
  if (!isApprovalTypeName(sourceType)) throw new Error(`Approval source type "${sourceType}" must be lower snake case`);
  if (registry.has(sourceType)) throw new Error(`Approval source type "${sourceType}" is already registered`);
  registry.set(sourceType, { handlers, lowRisk: options.lowRisk ?? false });
};

export const getApprovalOutcome = (sourceType: string): ApprovalOutcomeHandlers | undefined => registry.get(sourceType)?.handlers;

export const isApprovalSourceRegistered = (sourceType: string): boolean => registry.has(sourceType);

export const isLowRiskApprovalType = (requestType: string): boolean => registry.get(requestType)?.lowRisk === true;

/** The registered source types, for spec 39's list of configurable request types. */
export const registeredApprovalSources = (): string[] => [...registry.keys()].sort();
