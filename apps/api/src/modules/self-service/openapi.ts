import { z } from "zod";
import { PROFILE_CHANGE_KINDS, PROFILE_CHANGE_STATUSES, profileChangeInputSchema, selfServicePhoneSchema, STATUTORY_ID_TYPES } from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, row } from "../../openapi/common.js";

const sessionGuard: RouteGuard = { kind: "tenant-session" };

const line = row({ label: z.string(), from: z.string().nullable(), to: z.string().nullable() });

const item = row({
  id: z.string(),
  kind: z.enum(PROFILE_CHANGE_KINDS),
  label: z.string(),
  statutoryType: z.enum(STATUTORY_ID_TYPES).nullable(),
  status: z.enum(PROFILE_CHANGE_STATUSES),
  requestId: z.string().nullable(),
  lines: z.array(line),
  createdAt: isoTimestamp,
  decidedAt: isoTimestamp.nullable(),
});

const id = { id: "The change request's id" };

const masking =
  "`lines` say what changes, masked: bank and ID numbers show only their last four digits, and an IFSC never shows. The full values are " +
  "stored encrypted until the request closes and are never returned.";

describeRoute({
  method: "patch",
  path: "/api/self-service/phone",
  operationId: "selfService.updateMyPhone",
  summary: "Update my phone number",
  description: "Saves only the caller's own mobile number immediately, for example `+91 98450 12345` or `+44 20 7946 0958`; blank clears it. It needs the same personal write permission (`employee:write`) that edits the rest of the personal section, reaching the caller's own record: without it the answer is a 403, and the number stays as it is. A number with fewer than 7 or more than 15 digits, or with letters, is a 400. Duplicate numbers require an acknowledgement and reason; the change is audited.",
  tag: "self-service",
  guard: sessionGuard,
  request: { body: selfServicePhoneSchema },
  responses: { 204: { description: "Saved." } },
  errors: [400, 409],
});

describeRoute({
  method: "get",
  path: "/api/self-service/profile-changes",
  operationId: "selfService.listProfileChanges",
  summary: "My profile change requests",
  description: `The caller's own requests to change their record (EMP-004), newest first, each with the approval request behind it. ${masking}`,
  tag: "self-service",
  guard: sessionGuard,
  responses: { 200: { description: "The caller's requests.", schema: itemsOf(item) } },
});

describeRoute({
  method: "post",
  path: "/api/self-service/profile-changes",
  operationId: "selfService.submitProfileChange",
  summary: "Ask for a change to my record",
  description:
    "A change to the caller's own bank account, legal name, government ID (PAN, UAN, passport) or address. Nothing changes until the " +
    "`profile_change` approval chain approves it; the change is then applied in the same transaction as the last approval. 409 when one of " +
    "the same kind is already waiting, or when HR has not published a `profile_change` chain. 403 for a login with no employee record. " +
    masking,
  tag: "self-service",
  guard: sessionGuard,
  request: { body: profileChangeInputSchema },
  responses: { 201: { description: "Submitted for approval.", schema: itemOf(item) } },
  errors: [400, 409],
});

describeRoute({
  method: "get",
  path: "/api/self-service/profile-changes/:id",
  operationId: "selfService.getProfileChange",
  summary: "One profile change request",
  description:
    "The requester, or anyone who may see the approval request behind it — its approvers, their delegates on the days a delegation covers, " +
    `HR and auditors. Anyone else, another tenant's user included, gets a 404. ${masking}`,
  tag: "self-service",
  guard: sessionGuard,
  request: { params: id },
  responses: { 200: { description: "The request.", schema: itemOf(item) } },
});

describeRoute({
  method: "post",
  path: "/api/self-service/profile-changes/:id/resubmit",
  operationId: "selfService.resubmitProfileChange",
  summary: "Correct and resubmit",
  description:
    "After an approver sent the request back, the requester corrects the values and the same approval request starts a new round. The kind " +
    "(and the ID type) must match the original. 409 unless the request is sent back.",
  tag: "self-service",
  guard: sessionGuard,
  request: { params: id, body: profileChangeInputSchema },
  responses: { 200: { description: "Resubmitted.", schema: itemOf(item) } },
  errors: [400, 409],
});
