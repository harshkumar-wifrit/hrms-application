// Approvals (specs 37–39): Aarav's bank-account change as it moves through the `profile_change` chain, the inbox,
// delegations and chain configuration. Phase 1 registers one request type, `profile_change` (label "profile change"),
// and no low-risk type.
//
// The chain in force (version 2) has two steps: HR Admin, then — only for a bank change (`kind = bank_account`) — the
// Finance Executive. Step indexes are 0-based like the API's; the step a request waits on is `pending`, later steps are
// `waiting` with their approver already resolved. That second step is what gives the Finance Executive "assignment-
// aware" visibility: their org-wide `approval:act` is not a read grant (spec 42, FIN-2), so they can open this request
// only because a step of it is routed to them.
import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";
import { ADDRESS_CHANGE, approvalPerson, cuid, PEOPLE, PROFILE_CHANGE, TODAY } from "./world.js";

const aarav = PEOPLE.aarav;
const REQUESTER = { employeeId: aarav.employeeId, userId: aarav.userId, name: aarav.name, code: aarav.code };
const STEP1_ID = cuid("approval-step:aarav-bank:1");

const HR_STEP = { kind: "role", roleCode: "hr_admin", slaHours: 48 };
const FINANCE_STEP = { kind: "role", roleCode: "finance_executive", condition: { field: "kind", op: "eq", value: "bank_account" }, slaHours: 24 };
const MANAGER_STEP = { kind: "reporting_manager", level: 1, slaHours: 48 };

type StepFields = Partial<{
  status: string;
  actedBy: ReturnType<typeof approvalPerson> | null;
  actedAt: string | null;
  comment: string | null;
  note: string | null;
  activatedAt: string | null;
  dueAt: string | null;
}>;

const hrStep = (fields: StepFields = {}) => ({
  id: PROFILE_CHANGE.stepId,
  round: 1,
  index: 0,
  kind: "role",
  status: "pending",
  approver: approvalPerson("priya"),
  actedBy: null,
  actedAt: null,
  comment: null,
  note: null,
  activatedAt: PROFILE_CHANGE.submittedAt,
  dueAt: PROFILE_CHANGE.dueAt,
  escalatedFromStepId: null,
  delegatedFromUserId: null,
  delegatedFrom: null,
  ...fields,
});

const financeStep = (fields: StepFields = {}) => ({
  id: STEP1_ID,
  round: 1,
  index: 1,
  kind: "role",
  status: "waiting",
  approver: approvalPerson("vikram"),
  actedBy: null,
  actedAt: null,
  comment: null,
  note: null,
  activatedAt: null,
  dueAt: null,
  escalatedFromStepId: null,
  delegatedFromUserId: null,
  delegatedFrom: null,
  ...fields,
});

const NO_ACTIONS = { approve: false, reject: false, sendBack: false, withdraw: false, reassign: false };

const request = (fields: { status?: string; currentStep?: number; closedAt?: string | null; steps: unknown[]; can?: Record<string, boolean> }) => ({
  item: {
    id: PROFILE_CHANGE.requestId,
    requestType: "profile_change",
    sourceType: "profile_change",
    sourceId: PROFILE_CHANGE.changeId,
    status: fields.status ?? "pending",
    requester: REQUESTER,
    round: 1,
    currentStep: fields.currentStep ?? 0,
    chainVersion: 2,
    submittedAt: PROFILE_CHANGE.submittedAt,
    closedAt: fields.closedAt ?? null,
    payload: { kind: "bank_account" },
    steps: fields.steps,
    can: fields.can ?? NO_ACTIONS,
    actingFor: null,
  },
});

const DECIDED_AT = "2026-12-02T05:06:30.000Z";
const APPROVED_BY_HR = hrStep({ status: "approved", actedBy: approvalPerson("priya"), actedAt: DECIDED_AT, comment: "Cancelled cheque matches the new account." });

// ─── Delegations ──────────────────────────────────────────────────────────────────────────────────

const DELEGATION = {
  id: cuid("delegation:priya-anita"),
  delegator: approvalPerson("priya"),
  delegate: approvalPerson("anita"),
  kind: "approvals",
  permission: null,
  fromDate: "2026-12-21",
  toDate: "2026-12-31",
  reason: "Annual leave over the year-end break",
  status: "active",
  inEffect: false,
  createdAt: "2026-12-01T11:02:17.000Z",
  endedAt: null,
  endReason: null,
};

const ROHAN_DELEGATION = {
  id: cuid("delegation:rohan-ishita"),
  delegator: approvalPerson("rohan"),
  delegate: approvalPerson("ishita"),
  kind: "approvals",
  permission: null,
  fromDate: "2026-11-24",
  toDate: "2026-11-28",
  reason: "Customer site visit in Singapore",
  status: "ended",
  inEffect: false,
  createdAt: "2026-11-20T08:30:00.000Z",
  endedAt: "2026-11-29T00:00:12.000Z",
  endReason: "Reached its last day",
};

// ─── Chains ───────────────────────────────────────────────────────────────────────────────────────

const CHAIN_V2 = { id: cuid("chain:profile_change:v2"), version: 2, effectiveFrom: "2026-10-15", steps: [HR_STEP, FINANCE_STEP] };
const CHAIN_DRAFT = {
  id: cuid("chain:profile_change:v3"),
  version: 3,
  steps: [MANAGER_STEP, HR_STEP, FINANCE_STEP],
  changeReason: "Add the reporting manager before HR for every profile change",
  createdAt: "2026-11-27T12:40:05.000Z",
};

const previewPerson = (key: "aarav" | "rohan" | "priya" | "vikram") => approvalPerson(key);

export const APPROVAL_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "approvals.bulkApprove": {
    200: {
      examples: {
        approved: {
          summary: "The response shape for a batch of low-risk requests. Phase 1 registers no low-risk type, so today every batch is refused with a 400",
          value: {
            items: [
              { requestId: cuid("approval-request:low-risk-1"), status: "approved", nextApproverUserId: null },
              { requestId: cuid("approval-request:low-risk-2"), status: "pending", nextApproverUserId: PEOPLE.anita.userId },
            ],
          },
        },
      },
    },
    400: {
      examples: {
        notLowRisk: { summary: "A request type that is not registered as low risk (every Phase 1 type)", value: apiError("VALIDATION_ERROR", "Bulk approval is unavailable for profile_change requests") },
      },
    },
  },

  "approvals.inbox": {
    200: {
      examples: {
        pending: {
          summary: "`status=pending`: Aarav's bank change is waiting on the HR Admin, 47 hours in, due today",
          value: {
            items: [
              {
                stepId: PROFILE_CHANGE.stepId,
                requestId: PROFILE_CHANGE.requestId,
                requestType: "profile_change",
                requester: { employeeId: aarav.employeeId, name: aarav.name, code: aarav.code },
                stepIndex: 0,
                stepStatus: "pending",
                submittedAt: PROFILE_CHANGE.submittedAt,
                waitingSince: PROFILE_CHANGE.submittedAt,
                ageHours: 47,
                dueAt: PROFILE_CHANGE.dueAt,
                actedAt: null,
                onBehalfOf: null,
                payload: { kind: "bank_account" },
              },
            ],
            nextCursor: null,
          },
        },
        asDelegate: {
          summary: "A delegate's inbox on a day the delegation covers: the step is the delegator's, marked `onBehalfOf`",
          value: {
            items: [
              {
                stepId: PROFILE_CHANGE.stepId,
                requestId: PROFILE_CHANGE.requestId,
                requestType: "profile_change",
                requester: { employeeId: aarav.employeeId, name: aarav.name, code: aarav.code },
                stepIndex: 0,
                stepStatus: "pending",
                submittedAt: PROFILE_CHANGE.submittedAt,
                waitingSince: PROFILE_CHANGE.submittedAt,
                ageHours: 47,
                dueAt: PROFILE_CHANGE.dueAt,
                actedAt: null,
                onBehalfOf: approvalPerson("priya"),
                payload: { kind: "bank_account" },
              },
            ],
            nextCursor: null,
          },
        },
        decided: {
          summary: "`status=decided`: what the caller already decided, newest first",
          value: {
            items: [
              {
                stepId: ADDRESS_CHANGE.stepId,
                requestId: ADDRESS_CHANGE.requestId,
                requestType: "profile_change",
                requester: { employeeId: aarav.employeeId, name: aarav.name, code: aarav.code },
                stepIndex: 0,
                stepStatus: "approved",
                submittedAt: ADDRESS_CHANGE.submittedAt,
                waitingSince: null,
                ageHours: 26,
                dueAt: null,
                actedAt: ADDRESS_CHANGE.decidedAt,
                onBehalfOf: null,
                payload: { kind: "address" },
              },
            ],
            nextCursor: null,
          },
        },
      },
    },
  },

  "approvals.mine": {
    200: {
      example: {
        items: [
          {
            id: PROFILE_CHANGE.requestId,
            requestType: "profile_change",
            sourceType: "profile_change",
            sourceId: PROFILE_CHANGE.changeId,
            status: "pending",
            submittedAt: PROFILE_CHANGE.submittedAt,
            closedAt: null,
            currentApprover: approvalPerson("priya"),
            waitingSince: PROFILE_CHANGE.submittedAt,
            ageHours: 47,
            dueAt: PROFILE_CHANGE.dueAt,
          },
          {
            id: ADDRESS_CHANGE.requestId,
            requestType: "profile_change",
            sourceType: "profile_change",
            sourceId: ADDRESS_CHANGE.changeId,
            status: "approved",
            submittedAt: ADDRESS_CHANGE.submittedAt,
            closedAt: ADDRESS_CHANGE.decidedAt,
            currentApprover: null,
            waitingSince: null,
            ageHours: null,
            dueAt: null,
          },
        ],
        nextCursor: null,
      },
    },
  },

  "approvals.get": {
    200: {
      examples: {
        hrApprover: {
          summary: "HR Admin — the step is waiting on them: may approve, reject or send back, and (with `approval:configure`) reassign",
          value: request({ steps: [hrStep(), financeStep()], can: { approve: true, reject: true, sendBack: true, withdraw: false, reassign: true } }),
        },
        requester: {
          summary: "The employee who asked: may withdraw while it is open",
          value: request({ steps: [hrStep(), financeStep()], can: { ...NO_ACTIONS, withdraw: true } }),
        },
        financeExecutive: {
          summary: "Finance Executive — visible only because step 2 is routed to them; nothing to do until HR approves",
          value: request({ steps: [hrStep(), financeStep()] }),
        },
        auditor: {
          summary: "Auditor (`audit:read` at `all`): sees every request, may do nothing",
          value: request({ steps: [hrStep(), financeStep()] }),
        },
      },
    },
  },

  "approvals.approve": {
    200: {
      examples: {
        nextStep: {
          summary: "HR approved step 1; step 2 (Finance) is now pending and its approver was notified (NT-01)",
          value: request({ currentStep: 1, steps: [APPROVED_BY_HR, financeStep({ status: "pending", activatedAt: DECIDED_AT, dueAt: "2026-12-03T05:06:30.000Z" })], can: { ...NO_ACTIONS, reassign: true } }),
        },
        lastStep: {
          summary: "Finance approved the last step: the request is approved and the new account became primary in the same transaction",
          value: request({
            status: "approved",
            currentStep: 1,
            closedAt: "2026-12-02T09:41:12.000Z",
            steps: [
              APPROVED_BY_HR,
              financeStep({ status: "approved", activatedAt: DECIDED_AT, dueAt: "2026-12-03T05:06:30.000Z", actedBy: approvalPerson("vikram"), actedAt: "2026-12-02T09:41:12.000Z", comment: null }),
            ],
          }),
        },
      },
    },
    409: {
      examples: {
        notYours: { summary: "Already decided, or waiting on someone else", value: apiError("CONFLICT", "This request is not waiting on you — it may already have been decided") },
        closed: { summary: "The request is closed", value: apiError("CONFLICT", "This request is already approved") },
      },
    },
  },

  "approvals.reject": {
    200: {
      example: request({
        status: "rejected",
        closedAt: DECIDED_AT,
        steps: [
          hrStep({ status: "rejected", actedBy: approvalPerson("priya"), actedAt: DECIDED_AT, comment: "The account holder name does not match your records. Please use an account in your own name." }),
          financeStep({ status: "cancelled" }),
        ],
      }),
    },
  },

  "approvals.sendBack": {
    200: {
      example: request({
        status: "sent_back",
        steps: [
          hrStep({ status: "sent_back", actedBy: approvalPerson("priya"), actedAt: DECIDED_AT, comment: "Please attach a cancelled cheque or bank letter for the new account." }),
          financeStep({ status: "cancelled" }),
        ],
      }),
    },
    409: { examples: { notYours: { summary: "Already decided, or waiting on someone else", value: apiError("CONFLICT", "This request is not waiting on you — it may already have been decided") } } },
  },

  "approvals.withdraw": {
    200: {
      example: request({
        status: "withdrawn",
        closedAt: "2026-12-01T03:12:00.000Z",
        steps: [hrStep({ status: "cancelled" }), financeStep({ status: "cancelled" })],
      }),
    },
    409: { examples: { closed: { summary: "The request is already closed", value: apiError("CONFLICT", "This request is already approved") } } },
  },

  "approvals.reassign": {
    200: {
      example: request({
        steps: [
          hrStep({ status: "escalated", note: "Reassigned to Anita Rao by Priya Mehta: On leave until 15 December" }),
          {
            ...hrStep({ note: "Reassigned from Priya Mehta by Priya Mehta.", activatedAt: "2026-12-02T05:01:00.000Z", dueAt: "2026-12-04T05:01:00.000Z" }),
            id: cuid("approval-step:aarav-bank:0:reassigned"),
            approver: approvalPerson("anita"),
            escalatedFromStepId: PROFILE_CHANGE.stepId,
          },
          financeStep(),
        ],
        can: { ...NO_ACTIONS, reassign: true },
      }),
    },
  },

  // ─── Delegations ────────────────────────────────────────────────────────────────────────────────

  "approvals.delegations": {
    200: {
      examples: {
        mine: { summary: "`scope=mine&status=all`: delegations the caller gave or received", value: { items: [DELEGATION] } },
        all: { summary: "`scope=all&status=all` (HR, `approval:configure`): every delegation in the company", value: { items: [DELEGATION, ROHAN_DELEGATION] } },
      },
    },
  },
  "approvals.createDelegation": {
    201: { example: { item: DELEGATION } },
    409: {
      examples: {
        loop: { summary: "It would close a delegation loop", value: apiError("CONFLICT", "This would make a delegation loop: Priya Mehta → Anita Rao → Priya Mehta", { field: "delegateUserId" }) },
        duplicate: { summary: "One to the same person already covers some of those days", value: apiError("CONFLICT", "You already delegate to Anita Rao on some of those days") },
      },
    },
  },
  "approvals.revokeDelegation": {
    200: {
      example: { item: { ...DELEGATION, status: "revoked", endedAt: "2026-12-02T05:15:44.000Z", endReason: "Leave cancelled" } },
    },
    409: { examples: { ended: { summary: "Already ended or revoked", value: apiError("CONFLICT", "This delegation has already ended") } } },
  },

  // ─── Chain configuration ────────────────────────────────────────────────────────────────────────

  "approvals.listChains": {
    200: {
      example: {
        items: [
          { requestType: "profile_change", label: "profile change", inForce: { version: 2, effectiveFrom: CHAIN_V2.effectiveFrom, stepCount: 2 }, hasDraft: true, draftCreatedAt: CHAIN_DRAFT.createdAt, retiredVersions: 1 },
        ],
      },
    },
  },
  "approvals.getChain": {
    200: {
      example: {
        requestType: "profile_change",
        label: "profile change",
        inForce: CHAIN_V2,
        draft: CHAIN_DRAFT,
        versions: [
          { id: CHAIN_V2.id, version: 2, status: "active", effectiveFrom: CHAIN_V2.effectiveFrom, steps: CHAIN_V2.steps, useCompanyDefault: false, changeReason: "Finance verifies every bank account change", createdBy: "Priya Mehta", createdAt: "2026-10-14T09:00:00.000Z" },
          { id: cuid("chain:profile_change:v1"), version: 1, status: "retired", effectiveFrom: "2026-09-01", steps: [HR_STEP], useCompanyDefault: false, changeReason: "First chain for self-service profile changes", createdBy: "Priya Mehta", createdAt: "2026-08-28T06:30:00.000Z" },
        ],
        warnings: [],
      },
    },
  },
  "approvals.saveChainDraft": { 200: { example: { draft: CHAIN_DRAFT } } },
  "approvals.previewChain": {
    200: {
      examples: {
        bankChange: {
          summary: "The draft for a bank change by Aarav: manager, HR, then Finance; nothing blocks a publish",
          value: {
            requestType: "profile_change",
            source: "draft",
            requester: previewPerson("aarav"),
            steps: [
              { stepIndex: 0, kind: "reporting_manager", approver: previewPerson("rohan"), condition: null, conditionMatched: null, skipped: false, slaHours: 48 },
              { stepIndex: 1, kind: "role", approver: previewPerson("priya"), condition: null, conditionMatched: null, skipped: false, slaHours: 48 },
              { stepIndex: 2, kind: "role", approver: previewPerson("vikram"), condition: FINANCE_STEP.condition, conditionMatched: true, skipped: false, slaHours: 24 },
            ],
            problems: [],
            canPublish: true,
            previewedAt: "2026-12-02T05:18:02.000Z",
          },
        },
        blocked: {
          summary: "A role step nobody holds: a blocking problem, so publishing is refused",
          value: {
            requestType: "profile_change",
            source: "draft",
            requester: previewPerson("aarav"),
            steps: [
              { stepIndex: 0, kind: "role", approver: null, condition: null, conditionMatched: null, skipped: false, slaHours: 48 },
            ],
            problems: [
              { code: "NO_ELIGIBLE_APPROVER", severity: "blocking", stepIndex: 0, message: "Step 1 needs the role recruiter, and nobody holds it. Give the role a holder or change the step." },
            ],
            canPublish: false,
            previewedAt: "2026-12-02T05:19:40.000Z",
          },
        },
      },
    },
  },
  "approvals.publishChain": {
    200: { example: { chain: { id: CHAIN_DRAFT.id, requestType: "profile_change", departmentId: null, version: 3, effectiveFrom: "2026-12-05", steps: CHAIN_DRAFT.steps }, warnings: [] } },
  },
  "approvals.rollbackChain": {
    200: {
      example: {
        chain: { id: cuid("chain:profile_change:v4"), requestType: "profile_change", departmentId: null, version: 4, effectiveFrom: TODAY, steps: CHAIN_V2.steps },
        warnings: [],
      },
    },
  },
};
