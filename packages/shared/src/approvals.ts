// The approval engine's vocabulary (spec 37, APR-001/002/005/006; PRD §6.2): what a chain step is, the statuses a
// request and a step go through, the bodies of the four actions, and what the inbox, "my requests" and a request's
// detail return. Spec 39's chain builder validates its form with the same step schema the API stores.
import { z } from "zod";
import { calendarDate, reasonSchema } from "./common.ts";

export const APPROVAL_CHAIN_STATUSES = ["draft", "active", "retired"] as const;
export type ApprovalChainStatus = (typeof APPROVAL_CHAIN_STATUSES)[number];

/** Pending and sent back are open; the rest are final, and a final request never changes again (APR-006). */
export const APPROVAL_REQUEST_STATUSES = ["pending", "approved", "rejected", "sent_back", "withdrawn", "cancelled"] as const;
export type ApprovalRequestStatus = (typeof APPROVAL_REQUEST_STATUSES)[number];

export const OPEN_APPROVAL_REQUEST_STATUSES = ["pending", "sent_back"] as const satisfies readonly ApprovalRequestStatus[];

/**
 * `waiting`: a later step not reached yet. `pending`: the step the request waits on. `escalated`: handed to a new step
 * (no eligible approver, or the approver left). `skipped`: its condition did not match. `cancelled`: the request was
 * withdrawn, rejected or sent back before the step was reached.
 */
export const APPROVAL_STEP_STATUSES = ["waiting", "pending", "approved", "rejected", "sent_back", "skipped", "escalated", "cancelled"] as const;
export type ApprovalStepStatus = (typeof APPROVAL_STEP_STATUSES)[number];

/** Who a step routes to. `hr_escalation` is never configured: it is the step HR takes over when nobody else can. */
export const APPROVAL_STEP_KINDS = ["reporting_manager", "department_head", "role", "user"] as const;
export type ApprovalStepKind = (typeof APPROVAL_STEP_KINDS)[number];
export type ApprovalStepRowKind = ApprovalStepKind | "hr_escalation";

/** Conditions are deliberately tiny (one field, one comparator, one value); the rule builder is P3 (APR-008). */
export const APPROVAL_CONDITION_OPS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const;
export type ApprovalConditionOp = (typeof APPROVAL_CONDITION_OPS)[number];

/** A payload field name: what a condition can test and what a request carries. */
const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
export const APPROVAL_TYPE_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export const approvalConditionSchema = z.strictObject({
  field: z.string().regex(FIELD_NAME, "Choose a field"),
  op: z.enum(APPROVAL_CONDITION_OPS, { message: "Choose a comparison" }),
  value: z.union([z.string().max(200), z.number().finite(), z.boolean()]),
});
export type ApprovalCondition = z.infer<typeof approvalConditionSchema>;

/** The longest chain a tenant may configure. Spec 39's preview warns well before it. */
export const APPROVAL_CHAIN_MAX_STEPS = 10;
export const APPROVAL_SLA_MAX_HOURS = 24 * 30;

export const approvalChainStepSchema = z
  .strictObject({
    kind: z.enum(APPROVAL_STEP_KINDS, { message: "Choose who approves this step" }),
    /** For `role`: the tenant role's code (`finance_executive`, a cloned role's code, …). */
    roleCode: z.string().trim().min(1).max(100).optional(),
    /** For `user`: the approver's user id. */
    userId: z.string().trim().min(1).max(100).optional(),
    /** For `reporting_manager`: 1 is the direct manager, 2 their manager, … */
    level: z.number().int().min(1).max(5).optional(),
    condition: approvalConditionSchema.optional(),
    slaHours: z.number().int().min(1).max(APPROVAL_SLA_MAX_HOURS).optional(),
  })
  .superRefine((step, ctx) => {
    if (step.kind === "role" && !step.roleCode) ctx.addIssue({ code: "custom", path: ["roleCode"], message: "Choose a role" });
    if (step.kind === "user" && !step.userId) ctx.addIssue({ code: "custom", path: ["userId"], message: "Choose a person" });
    if (step.kind !== "role" && step.roleCode !== undefined) ctx.addIssue({ code: "custom", path: ["roleCode"], message: "Only a role step names a role" });
    if (step.kind !== "user" && step.userId !== undefined) ctx.addIssue({ code: "custom", path: ["userId"], message: "Only a person step names a person" });
    if (step.kind !== "reporting_manager" && step.level !== undefined) {
      ctx.addIssue({ code: "custom", path: ["level"], message: "Only a reporting-manager step has a level" });
    }
  });
export type ApprovalChainStep = z.infer<typeof approvalChainStepSchema>;

export const approvalChainStepsSchema = z
  .array(approvalChainStepSchema)
  .min(1, "Add at least one step")
  .max(APPROVAL_CHAIN_MAX_STEPS, `A chain has at most ${APPROVAL_CHAIN_MAX_STEPS} steps`);
// ─── Feature 39: Approval Chain Configuration ───────────────────────────────

/**
 * Create or update an approval-chain draft.
 */
/**
 * Feature 47: which scope of a chain an action is about. Absent = the company default. A department id is that
 * department's override — resignation only; the API refuses it for any other request type.
 */
export const approvalChainDepartmentIdSchema = z.string().trim().min(1).max(100);
export const approvalChainScopeQuerySchema = z.object({ departmentId: approvalChainDepartmentIdSchema.optional() });
export type ApprovalChainScopeQuery = z.infer<typeof approvalChainScopeQuerySchema>;

export const approvalChainDraftSchema = z
  .object({
    /** Required unless `useCompanyDefault`. */
    steps: approvalChainStepsSchema.optional(),
    changeReason: reasonSchema,
    departmentId: approvalChainDepartmentIdSchema.optional(),
    /** Department scope only: a draft that, once published, returns the department to the company default. */
    useCompanyDefault: z.literal(true).optional(),
  })
  .superRefine((input, ctx) => {
    if (input.useCompanyDefault) {
      if (!input.departmentId) ctx.addIssue({ code: "custom", path: ["useCompanyDefault"], message: "Only a department can go back to the company default" });
      if (input.steps !== undefined) ctx.addIssue({ code: "custom", path: ["steps"], message: "Leave the steps out when using the company default" });
    } else if (input.steps === undefined) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "Add at least one step" });
    }
  });

export type ApprovalChainDraftInput = z.infer<
  typeof approvalChainDraftSchema
>;

/**
 * Preview a configured chain using a sample requester and payload.
 */
export const approvalChainPreviewSchema = z.object({
  requesterEmployeeId: z.string().trim().min(1).max(100),
  departmentId: approvalChainDepartmentIdSchema.optional(),

  payload: z.record(
    z.string(),
    z.union([
      z.string().max(2000),
      z.number().finite(),
      z.boolean(),
      z.null(),
    ]),
  ),
});

export type ApprovalChainPreviewInput = z.infer<
  typeof approvalChainPreviewSchema
>;

/**
 * Publish a validated draft.
 */
export const approvalChainPublishSchema = z.object({
  effectiveFrom: calendarDate,
  /** The sample the preview ran on: publish refuses while that preview has a blocking problem. */
  requesterEmployeeId: z.string().trim().min(1).max(100),
  payload: approvalChainPreviewSchema.shape.payload.default({}),
  departmentId: approvalChainDepartmentIdSchema.optional(),
});

export type ApprovalChainPublishInput = z.infer<
  typeof approvalChainPublishSchema
>;

/**
 * Roll back by publishing an older configuration
 * as a new immutable version.
 */
export const approvalChainRollbackSchema = z.object({
  version: z.number().int().positive(),
  effectiveFrom: calendarDate,
  changeReason: reasonSchema,
  requesterEmployeeId: z.string().trim().min(1).max(100),
  payload: approvalChainPreviewSchema.shape.payload.default({}),
  departmentId: approvalChainDepartmentIdSchema.optional(),
});

export type ApprovalChainRollbackInput = z.infer<
  typeof approvalChainRollbackSchema
>;

/**
 * Chain listing filters.
 */
export const approvalChainListQuerySchema = z.object({
  requestType: z
    .string()
    .regex(APPROVAL_TYPE_NAME, "Unknown request type")
    .optional(),

  status: z.enum(APPROVAL_CHAIN_STATUSES).optional(),
});

export type ApprovalChainListQuery = z.infer<
  typeof approvalChainListQuerySchema
>;

/**
 * Preview problem severity.
 */
export const APPROVAL_PREVIEW_SEVERITIES = [
  "blocking",
  "warning",
] as const;

export type ApprovalPreviewSeverity =
  (typeof APPROVAL_PREVIEW_SEVERITIES)[number];

/**
 * Preview problem codes.
 */
export const APPROVAL_PREVIEW_PROBLEM_CODES = [
  "NO_ELIGIBLE_APPROVER",
  "SELF_APPROVAL",
  "ROLE_HAS_NO_MEMBERS",
  "UNREACHABLE_CONDITION",
  "CHAIN_TOO_LONG",
  "APPROVER_NOT_FOUND",
  "NO_STEP_APPLIES",
  /** A rule of the request type itself, e.g. a resignation chain must end with HR Admin (decision 47-3). */
  "REQUEST_TYPE_RULE",
  /** Feature 47: the sample employee's real request would follow a different scope than the one previewed. */
  "SCOPE_MISMATCH",
  /** Feature 47: a step's own approver (e.g. a department head) is missing, so the step would go to HR instead. */
  "STEP_FALLS_BACK_TO_HR",
] as const;

export type ApprovalPreviewProblemCode =
  (typeof APPROVAL_PREVIEW_PROBLEM_CODES)[number];

export type ApprovalPreviewProblem = {
  code: ApprovalPreviewProblemCode;
  severity: ApprovalPreviewSeverity;
  stepIndex: number | null;
  message: string;
};

/**
 * Individual resolved approval step.
 */
export type ApprovalPreviewStep = {
  stepIndex: number;
  kind: ApprovalStepKind;
  approver: ApprovalPersonRef | null;
  condition: ApprovalCondition | null;
  conditionMatched: boolean | null;
  skipped: boolean;
  slaHours: number | null;
};

/**
 * Complete preview response.
 */
export type ApprovalChainPreviewResponse = {
  requestType: string;
  /** Which chain was previewed: the unpublished draft when one exists, otherwise the chain in force today. */
  source: "draft" | "active" | "none";
  /**
   * Feature 47, resignation only: which scope was previewed. `usesCompanyDefault` is true when the department has no
   * override of its own (or returns to the company default), so the company default's steps were previewed.
   */
  scope?: { departmentId: string | null; departmentName: string | null; usesCompanyDefault: boolean };
  requester: ApprovalPersonRef;
  steps: ApprovalPreviewStep[];
  problems: ApprovalPreviewProblem[];
  canPublish: boolean;
  previewedAt: string;
};
// ─── Actions ────────────────────────────────────────────────────────────────────────────────────
// Request bodies and queries drop keys they do not know (a smuggled `tenantId` is ignored, never an error), like every
// other route's; only the stored chain steps are strict.

export const APPROVAL_COMMENT_MAX_LENGTH = 1000;

const comment = z.string().trim().max(APPROVAL_COMMENT_MAX_LENGTH, `Keep the comment to ${APPROVAL_COMMENT_MAX_LENGTH} characters`);

export const approveSchema = z.object({
  comment: comment.optional().transform((value) => (value ? value : undefined)),
});
export type ApproveInput = z.infer<typeof approveSchema>;

/** APR-005: a rejection always says why. */
export const rejectSchema = z.object({
  comment: comment.min(1, "Say why you are rejecting this request"),
});
export type RejectInput = z.infer<typeof rejectSchema>;

/** The requester has to know what to change, so sending back says what. */
export const sendBackSchema = z.object({
  comment: comment.min(1, "Say what needs to change"),
});
export type SendBackInput = z.infer<typeof sendBackSchema>;

export const withdrawSchema = z.object({
  comment: comment.optional().transform((value) => (value ? value : undefined)),
});
export type WithdrawInput = z.infer<typeof withdrawSchema>;

/** APR-007: batches are small, explicit, and may contain only request types registered as low risk. */
export const bulkApproveSchema = z.object({
  requestIds: z.array(z.string().trim().min(1).max(100)).min(2).max(50).refine((ids) => new Set(ids).size === ids.length, "Choose each request only once"),
  comment: comment.optional().transform((value) => (value ? value : undefined)),
});
export type BulkApproveInput = z.infer<typeof bulkApproveSchema>;

// ─── Reads ──────────────────────────────────────────────────────────────────────────────────────

export const APPROVAL_PAGE_SIZE = 50;

/** `pending` (default): waiting on me, oldest first. `decided`: what I approved, rejected or sent back, newest first. */
export const approvalInboxQuerySchema = z.object({
  status: z.enum(["pending", "decided"]).default("pending"),
  type: z.string().regex(APPROVAL_TYPE_NAME, "Unknown request type").optional(),
  cursor: z.string().trim().min(1).max(100).optional(),
});
export type ApprovalInboxQuery = z.infer<typeof approvalInboxQuerySchema>;

export const myApprovalsQuerySchema = z.object({
  status: z.enum(["open", "closed", "all"]).default("all"),
  cursor: z.string().trim().min(1).max(100).optional(),
});
export type MyApprovalsQuery = z.infer<typeof myApprovalsQuerySchema>;

export type ApprovalPersonRef = { userId: string; employeeId: string | null; name: string };

export type ApprovalPayloadValue = string | number | boolean | null;

/** One row of the inbox: the step waiting on (or decided by) the caller, and enough of the request to decide. */
export type ApprovalInboxItem = {
  stepId: string;
  requestId: string;
  requestType: string;
  requester: { employeeId: string; name: string; code: string };
  stepIndex: number;
  stepStatus: ApprovalStepStatus;
  submittedAt: string;
  /** When the step reached the caller. */
  waitingSince: string | null;
  /** Whole hours since then (or until the decision, for a decided step). */
  ageHours: number;
  dueAt: string | null;
  actedAt: string | null;
  /** Set when the step is the caller's only by delegation: the approver they would be acting for (spec 38). */
  onBehalfOf: ApprovalPersonRef | null;
  payload: Record<string, ApprovalPayloadValue>;
};

export type ApprovalInboxResponse = { items: ApprovalInboxItem[]; nextCursor: string | null };

/** One of the caller's own requests, with who holds it now (SSP-002). */
export type MyApprovalItem = {
  id: string;
  requestType: string;
  sourceType: string;
  sourceId: string;
  status: ApprovalRequestStatus;
  submittedAt: string;
  closedAt: string | null;
  /** The approver of the pending step, when there is one. */
  currentApprover: ApprovalPersonRef | null;
  waitingSince: string | null;
  ageHours: number | null;
  dueAt: string | null;
};

export type MyApprovalsResponse = { items: MyApprovalItem[]; nextCursor: string | null };

export type ApprovalStepItem = {
  id: string;
  round: number;
  index: number;
  kind: ApprovalStepRowKind;
  status: ApprovalStepStatus;
  approver: ApprovalPersonRef | null;
  actedBy: ApprovalPersonRef | null;
  actedAt: string | null;
  comment: string | null;
  note: string | null;
  activatedAt: string | null;
  dueAt: string | null;
  escalatedFromStepId: string | null;
  delegatedFromUserId: string | null;
  /** The approver a delegate acted for ("on behalf of" in the history), spec 38. */
  delegatedFrom: ApprovalPersonRef | null;
};

export type ApprovalRequestDetail = {
  id: string;
  requestType: string;
  sourceType: string;
  sourceId: string;
  status: ApprovalRequestStatus;
  requester: { employeeId: string; userId: string; name: string; code: string };
  round: number;
  currentStep: number;
  chainVersion: number;
  submittedAt: string;
  closedAt: string | null;
  payload: Record<string, ApprovalPayloadValue>;
  /** Every step of every round, in order: the history (APR-006). */
  steps: ApprovalStepItem[];
  /** What the caller may do now. `reassign` is HR's (spec 38). */
  can: { approve: boolean; reject: boolean; sendBack: boolean; withdraw: boolean; reassign: boolean };
  /** Set when the caller would decide the pending step only as a delegate: who they act for. */
  actingFor: ApprovalPersonRef | null;
};

export type ApprovalRequestResponse = { item: ApprovalRequestDetail };
