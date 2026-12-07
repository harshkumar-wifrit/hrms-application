import { z } from "zod";
import { describeRoute } from "../../openapi/registry.js";
import { itemOf, itemsOf, row, isoTimestamp } from "../../openapi/common.js";

const session = { kind: "tenant-session" } as const;
const submitGuard = { kind: "tenant", permission: "resignation:submit" } as const;
const manage = { kind: "tenant", module: "core_hr", permission: "resignation:manage" } as const;
// Contract notice overrides: the notice-term authority (`resignation:manage`), not generic `employee:write`.
const noticeAuthority = { kind: "tenant", module: "core_hr", permission: "resignation:manage" } as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const duration = row({ length: z.number().int(), unit: z.enum(["days", "months"]) });
const notice = row({ length: z.number().int(), unit: z.enum(["days", "months"]), source: z.enum(["contract", "policy"]),
  policyVersion: z.number().int().nullable(), shortfallDays: z.number().int() });
const item = row({ id: z.string(), employee: row({ id: z.string(), name: z.string(), code: z.string() }),
  manager: row({ id: z.string(), name: z.string() }).nullable(), category: z.string(), reason: z.string(),
  submittedOn: day, preferredLastWorkingDay: day.nullable(), proposedLastWorkingDay: day, agreedLastWorkingDay: day.nullable(),
  notice, requestedDecision: z.string(), finalDecision: z.string().nullable(), status: z.string(), approvalRequestId: z.string().nullable(),
  createdAt: isoTimestamp });
const calculation = row({ submittedOn: day, proposedLastWorkingDay: day, duration,
  source: row({ kind: z.enum(["contract", "policy"]), policyVersion: z.number().int().nullable() }),
  preferredLastWorkingDay: day.nullable(), shortfallDays: z.number().int() });
const submitBody = z.object({ category: z.enum(["career", "personal", "relocation", "health", "compensation", "other"]),
  reason: z.string().min(1), preferredLastWorkingDay: day.nullable().optional(), requestedDecision: z.enum(["none", "waiver", "buyout"]).optional() });
const acceptance = z.object({ agreedLastWorkingDay: day, adjustmentReason: z.string().nullable().optional(),
  finalDecision: z.enum(["none", "waiver", "buyout", "declined"]) });
const filters = z.object({ legalEntityId: z.string().optional(), branchId: z.string().optional(), departmentId: z.string().optional(),
  month: z.string().optional(), status: z.enum(["open", "accepted"]).optional() });
const override = z.object({ duration: duration.nullable() });
const term = row({ duration: duration.nullable(), source: z.enum(["contract", "policy"]).nullable(), policyVersion: z.number().int().nullable(),
  companyDefault: duration.nullable(), override: duration.nullable() });

describeRoute({ method: "get", path: "/api/resignations/mine", operationId: "resignation.listMine", summary: "My resignations", tag: "resignations", guard: session,
  responses: { 200: { description: "Own historical and open resignations.", schema: itemsOf(item) } } });
describeRoute({ method: "get", path: "/api/resignations/preview", operationId: "resignation.preview", summary: "Preview my notice", tag: "resignations", guard: session,
  request: { query: z.object({ preferredLastWorkingDay: day.optional() }) },
  responses: { 200: { description: "Notice proposal and source.", schema: z.object({ calculation }) } }, errors: [409] });
describeRoute({ method: "post", path: "/api/resignations/mine", operationId: "resignation.submit", summary: "Submit my resignation", tag: "resignations", guard: submitGuard,
  request: { body: submitBody }, responses: { 201: { description: "Submitted to the approval chain.", schema: itemOf(item) } }, errors: [400, 409] });
describeRoute({ method: "get", path: "/api/resignations/mine/:id", operationId: "resignation.getMine", summary: "My resignation", tag: "resignations", guard: session,
  request: { params: { id: "Resignation ID" } }, responses: { 200: { description: "Own resignation.", schema: itemOf(item) } }, errors: [404] });
describeRoute({ method: "post", path: "/api/resignations/mine/:id/withdraw", operationId: "resignation.withdraw", summary: "Withdraw my open resignation", tag: "resignations", guard: session,
  request: { params: { id: "Resignation ID" } }, responses: { 200: { description: "Withdrawn.", schema: itemOf(item) } }, errors: [404, 409] });
describeRoute({ method: "post", path: "/api/resignations/mine/:id/resubmit", operationId: "resignation.resubmit", summary: "Resubmit a returned resignation", tag: "resignations", guard: session,
  request: { params: { id: "Resignation ID" } }, responses: { 200: { description: "Resubmitted.", schema: itemOf(item) } }, errors: [404, 409] });
describeRoute({ method: "get", path: "/api/resignations/approval/:requestId", operationId: "resignation.getForApproval", summary: "Resignation under approval", tag: "resignations", guard: session,
  request: { params: { requestId: "Approval request ID" } }, responses: { 200: { description: "Resignation visible to this approval participant.", schema: itemOf(item) } }, errors: [404] });
describeRoute({ method: "get", path: "/api/resignations/managed", operationId: "resignation.listManaged", summary: "HR exits list", tag: "resignations", guard: manage,
  request: { query: filters }, responses: { 200: { description: "Resignations in the caller's scope.", schema: itemsOf(item) } } });
describeRoute({ method: "get", path: "/api/resignations/managed/:id", operationId: "resignation.getManaged", summary: "Review a resignation", tag: "resignations", guard: manage,
  request: { params: { id: "Resignation ID" } }, responses: { 200: { description: "Resignation in scope.", schema: itemOf(item) } }, errors: [404] });
describeRoute({ method: "post", path: "/api/resignations/managed/:id/acceptance", operationId: "resignation.prepareAcceptance", summary: "Prepare final HR acceptance", tag: "resignations", guard: manage,
  description: "The current final HR approver sets the agreed date and waiver or buyout decision. Approval then occurs through the existing approval endpoint.",
  request: { params: { id: "Resignation ID" }, body: acceptance }, responses: { 200: { description: "Decision details saved.", schema: itemOf(item) } }, errors: [400, 404, 409] });
describeRoute({ method: "get", path: "/api/resignations/mine/notice-term", operationId: "resignation.myNoticeTerm", summary: "My applicable notice term", tag: "resignations", guard: session,
  description: "The caller's own contract notice, read-only: the applicable term, the company default, any contract override and its source.",
  responses: { 200: { description: "Own notice term.", schema: itemOf(term) } }, errors: [409] });
describeRoute({ method: "get", path: "/api/resignations/employees/:id/notice-override",operationId: "resignation.getOverride", summary: "Read an employee's notice override", tag: "resignations", guard: noticeAuthority,
  request: { params: { id: "Employee ID" } }, responses: { 200: { description: "Contract override or null.", schema: itemOf(override) } }, errors: [404] });
describeRoute({ method: "put", path: "/api/resignations/employees/:id/notice-override", operationId: "resignation.updateOverride", summary: "Set an employee's notice override", tag: "resignations", guard: noticeAuthority,
  request: { params: { id: "Employee ID" }, body: override }, responses: { 200: { description: "Override saved and audited.", schema: itemOf(override) } }, errors: [400, 404] });
