// Delegation of approvals and HR reassignment (spec 38, APR-003; PRD §7 rule 4). A person lends their approver role to
// a substitute for a date range, with a reason; HR can also move a stuck step to another approver. The bodies the API
// takes and the rows it returns live here so the future screens (spec 40) validate with the same schema.
import { z } from "zod";
import { reasonSchema } from "./common.ts";
import type { ApprovalPersonRef } from "./approvals.ts";

export const DELEGATION_KINDS = ["approvals", "permission"] as const;
export type DelegationKind = (typeof DELEGATION_KINDS)[number];

export const DELEGATION_STATUSES = ["active", "ended", "revoked"] as const;
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number];

/** Every tenant starts here (PRD §7 rule 4); the tenant's own setting is `Tenant.maxDelegationDays`. */
export const DEFAULT_MAX_DELEGATION_DAYS = 30;

const dayField = (label: string) =>
  z
    .string({ message: `Enter ${label}` })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `Enter ${label} as a date`)
    // `toISOString` throws on an impossible date such as 2026-02-31, so check it is real first.
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
    }, `Enter ${label} as a real date`);

/**
 * `fromDate` and `toDate` are calendar days in the tenant's time zone, both inclusive. `permission` is for the
 * `permission` kind only: it is checked against the non-delegable list, and then refused as not supported yet — only
 * approvals can be delegated in this release.
 */
export const createDelegationSchema = z
  .object({
    delegateUserId: z.string({ message: "Choose who covers for you" }).trim().min(1, "Choose who covers for you").max(100),
    kind: z.enum(DELEGATION_KINDS).default("approvals"),
    permission: z.string().trim().min(1).max(100).optional(),
    fromDate: dayField("the first day"),
    toDate: dayField("the last day"),
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    if (value.kind === "permission" && !value.permission) {
      ctx.addIssue({ code: "custom", path: ["permission"], message: "Choose the permission to delegate" });
    }
    if (value.kind === "approvals" && value.permission !== undefined) {
      ctx.addIssue({ code: "custom", path: ["permission"], message: "Only a permission delegation names a permission" });
    }
    if (value.fromDate > value.toDate) {
      ctx.addIssue({ code: "custom", path: ["toDate"], message: "The last day cannot be before the first day" });
    }
  });
export type CreateDelegationInput = z.infer<typeof createDelegationSchema>;

export const revokeDelegationSchema = z.object({ reason: reasonSchema });
export type RevokeDelegationInput = z.infer<typeof revokeDelegationSchema>;

/** HR moves the step a request waits on to another approver (spec 38). */
export const reassignApprovalSchema = z.object({
  toUserId: z.string({ message: "Choose the new approver" }).trim().min(1, "Choose the new approver").max(100),
  reason: reasonSchema,
});
export type ReassignApprovalInput = z.infer<typeof reassignApprovalSchema>;

export const delegationListQuerySchema = z.object({
  /** `mine`: given by or to the caller. `all`: the tenant's (HR, `approval:configure`). */
  scope: z.enum(["mine", "all"]).default("mine"),
  status: z.enum([...DELEGATION_STATUSES, "all"]).default("active"),
});
export type DelegationListQuery = z.infer<typeof delegationListQuerySchema>;

export type DelegationItem = {
  id: string;
  delegator: ApprovalPersonRef;
  delegate: ApprovalPersonRef;
  kind: DelegationKind;
  permission: string | null;
  fromDate: string;
  toDate: string;
  reason: string;
  /** `active` here also means "inside its dates today"; see `inEffect`. */
  status: DelegationStatus;
  /** Whether today (in the tenant's time zone) falls inside the dates of an active delegation. */
  inEffect: boolean;
  createdAt: string;
  endedAt: string | null;
  endReason: string | null;
};

export type DelegationListResponse = { items: DelegationItem[] };
export type DelegationResponse = { item: DelegationItem };
