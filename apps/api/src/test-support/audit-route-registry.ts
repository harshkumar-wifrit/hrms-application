/**
 * Spec 42 audit ledger (PRD §13, §18 "audit log complete for the sensitive actions"). Every mounted mutation route
 * (POST/PUT/PATCH/DELETE) is classified here: AUDITED (names the service that writes the row, the action(s), the
 * record type and an integration test file that asserts the action as a string literal) or EXPLICITLY_EXEMPT (with a
 * reason). A route absent from this list fails `audit-route-registry.test.ts`, and so does an AUDITED entry whose
 * service or test file does not contain the action it claims.
 *
 * `tenant`: "request" — the tenant comes from the verified session (withTenant / withTenantSession);
 * "platform" — a platform-admin route (withPlatformAdmin), audit rows may carry tenantId null or the target tenant;
 * "auth" — a sign-in / account route that resolves its user itself before any session exists.
 * `action` may list alternatives with `|` (one is written depending on the input).
 */
export type AuditRouteReview =
  | { status: "AUDITED"; service: string; action: string; resource: string; tenant: "request" | "platform" | "auth"; test: string }
  | { status: "EXPLICITLY_EXEMPT"; reason: string; prd: string; reviewer: string };

const audited = (
  service: string,
  action: string,
  resource: string,
  test: string,
  tenant: "request" | "platform" | "auth" = "request",
): AuditRouteReview => ({ status: "AUDITED", service, action, resource, tenant, test });

const exempt = (reason: string, prd: string): AuditRouteReview => ({
  status: "EXPLICITLY_EXEMPT",
  reason,
  prd,
  reviewer: "Spec 42 gate review (pending owner sign-off)",
});

const COMPLETENESS = "audit-completeness.int.test.ts";
const ONBOARDING = "onboarding.int.test.ts";
const ONBOARDING_RESCHEDULE = "onboarding-reschedule.int.test.ts";

export const AUDIT_ROUTE_REVIEWS: Record<string, AuditRouteReview> = {
  "POST /api/resignations/mine": audited("resignations/service", "resignation.submit", "Resignation", "resignation.int.test.ts"),
  "POST /api/resignations/mine/:id/withdraw": audited("resignations/service", "resignation.withdrawn", "Resignation", "resignation.int.test.ts"),
  "POST /api/resignations/mine/:id/resubmit": audited("resignations/service", "resignation.resubmit", "Resignation", "resignation.int.test.ts"),
  "POST /api/resignations/managed/:id/acceptance": audited("resignations/service", "resignation.prepare_acceptance", "Resignation", "resignation.int.test.ts"),
  "PUT /api/resignations/employees/:id/notice-override": audited("resignations/service", "employee.notice_override_update", "Employee", "resignation.int.test.ts"),
  // ── Holiday calendars (spec 48) ──
  "POST /api/holidays/calendars": audited("holidays/calendar-service", "holiday.calendar.created", "HolidayCalendar", "holidays-routes.int.test.ts"),
  "PATCH /api/holidays/calendars/:id": audited("holidays/calendar-service", "holiday.calendar.updated", "HolidayCalendar", "holidays-routes.int.test.ts"),
  "POST /api/holidays/calendars/:id/publish": audited("holidays/calendar-service", "holiday.calendar.published", "HolidayCalendar", "holidays-routes.int.test.ts"),
  "POST /api/holidays/calendars/:id/copy": audited("holidays/calendar-service", "holiday.calendar.created", "HolidayCalendar", "holidays-routes.int.test.ts"),
  "POST /api/holidays/calendars/:id/holidays": audited("holidays/calendar-service", "holiday.created", "Holiday", "holidays-routes.int.test.ts"),
  "POST /api/holidays/calendars/:id/assignments": audited("holidays/calendar-service", "holiday.branch.assigned|holiday.default.changed", "HolidayCalendarAssignment", "holidays-routes.int.test.ts"),
  "POST /api/holidays/calendars/:id/import/preview": exempt("Validates an uploaded CSV against the calendar and returns the row errors; writes nothing (the confirm writes holiday.imported).", "LVE-007; spec 48 / spec 41 preview"),
  "POST /api/holidays/calendars/:id/import/confirm": audited("holidays/holiday-import", "holiday.imported", "HolidayCalendar", "holidays-routes.int.test.ts"),
  "PATCH /api/holidays/holidays/:id": audited("holidays/calendar-service", "holiday.updated", "Holiday", "holidays-routes.int.test.ts"),
  "DELETE /api/holidays/holidays/:id": audited("holidays/calendar-service", "holiday.deleted", "Holiday", "holidays-routes.int.test.ts"),
  "PATCH /api/holidays/assignments/:id": audited("holidays/calendar-service", "holiday.branch.unassigned|holiday.default.changed", "HolidayCalendarAssignment", "holidays-routes.int.test.ts"),
  "POST /api/holidays/picks/:id/revoke": audited("holidays/optional-picks", "holiday.optional.revoked", "EmployeeOptionalHoliday", "holidays-routes.int.test.ts"),
  "POST /api/holidays/me/picks": audited("holidays/optional-picks", "holiday.optional.picked", "EmployeeOptionalHoliday", "holidays-routes.int.test.ts"),
  "POST /api/holidays/me/picks/:id/cancel": audited("holidays/optional-picks", "holiday.optional.cancelled", "EmployeeOptionalHoliday", "holidays-routes.int.test.ts"),
  // ── Authentication and sessions (spec 31) ──
  "POST /api/auth/login": audited("auth/sign-in", "auth.login|auth.login_failed|auth.lockout", "User", "auth-hardening.int.test.ts", "auth"),
  "POST /api/auth/refresh": audited("auth/service", "auth.refresh_reuse", "User", "sessions.int.test.ts", "auth"),
  "POST /api/auth/logout": exempt("Ends the caller's own session only; no record changes besides revoking the caller's refresh-token family.", "PRD §13 session management; spec 31"),
  "POST /api/auth/forgot-password": audited("auth/service", "auth.password_reset_request", "User", "auth-hardening.int.test.ts", "auth"),
  "POST /api/auth/reset-password": audited("auth/service", "auth.password_reset", "User", "auth-hardening.int.test.ts", "auth"),
  "POST /api/auth/accept-invite": audited("auth/service", "auth.invite_accept", "User", "auth-hardening.int.test.ts", "auth"),
  "POST /api/auth/change-password": audited("auth/service", "auth.password_change", "User", "auth-hardening.int.test.ts", "auth"),
  "DELETE /api/auth/sessions": audited("auth/service", "session.revoke", "User", "auth-hardening.int.test.ts", "auth"),
  "DELETE /api/auth/sessions/:id": audited("auth/service", "session.revoke", "User", "auth-hardening.int.test.ts", "auth"),
  // ── MFA (spec 32) ──
  "POST /api/auth/mfa/verify": audited("auth/mfa-service", "auth.mfa_verified|auth.mfa_failed", "User", "mfa.int.test.ts", "auth"),
  "POST /api/auth/mfa/setup": exempt(
    "Generates an unconfirmed TOTP secret only; the factor is not active until /mfa/confirm, which writes mfa.enable.",
    "PRD AUTH MFA; spec 32",
  ),
  "POST /api/auth/mfa/confirm": audited("auth/mfa-service", "mfa.enable", "User", "mfa.int.test.ts", "auth"),
  "POST /api/auth/mfa/disable": audited("auth/mfa-service", "mfa.disable", "User", "mfa.int.test.ts", "auth"),
  "POST /api/auth/mfa/recovery-codes": audited("auth/mfa-service", "mfa.recovery_regenerate", "User", "mfa.int.test.ts", "auth"),
  "POST /api/settings/users/:id/mfa/reset": audited("settings/mfa-admin-service", "mfa.reset", "User", "mfa.int.test.ts"),
  "POST /api/platform-admins/:id/mfa/reset": audited("platform-admins/service", "mfa.reset", "User", "mfa.int.test.ts", "platform"),
  // ── Platform administration ──
  "POST /api/tenants": audited("tenants/service", "tenant.create", "Tenant", COMPLETENESS, "platform"),
  "PATCH /api/tenants/:id/modules/:moduleCode/toggle": audited("tenants/service", "tenant_module.toggle", "TenantModule", "audit.int.test.ts", "platform"),
  "PATCH /api/tenants/:id/modules/:moduleCode": audited("tenants/service", "tenant_module.update", "TenantModule", COMPLETENESS, "platform"),
  "POST /api/devices": audited("devices/service", "device.register", "Device", COMPLETENESS, "platform"),
  "PATCH /api/devices/:id": audited("devices/service", "device.update|device.reassign", "Device", COMPLETENESS, "platform"),
  "POST /api/jobs/:id/replay": audited("jobs/service", "job.replay", "Job", "jobs.int.test.ts", "platform"),
  "POST /api/jobs/:id/discard": audited("jobs/service", "job.discard", "Job", "jobs.int.test.ts", "platform"),
  // ── Organisation (specs 05, 24) ──
  "POST /api/core-hr/departments": audited("core-hr/org-service", "department.create", "Department", "audit.int.test.ts"),
  "PATCH /api/core-hr/departments/:id": audited("core-hr/org-service", "department.update", "Department", COMPLETENESS),
  "DELETE /api/core-hr/departments/:id": audited("core-hr/org-service", "department.delete", "Department", COMPLETENESS),
  "POST /api/core-hr/designations": audited("core-hr/org-service", "designation.create", "Designation", COMPLETENESS),
  "PATCH /api/core-hr/designations/:id": audited("core-hr/org-service", "designation.update", "Designation", COMPLETENESS),
  "DELETE /api/core-hr/designations/:id": audited("core-hr/org-service", "designation.delete", "Designation", COMPLETENESS),
  "POST /api/core-hr/legal-entities": audited("core-hr/org-structure-service", "legal_entity.create", "LegalEntity", "org-structure.int.test.ts"),
  "PATCH /api/core-hr/legal-entities/:id": audited("core-hr/org-structure-service", "legal_entity.update", "LegalEntity", "org-structure.int.test.ts"),
  "POST /api/core-hr/legal-entities/:id/deactivate": audited("core-hr/org-structure-service", "legal_entity.deactivate", "LegalEntity", "org-structure.int.test.ts"),
  "POST /api/core-hr/legal-entities/:id/reactivate": audited("core-hr/org-structure-service", "legal_entity.reactivate", "LegalEntity", "org-structure.int.test.ts"),
  "POST /api/core-hr/branches": audited("core-hr/org-structure-service", "branch.create", "Branch", "org-structure.int.test.ts"),
  "PATCH /api/core-hr/branches/:id": audited("core-hr/org-structure-service", "branch.update", "Branch", "org-structure.int.test.ts"),
  "POST /api/core-hr/branches/:id/deactivate": audited("core-hr/org-structure-service", "branch.deactivate", "Branch", COMPLETENESS),
  "POST /api/core-hr/branches/:id/reactivate": audited("core-hr/org-structure-service", "branch.reactivate", "Branch", COMPLETENESS),
  "POST /api/core-hr/cost-centres": audited("core-hr/org-structure-service", "cost_centre.create", "CostCentre", "org-structure.int.test.ts"),
  "PATCH /api/core-hr/cost-centres/:id": audited("core-hr/org-structure-service", "cost_centre.update", "CostCentre", "org-structure.int.test.ts"),
  "POST /api/core-hr/cost-centres/:id/deactivate": audited("core-hr/org-structure-service", "cost_centre.deactivate", "CostCentre", "org-structure.int.test.ts"),
  "POST /api/core-hr/cost-centres/:id/reactivate": audited("core-hr/org-structure-service", "cost_centre.reactivate", "CostCentre", COMPLETENESS),
  // ── Employees (specs 06, 34, 35) ──
  "POST /api/core-hr/employees": audited("core-hr/employee-service", "employee.create", "Employee", "employee-record.int.test.ts"),
  "POST /api/core-hr/employees/onboarding": audited("core-hr/employee-onboarding-service", "employee.create|employee.personal_update|employee.disability_update|bank_account.create|statutory_id.create", "Employee", "employee-onboarding.int.test.ts"),
  "PATCH /api/core-hr/employees/:id": audited("core-hr/employee-service", "employee.update", "Employee", COMPLETENESS),
  "POST /api/core-hr/employees/:id/events": audited("core-hr/employment-history-service", "employee.event", "Employee", "employment-history.int.test.ts"),
  "POST /api/core-hr/employees/:id/dotted-lines": audited("core-hr/employment-history-service", "employee.dotted_line_add", "Employee", COMPLETENESS),
  "POST /api/core-hr/employees/:id/dotted-lines/:lineId/end": audited("core-hr/employment-history-service", "employee.dotted_line_end", "Employee", COMPLETENESS),
  "PUT /api/core-hr/employees/:id/personal": audited("core-hr/employee-record-service", "employee.personal_update", "Employee", "employee-record.int.test.ts"),
  "PUT /api/core-hr/employees/:id/education": audited("core-hr/employee-record-service", "employee.education_update", "Employee", COMPLETENESS),
  "PUT /api/core-hr/employees/:id/emergency-contacts": audited("core-hr/employee-record-service", "employee.emergency_contacts_update", "Employee", "employee-record.int.test.ts"),
  "PUT /api/core-hr/employees/:id/dependents": audited("core-hr/employee-record-service", "employee.dependents_update", "Employee", COMPLETENESS),
  // Sensitive: bank details and statutory identifiers (PRD §13).
  "POST /api/core-hr/employees/:id/bank-accounts": audited("core-hr/employee-record-service", "bank_account.create", "Employee", "employee-record.int.test.ts"),
  "PATCH /api/core-hr/employees/:id/bank-accounts/:accountId": audited("core-hr/employee-record-service", "bank_account.update", "Employee", COMPLETENESS),
  "PUT /api/core-hr/employees/:id/statutory-ids/:type": audited("core-hr/employee-record-service", "statutory_id.create|statutory_id.update", "Employee", COMPLETENESS),
  // Sensitive: bulk import (spec 41).
  "POST /api/core-hr/imports": audited("core-hr/import-service", "employee.import.upload", "ImportBatch", COMPLETENESS),
  "POST /api/core-hr/imports/:id/commit": audited("core-hr/import-service", "employee.import.commit", "ImportBatch", COMPLETENESS),
  "DELETE /api/core-hr/imports/:id": audited("core-hr/import-service", "employee.import.cancel", "ImportBatch", COMPLETENESS),
  // ── Documents (spec 36) ──
  "POST /api/documents/types": audited("documents/document-service", "document_type.create", "DocumentType", COMPLETENESS),
  "PATCH /api/documents/types/:id": audited("documents/document-service", "document_type.update|document_type.deactivate|document_type.reactivate", "DocumentType", "documents.int.test.ts"),
  "POST /api/documents/upload-url": audited("documents/document-service", "document.upload", "Document", COMPLETENESS),
  "POST /api/documents/:id/confirm": audited("documents/document-service", "document.confirm", "Document", COMPLETENESS),
  "POST /api/documents/:id/remove": audited("documents/document-service", "document.remove", "Document", "documents.int.test.ts"),
  // ── Settings: company, users, security ──
  "PATCH /api/settings/company": audited("settings/company-service", "company.update", "Tenant", COMPLETENESS),
  "POST /api/settings/users": audited("settings/user-service", "user.invite", "User", "auth-hardening.int.test.ts"),
  "PATCH /api/settings/users/:id/role": audited("settings/user-service", "user.role_change", "User", COMPLETENESS),
  "POST /api/settings/users/:id/disable": audited("settings/user-service", "user.disable", "User", COMPLETENESS),
  "POST /api/settings/users/:id/resend-invite": audited("settings/user-service", "auth.invite_resend", "User", "auth-hardening.int.test.ts"),
  "DELETE /api/settings/users/:id/sessions": audited("settings/user-service", "session.revoke", "User", "auth-hardening.int.test.ts"),
  "PUT /api/settings/security-policy": audited("settings/security-service", "company.security_policy_update", "Tenant", "auth-hardening.int.test.ts"),
  // ── Roles and access (spec 25, 26) ──
  "POST /api/settings/roles/:roleId/clone": audited("settings/role-service", "role.clone", "RoleDefinition", "role-admin.int.test.ts"),
  "PATCH /api/settings/roles/:roleId/grants": audited("settings/role-service", "role.update_grants", "RoleDefinition", "role-admin.int.test.ts"),
  "PATCH /api/settings/roles/:roleId/mfa": audited("settings/role-service", "role.require_mfa|role.unrequire_mfa", "RoleDefinition", "mfa.int.test.ts"),
  "POST /api/settings/roles/:roleId/deactivate": audited("settings/role-service", "role.deactivate", "RoleDefinition", "role-admin.int.test.ts"),
  "POST /api/settings/roles/:roleId/reactivate": audited("settings/role-service", "role.reactivate", "RoleDefinition", "role-admin.int.test.ts"),
  "POST /api/settings/users/:id/roles": audited("settings/role-service", "user_role.assign", "User", "role-admin.int.test.ts"),
  "POST /api/settings/users/:id/roles/:userRoleId/revoke": audited("settings/role-service", "user_role.revoke", "User", "role-admin.int.test.ts"),
  "POST /api/settings/access-review/:userRoleId/confirm": audited("settings/access-review-service", "access_review.confirm", "UserRole", "role-admin.int.test.ts"),
  "POST /api/settings/access-review/:userRoleId/revoke": audited("settings/role-service", "user_role.revoke", "User", "role-admin.int.test.ts"),
  // ── Policies (spec 33) ──
  "POST /api/settings/policies/:type/drafts": audited("settings/policy-service", "policy.draft_create", "PolicyVersion", "policy.int.test.ts"),
  "PATCH /api/settings/policies/versions/:id": audited("settings/policy-service", "policy.draft_update", "PolicyVersion", "policy.int.test.ts"),
  "DELETE /api/settings/policies/versions/:id": audited("settings/policy-service", "policy.discard", "PolicyVersion", "policy.int.test.ts"),
  "POST /api/settings/policies/versions/:id/publish": audited("settings/policy-service", "policy.publish", "PolicyVersion", "policy.int.test.ts"),
  "POST /api/settings/policies/:type/preview": exempt("Calculates a preview of a draft without persisting anything.", "PRD §8 policy versioning; spec 33"),
  // ── Notifications (spec 30) ──
  "POST /api/settings/notification-deliveries/:id/retry": audited("notifications/delivery-service", "notification_delivery.retry", "NotificationDelivery", "notifications.int.test.ts"),
  "PUT /api/settings/notification-settings": audited("notifications/settings-service", "notification_settings.update", "Tenant", "notifications-v2.int.test.ts"),
  "PUT /api/settings/notification-templates/:type/:channel": audited("notifications/template-service", "notification_template.update", "NotificationTemplateOverride", "notifications.int.test.ts"),
  "DELETE /api/settings/notification-templates/:type/:channel": audited("notifications/template-service", "notification_template.reset", "NotificationTemplateOverride", "notifications.int.test.ts"),
  "POST /api/notifications/read-all": exempt("Marks the caller's own in-app notices read; personal inbox state, no business record changes.", "PRD NT inbox; spec 30"),
  "POST /api/notifications/:id/read": exempt("Marks one of the caller's own in-app notices read; personal inbox state.", "PRD NT inbox; spec 30"),
  // Only the refused attempt to switch off a mandatory category is audited; an ordinary personal preference change is not.
  "PATCH /api/notifications/preferences": audited("notifications/preference-service", "notification_preference.refused", "NotificationPreference", "notifications.int.test.ts"),
  // ── Approvals (specs 37–39) ──
  "POST /api/approvals/bulk-approve": audited("lib/approvals/engine", "approval.approve", "ApprovalRequest", "approvals.int.test.ts"),
  "POST /api/approvals/:id/approve": audited("lib/approvals/engine", "approval.approve", "ApprovalRequest", "approvals.int.test.ts"),
  "POST /api/approvals/:id/reject": audited("lib/approvals/engine", "approval.reject", "ApprovalRequest", "profile-change.int.test.ts"),
  "POST /api/approvals/:id/send-back": audited("lib/approvals/engine", "approval.send_back", "ApprovalRequest", COMPLETENESS),
  "POST /api/approvals/:id/withdraw": audited("lib/approvals/engine", "approval.withdraw", "ApprovalRequest", COMPLETENESS),
  "POST /api/approvals/:id/reassign": audited("lib/approvals/engine", "approval.reassign", "ApprovalRequest", "approval-delegation.int.test.ts"),
  "POST /api/approvals/chains/:type/draft": audited("approvals/chain-service", "approval_chain.draft_save", "ApprovalChain", COMPLETENESS),
  "POST /api/approvals/chains/:type/publish": audited("lib/approvals/chains", "approval_chain.publish", "ApprovalChain", "approval-chains.int.test.ts"),
  "POST /api/approvals/chains/:type/rollback": audited("approvals/chain-service", "approval_chain.rollback", "ApprovalChain", COMPLETENESS),
  "POST /api/approvals/chains/:type/preview": exempt("Resolves approvers for a draft chain without persisting anything.", "PRD WF; spec 39"),
  "POST /api/approvals/delegations": audited("lib/approvals/delegation", "delegation.create", "Delegation", "approval-delegation.int.test.ts"),
  "POST /api/approvals/delegations/:id/revoke": audited("lib/approvals/delegation", "delegation.revoke", "Delegation", "approval-delegation.int.test.ts"),
  // ── Employee self-service (spec 40) ──
  "POST /api/self-service/profile-changes": audited("self-service/profile-change-service", "profile_change.submit", "ProfileChange", COMPLETENESS),
  "POST /api/self-service/profile-changes/:id/resubmit": audited("self-service/profile-change-service", "profile_change.resubmit", "ProfileChange", COMPLETENESS),
  "PATCH /api/self-service/phone": audited("self-service/profile-change-service", "employee.phone_self_update", "Employee", "profile-change.int.test.ts"),
  // Spec 46 — onboarding templates, joinings, module tasks and the joiner's own joining form.
  "POST /api/onboarding/templates": audited("onboarding/template-service", "onboarding_template.create", "OnboardingTemplate", ONBOARDING),
  "POST /api/onboarding/templates/preview": exempt("Calculates the tasks a sample joiner would get without persisting anything.", "ONB-002; spec 46"),
  "PUT /api/onboarding/templates/:id/draft": audited("onboarding/template-service", "onboarding_template.draft_save", "OnboardingTemplate", ONBOARDING),
  "DELETE /api/onboarding/templates/:id/draft": audited("onboarding/template-service", "onboarding_template.draft_discard", "OnboardingTemplate", ONBOARDING),
  "POST /api/onboarding/templates/:id/publish": audited("onboarding/template-service", "onboarding_template.publish", "OnboardingTemplate", ONBOARDING),
  "POST /api/onboarding/templates/:id/archive": audited("onboarding/template-service", "onboarding_template.archive", "OnboardingTemplate", ONBOARDING),
  "PUT /api/onboarding/settings": audited("onboarding/template-service", "tenant.joining_form_days_update", "Tenant", ONBOARDING),
  "POST /api/onboarding/joiners/:employeeId/confirm": audited("onboarding/joining-service", "joining.confirm", "Employee", ONBOARDING),
  "POST /api/onboarding/joiners/:employeeId/cancel": audited("onboarding/joining-service", "joining.cancel", "Employee", ONBOARDING),
  "POST /api/onboarding/joiners/:employeeId/reschedule": audited("onboarding/joining-service", "joining.reschedule", "Employee", ONBOARDING_RESCHEDULE),
  "POST /api/onboarding/joiners/:employeeId/items/:itemKey/verify": audited("onboarding/joining-service", "joining.item_verify", "Employee", ONBOARDING),
  "POST /api/onboarding/joiners/:employeeId/items/:itemKey/return": audited("onboarding/joining-service", "joining.item_return", "Employee", ONBOARDING),
  "PUT /api/onboarding/joiners/:employeeId/probation": audited("onboarding/joining-service", "employee.probation_set", "Employee", ONBOARDING),
  "POST /api/tasks/:id/complete": audited("onboarding/task-service", "task.complete", "Task", ONBOARDING),
  "PUT /api/ess/joining/sections/:key": audited(
    "core-hr/employee-record-service",
    "employee.personal_update|employee.education_update|employee.emergency_contacts_update|employee.dependents_update|bank_account.pending_create|bank_account.pending_update|statutory_id.create|statutory_id.update",
    "Employee",
    ONBOARDING,
  ),
  "POST /api/ess/joining/items/:itemKey/submit": audited("onboarding/joining-form-service", "joining.item_submit", "Employee", ONBOARDING),
  "POST /api/ess/joining/documents/upload-url": audited("documents/document-service", "document.upload", "Document", ONBOARDING),
  "POST /api/ess/joining/documents/:id/confirm": audited("documents/document-service", "document.confirm", "Document", ONBOARDING),
};

/** Where each `service` above lives (relative to apps/api/src), so the test can check it really writes the action. */
export const AUDIT_SERVICE_FILES: Record<string, string> = {
  "resignations/service": "modules/resignations/service.ts",
  "holidays/calendar-service": "modules/holidays/calendar-service.ts",
  "holidays/holiday-import": "modules/holidays/holiday-import.ts",
  "holidays/optional-picks": "modules/holidays/optional-picks.ts",
  "auth/sign-in": "modules/auth/sign-in.ts",
  "core-hr/employee-onboarding-service": "modules/core-hr/employee-onboarding-service.ts",
  "auth/service": "modules/auth/service.ts",
  "auth/mfa-service": "modules/auth/mfa-service.ts",
  "settings/mfa-admin-service": "modules/settings/mfa-admin-service.ts",
  "platform-admins/service": "modules/platform-admins/service.ts",
  "tenants/service": "modules/tenants/service.ts",
  "devices/service": "modules/devices/service.ts",
  "jobs/service": "modules/jobs/service.ts",
  "core-hr/org-service": "modules/core-hr/org-service.ts",
  "core-hr/org-structure-service": "modules/core-hr/org-structure-service.ts",
  "core-hr/employee-service": "modules/core-hr/employee-service.ts",
  "core-hr/employment-history-service": "modules/core-hr/employment-history-service.ts",
  "core-hr/employee-record-service": "modules/core-hr/employee-record-service.ts",
  "core-hr/import-service": "modules/core-hr/import-service.ts",
  "documents/document-service": "modules/documents/document-service.ts",
  "settings/company-service": "modules/settings/company-service.ts",
  "settings/user-service": "modules/settings/user-service.ts",
  "settings/security-service": "modules/settings/security-service.ts",
  "settings/role-service": "modules/settings/role-service.ts",
  "settings/access-review-service": "modules/settings/access-review-service.ts",
  "settings/policy-service": "modules/settings/policy-service.ts",
  "notifications/delivery-service": "modules/notifications/delivery-service.ts",
  "notifications/template-service": "modules/notifications/template-service.ts",
  "notifications/preference-service": "modules/notifications/preference-service.ts",
  "notifications/settings-service": "modules/notifications/settings-service.ts",
  "lib/approvals/engine": "lib/approvals/engine.ts",
  "lib/approvals/chains": "lib/approvals/chains.ts",
  "lib/approvals/delegation": "lib/approvals/delegation.ts",
  "approvals/chain-service": "modules/approvals/chain-service.ts",
  "self-service/profile-change-service": "modules/self-service/profile-change-service.ts",
  "onboarding/template-service": "modules/onboarding/template-service.ts",
  "onboarding/joining-service": "modules/onboarding/joining-service.ts",
  "onboarding/joining-form-service": "modules/onboarding/joining-form-service.ts",
  "onboarding/task-service": "modules/onboarding/task-service.ts",
};
