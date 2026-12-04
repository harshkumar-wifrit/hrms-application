// What else must change, in the same transaction, when a version of a policy type is published (spec 48).
//
// The policy engine (spec 33) stays generic: a feature whose existing records depend on a policy registers a hook for
// that type here, and `publishDraft` runs it inside the publish transaction after the new version is in force — so the
// version, the audit row and whatever the hook changes commit together, or not at all. A hook that throws an AppError
// refuses the publish. Registered at module load by the feature that owns the dependency (e.g. the holidays module for
// `optional_holiday_eligibility`, whose hook revalidates employees' future optional-holiday picks).
import type { PolicyScopeType } from "@hrms/shared";
import type { TenantTransactionClient } from "../tenant-scope.js";

export type PolicyPublishedEvent = {
  tenantId: string;
  actorUserId: string;
  policyType: string;
  versionId: string;
  scopeType: PolicyScopeType;
  /** Empty for the company-wide scope. */
  scopeId: string;
  /** `YYYY-MM-DD` */
  effectiveFrom: string;
};

export type PolicyPublishedHook = (tx: TenantTransactionClient, event: PolicyPublishedEvent) => Promise<void>;

const hooks = new Map<string, PolicyPublishedHook[]>();

export const onPolicyPublished = (policyType: string, hook: PolicyPublishedHook): void => {
  const list = hooks.get(policyType) ?? [];
  if (!list.includes(hook)) list.push(hook);
  hooks.set(policyType, list);
};

/** Runs every hook registered for the event's type, in registration order, inside the caller's transaction. */
export const runPolicyPublishedHooks = async (tx: TenantTransactionClient, event: PolicyPublishedEvent): Promise<void> => {
  for (const hook of hooks.get(event.policyType) ?? []) await hook(tx, event);
};
