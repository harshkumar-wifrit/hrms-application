import { z } from "zod";
import {
  JOINING_ACCESS_STATES,
  JOINING_ITEM_STATUSES,
  JOINING_STATUSES,
  ONBOARDING_MATCH_TYPES,
  TASK_OWNER_TYPES,
  TASK_STATUSES,
  joinerListQuerySchema,
  joiningCancelSchema,
  joiningRescheduleSchema,
  joiningItemReturnSchema,
  onboardingArchiveSchema,
  onboardingDraftSchema,
  onboardingPreviewSchema,
  onboardingPublishSchema,
  onboardingSettingsSchema,
  onboardingTemplateCreateSchema,
  onboardingTemplateItemSchema,
  probationEndDateSchema,
  taskCompleteSchema,
  taskListQuerySchema,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, row } from "../../openapi/common.js";

const configureGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "onboarding:configure" };
const manageGuard: RouteGuard = { kind: "tenant", module: "core_hr", permission: "onboarding:manage" };
const sessionGuard: RouteGuard = { kind: "tenant-session" };
const joinerGuard: RouteGuard = { kind: "tenant-session", preJoining: "allow" };

const isoDate = z.string().meta({ format: "date" });

const versionView = row({
  id: z.string(),
  version: z.number().int(),
  status: z.enum(["draft", "published", "superseded"]),
  items: z.array(onboardingTemplateItemSchema),
  changeReason: z.string().nullable(),
  createdBy: z.string(),
  createdAt: isoTimestamp,
  publishedBy: z.string().nullable(),
  publishedAt: isoTimestamp.nullable(),
});
const templateSummary = row({
  id: z.string(),
  name: z.string(),
  matchType: z.enum(ONBOARDING_MATCH_TYPES),
  matchId: z.string().nullable(),
  matchLabel: z.string(),
  publishedVersion: z.number().int().nullable(),
  itemCount: z.number().int(),
  hasDraft: z.boolean(),
  archived: z.boolean(),
});
const templateDetail = templateSummary.extend({ versions: z.array(versionView) });
const named = row({ id: z.string(), name: z.string() });
const templateList = row({
  items: z.array(templateSummary),
  options: row({ entities: z.array(named), departments: z.array(named), designations: z.array(named), roles: z.array(named), users: z.array(named) }),
  joiningFormDays: z.number().int(),
});
const preview = row({
  template: row({ id: z.string(), name: z.string(), version: z.number().int().nullable(), matchLabel: z.string() }).nullable(),
  tasks: z.array(row({ key: z.string(), title: z.string(), ownerLabel: z.string(), dueDate: isoDate, reminderOn: isoDate.nullable() })),
});

const formItem = row({
  key: z.string(),
  label: z.string(),
  kind: z.enum(["section", "document"]),
  status: z.enum(JOINING_ITEM_STATUSES),
  submittedAt: isoTimestamp.nullable(),
  verifiedAt: isoTimestamp.nullable(),
  returnedAt: isoTimestamp.nullable(),
  returnReason: z.string().nullable(),
  hasData: z.boolean(),
  canVerify: z.boolean().optional(),
});
const task = row({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  subject: row({ employeeId: z.string(), name: z.string(), code: z.string() }),
  owner: row({ type: z.enum(TASK_OWNER_TYPES), label: z.string(), fallback: z.boolean() }),
  dueDate: isoDate.nullable(),
  status: z.enum(TASK_STATUSES),
  overdue: z.boolean(),
  completedAt: isoTimestamp.nullable(),
  completedBy: z.string().nullable(),
  note: z.string().nullable(),
  cancelReason: z.string().nullable(),
  sourceType: z.string(),
  link: z.string().nullable(),
  canComplete: z.boolean(),
});
const joiner = row({
  employeeId: z.string(),
  name: z.string(),
  code: z.string(),
  department: z.string().nullable(),
  designation: z.string().nullable(),
  joiningDate: isoDate,
  status: z.enum(JOINING_STATUSES),
  formVerified: z.number().int(),
  formTotal: z.number().int(),
  formSubmitted: z.number().int(),
  tasksDone: z.number().int(),
  tasksTotal: z.number().int(),
  tasksOverdue: z.number().int(),
});
const joinerDetail = row({
  joiner: joiner.extend({ cancelReason: z.string().nullable(), probationEndDate: isoDate.nullable(), probationEndDateManual: z.boolean() }),
  formClosesOn: isoDate,
  items: z.array(formItem),
  bundle: row({ id: z.string(), title: z.string(), templateName: z.string().nullable(), templateVersion: z.number().int().nullable(), tasks: z.array(task) }).nullable(),
  preview: preview.nullable(),
  actions: z.array(z.string()),
  canConfirm: z.boolean(),
  canCancel: z.boolean(),
  canReschedule: z.boolean(),
});
const myJoining = row({
  employee: row({ id: z.string(), name: z.string(), code: z.string() }),
  joiningDate: isoDate,
  status: z.enum(JOINING_STATUSES),
  formClosesOn: isoDate,
  formOpen: z.boolean(),
  items: z.array(formItem),
  values: z.record(z.string(), z.unknown()),
  documentTypes: z.array(row({ id: z.string(), name: z.string(), requiresExpiry: z.boolean() })),
});

const templateId = { id: "The onboarding template's id" };
const employeeId = { employeeId: "The joiner's employee id" };
const itemParams = { ...employeeId, itemKey: "A section key (`personal`, `bank`, …) or `document:<documentTypeId>`" };
const scopeNote = "A joiner outside the caller's `onboarding:manage` scope, or another tenant's, is a 404.";
const tag = "onboarding" as const;

// ─── Templates ───────────────────────────────────────────────────────────────────────────────────

describeRoute({
  method: "get",
  path: "/api/onboarding/templates",
  operationId: "onboarding.listTemplates",
  summary: "Onboarding templates",
  description: "The tenant's onboarding templates (ONB-002), most specific first, with the options the editor needs and the joining-form window.",
  tag,
  guard: configureGuard,
  responses: { 200: { description: "Templates and editor options.", schema: templateList } },
});

describeRoute({
  method: "post",
  path: "/api/onboarding/templates",
  operationId: "onboarding.createTemplate",
  summary: "Create an onboarding template",
  description: "One live template per match target (company-wide, a legal entity, a department or a designation); a second one for the same target is a 409. Starts with an empty draft.",
  tag,
  guard: configureGuard,
  request: { body: onboardingTemplateCreateSchema },
  responses: { 201: { description: "Created.", schema: itemOf(templateDetail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/templates/preview",
  operationId: "onboarding.previewTemplate",
  summary: "Preview the tasks a sample joiner would get",
  description: "Writes nothing. With `templateId`, previews its draft (else its published items); without, resolves the template a joiner with that placement would get.",
  tag,
  guard: configureGuard,
  request: { body: onboardingPreviewSchema, fieldExamples: { "sample.joiningDate": "2026-12-10", templateId: "cqnb0f3w2y8k1m4p7r9t5v6x", items: [] } },
  responses: { 200: { description: "The tasks with owners and due dates.", schema: preview } },
});

describeRoute({
  method: "get",
  path: "/api/onboarding/templates/:id",
  operationId: "onboarding.getTemplate",
  summary: "One onboarding template with its version history",
  tag,
  guard: configureGuard,
  request: { params: templateId },
  responses: { 200: { description: "The template.", schema: itemOf(templateDetail) } },
});

describeRoute({
  method: "put",
  path: "/api/onboarding/templates/:id/draft",
  operationId: "onboarding.saveDraft",
  summary: "Save the template's draft",
  description: "The draft is the only editable version. With none, a new one is started. Roles and named users must exist in this tenant.",
  tag,
  guard: configureGuard,
  request: { params: templateId, body: onboardingDraftSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(templateDetail) } },
  errors: [409],
});

describeRoute({
  method: "delete",
  path: "/api/onboarding/templates/:id/draft",
  operationId: "onboarding.discardDraft",
  summary: "Discard the template's draft",
  tag,
  guard: configureGuard,
  request: { params: templateId },
  responses: { 200: { description: "Discarded.", schema: itemOf(templateDetail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/templates/:id/publish",
  operationId: "onboarding.publishDraft",
  summary: "Publish the draft as the next version",
  description: "The previous version is kept as superseded and never changes; bundles already created keep their own tasks.",
  tag,
  guard: configureGuard,
  request: { params: templateId, body: onboardingPublishSchema },
  responses: { 200: { description: "Published.", schema: itemOf(templateDetail) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/templates/:id/archive",
  operationId: "onboarding.archiveTemplate",
  summary: "Archive a template",
  description: "Takes it out of matching. Its versions and every bundle made from it stay.",
  tag,
  guard: configureGuard,
  request: { params: templateId, body: onboardingArchiveSchema },
  responses: { 200: { description: "Archived.", schema: itemOf(templateDetail) } },
});

describeRoute({
  method: "put",
  path: "/api/onboarding/settings",
  operationId: "onboarding.updateSettings",
  summary: "Set the joining-form window",
  description: "How many days after the joining date the joining form stays open (`joiningFormDays`, ONB-001).",
  tag,
  guard: configureGuard,
  request: { body: onboardingSettingsSchema },
  responses: { 200: { description: "Saved.", schema: row({ joiningFormDays: z.number().int() }) } },
});

// ─── Joinings ────────────────────────────────────────────────────────────────────────────────────

describeRoute({
  method: "get",
  path: "/api/onboarding/joiners",
  operationId: "onboarding.listJoiners",
  summary: "Joiners and their onboarding progress",
  description: "Joinings the caller's `onboarding:manage` scope reaches, with joining-form and task progress.",
  tag,
  guard: manageGuard,
  request: { query: joinerListQuerySchema },
  responses: { 200: { description: "Joiners.", schema: row({ items: z.array(joiner), today: isoDate }) } },
});

describeRoute({
  method: "get",
  path: "/api/onboarding/joiners/:employeeId",
  operationId: "onboarding.getJoiner",
  summary: "One joining",
  description: `Joining-form items with their verification status (never a protected value), the task bundle, and a preview of what confirming would create. ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: employeeId },
  responses: { 200: { description: "The joining.", schema: joinerDetail } },
});

describeRoute({
  method: "post",
  path: "/api/onboarding/joiners/:employeeId/confirm",
  operationId: "onboarding.confirmJoining",
  summary: "Confirm a joining",
  description: `AU-07: creates the onboarding task bundle from the most specific template, owners resolved now, due dates from the joining date, NT-19 to each owner. Idempotent: confirming again returns the same bundle. ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: employeeId },
  responses: { 200: { description: "Confirmed.", schema: joinerDetail } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/joiners/:employeeId/cancel",
  operationId: "onboarding.cancelJoining",
  summary: "Cancel a joining (did not join)",
  description: `Cancels every open task of the joining, withdraws the bank account entered on the form, records an exit event "did not join" on the joining date and disables the login — one transaction. Nothing is deleted. Needs \`employee:write\` on the joiner too. A confirmed joining whose date has come is a person who joined: cancelling it is a 409 (they leave through an exit). ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: employeeId, body: joiningCancelSchema },
  responses: { 200: { description: "Cancelled.", schema: joinerDetail } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/joiners/:employeeId/reschedule",
  operationId: "onboarding.rescheduleJoining",
  summary: "Move a joining date (pending or confirmed, not yet joined)",
  description: `Moves the joining to a new date after today on the same employee, user and login. Allowed while the joining is pending, or confirmed with its date still ahead and day one not yet applied. Records a correcting \`join\` event (events are never edited; the latest recorded join is the joining date), updates \`joinedAt\`, the primary reporting line that started on the old date and the due dates of open tasks (shifted by the same days; completed tasks are untouched). Notifies the joiner and task owners (NT-19-RESCHEDULED). Refused once the person has joined (409: use a job change or an exit), for a cancelled joining, and when employment history is dated before the new date. Needs \`employee:write\` on the joiner too. ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: employeeId, body: joiningRescheduleSchema },
  responses: { 200: { description: "Rescheduled.", schema: joinerDetail } },
  errors: [400, 409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/joiners/:employeeId/items/:itemKey/verify",
  operationId: "onboarding.verifyItem",
  summary: "Verify a submitted joining-form item",
  description: `Bank, identity numbers and dependents also need \`field:bank:write\`, \`field:statutory_id:write\` or \`field:medical:write\`. A bank account entered on the form becomes the primary only now. ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: itemParams },
  responses: { 200: { description: "Verified.", schema: joinerDetail } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/onboarding/joiners/:employeeId/items/:itemKey/return",
  operationId: "onboarding.returnItem",
  summary: "Return a submitted joining-form item with a reason",
  description: `Reopens the joiner's task for the item and notifies them (NT-19-RETURNED; the reason is shown on the form, not in the notice). ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: itemParams, body: joiningItemReturnSchema },
  responses: { 200: { description: "Returned.", schema: joinerDetail } },
  errors: [409],
});

describeRoute({
  method: "put",
  path: "/api/onboarding/joiners/:employeeId/probation",
  operationId: "onboarding.setProbationEndDate",
  summary: "Type or clear the probation end date",
  description: `A typed date is kept over the \`probation_period\` policy on day one; clearing it lets the policy apply again. Needs \`employee:write\` on the joiner too. ${scopeNote}`,
  tag,
  guard: manageGuard,
  request: { params: employeeId, body: probationEndDateSchema },
  responses: { 200: { description: "Saved.", schema: joinerDetail } },
});

// ─── Tasks ───────────────────────────────────────────────────────────────────────────────────────

describeRoute({
  method: "get",
  path: "/api/tasks",
  operationId: "tasks.listMine",
  summary: "My tasks",
  description: "TSK-006: module-generated tasks the caller owns — named, in a role pool they belong to, or their own as a joiner — overdue first. Owning a task opens the task, never the subject's record.",
  tag: "tasks",
  guard: sessionGuard,
  request: { query: taskListQuerySchema },
  responses: { 200: { description: "The caller's tasks.", schema: row({ items: z.array(task), today: isoDate }) } },
});

describeRoute({
  method: "post",
  path: "/api/tasks/:id/complete",
  operationId: "tasks.complete",
  summary: "Complete a task",
  description: "Only an owner of an open task; a pool task leaves every member's list. A joiner's form item closes by submitting it instead (409). Someone else's task is a 404.",
  tag: "tasks",
  guard: sessionGuard,
  request: { params: { id: "The task's id" }, body: taskCompleteSchema },
  responses: { 200: { description: "Done.", schema: itemOf(task) } },
  errors: [409],
});

// ─── The joiner's own joining form ───────────────────────────────────────────────────────────────

const joinerNote = `Open to a joiner before day one (session state ${JOINING_ACCESS_STATES.filter((state) => state !== "cancelled").join(", ")}); the record is always the caller's own.`;

describeRoute({
  method: "get",
  path: "/api/ess/joining",
  operationId: "essJoining.get",
  summary: "My joining form",
  description: `ONB-001. Items with their verification status, the caller's own values (bank and identity numbers masked), and the documents to upload. ${joinerNote}`,
  tag,
  guard: joinerGuard,
  responses: { 200: { description: "The form.", schema: myJoining } },
});

describeRoute({
  method: "put",
  path: "/api/ess/joining/sections/:key",
  operationId: "essJoining.saveSection",
  summary: "Save one section of my joining form",
  description: `Body is that section's spec 34 input. Written by the same writers HR uses (encryption, EMP-006 uniqueness, audit). A bank account stays pending until HR verifies it. 409 once submitted or verified, or after the form closes. ${joinerNote}`,
  tag,
  guard: joinerGuard,
  request: { params: { key: "personal, contact, addresses, education, emergency_contacts, dependents, bank or statutory" }, body: z.record(z.string(), z.unknown()) },
  responses: { 200: { description: "Saved.", schema: myJoining } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/ess/joining/items/:itemKey/submit",
  operationId: "essJoining.submitItem",
  summary: "Send one item for verification",
  tag,
  guard: joinerGuard,
  request: { params: { itemKey: "A section key or `document:<documentTypeId>`" } },
  responses: { 200: { description: "Submitted.", schema: myJoining } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/ess/joining/documents/upload-url",
  operationId: "essJoining.requestUpload",
  summary: "Upload link for one of my joining documents",
  description: `Spec 36's upload, limited to the caller's own mandatory joining documents. ${joinerNote}`,
  tag,
  guard: joinerGuard,
  request: {
    body: z.object({ typeId: z.string(), filename: z.string(), contentType: z.string(), sizeBytes: z.number().int(), expiresOn: z.string().nullish() }),
  },
  responses: { 201: { description: "Upload link.", schema: row({ item: row({ id: z.string(), status: z.string() }), upload: row({ url: z.string() }) }) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/ess/joining/documents/:id/confirm",
  operationId: "essJoining.confirmUpload",
  summary: "Confirm my joining document upload",
  tag,
  guard: joinerGuard,
  request: { params: { id: "The document's id" } },
  responses: { 200: { description: "Confirmed.", schema: itemOf(row({ id: z.string(), status: z.string() })) } },
});

