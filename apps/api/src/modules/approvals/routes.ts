// The approvals routes (spec 37, 38). The engine is a foundation service, not a subscription module, so no module gate.
//
// Three guards, by who the route is for:
//   - withTenantSession for what a REQUESTER or a DELEGATE does: their own requests, withdrawing one, reading one — and
//     the inbox and the four decisions. A requester usually holds no approval permission at all (an employee), and a
//     delegate (a Team Lead, say) may hold none either: their authority is the delegator's, on the days a delegation
//     covers (spec 38). So these routes cannot be gated on `approval:act`; the engine settles each one — the step must
//     be waiting on the caller or on someone who delegated to them, and the requester inside the approver's scope.
//     They only ever reach a request the caller submitted, was routed, covers for, or may see through
//     `approval:act` / `audit:read`; anything else is a 404 (decision 2).
//   - `approval:act` (withTenant) to GIVE a delegation: only an approver has approvals to lend.
//   - `approval:configure` (withTenant) for HR's reassignment of a stuck step.
import { Router, type Request, type RequestHandler } from "express";
import type { z } from "zod";
import {
  approvalInboxQuerySchema,
  bulkApproveSchema,
  approveSchema,
  createDelegationSchema,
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
import { AppError } from "../../lib/errors.js";
import { withTenant, withTenantSession } from "../../middleware/with-tenant.js";
import * as approvals from "./approval-service.js";
import * as delegations from "./delegation-service.js";
import * as chains from "./chain-service.js";

export const approvalsRouter = Router();

const act = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "approval:act" });
const configure = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "approval:configure" });

const context = (req: Request): approvals.ApprovalContext => ({
  tenantId: req.tenant!.tenantId,
  userId: req.tenant!.userId,
  access: req.tenant!.access,
});

// First issue wins, and a path that names a form field travels with it.
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

// Spec 39: the chain configuration routes. Registered before `/:id` so `chains` is never read as a request id.
// All six are `approval:configure` (super_admin and hr_admin). None writes a request, step or notice; drafts, publishes
// and rollbacks write the chain itself and are audited in the service.
const chainContext = (req: Request): chains.ChainContext => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId });

approvalsRouter.get(
  "/chains",
  configure(async (req, res) => {
    res.status(200).json(await chains.listChainTypes(chainContext(req), parse(approvalChainListQuerySchema, req.query)));
  }),
);

approvalsRouter.get(
  "/chains/:type",
  configure(async (req, res) => {
    res.status(200).json(await chains.getChainType(chainContext(req), String(req.params.type), parse(approvalChainScopeQuerySchema, req.query)));
  }),
);

approvalsRouter.post(
  "/chains/:type/draft",
  configure(async (req, res) => {
    res.status(200).json(await chains.saveChainDraft(chainContext(req), String(req.params.type), parse(approvalChainDraftSchema, req.body)));
  }),
);

approvalsRouter.post(
  "/chains/:type/preview",
  configure(async (req, res) => {
    res.status(200).json(await chains.previewChainType(chainContext(req), String(req.params.type), parse(approvalChainPreviewSchema, req.body)));
  }),
);

approvalsRouter.post(
  "/chains/:type/publish",
  configure(async (req, res) => {
    res.status(200).json(await chains.publishChainType(chainContext(req), String(req.params.type), parse(approvalChainPublishSchema, req.body)));
  }),
);

approvalsRouter.post(
  "/chains/:type/rollback",
  configure(async (req, res) => {
    res.status(200).json(await chains.rollbackChainType(chainContext(req), String(req.params.type), parse(approvalChainRollbackSchema, req.body)));
  }),
);

// Lists first, so their names are never read as an id.
approvalsRouter.get(
  "/inbox",
  withTenantSession(async (req, res) => {
    res.status(200).json(await approvals.listInbox(parse(approvalInboxQuerySchema, req.query), context(req)));
  }),
);

approvalsRouter.get(
  "/mine",
  withTenantSession(async (req, res) => {
    res.status(200).json(await approvals.listMine(parse(myApprovalsQuerySchema, req.query), context(req)));
  }),
);

approvalsRouter.post(
  "/bulk-approve",
  withTenantSession(async (req, res) => {
    const { requestIds, comment } = parse(bulkApproveSchema, req.body);
    res.status(200).json(await approvals.bulkApprove(requestIds, comment ?? null, context(req)));
  }),
);

approvalsRouter.get(
  "/delegations",
  withTenantSession(async (req, res) => {
    res.status(200).json(await delegations.listDelegations(parse(delegationListQuerySchema, req.query), context(req)));
  }),
);

approvalsRouter.post(
  "/delegations",
  act(async (req, res) => {
    res.status(201).json({ item: await delegations.create(parse(createDelegationSchema, req.body), context(req)) });
  }),
);

approvalsRouter.post(
  "/delegations/:id/revoke",
  withTenantSession(async (req, res) => {
    const { reason } = parse(revokeDelegationSchema, req.body);
    res.status(200).json({ item: await delegations.revoke(String(req.params.id), reason, context(req)) });
  }),
);

approvalsRouter.get(
  "/:id",
  withTenantSession(async (req, res) => {
    res.status(200).json({ item: await approvals.getRequest(String(req.params.id), context(req)) });
  }),
);

approvalsRouter.post(
  "/:id/approve",
  withTenantSession(async (req, res) => {
    const { comment } = parse(approveSchema, req.body);
    res.status(200).json({ item: await approvals.decide(String(req.params.id), "approve", comment ?? null, context(req)) });
  }),
);

approvalsRouter.post(
  "/:id/reject",
  withTenantSession(async (req, res) => {
    const { comment } = parse(rejectSchema, req.body);
    res.status(200).json({ item: await approvals.decide(String(req.params.id), "reject", comment, context(req)) });
  }),
);

approvalsRouter.post(
  "/:id/send-back",
  withTenantSession(async (req, res) => {
    const { comment } = parse(sendBackSchema, req.body);
    res.status(200).json({ item: await approvals.decide(String(req.params.id), "send_back", comment, context(req)) });
  }),
);

approvalsRouter.post(
  "/:id/withdraw",
  withTenantSession(async (req, res) => {
    const { comment } = parse(withdrawSchema, req.body);
    res.status(200).json({ item: await approvals.withdraw(String(req.params.id), comment ?? null, context(req)) });
  }),
);

approvalsRouter.post(
  "/:id/reassign",
  configure(async (req, res) => {
    const { toUserId, reason } = parse(reassignApprovalSchema, req.body);
    res.status(200).json({ item: await approvals.reassign(String(req.params.id), toUserId, reason, context(req)) });
  }),
);
