import { z } from "zod";
import {
  APPROVAL_REQUEST_STATUSES,
  APPROVAL_STEP_STATUSES,
  approvalInboxQuerySchema,
  bulkApproveSchema,
  approveSchema,
  createDelegationSchema,
  DELEGATION_KINDS,
  DELEGATION_STATUSES,
  delegationListQuerySchema,
  myApprovalsQuerySchema,
  reassignApprovalSchema,
  rejectSchema,
  revokeDelegationSchema,
  sendBackSchema,
  withdrawSchema,
  approvalChainDraftSchema,
  approvalChainScopeQuerySchema,
  approvalChainListQuerySchema,
  approvalChainPreviewSchema,
  approvalChainPublishSchema,
  approvalChainRollbackSchema,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, row } from "../../openapi/common.js";

const actGuard: RouteGuard = { kind: "tenant", permission: "approval:act" };
const configureGuard: RouteGuard = { kind: "tenant", permission: "approval:configure" };
const sessionGuard: RouteGuard = { kind: "tenant-session" };

const payload = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const person = z.object({ userId: z.string(), employeeId: z.string().nullable(), name: z.string() });
const requestStatus = z.enum(APPROVAL_REQUEST_STATUSES);
const stepStatus = z.enum(APPROVAL_STEP_STATUSES);

const inboxItem = row({
  stepId: z.string(),
  requestId: z.string(),
  requestType: z.string(),
  requester: z.object({ employeeId: z.string(), name: z.string(), code: z.string() }),
  stepIndex: z.number().int(),
  stepStatus,
  submittedAt: isoTimestamp,
  waitingSince: isoTimestamp.nullable(),
  ageHours: z.number().int(),
  dueAt: isoTimestamp.nullable(),
  actedAt: isoTimestamp.nullable(),
  onBehalfOf: person.nullable(),
  payload,
});

const myItem = row({
  id: z.string(),
  requestType: z.string(),
  sourceType: z.string(),
  sourceId: z.string(),
  status: requestStatus,
  submittedAt: isoTimestamp,
  closedAt: isoTimestamp.nullable(),
  currentApprover: person.nullable(),
  waitingSince: isoTimestamp.nullable(),
  ageHours: z.number().int().nullable(),
  dueAt: isoTimestamp.nullable(),
});

const step = row({
  id: z.string(),
  round: z.number().int(),
  index: z.number().int(),
  kind: z.string(),
  status: stepStatus,
  approver: person.nullable(),
  actedBy: person.nullable(),
  actedAt: isoTimestamp.nullable(),
  comment: z.string().nullable(),
  note: z.string().nullable(),
  activatedAt: isoTimestamp.nullable(),
  dueAt: isoTimestamp.nullable(),
  escalatedFromStepId: z.string().nullable(),
  delegatedFromUserId: z.string().nullable(),
  delegatedFrom: person.nullable(),
});

const detail = row({
  id: z.string(),
  requestType: z.string(),
  sourceType: z.string(),
  sourceId: z.string(),
  status: requestStatus,
  requester: z.object({ employeeId: z.string(), userId: z.string(), name: z.string(), code: z.string() }),
  round: z.number().int(),
  currentStep: z.number().int(),
  chainVersion: z.number().int(),
  submittedAt: isoTimestamp,
  closedAt: isoTimestamp.nullable(),
  payload,
  steps: z.array(step),
  can: z.object({ approve: z.boolean(), reject: z.boolean(), sendBack: z.boolean(), withdraw: z.boolean(), reassign: z.boolean() }),
  actingFor: person.nullable(),
});

const delegation = row({
  id: z.string(),
  delegator: person,
  delegate: person,
  kind: z.enum(DELEGATION_KINDS),
  permission: z.string().nullable(),
  fromDate: z.string(),
  toDate: z.string(),
  reason: z.string(),
  status: z.enum(DELEGATION_STATUSES),
  inEffect: z.boolean(),
  createdAt: isoTimestamp,
  endedAt: isoTimestamp.nullable(),
  endReason: z.string().nullable(),
});

const visibility =
  "A request exists for its requester, for anyone a step of it was routed to or decided by, for anyone whose `approval:act` reaches the " +
  "requester (HR at `all`, a manager for their team, a department head for their department) and for an auditor (`audit:read` at `all`). " +
  "Anyone else — another tenant's id included — gets a 404.";

const id = { id: "The request's id" };

const decision =
  "Only the approver the current step is waiting on may decide it, and only while the requester is inside their `approval:act` scope " +
  "(otherwise 403) — or a delegate of that approver on the days a delegation covers (APR-003): they act with the approver's reach, are held " +
  "to every rule an approver is (not the requester, not in the requester's reporting line, not on an earlier step, no conflicting duties — a " +
  "403 saying which), and the step is recorded `delegatedFrom` the approver and shown as ‘on behalf of’ in the history. This route needs no " +
  "permission of its own, because a delegate may hold none. A request that is closed, sent back, or waiting on someone else is a 409 — so is " +
  "the losing side of two simultaneous decisions on one step: the request row is locked, and exactly one wins.";

describeRoute({
  method: "post",
  path: "/api/approvals/bulk-approve",
  operationId: "approvals.bulkApprove",
  summary: "Approve low-risk requests together",
  description: "APR-007. Every request type in the batch must be registered as low risk; all decisions commit together or all roll back. Profile, bank and statutory requests are not low risk.",
  tag: "approvals",
  guard: sessionGuard,
  request: { body: bulkApproveSchema },
  responses: {
    200: {
      description: "The decisions, in the order sent. Each is the request's status after its own decision.",
      schema: z.object({
        items: z.array(
          z.object({
            requestId: z.string(),
            status: z.enum(APPROVAL_REQUEST_STATUSES),
            nextApproverUserId: z.string().nullable(),
          }),
        ),
      }),
    },
  },
  errors: [400, 404, 409],
});

describeRoute({
  method: "get",
  path: "/api/approvals/inbox",
  operationId: "approvals.inbox",
  summary: "My approvals inbox",
  description:
    "`status=pending` (the default): the steps waiting on the caller — and on anyone who delegated their approvals to them, on the days the " +
    "delegation covers, marked `onBehalfOf` — oldest first, with how many hours each has waited and its due time. " +
    "`status=decided`: what the caller approved, rejected or sent back, newest first. `type` narrows to one request type. 50 per page; pass " +
    "`nextCursor` back as `cursor` for the next.",
  tag: "approvals",
  guard: sessionGuard,
  request: { query: approvalInboxQuerySchema },
  responses: { 200: { description: "One page.", schema: z.object({ items: z.array(inboxItem), nextCursor: z.string().nullable() }) } },
  errors: [400],
});

describeRoute({
  method: "get",
  path: "/api/approvals/mine",
  operationId: "approvals.mine",
  summary: "My requests",
  description:
    "The requests the caller submitted, newest first, each with who holds it now, since when and its due time (SSP-002). `status`: `open` " +
    "(pending or sent back), `closed`, or `all` (the default). 50 per page; pass `nextCursor` back as `cursor`.",
  tag: "approvals",
  guard: sessionGuard,
  request: { query: myApprovalsQuerySchema },
  responses: { 200: { description: "One page.", schema: z.object({ items: z.array(myItem), nextCursor: z.string().nullable() }) } },
  errors: [400],
});

describeRoute({
  method: "get",
  path: "/api/approvals/:id",
  operationId: "approvals.get",
  summary: "One request and its history",
  description:
    "The request, its payload and every step of every round in order — who it was routed to, who acted, when, with what comment, and why the " +
    `engine skipped, escalated or rerouted a step (APR-006). \`can\` says what the caller may do now. ${visibility}`,
  tag: "approvals",
  guard: sessionGuard,
  request: { params: id },
  responses: { 200: { description: "The request.", schema: itemOf(detail) } },
});

describeRoute({
  method: "post",
  path: "/api/approvals/:id/approve",
  operationId: "approvals.approve",
  summary: "Approve",
  description:
    "Approves the step waiting on the caller, with an optional comment. The next step's approver is told (NT-01); after the last step the " +
    `request is approved, the owning module applies the change in the same transaction, and the requester is told (NT-04). ${decision}`,
  tag: "approvals",
  guard: sessionGuard,
  request: { params: id, body: approveSchema },
  responses: { 200: { description: "Recorded.", schema: itemOf(detail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/:id/reject",
  operationId: "approvals.reject",
  summary: "Reject",
  description:
    "Rejects the request. The comment is required (APR-005; a 400 on `comment` without one) and is sent to the requester as the reason " +
    `(NT-04). The remaining steps are cancelled and the request is closed. ${decision}`,
  tag: "approvals",
  guard: sessionGuard,
  request: { params: id, body: rejectSchema, fieldExamples: { comment: "Please attach the signed offer letter and resubmit." } },
  responses: { 200: { description: "Recorded.", schema: itemOf(detail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/:id/send-back",
  operationId: "approvals.sendBack",
  summary: "Send back for changes",
  description:
    "Returns the request to the requester to change and resubmit — it stays open, and the resubmission starts a new round of steps on the " +
    `same request. The comment (what to change) is required and sent to the requester (NT-04). ${decision}`,
  tag: "approvals",
  guard: sessionGuard,
  request: { params: id, body: sendBackSchema, fieldExamples: { comment: "Please attach the signed offer letter and resubmit." } },
  responses: { 200: { description: "Recorded.", schema: itemOf(detail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/:id/withdraw",
  operationId: "approvals.withdraw",
  summary: "Withdraw my request",
  description:
    "The requester takes back a pending or sent-back request: every open step is cancelled and the request is closed. Anyone else who can see " +
    `the request gets a 403; a closed request is a 409. ${visibility}`,
  tag: "approvals",
  guard: sessionGuard,
  request: { params: id, body: withdrawSchema, fieldExamples: { comment: "No longer needed. Withdrawing this request." } },
  responses: { 200: { description: "Withdrawn.", schema: itemOf(detail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/:id/reassign",
  operationId: "approvals.reassign",
  summary: "Reassign the step to another approver",
  description:
    "HR (`approval:configure`, within what it reaches) moves the step a request is waiting on to another approver, with a required reason. " +
    "The old step is kept in the history (status `escalated`, its note naming who moved it and why) and a new pending step goes to the chosen " +
    "person, who must be able to approve the request like any approver (a 400 on `toUserId` saying why not). The time limit starts again. " +
    "The new approver is told (NT-01). A closed or sent-back request is a 409. " + visibility,
  tag: "approvals",
  guard: configureGuard,
  request: { params: id, body: reassignApprovalSchema },
  responses: { 200: { description: "Reassigned.", schema: itemOf(detail) } },
  errors: [400, 409],
});

const delegationRules =
  "A delegate acts on the delegator's pending steps — for requests inside the DELEGATOR's reach — on the days it covers (both ends " +
  "inclusive, in the company's time zone); the step is recorded as decided `delegatedFrom` the delegator and shown as ‘on behalf of’. " +
  "Only approvals can be delegated; delegation does not chain.";

describeRoute({
  method: "get",
  path: "/api/approvals/delegations",
  operationId: "approvals.delegations",
  summary: "Delegations",
  description:
    "`scope=mine` (the default): delegations the caller gave or received. `scope=all`: every delegation of the company, for HR " +
    "(`approval:configure`; a 403 without it). `status` filters (default `active`; `all` for every status). `inEffect` says whether today " +
    "falls inside an active delegation's dates. Newest first, at most 200. " + delegationRules,
  tag: "approvals",
  guard: sessionGuard,
  request: { query: delegationListQuerySchema },
  responses: { 200: { description: "The delegations.", schema: z.object({ items: z.array(delegation) }) } },
  errors: [400],
});

describeRoute({
  method: "post",
  path: "/api/approvals/delegations",
  operationId: "approvals.createDelegation",
  summary: "Delegate my approvals",
  description:
    "The caller lends their approver role to `delegateUserId` from `fromDate` to `toDate`, with a required reason; both are told (NT-06) and " +
    "the audit log records it (`delegation.create`). Refused with a 400 on the field at fault: a start in the past, a range over the " +
    "company's maximum (default 30 days, Settings → Security), a delegate who is the caller, disabled, gone or from another company, a " +
    "`permission` delegation of anything that can never be delegated (role administration, payroll approval, audit access) and, for now, " +
    "any other `permission` delegation. A 409 for a duplicate of one in force and for a loop — A→B→A, or any cycle through delegations " +
    "that overlap in time — naming the cycle. " + delegationRules,
  tag: "approvals",
  guard: actGuard,
  // The example is an approvals delegation, which names no permission (that is the other kind).
  request: { body: createDelegationSchema, fieldExamples: { permission: undefined } },
  responses: { 201: { description: "Created.", schema: itemOf(delegation) } },
  errors: [400, 409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/delegations/:id/revoke",
  operationId: "approvals.revokeDelegation",
  summary: "Revoke a delegation",
  description:
    "Ends a delegation before its last day, with a required reason (`delegation.revoke` in the audit log; both are told, NT-06). The " +
    "delegator may, and so may HR (`approval:configure`). Anyone else — and another company's id — gets a 404; one already ended or revoked is a 409. " +
    "Steps already decided as a delegate stay as they were.",
  tag: "approvals",
  guard: sessionGuard,
  request: { params: { id: "The delegation's id" }, body: revokeDelegationSchema },
  responses: { 200: { description: "Revoked.", schema: itemOf(delegation) } },
  errors: [409],
});

// ─── Spec 39: approval chain configuration ──────────────────────────────────────────────────────────────────────────

const chainPerson = z.object({ userId: z.string(), employeeId: z.string().nullable(), name: z.string() });
const chainStep = z.object({
  kind: z.string(),
  roleCode: z.string().optional(),
  userId: z.string().optional(),
  level: z.number().int().optional(),
  condition: z.object({ field: z.string(), op: z.string(), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) }).optional(),
  slaHours: z.number().int().optional(),
});
const chainProblem = z.object({
  code: z.string(),
  severity: z.enum(["blocking", "warning"]),
  stepIndex: z.number().int().nullable(),
  message: z.string(),
});
const chainPreview = z.object({
  requestType: z.string(),
  source: z.enum(["draft", "active", "none"]),
  requester: chainPerson,
  steps: z.array(
    z.object({
      stepIndex: z.number().int(),
      kind: z.string(),
      approver: chainPerson.nullable(),
      condition: chainStep.shape.condition.nullable(),
      conditionMatched: z.boolean().nullable(),
      skipped: z.boolean(),
      slaHours: z.number().int().nullable(),
    }),
  ),
  problems: z.array(chainProblem),
  canPublish: z.boolean(),
  previewedAt: isoTimestamp,
  /** Feature 47, resignation only. */
  scope: z.object({ departmentId: z.string().nullable(), departmentName: z.string().nullable(), usesCompanyDefault: z.boolean() }).optional(),
});
const chainVersion = z.object({
  id: z.string(),
  version: z.number().int(),
  status: z.string(),
  effectiveFrom: z.string(),
  steps: z.array(chainStep),
  /** Feature 47: a department version with no steps — from its date the department follows the company default. */
  useCompanyDefault: z.boolean(),
  changeReason: z.string(),
  createdBy: z.string(),
  createdAt: isoTimestamp,
});
const chainDraft = z.object({
  id: z.string(),
  version: z.number().int(),
  steps: z.array(chainStep),
  /** Department scope only: the draft returns the department to the company default. */
  useCompanyDefault: z.boolean().optional(),
  changeReason: z.string(),
  createdAt: isoTimestamp,
});
const chainPublished = z.object({
  chain: z.object({
    id: z.string(),
    requestType: z.string(),
    /** Null: the company default. A department id: that department's resignation override (feature 47). */
    departmentId: z.string().nullable(),
    version: z.number().int(),
    effectiveFrom: z.string(),
    steps: z.array(chainStep),
  }),
  warnings: z.array(chainProblem),
});

describeRoute({
  method: "get",
  path: "/api/approvals/chains",
  operationId: "approvals.listChains",
  summary: "Configurable request types and their chains",
  description:
    "Every request type that has a registered source (`approval:configure`). For each: the chain in force today (version, effective date, step " +
    "count), whether an unpublished draft is waiting, and how many retired versions exist. `requestType` narrows to one type; `status` " +
    "keeps only types with a draft, an active chain or a retired version.",
  tag: "approvals",
  guard: configureGuard,
  request: { query: approvalChainListQuerySchema },
  responses: {
    200: {
      description: "The configurable types.",
      schema: z.object({
        items: z.array(
          z.object({
            requestType: z.string(),
            label: z.string(),
            inForce: z.object({ version: z.number().int(), effectiveFrom: z.string(), stepCount: z.number().int() }).nullable(),
            hasDraft: z.boolean(),
            draftCreatedAt: isoTimestamp.nullable(),
            retiredVersions: z.number().int(),
          }),
        ),
      }),
    },
  },
  errors: [400],
});

describeRoute({
  method: "get",
  path: "/api/approvals/chains/:type",
  operationId: "approvals.getChain",
  summary: "One chain: in force, draft, versions and standing warnings",
  description:
    "The chain in force today, the unpublished draft if there is one, every published version with its change reason and author, and " +
    "`warnings` for the chain in force that do not depend on a requester: a role nobody holds, a named person who can no longer sign in. " +
    "A type with no registered source is a 404. Feature 47 (resignation only): `departmentId` reads that department's override instead of " +
    "the company default — `inForce` is null while the department follows the company default — and a resignation response also carries " +
    "`scope`, the inherited `companyDefault` (department scope) and `departments`, every department of the tenant with what it follows " +
    "today. A department of another tenant is a 404; `departmentId` for any other request type is a 400.",
  tag: "approvals",
  guard: configureGuard,
  request: { params: { type: "The request type, e.g. `profile_change`" }, query: approvalChainScopeQuerySchema },
  responses: {
    200: {
      description: "The chain.",
      schema: z.object({
        requestType: z.string(),
        label: z.string(),
        inForce: z.object({ id: z.string(), version: z.number().int(), effectiveFrom: z.string(), steps: z.array(chainStep) }).nullable(),
        draft: chainDraft.extend({ steps: z.array(chainStep) }).nullable(),
        versions: z.array(chainVersion),
        warnings: z.array(chainProblem),
        scope: z.object({ departmentId: z.string().nullable(), departmentName: z.string().nullable(), usesCompanyDefault: z.boolean() }).optional(),
        companyDefault: z.object({ id: z.string(), version: z.number().int(), effectiveFrom: z.string(), steps: z.array(chainStep) }).nullable().optional(),
        departments: z
          .array(z.object({ id: z.string(), name: z.string(), usesCompanyDefault: z.boolean(), version: z.number().int().nullable(), hasDraft: z.boolean() }))
          .optional(),
      }),
    },
  },
  errors: [400, 404],
});

describeRoute({
  method: "post",
  path: "/api/approvals/chains/:type/draft",
  operationId: "approvals.saveChainDraft",
  summary: "Save the draft chain",
  description:
    "Replaces the one unpublished draft for the type (created on the first save). Nothing in force changes. The save is audited " +
    "(`approval_chain.draft_save`) with the change reason. Steps are validated against the stored step schema. A request type's own " +
    "publishing rule (a resignation chain ends with an unconditional HR Admin step) does not stop a draft from being saved; the preview " +
    "reports it as a blocking `REQUEST_TYPE_RULE` problem and publish refuses it. Feature 47 (resignation only): `departmentId` saves that " +
    "department's own draft; `useCompanyDefault: true` (with no `steps`) saves a draft that, once published, returns the department to " +
    "the company default. A department of another tenant is a 404; `departmentId` for any other request type is a 400.",
  tag: "approvals",
  guard: configureGuard,
  request: {
    params: { type: "The request type" },
    body: approvalChainDraftSchema,
    // A manager step names no role; a role step must. The example shows one of each.
    example: {
      steps: [
        { kind: "reporting_manager", level: 1, slaHours: 48 },
        { kind: "role", roleCode: "hr_admin", slaHours: 48 },
      ],
      changeReason: "Add HR sign-off after the manager step",
    },
  },
  responses: { 200: { description: "The saved draft.", schema: z.object({ draft: chainDraft }) } },
  errors: [400, 404],
});

describeRoute({
  method: "post",
  path: "/api/approvals/chains/:type/preview",
  operationId: "approvals.previewChain",
  summary: "Preview a chain for one sample request",
  description:
    "Shows the path a request from the sample employee would take today, step by step: who each step would route to, which conditions " +
    "matched, what was skipped, the SLA, and every problem (blocking or warning). Runs on the draft when one exists, otherwise on the chain " +
    "in force. A chain that breaks its request type's rule (resignation: the last step must be an unconditional HR Admin step) is " +
    "reported as a blocking `REQUEST_TYPE_RULE` problem. READS ONLY: it creates no request or step, sends no notice and writes no audit " +
    "row. A missing sample employee is a 400. Feature 47 (resignation only): `departmentId` previews that department's draft or the " +
    "workflow it follows (the company default when it has no override); `scope` says which, a `SCOPE_MISMATCH` warning says when the " +
    "sample employee's real request would follow another scope, and `STEP_FALLS_BACK_TO_HR` names a step whose approver is missing " +
    "(e.g. no department head) and that would go to HR.",
  tag: "approvals",
  guard: configureGuard,
  request: { params: { type: "The request type" }, body: approvalChainPreviewSchema },
  responses: { 200: { description: "The preview.", schema: chainPreview } },
  errors: [400, 404, 409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/chains/:type/publish",
  operationId: "approvals.publishChain",
  summary: "Publish the draft as the next version",
  description:
    "Runs the preview on the draft for the sample request and refuses (409) while it has a blocking problem, naming the problems. " +
    "Otherwise the draft becomes a new immutable version effective on `effectiveFrom`; versions effective on or after that date are retired. " +
    "Requests already in flight keep their own snapshot. Audited (`approval_chain.publish`). Warnings are returned, not enforced. " +
    "Feature 47 (resignation only): `departmentId` publishes that department's draft as its next version; only that department's later " +
    "versions are retired. Every resignation version — company default or department — must end with an unconditional HR Admin step.",
  tag: "approvals",
  guard: configureGuard,
  request: { params: { type: "The request type" }, body: approvalChainPublishSchema },
  responses: { 200: { description: "Published.", schema: chainPublished } },
  errors: [400, 404, 409],
});

describeRoute({
  method: "post",
  path: "/api/approvals/chains/:type/rollback",
  operationId: "approvals.rollbackChain",
  summary: "Restore an earlier version as a new version",
  description:
    "Publishes the steps of an earlier version (`version`) as the next version, effective on `effectiveFrom`, with a required change reason. " +
    "The same preview gate as publishing applies. The earlier version is not edited. Audited (`approval_chain.rollback`). " +
    "Feature 47: `departmentId` restores a version of that department's own history (resignation only); the HR Admin final-step rule applies.",
  tag: "approvals",
  guard: configureGuard,
  request: { params: { type: "The request type" }, body: approvalChainRollbackSchema },
  responses: { 200: { description: "Restored as a new version.", schema: chainPublished } },
  errors: [400, 404, 409],
});
