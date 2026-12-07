// Organization-wide activity for the owner (decision OWN-1). The owner — the company's initial Super Admin — is told about
// meaningful changes made by anyone else in their company: employees, the organization, policies, shifts and rosters,
// approvals configuration and the employee lifecycle (general, optional); and, as a MANDATORY security notice, roles,
// permissions, individual permissions, user accounts, security settings and applied bank and statutory detail changes
// (OWN-10). Salary changes join the mandatory set when payroll exists.
//
// It hangs off the AUDIT ROW, not off each module: `writeAudit` calls `notifyOwnerOfActivity` after writing the row, inside
// the same transaction. So:
//   - every audited change is covered, including modules written later, by adding its action to RULES below;
//   - a change that rolls back tells nobody, and a retried request tells the owner once (it is one transaction);
//   - bulk runs already write ONE summary audit row (`employee.import.commit`, `roster.assignment.bulk`), so the owner
//     gets one summary notice, not one per row;
//   - delivery is the ordinary `notify()` (in-app row + email delivery job, preferences, quiet hours, digest).
//
// Not sent: for the owner's own actions, for the system's own jobs, for anything not in RULES (reads, sign-ins, drafts,
// single approval steps, an employee's own optional-holiday picks), outside the tenant's own context (platform actions).
// The text names the action, the person who did it and the person or thing affected — never a protected value (account
// numbers, identity numbers, medical details), which only the record itself shows to those allowed to see it.
import type { AuditDiff } from "../audit.js";
import { getTenantContext, type TenantTransactionClient } from "../tenant-scope.js";
import { NotifyError, notify } from "./notify.js";

export const OWNER_ACTIVITY_TYPE = "OWNER-ACTIVITY";
export const OWNER_SECURITY_ACTIVITY_TYPE = "OWNER-SECURITY-ACTIVITY";

type Subject = string | null;
type Rule = {
  /** Exact action names, or a prefix ending in "." for a family. */
  actions: readonly string[];
  activity: string;
  /** One sentence; `subject` is the affected person or thing when known. */
  detail: (subject: Subject, diff: AuditDiff | undefined) => string;
  security?: boolean;
};

const who = (subject: Subject, fallback = "an employee"): string => subject ?? fallback;
const count = (diff: AuditDiff | undefined, key: string): string => String(diff?.[key]?.to ?? "Some");

/** The changes the owner hears about. An action not listed here sends nothing. */
export const RULES: readonly Rule[] = [
  // Employees
  { actions: ["employee.create"], activity: "Employee added", detail: (s) => `${who(s, "A new employee")} was added.` },
  { actions: ["employee.update"], activity: "Employee details changed", detail: (s) => `The record of ${who(s)} was changed.` },
  {
    actions: ["employee.personal_update", "employee.disability_update", "employee.education_update", "employee.emergency_contacts_update", "employee.dependents_update"],
    activity: "Employee personal details changed",
    detail: (s) => `Personal details of ${who(s)} were changed.`,
  },
  { actions: ["employee.phone_self_update"], activity: "Employee contact details changed", detail: (s) => `${who(s, "An employee")} changed their mobile number.` },
  // OWN-10: applied bank and statutory changes are mandatory (security category); the text never carries a number.
  { actions: ["bank_account.create", "bank_account.update"], activity: "Employee bank details updated", detail: (s) => `The bank details of ${who(s)} were updated.`, security: true },
  { actions: ["bank_account.pending_create", "bank_account.pending_update"], activity: "Bank detail change requested", detail: (s) => `A change to the bank details of ${who(s)} is waiting for verification.` },
  { actions: ["statutory_id."], activity: "Employee statutory details updated", detail: (s) => `A statutory identifier of ${who(s)} was added or changed.`, security: true },
  { actions: ["employee.event"], activity: "Employment change recorded", detail: (s) => `A job, department, designation, branch, manager or status change was recorded for ${who(s)}.` },
  { actions: ["employee.dotted_line_add", "employee.dotted_line_end"], activity: "Reporting line changed", detail: (s) => `A dotted reporting line of ${who(s)} was changed.` },
  { actions: ["employee.probation_set", "employee.probation_cleared"], activity: "Probation updated", detail: (s) => `The probation of ${who(s)} was updated.` },
  { actions: ["employee.notice_override_update"], activity: "Notice period changed", detail: (s) => `The contractual notice period of ${who(s)} was changed.` },
  { actions: ["employee.import.commit"], activity: "Employee import completed", detail: (_s, diff) => `${count(diff, "importedRows")} employee rows were imported.` },
  { actions: ["document.upload"], activity: "Employee document added", detail: (s) => `A document was added to the record of ${who(s)}.` },
  { actions: ["document.remove"], activity: "Employee document removed", detail: (s) => `A document was removed from the record of ${who(s)}.` },
  // Employee lifecycle
  { actions: ["joining.open"], activity: "Onboarding started", detail: (s) => `Onboarding started for ${who(s)}.` },
  { actions: ["joining.confirm"], activity: "Onboarding completed", detail: (s) => `The joining of ${who(s)} was confirmed.` },
  { actions: ["joining.cancel", "joining.reschedule"], activity: "Joining changed", detail: (s) => `The joining of ${who(s)} was cancelled or moved.` },
  { actions: ["resignation.submit"], activity: "Resignation submitted", detail: (s) => `${who(s, "An employee")} submitted a resignation.` },
  { actions: ["resignation.accept"], activity: "Resignation accepted", detail: (s) => `The resignation of ${who(s)} was accepted and their exit recorded.` },
  { actions: ["resignation.rejected", "resignation.sent_back", "resignation.withdrawn"], activity: "Resignation decided", detail: (s) => `The resignation of ${who(s)} was rejected, returned or withdrawn.` },
  // Organization
  { actions: ["legal_entity."], activity: "Legal entity changed", detail: (s) => `Legal entity ${who(s, "")} was created or changed.`.replace("  ", " ") },
  { actions: ["branch."], activity: "Branch changed", detail: (s) => `Branch ${who(s, "")} was created or changed.`.replace("  ", " ") },
  { actions: ["department."], activity: "Department changed", detail: (s) => `Department ${who(s, "")} was created, changed or deleted.`.replace("  ", " ") },
  { actions: ["designation."], activity: "Designation changed", detail: (s) => `Designation ${who(s, "")} was created, changed or deleted.`.replace("  ", " ") },
  { actions: ["cost_centre."], activity: "Cost centre changed", detail: () => "A cost centre was created or changed." },
  { actions: ["company.update", "tenant.joining_form_days_update"], activity: "Company settings changed", detail: () => "The company profile or settings were changed." },
  { actions: ["document_type."], activity: "Document types changed", detail: () => "A document type was created or changed." },
  { actions: ["policy.publish"], activity: "Policy published", detail: () => "A new version of a company policy was published." },
  { actions: ["approval_chain.publish", "approval_chain.rollback"], activity: "Approval workflow changed", detail: () => "An approval chain was published or rolled back." },
  { actions: ["onboarding_template.publish", "onboarding_template.archive"], activity: "Onboarding template changed", detail: () => "An onboarding template was published or archived." },
  { actions: ["delegation.create", "delegation.revoke"], activity: "Approval delegation changed", detail: () => "An approval delegation was created or revoked." },
  // Attendance, shifts and holidays
  { actions: ["shift.created", "shift.activated", "shift.deactivated", "shift.version.published"], activity: "Shift changed", detail: () => "A shift was created, changed, activated or deactivated." },
  { actions: ["shift.default."], activity: "Default shift changed", detail: () => "A company or branch default shift was changed." },
  { actions: ["rotation."], activity: "Rotation pattern changed", detail: () => "A rotation pattern was created, changed or removed." },
  { actions: ["roster.assignment.created", "roster.assignment.ended", "roster.assignment.cancelled"], activity: "Shift assignment changed", detail: (s) => `A shift assignment of ${who(s)} was changed.` },
  { actions: ["roster.assignment.bulk"], activity: "Bulk shift assignment completed", detail: (_s, diff) => `${count(diff, "employees")} employees were given a shift assignment in one run.` },
  { actions: ["roster.override."], activity: "Roster override changed", detail: (s) => `A one-day roster override of ${who(s)} was changed.` },
  {
    actions: ["holiday.calendar.", "holiday.branch.", "holiday.default.", "holiday.created", "holiday.updated", "holiday.deleted", "holiday.imported"],
    activity: "Holiday calendar changed",
    detail: () => "A holiday calendar, its holidays or where it applies were changed.",
  },
  { actions: ["leave.approve"], activity: "Leave decided", detail: (s) => `A leave request of ${who(s)} was decided.` },
  // Security: roles, permissions, accounts, security settings (mandatory)
  { actions: ["user.invite"], activity: "User invited", detail: (s) => `${who(s, "A new user")} was invited to sign in.`, security: true },
  { actions: ["user.disable"], activity: "User account disabled", detail: (s) => `The account of ${who(s, "a user")} was disabled.`, security: true },
  { actions: ["user.role_change", "user_role.assign"], activity: "Role given", detail: (s) => `${who(s, "A user")} was given a role.`, security: true },
  { actions: ["user_role.revoke"], activity: "Role removed", detail: (s) => `A role was taken away from ${who(s, "a user")}.`, security: true },
  { actions: ["user_permission."], activity: "Individual permissions changed", detail: (s) => `The individual permissions of ${who(s, "a user")} were changed.`, security: true },
  { actions: ["role.clone"], activity: "Role created", detail: () => "A new role was created.", security: true },
  { actions: ["role.update_grants"], activity: "Role permissions changed", detail: () => "The permissions or scopes of a role were changed.", security: true },
  { actions: ["role.deactivate", "role.reactivate", "role.require_mfa", "role.unrequire_mfa"], activity: "Role changed", detail: () => "A role was deactivated, reactivated, or its two-factor rule changed.", security: true },
  { actions: ["field_grant.create"], activity: "Protected data access granted", detail: (s) => `${who(s, "A user")} was given access to protected employee data.`, security: true },
  { actions: ["mfa.reset"], activity: "Two-factor sign-in reset", detail: (s) => `The two-factor sign-in of ${who(s, "a user")} was reset.`, security: true },
  { actions: ["session.revoke"], activity: "User signed out", detail: (s) => `${who(s, "A user")} was signed out of their sessions.`, security: true },
  { actions: ["company.security_policy_update"], activity: "Security settings changed", detail: () => "The company's sign-in security settings were changed.", security: true },
  { actions: ["access_review.confirm"], activity: "Access review confirmed", detail: () => "An access review item was confirmed.", security: true },
  { actions: ["audit.export", "employee.export"], activity: "Data exported", detail: () => "Company data was exported.", security: true },
  { actions: ["sensitive.denied"], activity: "Protected data refused", detail: () => "Someone was refused access to protected employee data.", security: true },
  { actions: ["auth.lockout"], activity: "Account locked", detail: (s) => `The account of ${who(s, "a user")} was locked after repeated failed sign-ins.`, security: true },
];

const matches = (rule: Rule, action: string): boolean =>
  rule.actions.some((pattern) => (pattern.endsWith(".") ? action.startsWith(pattern) : action === pattern));

export const ruleFor = (action: string): Rule | null => RULES.find((rule) => matches(rule, action)) ?? null;

type ActivityParams = { tenantId: string | null; actorUserId: string; action: string; recordType: string; recordId: string; diff?: AuditDiff };

type Client = Pick<TenantTransactionClient, "tenant" | "user" | "employee" | "resignation" | "document" | "employeeJoining">;

const isTenantClient = (tx: unknown): tx is TenantTransactionClient =>
  typeof tx === "object" && tx !== null && "tenant" in tx && "notification" in tx && "user" in tx;

const userLabel = async (db: Client, id: string): Promise<string | null> => {
  const user = await db.user.findUnique({ where: { id }, select: { name: true, email: true, employee: { select: { name: true } } } });
  return user ? (user.employee?.name ?? user.name ?? user.email) : null;
};

const employeeName = async (db: Client, id: string | null | undefined): Promise<string | null> =>
  id ? ((await db.employee.findUnique({ where: { id }, select: { name: true } }))?.name ?? null) : null;

/** The person or thing the row is about, by name, when it can be read. Never a value of the change itself. */
const subjectOf = async (db: Client, params: ActivityParams): Promise<{ name: string | null; employeeId: string | null }> => {
  switch (params.recordType) {
    case "Employee":
      return { name: await employeeName(db, params.recordId), employeeId: params.recordId };
    case "User":
      return { name: await userLabel(db, params.recordId), employeeId: null };
    case "Resignation": {
      const row = await db.resignation.findUnique({ where: { id: params.recordId }, select: { employeeId: true } });
      return { name: await employeeName(db, row?.employeeId), employeeId: row?.employeeId ?? null };
    }
    case "Document": {
      const row = await db.document.findUnique({ where: { id: params.recordId }, select: { employeeId: true } });
      return { name: await employeeName(db, row?.employeeId), employeeId: row?.employeeId ?? null };
    }
    case "EmployeeJoining": {
      const row = await db.employeeJoining.findUnique({ where: { id: params.recordId }, select: { employeeId: true } });
      return { name: await employeeName(db, row?.employeeId), employeeId: row?.employeeId ?? null };
    }
    default: {
      // Org units carry a name in the diff (create/update); nothing else is guessed.
      const name = params.diff?.name?.to ?? params.diff?.name?.from;
      return { name: typeof name === "string" ? name : null, employeeId: null };
    }
  }
};

const linkFor = (rule: Rule, params: ActivityParams, employeeId: string | null): string => {
  if (employeeId) return `/core-hr/employees/${employeeId}`;
  if (rule.security) return "/settings?tab=users";
  return "/settings?tab=audit";
};

/**
 * Tells the owner about one audited change, inside its transaction. Called by `writeAudit` for every row; returns
 * without a query for anything it does not cover. A programming error in the notice itself (an unknown variable) is
 * logged rather than failing the change it reports.
 */
export const notifyOwnerOfActivity = async (tx: unknown, params: ActivityParams): Promise<void> => {
  if (!params.tenantId || params.actorUserId === "system") return;
  const context = getTenantContext();
  if (!context || context.tenantId !== params.tenantId || !isTenantClient(tx)) return;
  const rule = ruleFor(params.action);
  if (!rule) return;

  const tenant = await tx.tenant.findUnique({ where: { id: params.tenantId }, select: { ownerUserId: true } });
  const ownerId = tenant?.ownerUserId;
  if (!ownerId || ownerId === params.actorUserId) return;
  // Signing someone out is only news when it was done TO them by someone else.
  if (params.action === "session.revoke" && params.recordId === params.actorUserId) return;

  const subject = await subjectOf(tx, params);
  const actorName = (await userLabel(tx, params.actorUserId)) ?? "Someone";
  try {
    await notify(tx, {
      tenantId: params.tenantId,
      type: rule.security ? OWNER_SECURITY_ACTIVITY_TYPE : OWNER_ACTIVITY_TYPE,
      recipients: [ownerId],
      data: { activity: rule.activity, detail: rule.detail(subject.name, params.diff), actorName },
      link: linkFor(rule, params, subject.employeeId),
    });
  } catch (err) {
    if (!(err instanceof NotifyError)) throw err;
    console.error(`[owner-activity] ${params.action}: ${err.message}`);
  }
};
