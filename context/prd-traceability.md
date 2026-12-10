# PRD Traceability

Source: [hrms-prd.md](prd/hrms-prd.md) (Oct 12, 2026, @ADITYA). One row per requirement ID. **Update this file in the same commit as the spec that changes a status.**

**Totals:** 41 Done · 26 Partial · 158 Not started (225 IDs) — checked by `node scripts/verify-traceability.mjs` (every Done row cites an existing test file that names its ID; the totals match the rows). Last reconciled 2026-12-08 (Spec 51 local implementation, uncommitted: ATT-001 Not started → Partial. Spec 50 local implementation, uncommitted: ATT-002 and ATT-006 Not started → Partial; the evaluator and policy configuration are implemented, while live punch capture/processing remains in later specs). Earlier: 2026-12-07 Spec 49 local implementation, uncommitted: ATT-003 Not started → Partial. 2026-12-04 Spec 48 local implementation, owner-approved 2026-12-04, uncommitted: LVE-007 Not started → Partial — floating holidays remain spec 57. 2026-12-03 Spec 45 local implementation: NTF-001 Partial → Done, NTF-003 Not started → Done, pending the Phase 1 gate; Spec 46 local implementation: ONB-001, ONB-002, AU-07, TSK-006, NT-19 Not started → Partial, owner approvals pending; TSK-001 no longer "planned 46" (G-40).

**Spec 50 verification (2026-12-08): End Policy impact integration 7/7 passed (`end-policy-impact.int.test.ts`); full integration suite 2,396 passed, 0 failing; the attendance-period cross-scope and timeline tests pass. The gap-end branch of End Policy impact is not reachable under the current no-overlap rule and stays untested. Spec 50 timeline pass (2026-12-08, local, now verified by the run above):** PLT-007 and AC-03 keep their status. Cycle start-day changes are now implemented as a derived transition (`packages/shared/src/attendance-period.ts`, `attendancePeriodOnTimeline`) with a database history guard (`20261212100000_policy_history_guard`). No automated test has run for these changes; manual review and the automated stage are pending. See `context/spec-50-progress.md`.

**Spec 44 (2026-12-02):** every ID named in a Phase 2 spec's `Implements:` line (specs 45–76, 69 IDs) now cites its planned spec in the Spec column; statuses unchanged. The pilot intake may still move IDs between Phase 2 specs (`phase-2-policy-coverage.md` §7).

**Status:** Done · Partial · Not started · Deferred (needs sign-off) · Conflict (PRD contradicts an existing decision; see `decisions-made.md`)
**Spec** = our `context/features/NN-*.md`. **Test** = the test file that proves it (every requirement needs one — PRD §17).

## Platform foundation (Q)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| PLT-001 | Organization setup with legal entities, branches, departments, designations and cost centres; each employee be | P0 | Done | 24 (+ 11); planned 72 | apps/api/src/integration/org-structure.int.test.ts | Legal entities, branches, cost centres (spec 24) beside departments & designations (spec 11); `Employee.legalEntityId` is required, so every employee has exactly one. Since spec 35 the assignment is effective-dated: transfers are `EmploymentEvent`s and the columns are the current projection |
| PLT-002 | Email and password login with strong-password policy; optional TOTP or OTP multi-factor; MFA mandatory for Super Admin and Payroll Admin | P0 | Done (TOTP; OTP waits for NTF-004) | 31 (password part), 32 (MFA); planned 75 | apps/api/src/integration/auth-hardening.int.test.ts, mfa.int.test.ts, sessions.int.test.ts, apps/api/src/lib/mfa/*.test.ts, password-policy.test.ts, password-check.test.ts | Spec 31: 12-character minimum (72-byte max), own-email/name/common-password rules, breached-password check (HIBP, fail-open default), five-failure lockout with a tenant-set period, lock email and `auth.lockout`. Spec 32: TOTP (otplib) with encrypted secret, single-use steps, ±1 step drift, ten hashed recovery codes, a signed 5-minute `mfa_challenge` (five wrong codes void it and count toward the lock), mandatory for `super_admin`, `payroll_admin`, copies of them and `platform_admin` by a restricted session (`403 MFA_ENROLLMENT_REQUIRED`) read from the live role set, tenant-added `requiresMfa` roles, admin reset with a required reason. SMS/WhatsApp OTP is NTF-004 (P2) |
| PLT-003 | Session management: configurable idle timeout (default 30 minutes), list and revoke active sessions | P0 | Done | 31 | apps/api/src/integration/auth-hardening.int.test.ts, sessions.int.test.ts | Tenant-set idle timeout (default 30 min, ~15 min granularity), session list with "this device", revoke one or all, admin revoke of another user's sessions (audited), Settings → Security |
| PLT-004 | Role-based access control with role templates and data scopes (all, entity, branch, department, reporting chai | P0 | Done | 25, 26, 26a (+ 05), fix 09 | apps/api/src/integration/roles.int.test.ts, role-admin.int.test.ts, permissions.int.test.ts, sessions.int.test.ts, role-change-authority.int.test.ts | Spec 25: 13 templates as per-tenant data, scopes all/entity/branch/department/team/self, multi-role union, scope targets validated on assignment, applied on the next request. Spec 26: clone, edit and deactivate roles with a diff summary, multi-role assignment, segregation-of-duties checks across all of a person's roles (PRD §7 rules 2, 5, 8), a required reason on every change (rule 6), the access review (rule 7), the last Super Admin protected. Spec 26a: the web now gates menus, pages and the landing page on the same granted permissions the API reads (`/me`'s new `permissions` field), not the four-value primary role, so a scoped role (Organization Admin, Auditor, a department-limited HR Executive) sees what it may actually do. Field-level permissions are spec 27. Fix 09 (P0 security): the main-role change, the invite and disable on Settings → Users now need the same role-administration authority as assign and revoke (`role:assign`, plus `role:manage` for a role that manages roles), read from live grants inside the role-administration lock. Disable protects the last active Super Admin, and an invited login no longer counts as one |
| RBAC-OVR-1 | PRD amendment to §7 rule 8: individual user permission overrides (Inherit / Allow / Deny per user and permission) | P0 | Partial | 78 | apps/api/src/integration/user-permissions.int.test.ts, lib/access/override-policy.test.ts, lib/access/rbac-overrides.test.ts, modules/settings/user-permission-service.test.ts, lib/mfa/enforcement.test.ts | Amendment record `context/prd/amendments/RBAC-OVR-1-individual-user-permissions.md`; owner-approved 2026-12-06 (D-78-1 to D-78-6). **P0 implemented and locally verified 2026-12-07, uncommitted:** table + RLS + append-only trigger (migrations 20261206100000, 20261206100100) and the employee-link guard (20261207100000, decision 78-7), applied to the local dev DB only; resolution in `buildAccess`/`loadAccess`; eligibility policy; escalation/self/protected-admin/MFA guards; API + OpenAPI; SoD extension; open-approval 409; role-change revalidation with `revokedOverrides`; access review of every active override; in-app notice; drawer. Local results: unit 1,655 + 240 pass; `user-permissions.int.test.ts` 20/20; full integration suite green for Spec 78 (5 failures belong to the uncommitted mobile-number and holiday-import changes); build passes. Owner manual testing reported completed 2026-12-07. **Stays Partial until:** PRD-author sign-off on RBAC-OVR-1, owner confirmation of 78-7 to 78-10, the Neon integration run, and commit. See spec 78 §24. |
| OWN-1 | PRD amendment: the organization owner is the initial Super Admin, is not an employee, holds complete authority within the company, cannot be changed by delegated administrators, and is notified of organizational activity | P0 | Partial | OWN-1 (amendment, no numbered spec) | apps/api/src/integration/organization-owner.int.test.ts, lib/access/ownership.test.ts, lib/notify/owner-activity.test.ts, lib/notify/notify.test.ts, integration/org-structure.int.test.ts (PLT-001), integration/mfa.int.test.ts (owner MFA), apps/web/src/lib/nav-config.test.ts, apps/web/src/lib/requests-views.test.ts | Amendment record `context/prd/amendments/OWN-1-organization-owner.md`; decisions OWN-1…OWN-20 in `decisions-made.md` (OWN-16 revised: owner factor replaced, never turned off; OWN-18 reporting-manager display; OWN-19 employee-only message; OWN-20 job runner stop). **Implemented and locally verified 2026-12-07, uncommitted:** migration 20261209100000 (`Tenant.ownerUserId`, `Tenant.legacyOwnerEmployeeId`, ownership and owner-link triggers, legacy data step), rehearsed on a backup copy and applied to the local dev DB only; owner authority in `buildAccess`; owner account protection; workforce exclusion; owner self-service exclusion; owner notifications via `writeAudit`; PLT-004 gaps in notice override, exit terms and documents closed. OWN-9 and OWN-10 decided by the product owner 2026-12-07; `/requests` owner inbox (OWN-14); mandatory bank/statutory notices (OWN-15). **Stays Partial until:** PRD-author sign-off of the amendment, the Neon integration run, and commit. |
| PLT-005 | Field-level protection: salary, bank, identity numbers masked unless the role holds the field permission | P0 | Partial | 27 (+ 25) | apps/api/src/integration/tenant-scope.int.test.ts, rls.int.test.ts | Spec 27 builds the mechanism against a test fixture: `field:<group>:{read,write}` permissions for salary/bank/statutory_id/medical/disciplinary; `shapeFields()` (absent not hidden; `masked` scope → last-four); `FieldGrant` (grantable-on-request, audited, required reason); AES-256-GCM envelope encryption + keyed-hash duplicate check; `writeAudit`/log redaction for protected field names. Spec 28 stores `sensitive.read`/`sensitive.denied` and fixed `requireFieldAccess` so the denial survives a caller's rollback. Spec 34 is the first real user: bank accounts, identity numbers and dependents on the employee record, encrypted, absent/masked/full per viewer, the field-write routes refusing with 403 + `sensitive.denied` (employee-record.int.test.ts). Still Partial: salary has no field until payroll, no KMS provider (Q-8), no route or screen grants a `FieldGrant` |
| PLT-006 | Append-only audit log recording actor, action, object, old value, new value, time and source IP; no role may e | P0 | Done | 28 (+ 06, 26) | apps/api/src/integration/audit-v2.int.test.ts, audit.int.test.ts | Spec 28: every row carries ip, user agent, correlation id and source (web/api/job/device/system) from the request context; UPDATE/DELETE/TRUNCATE revoked from both runtime roles and a trigger refuses any row UPDATE/DELETE, owner included (AuditLog and PunchLog); `sensitive.read` (throttled to one per actor/record/group per 10 min) and `sensitive.denied` rows; Settings → Audit moved to `audit:read` (Super Admin, Organization Admin, Auditor) with record type/id, source and IP filters, and a streamed, capped (50,000), audited CSV export (`audit:export`). `TRUST_PROXY_HOPS` must be set and checked against a real row on first deploy |
| PLT-007 | Versioned, effective-dated policy configuration; a change never alters a closed period**[Config]** | P0 | Done | 33; planned 56, 57 | apps/api/src/integration/policy.int.test.ts, lib/policy/*.test.ts | Spec 33: `PolicyVersion` (effective-dated, never edited in place) and `PeriodLock`; a GiST exclusion constraint refuses overlapping published ranges per tenant/type/scope and a trigger stops the application roles changing or deleting a published row; `resolvePolicy(tenantId, type, scope, onDate)` takes the date it computes for (YYYY-MM-DD, never now) and the most specific scope wins (group, branch, entity, company, defaults); publishing refuses any date on or before the end of a closed period, naming it; `policy:configure` (Super Admin, HR Admin). The first real type is `employee_id_format` |
| PLT-008 | Account recovery by single-use, time-limited link; the user and HR are notified | P0 | Done | 31 | apps/api/src/integration/auth-hardening.int.test.ts, apps/api/src/lib/auth/auth-links.test.ts | Single-use hashed links (reset 1 h, invite 7 d), a newer link ends older ones, reset revokes all sessions and notifies the user and HR, the invite link activates the account. Platform admins cannot recover by email yet (todos) |
| PLT-009 | Bulk import and export with a validation preview and a downloadable error file | P1 | Done | 41 | apps/api/src/integration/bulk-import-export.int.test.ts; apps/api/src/integration/import-validation-job.int.test.ts; apps/api/src/integration/import-retention.int.test.ts; apps/api/src/integration/phase1-acceptance.int.test.ts; apps/api/src/modules/core-hr/import-csv.test.ts | Employee and employment-history import: templates; UTF-8/BOM and Windows-1252; 5 MB / 5,000-row limits; encrypted tenant-scoped staging; background validation job (`core-hr.import.validate`); preview; cancel before confirm; all-or-nothing and partial modes; commit as a job (`core-hr.import.commit`) with retries, terminal `failed` and NT-24; downloadable error and reconciliation CSVs (formula-safe); keyed-hash PAN duplicates (in file and against existing employees); staging retention (D1: 30 days abandoned/failed, 7 days committed skipped rows, daily purge job); scoped, audited export of directory columns only. Evidence 2026-12-01: 300-employee acceptance (`phase1-acceptance.int.test.ts`), 5,000-row commit 121–188 s of an 8 min limit (`perf-baseline.md`), export columns/audit and existing-PAN assertions added to `bulk-import-export.int.test.ts`, browser upload → validation → preview → partial commit → results → export on the original project (`spec-42-progress.md`). Retention periods await owner sign-off (D1); they do not change the requirement's status |
| PLT-010 | SSO through SAML or OIDC | P2 | Not started | planned 75 (optional) | |  |

## Approval & workflow engine (R)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| APR-001 | Approval chains defined by request type, with steps resolved from reporting manager, department head, role, am | P0 | Partial | 37 (engine), 39 (configuration screen) | apps/api/src/integration/approvals.int.test.ts, apps/api/src/integration/approval-chains.int.test.ts, apps/api/src/lib/approvals/conditions.test.ts | Spec 37: `ApprovalChain` per request type, versioned (a published version is never edited; a trigger allows only `active → retired`); steps resolve from the reporting manager (any level), the department head, a role or a named user, each with an optional one-field condition (amount, branch, …) and SLA hours; a request copies the chain it started with. Spec 39: HR configures chains without a code release (draft, preview, publish, rollback; in-flight requests keep their snapshot). Still Partial: **location-based steps** are not supported (decisions-made Spec 39 notes) — the condition language is one comparator per step |
| APR-002 | Block self-approval and approval by anyone in the requester's own subordinate line | P0 | Done | 37 | apps/api/src/integration/approvals.int.test.ts | Every candidate approver is checked: not the requester, not in the requester's subordinate line (live reporting lines), not already approving an earlier step of the round, holding `approval:act` that reaches the requester, and no segregation-of-duties conflict across all their roles. Passed-over people are named in the step's note; a step nobody can take goes to HR. Re-checked when a later step is reached |
| APR-003 | Delegation to a substitute for a date range; delegated actions are marked in history | P0 | Done | 38; planned 63 | apps/api/src/integration/approval-delegation.int.test.ts, apps/api/src/lib/approvals/delegation.test.ts | `Delegation` (parties, kind, dates, reason; a trigger lets it only end, no DELETE for the runtime roles). The delegate sees and decides the delegator's pending steps on the days it covers, with the delegator's reach, and the step records `delegatedFromUserId` — "on behalf of" in the history, the audit row and the requester's NT-04. A delegate is held to every approver rule (not the requester or their reporting line, not on an earlier step, no SoD conflict of their own); delegation does not chain. Reason required, max length a tenant setting (default 30 days, Settings → Security), role administration / payroll approval / audit access refused, loops refused naming the cycle, ended by a daily job and early on revoke (delegator or `approval:configure`). Only `approvals` delegations take effect; the `permission` kind is validated and refused as not supported yet |
| APR-004 | SLA timers per step with reminders and automatic escalation to the next approver**[Config]** | P0 | Partial | 38 (timers), 39 (the screen that sets `slaHours`); planned 63 | apps/api/src/integration/approval-delegation.int.test.ts, apps/api/src/lib/approvals/sla-rules.test.ts, apps/api/src/integration/approval-chains.int.test.ts | `dueAt = activatedAt + slaHours` in calendar hours; a five-minute job per tenant sends the 50 % and 90 % reminders once each and escalates at 100 % to the approver's manager as of today, else HR (never an auto-approval); HR can reassign a stuck step (`POST /:id/reassign`, reason required, old step kept). Spec 39's chain screen sets `slaHours` per step. Still Partial until LVE-007's working calendar (planned 48, Phase 2) replaces calendar hours |
| APR-005 | Approve, reject, send back for changes, with mandatory comment on reject | P0 | Done | 37 | apps/api/src/integration/approvals.int.test.ts, apps/api/src/lib/approvals/conditions.test.ts | Approve (optional comment), reject (comment required — Zod, the engine and a CHECK constraint), send back (comment required; the requester resubmits the same request as a new round), withdraw (requester only). Two simultaneous decisions: the request row is locked, one wins, the other is a 409 |
| APR-006 | Full approval history, immutable once closed | P0 | Done | 37 | apps/api/src/integration/approvals.int.test.ts | Every step, skip, escalation and reroute is its own `ApprovalStep` row with who/when/comment/note — the history. Triggers refuse any change by the runtime roles to a closed request or to any decided step (even while the request is open); neither runtime role may DELETE a request or a step |
| APR-007 | Bulk approval for low-risk request types | P1 | Partial | 40 | apps/api/src/modules/approvals/approval-service.ts, apps/api/src/integration/profile-change.int.test.ts | All-or-nothing mechanism and low-risk-only integration case passed; no production request type is marked low risk. Browser acceptance remains open. |
| APR-008 | Visual workflow builder with triggers, conditions, actions, delays and test mode (Automation Studio) | P3 | Not started | | |  |

## Notification service (S)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| NTF-001 | In-app inbox and email for every notification type; each type has a template**[Config]** | P0 | Done (spec 45 local, uncommitted) | 30, 45 | apps/api/src/integration/notifications.int.test.ts, notifications-v2.int.test.ts, apps/api/src/modules/notifications/template-service.test.ts, apps/web/src/app/(dashboard)/settings/notification-format.test.ts | Spec 30: the inbox, email and a template per type (default in code, tenant override with a variable whitelist) for NT-01…06, NT-12, NT-24. Spec 45: Settings → Notifications → Templates editor (`settings:manage`) with category, delivery priority (read-only), channels, variable list and insertion, live preview with the shared renderer and sample data, save/reset with confirmation and unsaved-change protection; unknown or sensitive variables and markup refused server-side; the daily digest text is editable too. Locally verified only (decisions 45-1…45-12; Phase 1 gate not accepted) |
| NTF-002 | User preferences per channel, except mandatory categories (security, payroll, policy acknowledgement) | P0 | Done | 30, 45; planned 65 | apps/api/src/integration/notifications.int.test.ts, notifications-v2.int.test.ts | Spec 30: per-type and per-category switches for in-app and email; security, payroll and policy cannot be switched off (the API refuses with a 400 and audits the attempt; delivery ignores any stored 'off'). Spec 45: the same screen adds the user's own quiet hours and digest switch; mandatory categories stay locked and are never digested |
| NTF-003 | Digest mode that groups low-priority notices per day | P1 | Done (spec 45 local, uncommitted) | 45 | apps/api/src/integration/notifications-v2.int.test.ts, apps/api/src/lib/notify/delivery-plan.test.ts, apps/api/src/lib/notify/quiet-hours.test.ts | Spec 45: `low` emails of users with the digest on (own choice, else company default; off by default) go into one `NotificationDigest` per user per tenant-local day at the company's send time (15-minute tick); idempotent and race-safe, missed days carried forward, no empty email, respects the user's quiet hours. Quiet hours (§6.3) hold `normal`/`low` email to the window end; `urgent` and PRD "Immediately" types never wait; in-app always immediate. Defaults off pending pilot (decision 45-4). Locally verified only |
| NTF-004 | Optional WhatsApp or SMS channel through a provider, with opt-in consent recorded | P2 | Not started | | |  |
| NTF-005 | Delivery log with status and retry; failures visible to admins | P1 | Done | 30 | apps/api/src/integration/notifications.int.test.ts | Spec 30: Settings → Delivery log (`settings:manage`) with a status filter, attempts, last error and a retry of a `failed` delivery; an exhausted delivery raises NT-24 and the in-app notice stays |

## Documents & letters (T)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| DOC-001 | Encrypted storage with per-document access rules and short-lived download links | P0 | Partial | 36 | apps/api/src/integration/documents.int.test.ts, apps/api/src/lib/storage/storage-provider.test.ts | Spec 36: private S3-compatible store (SSE, write-once upload links signing type and length) behind a `StorageProvider`, local disk for dev/test; access checked per request (`document:*` scope, `employeeCanView` at self, sensitive types need `field:medical`/`field:disciplinary` read), anything unreachable a 404; 60-second download links; `document.view` audited (always for sensitive types, throttled otherwise); virus scan quarantines. Partial: the production scanner is not chosen and the bucket is not created (todos.md); the S3 provider is not yet run against MinIO |
| DOC-002 | Document types with mandatory flags, expiry dates and reminders**[Config]** | P1 | Done | 36 | apps/api/src/integration/documents.int.test.ts | Spec 36: per-tenant types (six defaults seeded) with mandatory, expiry-required, reminder lead days, sensitive group and employee view/upload flags, edited under Core HR → Documents with `document:manage`, audited. RPT-O2 (basic): the expiring list on the same page |
| DOC-003 | Letter templates with merge fields (offer, appointment, confirmation, increment, relieving, experience) and ve | P1 | Not started | planned 72 | |  |
| DOC-004 | Employee-visible document list; employees upload requested documents against a checklist | P1 | Done | 36 | apps/api/src/integration/documents.int.test.ts | Spec 36: the record's Documents tab — the employee's own documents of `employeeCanView` types, the checklist of mandatory types (requested / scanning / received) and upload against it, with progress, retry and the rejection reason |
| DOC-005 | Policy acknowledgement tracking with version and timestamp | P1 | Not started | planned 65 | |  |
| DOC-006 | E-signature through an integration, or typed acceptance with audit proof where legally acceptable (legal revie | P2 | Not started | | |  |

## Employee information (A)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| EMP-001 | Employee profile with personal, contact, education, employment, statutory and bank sections; unique employee I | P0 | Done | 34 (+ 12, 13, 24) | apps/api/src/integration/employee-record.int.test.ts, modules/core-hr/employee-code.test.ts | Spec 34: personal (DOB, gender, personal email, structured current/permanent address, marital status, nationality), education, statutory (PAN, UAN, passport — encrypted; no Aadhaar) and bank (encrypted, last four plain, a new primary replaces the old) sections, each saved on its own route with its own audit row; the code comes from the `employee_id_format` policy for the employee's entity, branch and joining date through a per-series counter (typed codes only while no format is published or the format allows them). Employment history is EMP-002 |
| EMP-002 | Employment history: joins, transfers, promotions, designation and manager changes, each effective-dated | P0 | Done | 35 | apps/api/src/integration/employment-history.int.test.ts, modules/core-hr/employment-timeline.test.ts | `EmploymentEvent` (join, transfer, promotion, confirmation, designation/manager change, exit, rejoin), each with an effective date, a reason and who recorded it; never edited or deleted (a trigger lets the app set `appliedAt` once, no DELETE grant). The five job columns and `status` on `Employee` are the projection, written only from the events; a future date applies through the daily `employment.apply-due-events` job. "As of" a date: `?asOf=` on the directory (§6.5 acceptance: a 1 April promotion shows the old designation for March). A date in a locked attendance/payroll period is refused naming it, or moved to the next open day by HR's choice (§6.5 exception) |
| EMP-003 | Employee directory with search and filters; visible fields depend on role | P0 | Done | 34 (+ 12, 25, 27) | apps/api/src/integration/employee-record.int.test.ts, permissions.int.test.ts | Directory with search/filters (spec 12). Spec 34: a record's personal sections need the new `employee:read-personal` (not held by Manager, Team Lead, Department Head, Payroll Admin — the PRD's "limited" profiles), bank/identifier/dependent sections need their field permission; a section the viewer may not see is absent from the JSON and its tab is not rendered; the Auditor sees the last four; an employee opens only their own record, masked |
| EMP-004 | Self-service profile edits routed through approval for sensitive fields (bank, name, statutory IDs) | P1 | Done | 40 | apps/api/src/integration/profile-change.int.test.ts, apps/api/src/integration/finance-approval-authorization.int.test.ts | Bank account, legal name, statutory ID and address changes are requests through the `profile_change` approval chain; nothing changes until the last approval, applied in the same transaction (a new bank account is held `pending`, the active one stays in use until approval); reject/send back/resubmit/withdraw; phone saves directly with audit and a duplicate acknowledgement. Visibility follows the FIN-2 rule. Browser-verified 2026-12-01 on the original project (submit through the form, reject with a required reason leaves the record unchanged, send back, withdraw, history). Which further fields may be self-edited is an owner question (current-feature notes); it does not change this requirement |
| EMP-005 | Emergency contacts and dependents | P1 | Done | 34 | apps/api/src/integration/employee-record.int.test.ts | Emergency contacts (profile data) and dependents (`field:medical`: absent without it, initials and relationship when masked, `[protected]` in the audit diff) as two lists on one table |
| EMP-006 | Duplicate detection on identity numbers, phone and email at creation | P1 | Done | 34 | apps/api/src/integration/employee-record.int.test.ts, modules/core-hr/employee-duplicates.test.ts | Identity numbers: a hard stop by the unique (tenant, type, keyed hash) index, with a masked message naming the other record — checked whenever an identifier is saved, which for a new hire is the onboarding step after the core record (decisions-made, Spec 34). Phone (last ten digits) and work/personal email: `409 DUPLICATE_SUSPECTED` with masked matches, saved on resubmit with an acknowledgement and a reason kept on the audit row |
| EMP-007 | Reporting hierarchy with a single primary manager and optional dotted-line managers | P0 | Done | 35 | apps/api/src/integration/employment-history.int.test.ts, converted-checks.int.test.ts | Effective-dated `ReportingLine`s (§11): the database refuses overlapping primary lines, a manager who is the employee and a primary loop on any date (trigger + per-tenant lock; 12-round race test). Team scope reads the primary lines in force today on the tenant's calendar (§7 rule 3). Dotted lines are added and ended on the Job tab and grant no access — **pending confirmation with Aditya** (decisions-made, Spec 35 #1) |
| EMP-008 | Link to asset allocation and access records (module M) | P2 | Not started | | |  |
| EMP-009 | Complete employee timeline combining profile, leave, performance and exit events | P2 | Not started | | |  |

## Attendance (D)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| ATT-001 | Web and mobile clock-in and clock-out with server-side timestamps; device time is never trusted | P1 | Partial | 51 | apps/api/src/integration/attendance-punch.int.test.ts, apps/api/src/integration/attendance-punch-verification.int.test.ts, apps/api/src/modules/attendance/live-status.test.ts, apps/api/src/integration/attendance-lifecycle.int.test.ts, apps/api/src/integration/attendance-auto-clock-out-recovery.int.test.ts | Spec 51 implemented and locally verified 2026-12-08 (API, database, browser, 10-minute load); uncommitted, owner acceptance and the Neon run pending. The attendance lifecycle (2026-12-10: one Clock In and one Clock Out per workday, Early Clock In / Automatic Clock Out, review of automatic closures) extends clock-in/out under owner-pending decisions ALC-1 … ALC-12; the PRD has no requirement ID for it, so no status changes here. |
| ATT-002 | Attendance policy engine: grace minutes, late-mark thresholds, half-day and full-day hour limits, weekly offs, | P1 | Partial | 50 (+ 49) | apps/api/src/modules/attendance/evaluate-day.test.ts, apps/api/src/integration/attendance-policy.int.test.ts, apps/api/src/integration/employee-groups.int.test.ts | Spec 50 locally implements effective-dated attendance rules, group/branch/entity/company scope resolution, weekly offs and a pure day evaluator. Live punch entry, nightly processing, regularization and attendance registers remain in specs 51, 53–55. Formal/domain acceptance pending. |
| ATT-003 | Shift master with fixed, rotating and flexible shifts; employee-to-shift roster with bulk assignment | P1 | Partial | 49 (local, uncommitted) | apps/api/src/integration/shift-roster.int.test.ts, apps/api/src/modules/shifts/schedule-rules.test.ts, apps/api/src/modules/shifts/shift-rules.test.ts, apps/api/src/modules/shifts/zoned-time.test.ts | Spec 49 (locally verified 2026-12-07, not owner-approved, uncommitted): fixed/flexible shifts with effective-dated versions, overnight, paid/unpaid breaks, rotations, assignments, bulk by filter/CSV, defaults, one-day changes, branch timezones, `scheduleFor`. Partial until weekly offs and thresholds (50), recomputation on `roster.changed` (53) and the lock screen (56) exist; P1/P2 items in decisions 49-14. |
| ATT-004 | Geofencing by branch with configurable radius; out-of-fence punches marked for review rather than rejected**[C | P1 | Not started | planned 52 | |  |
| ATT-005 | Optional selfie capture with liveness check; photos kept for a configurable period and visible only to HR and  | P2 | Not started | | |  |
| ATT-006 | Break tracking and net-working-hours calculation | P1 | Partial | 50, 51, 53 | apps/api/src/modules/attendance/evaluate-day.test.ts, apps/api/src/integration/attendance-policy.int.test.ts | Spec 50 evaluator covers fixed/tracked breaks, paid/unpaid breaks, net hours, rounding and fixed expected cases. Live punch capture and nightly recomputation remain in specs 51 and 53. Formal/domain acceptance pending. |
| ATT-007 | Detection of missing punches, late arrival, early exit and short hours with a daily processing job | P1 | Not started | planned 53, 55 | |  |
| ATT-008 | Regularization request with reason, evidence upload and approval through the engine; monthly cap**[Config]** | P1 | Not started | planned 54 | |  |
| ATT-009 | Overtime calculation by rule (daily or weekly, multiplier) with approval before it reaches payroll **[Config]* | P2 | Not started | | |  |
| ATT-010 | Remote and field attendance with periodic location capture only when the employee's role is marked field | P2 | Not started | | |  |
| ATT-011 | Biometric device integration through a connector with idempotent import and duplicate suppression | P2 | Partial | planned 73, 74 (optional) | | Device registry only (spec 15). No receiver/import |
| ATT-012 | Live dashboard for HR and managers: present, absent, late, on leave, not yet punched | P1 | Not started | planned 69 | |  |
| ATT-013 | Anomaly warnings such as repeated missing punches or identical punch locations; each shows its evidence and is | P3 | Not started | | |  |
| ATT-014 | Attendance lock per payroll period so locked days cannot change without a logged HR override | P1 | Not started | planned 56 | |  |

## Leave & holidays (E)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| LVE-001 | Leave types with category, paid or unpaid, document requirement, gender or tenure eligibility **[Config]** | P1 | Not started | planned 57 | |  |
| LVE-002 | Accrual rules: yearly grant, monthly accrual, pro-rata for joiners, probation limits**[Config]** | P1 | Not started | planned 57, 59 | |  |
| LVE-003 | Carry-forward cap, expiry and encashment rules **[Config]** | P1 | Not started | planned 57, 59 | |  |
| LVE-004 | Apply, edit, cancel and withdraw; full day, half day and hourly options | P1 | Not started | planned 60 | |  |
| LVE-005 | Real-time balance and ledger showing every credit and debit with the reason | P1 | Not started | planned 58 | |  |
| LVE-006 | Team leave calendar and conflict warning when more than a configured share of a team is away **[Config]** | P1 | Not started | planned 61 | |  |
| LVE-007 | Holiday calendars per location with optional holidays and floating holidays | P1 | Partial | 48 (parts 1 and 2, local, uncommitted); floating holidays planned 57 | apps/api/src/integration/holidays.int.test.ts, apps/api/src/integration/holidays-routes.int.test.ts, apps/api/src/modules/holidays/holidays.test.ts | Spec 48 (locally verified and owner-approved 2026-12-04; uncommitted): calendars per year per tenant, mandatory/optional holidays, branch and company-default assignments (effective-dated), publication, copy from last year, CSV import (preview with row/column/reason, confirm), optional picks with a configurable per-year allowance and policy-based eligibility, lock protection, `holiday.changed`, `holidayFor`/`holidaysBetween`; routes `/api/holidays/*`, screens `/attendance/settings` → Holidays and `/ess/leave` → Holidays (browser-verified locally). Partial only because floating holidays are spec 57 (LVE-007 must not be marked Done before then); owner decisions 48-1, 48-3, 48-10, 48-11 and 48-19 approved 2026-12-04; verified on local PostgreSQL only — the Neon run is intentionally deferred to the cloud deployment phase (decision 48-23) |
| LVE-008 | Sandwich-leave rule (weekends or holidays between leaves counted as leave) as an optional policy; legal review | P2 | Not started | | |  |
| LVE-009 | Leave without pay generated automatically from absences or insufficient balance, sent to payroll | P1 | Not started | planned 62 | |  |
| LVE-010 | Policy simulation: run a proposed policy on current data and show balance changes without saving | P2 | Not started | | |  |
| LVE-011 | Compensatory off from approved overtime or holiday work | P2 | Not started | | |  |

## Payroll (F)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| PAY-001 | Salary structure templates built from components (fixed, percentage of another component, formula, variable) w | P1 | Not started | | |  |
| PAY-002 | Employee compensation record with effective-dated revisions and a revision history | P1 | Not started | | |  |
| PAY-003 | Pay periods and pay groups per legal entity; payroll calendar with cut-off dates | P1 | Not started | | |  |
| PAY-004 | Draft payroll run that reads locked attendance and leave, loss-of-pay days, overtime, expenses, loans, bonuses | P1 | Not started | | |  |
| PAY-005 | Pre-lock variance report: new joiners, exits, salary changes, month-on-month change above a configurable perce | P1 | Not started | | |  |
| PAY-006 | Segregation of duties: the user who prepared a run cannot approve it; two-step approval is configurable (maker | P1 | Not started | | |  |
| PAY-007 | Payroll lock; after lock, changes are made only as next-period adjustments or through a logged, approved reope | P1 | Not started | | |  |
| PAY-008 | Payslip generation as PDF with an itemized breakdown, published to the employee portal on a set date | P1 | Not started | | |  |
| PAY-009 | Bank transfer file generation per bank format and payroll register export | P1 | Not started | | |  |
| PAY-010 | Bonuses, incentives, arrears and one-time payments with tax treatment flags | P1 | Not started | | |  |
| PAY-011 | Full and final settlement: notice shortfall or buyout, leave encashment, gratuity, recoveries, pending reimbur | P1 | Not started | | |  |
| PAY-012 | Payroll reconciliation: totals by component against prior period and against the bank file | P2 | Not started | | |  |
| PAY-013 | Accounting export (journal entries) to external accounting software | P2 | Not started | | |  |
| PAY-014 | Multi-entity payroll with separate registration numbers and consolidated reports | P2 | Not started | | |  |
| PAY-015 | Salary revision cycles with budget tracking and approval | P2 | Not started | | |  |

## Statutory compliance, India (U)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| STA-001 | Rule-set registry: rule, jurisdiction, effective-from, effective-to, source reference, approver | P1 | Not started | | |  |
| STA-002 | Provident fund: employee and employer contributions, wage-ceiling handling, contribution reports and return fi | P1 | Not started | | |  |
| STA-003 | Employees' State Insurance: eligibility test per period, contribution calculation, return file | P1 | Not started | | |  |
| STA-004 | Professional tax by state with state-specific slabs and months | P1 | Not started | | |  |
| STA-005 | Income tax deduction at source: regime choice by employee, declarations and proofs, projected annual tax, mont | P1 | Not started | | |  |
| STA-006 | Labour welfare fund by state | P2 | Not started | | |  |
| STA-007 | Gratuity: eligibility, calculation and payout in full and final | P1 | Not started | | |  |
| STA-008 | Bonus and minimum-wage checks with warnings, not silent changes | P2 | Not started | | |  |
| STA-009 | Statutory report pack with data lineage to payslip lines | P1 | Not started | | |  |
| STA-010 | Alert when a rule set is due for review or a rule changes before the effective date | P2 | Not started | | |  |

## Expenses & loans (L)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| EXP-001 | Expense categories with limits per grade, location and period**[Config]** | P1 | Not started | | |  |
| EXP-002 | Claim with itemized lines, date, amount, currency, receipt upload and business reason | P1 | Not started | | |  |
| EXP-003 | Policy checks at submission: over limit, missing receipt, late submission, weekend spending, with warnings and | P1 | Not started | | |  |
| EXP-004 | Duplicate detection by amount, date, vendor and receipt hash; a match warns the approver and shows the earlier | P1 | Not started | | |  |
| EXP-005 | Multi-level approval through the engine; finance verification step | P1 | Not started | | |  |
| EXP-006 | Payment status tracking and inclusion in payroll or separate payout | P1 | Not started | | |  |
| EXP-007 | Travel request and claim linkage | P2 | Not started | | |  |
| EXP-008 | Salary advances and loans with eligibility, interest option, installment schedule and payroll deduction | P1 | Not started | | |  |
| EXP-009 | Loan closure on exit with recovery in full and final settlement | P1 | Not started | | |  |

## Recruitment (B)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| REC-001 | Requisition with headcount, budget, justification and approval route; link to the approved position | P2 | Not started | | |  |
| REC-002 | Job posting to a career page and optional job-board integrations | P2 | Not started | | |  |
| REC-003 | Candidate database with duplicate detection and resume parsing; parsed fields are editable and flagged as mach | P2 | Not started | | |  |
| REC-004 | Configurable pipeline stages per job with stage-change history | P2 | Not started | | |  |
| REC-005 | Interview scheduling with interviewer availability and calendar invites | P2 | Not started | | |  |
| REC-006 | Structured evaluation forms and consolidated feedback visible only after each interviewer submits | P2 | Not started | | |  |
| REC-007 | Offer letter generation from template with approval and expiry date | P2 | Not started | | |  |
| REC-008 | Offer acceptance and conversion to employee with prefilled profile and onboarding checklist | P2 | Not started | | |  |
| REC-009 | Employee referrals with status tracking and referral bonus eligibility**[Config]** | P2 | Not started | | |  |
| REC-010 | Recruitment analytics: funnel, source effectiveness, time to fill, time in stage, offer acceptance rate | P2 | Not started | | |  |

## Onboarding & offboarding (C)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| ONB-001 | Digital joining form with document checklist and verification status | P1 | Partial (spec 46 local, uncommitted) | 46 | apps/api/src/integration/onboarding.int.test.ts, apps/api/src/modules/onboarding/onboarding.test.ts | Spec 46: `/ess/joining` — the spec 34 sections and the joiner-uploadable mandatory documents, each not started · submitted · verified · returned (with reason); HR verifies/returns in Core HR → Onboarding; bank entered by the joiner stays `pending` until verified by a holder of `field:bank:write`; form closes `joiningFormDays` after joining (tenant setting, default 30 placeholder). Partial: not committed, migration not applied to dev/Neon, browser walkthrough and owner sign-off (decisions 46-1…46-12) pending |
| ONB-002 | Onboarding templates by department or role with owners, due dates relative to joining date, and reminders**[Co | P1 | Partial (spec 46 local, uncommitted) | 46 | apps/api/src/integration/onboarding.int.test.ts, apps/api/src/modules/onboarding/onboarding.test.ts | Spec 46: per-tenant templates matched by designation > department > legal entity > company-wide; items with owner (manager · role pool · named user · joiner), due offset and reminder lead; draft → preview → publish, published versions immutable (trigger), bundles keep their tasks. Settings → Onboarding (`onboarding:configure`). Partial: see ONB-001 |
| ONB-003 | Automatic tasks for IT, finance, admin and the manager on joining confirmation | P2 | Not started | | |  |
| ONB-004 | Policy acknowledgement and mandatory training assignment | P2 | Not started | | |  |
| ONB-005 | Probation tracking with review reminders and a confirm, extend or terminate decision | P2 | Not started | | |  |
| ONB-006 | Resignation submission with approval, acceptance and notice calculation from policy and contract **[Config]** | P1 | Partial | 47 | apps/api/src/integration/resignation.int.test.ts, apps/api/src/lib/notice-calculation.test.ts | Policy, override, self-service submission, manager → HR approval, exit event and HR dashboard implemented locally; migration not applied to persistent DB; G-08/G-37 and browser acceptance remain open. |
| ONB-007 | Exit checklist with department clearances (assets, access, finance, library, knowledge handover) | P2 | Not started | | |  |
| ONB-008 | Exit interview form and exit-reason capture feeding attrition reports | P2 | Not started | | |  |
| ONB-009 | Final settlement trigger to payroll when clearances reach their configured state | P1 | Not started | | |  |
| ONB-010 | Relieving and experience letters from templates, released only after clearance or an approved override | P2 | Not started | | |  |
| ONB-011 | Revoke access and deactivate the user on the last working day automatically, with a log | P2 | Not started | | |  |

## Assets & IT access (M)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| AST-001 | Asset register with type, serial number, purchase data, condition and status | P2 | Not started | | |  |
| AST-002 | Assignment, transfer, return, repair and write-off history with employee acknowledgement | P2 | Not started | | |  |
| AST-003 | Assignment requests and automatic tasks from onboarding templates | P2 | Not started | | |  |
| AST-004 | Software license and account allocation tracking, never storing passwords or secrets | P2 | Not started | | |  |
| AST-005 | Access provisioning and revocation checklist per role, with optional integration to the identity provider | P3 | Not started | | |  |
| AST-006 | Lost, damaged and unreturned asset tracking with recovery proposal to payroll | P2 | Not started | | |  |
| AST-007 | Warranty and license expiry reminders | P3 | Not started | | |  |

## Performance (G)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| PRF-001 | Goals and KPIs with owner, weight, target, measurement method and period; company, department, team and indivi | P2 | Not started | | |  |
| PRF-002 | OKR support with key results linked upward | P3 | Not started | | |  |
| PRF-003 | Review cycles (monthly, quarterly, annual, probation) with configurable forms, rating scales and timelines**[C | P2 | Not started | | |  |
| PRF-004 | Self-assessment, manager assessment and optional 360 feedback with anonymity rules for peer raters | P2 | Not started | | |  |
| PRF-005 | Calibration view for HR and department heads to compare ratings with a distribution chart; changes are logged  | P3 | Not started | | |  |
| PRF-006 | Performance improvement plan with objectives, check-ins, outcome and closure | P2 | Not started | | |  |
| PRF-007 | Recognition and achievements feed | P2 | Not started | | |  |
| PRF-008 | Employee-visible metrics and a data-correction request when an input looks wrong | P2 | Not started | | |  |
| PRF-009 | Increment and promotion recommendations as proposals into payroll and employee history, never automatic change | P3 | Not started | | |  |
| PRF-010 | Historical performance comparisons per employee | P2 | Not started | | |  |

## Tasks (H)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| TSK-001 | Create and assign tasks with description, priority, due date, attachments and watchers | P2 | Not started | | |  |
| TSK-002 | Subtasks, dependencies and recurring tasks | P2 | Not started | | |  |
| TSK-003 | Progress updates with completion evidence and manager review | P2 | Not started | | |  |
| TSK-004 | Overdue reminders and escalation rules**[Config]** | P2 | Not started | | |  |
| TSK-005 | Department dashboards and workload view per person with capacity assumptions | P2 | Not started | | |  |
| TSK-006 | Tasks generated by other modules (onboarding, exit, document requests) appear in the same list | P1 | Partial (spec 46 local, uncommitted) | 46 | apps/api/src/integration/onboarding.int.test.ts, apps/api/src/modules/onboarding/onboarding.test.ts | Spec 46: `Task`/`TaskBundle` written only through `createTasks`/`createTaskBundle` in the module's transaction (idempotent per source + item); user, role-pool and joiner ownership; `/tasks` My tasks (overdue first, complete with note); no free-form task route. Onboarding and joining-form items only so far; exit (47) and others plug in later |

## Service desk (V)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| SVC-001 | Ticket categories (HR, payroll, IT, admin) with routing rules to queues**[Config]** | P2 | Not started | | |  |
| SVC-002 | Priority and SLA per category with breach alerts and escalation | P2 | Not started | | |  |
| SVC-003 | Knowledge-base suggestions while the employee types a request | P2 | Not started | | |  |
| SVC-004 | Restricted HR cases (grievances, harassment) visible only to named case handlers | P2 | Not started | | |  |
| SVC-005 | Satisfaction rating on closure and reopen option within a set window | P3 | Not started | | |  |

## Self-service (I)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| SSP-001 | Employee home: today's attendance, leave balances, pending requests with status, payslips, documents, announce | P1 | Not started | planned 64, 66 | |  |
| SSP-002 | Every request shows who holds it and when it will escalate | P1 | Partial | 40, 66 | apps/web/src/app/(dashboard)/requests/requests-page.tsx, apps/web/src/app/(dashboard)/ess/ess-requests-card.tsx | Spec 40: the requests inbox and the employee home show the holder, age and escalation time of each profile-change request; browser-verified 2026-12-01. Still Partial: leave, attendance and other request types arrive with their specs (66 and Phase 2) |
| SSP-003 | All screens usable on a 360 px wide phone with the same functions as the desktop | P1 | Not started | planned 71 | |  |

## Manager portal (J)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| MGR-001 | Manager inbox of pending approvals with enough context to decide without opening other screens | P1 | Partial | 40, 54, 61 | apps/web/src/app/(dashboard)/requests/requests-page.tsx | Spec 40: the inbox detail shows the change summary and approval history; browser-verified 2026-12-01. Still Partial: attendance and leave context for managers come with specs 54 and 61 (Phase 2) |
| MGR-002 | Team view: who is in, out or on leave, upcoming probation and confirmation dates, team goals | P1 | Not started | planned 69 | |  |
| MGR-003 | Data scope strictly limited to the reporting chain and assigned responsibilities; no salary unless explicitly  | P0 | Partial | 25, 26a; planned 69 | apps/api/src/integration/roles.int.test.ts, sessions.int.test.ts | Reach is the live reporting chain plus assigned department/branch/entity (spec 25); the web now shows a scoped user exactly that reach instead of gating on their primary role (spec 26a). "No salary unless explicitly granted" is field-level protection, spec 27 |

## HR operations (K)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| HRO-001 | Organization structure editor with effective-dated changes | P1 | Partial | 24, planned 35, 72 | apps/api/src/integration/org-structure.int.test.ts | The structure editor (`/core-hr/org`, audited) exists. Since spec 35 an employee's placement (entity, branch, department, designation, manager) is effective-dated through `EmploymentEvent`, with the columns as the current projection. The structure itself (a branch's entity, renames, deactivations) is still current-state only — todos |
| HRO-002 | Policy configuration screens with version history and preview | P1 | Done | 33 | apps/api/src/integration/policy.int.test.ts, apps/web/src/app/(dashboard)/settings/policy-format.test.ts | Spec 33: Settings → Policies (`/settings/policies` redirects to the tab): types with the version in force, a version timeline (ranges, who, why), a New version flow whose form is generated from the type's Zod schema with a required reason, and a read-only preview of the diff and dates affected. Full impact simulation is Phase 2 (UF-L) |
| HRO-003 | Approval workflow builder (basic form in P1, visual studio in P3) | P1 | Done (basic form; the visual studio is APR-008, P3) | 39 | apps/api/src/integration/approval-chains.int.test.ts | Spec 39: per request type, an HR Admin (`approval:configure`) edits a draft (reporting manager / department head / role / named person, one condition, SLA hours, keyboard reordering), previews the path for a sample requester (writes nothing), publishes a new immutable version with a reason and effective date, and rolls back by publishing an old version as a new one; in-flight requests keep their snapshot; a role nobody holds blocks publishing; DEC-3 HR-only fallback. Browser-verified 2026-12-01 (draft, keyboard reorder, preview naming the approver, publish) |
| HRO-004 | Announcements with audience targeting and read tracking | P1 | Not started | planned 64 | |  |
| HRO-005 | Bulk operations (import, status change, letter generation) with a preview and an undo window where technically | P1 | Partial | 41, planned 72 | apps/api/src/integration/bulk-import-export.int.test.ts | Spec 41 delivers employee/history import preview and cancellation before confirmation, the Phase 1 undo window. Bulk status change remains planned for Spec 72; letter generation remains Phase 3 |
| HRO-006 | HR case tracking with restricted access (shared with SVC-004) | P2 | Not started | | |  |

## Learning (N)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| LND-001 | Course catalogue with mandatory assignments, due dates and completion records | P3 | Not started | | |  |
| LND-002 | Skill profiles, competency matrix and skill-gap report by team | P3 | Not started | | |  |
| LND-003 | Certification records with expiry reminders (shares DOC-002) | P3 | Not started | | |  |
| LND-004 | Links to external learning platforms with completion callbacks | P3 | Not started | | |  |

## Engagement (O)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| ENG-001 | Announcements, polls and surveys with audience targeting | P2 | Not started | | |  |
| ENG-002 | Anonymous surveys with a minimum response group size before any result is shown**[Config]** | P3 | Not started | | |  |
| ENG-003 | Birthday and anniversary notices, opt-in | P3 | Not started | | |  |
| ENG-004 | Recognition and rewards | P3 | Not started | | |  |

## Reporting (P)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| RPT-001 | Standard report library (section 15) with filters, scheduled delivery and export | P1 | Not started | planned 67, 68 | | RPT-O2 (documents expiring, basic) is the expiring list of spec 36 (`GET /api/documents/expiring`); returns due and probations ending are not built |
| RPT-002 | Custom report builder over approved datasets, honoring data scope and field permissions | P2 | Not started | | |  |
| RPT-003 | Each report states its definition, source and last refresh | P1 | Not started | planned 67, 70 | |  |

## Automation studio (W)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| AUT-001 | Workflow studio with triggers, conditions, actions, delays, templates, test mode, run history and retry | P3 | Not started | | |  |

## AI assistant (W)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| AI-001 | Policy and HR assistant limited to approved documents, with source links and permission checks | P3 | Not started | | |  |
| AI-002 | Natural-language report requests that run existing reports under the user's own permissions | P3 | Not started | | |  |

## Workforce planning (W)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| WFP-001 | Headcount and cost planning with attrition history and open requisitions | P3 | Not started | | |  |

## Cross-cutting acceptance criteria (§17)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| AC-01 | Given any user, when they request data outside their role, data scope or field permission, then the response c |  | Partial | 22, 23, 25–27, 42; planned 55, 60, 76 | apps/api/src/integration/isolation.int.test.ts; apps/api/src/integration/rls.int.test.ts; apps/api/src/lib/access/prd-matrix-gate.test.ts; apps/api/src/integration/role-template-matrix.int.test.ts; apps/api/src/integration/audit-completeness.int.test.ts | Cross-tenant route sweep, RLS, database-backed role scopes and sensitive-field controls exist. The combined candidate passed the full integration suite and a Phase 1 PRD matrix subset (13 roles, 18 permissions); full role/action and browser acceptance remain unverified. Spec 42 (2026-12-01): all 13 templates × every permission key pinned to PRD §7 (negative run proven), every tenant route swept for all 13 templates (125 tests), cross-tenant bank-account write → 404 with nothing written. Partial until salary exists (payroll, Phase 2). |
| AC-02 | Given any change to salary, bank details, statutory identifiers, roles or policies, when it is saved, then an  |  | Partial | 26 (roles), 28 (IP/source); planned 55, 58 | apps/api/src/integration/role-admin.int.test.ts; apps/api/src/integration/audit-completeness.int.test.ts; apps/api/src/integration/audit-v2.int.test.ts | Spec 26: every role change (assign, revoke, clone, grant edit, deactivate, main role) writes one audit row in the same transaction with who, when, old/new and a required reason; a failed audit insert rolls the change back. Spec 28 adds ip, user agent, correlation id and source to every row, and makes the log immutable. Still open: salary, bank and statutory changes (no such fields until spec 34) and policy changes (spec 33) Spec 42: audit ledger of all 103 mutation routes (apps/api/src/test-support/audit-route-registry.ts); bank, statutory, role and policy changes asserted with actor, tenant, record, time and redacted diffs. Partial until salary exists (payroll, Phase 2). |
| AC-03 | Given a policy with an effective date in the future, when a calculation runs for an earlier date, then the ear |  | Done | 33; planned 50, 57, 68 | apps/api/src/integration/policy.int.test.ts | Spec 33: v2 effective 1 Nov resolves 31 Oct to v1 and 1 Nov to v2; a future-dated publish leaves the current version in force until its date, with no scheduler |
| AC-04 | Given a request pending approval, when the approver is on leave or has left, then the request routes to the de |  | Partial | 37 (approver leaves), 38 (delegation, escalation), planned 63 (on-leave routing, Phase 2); planned 76 | apps/api/src/integration/approvals.int.test.ts, apps/api/src/integration/approval-delegation.int.test.ts | Spec 37: an exit that takes effect moves the steps pending on the leaver to their own manager as of today (else HR). Spec 38: a pending step is also decidable by the approver's delegate, and an overdue one escalates by itself. "On leave" routing is a documented extension point until leave exists |
| AC-05 | Given a payroll run prepared by one user, when the same user attempts to approve it, then the action is refuse |  | Not started | | | n/a until Phase 2 (payroll); listed as todo in acceptance-criteria.int.test.ts |
| AC-06 | Given an integration outage, when core HR actions are performed, then they succeed and the dependent step show |  | Done (Phase 1 scope: email provider) | planned 30, 42, 74, 76 | apps/api/src/integration/acceptance-criteria.int.test.ts; apps/api/src/integration/notifications.int.test.ts | Spec 42: with the email provider down, a role assignment succeeds, its NT-06 email stays queued with lastError and attempts=1, and the retry sends it once the provider is back. Re-verify for each integration added later (biometric 16–20, payroll/bank 74, 76). |
| AC-07 | Given a phone with a 360 px wide screen, when an employee performs punch, leave application and payslip view,  |  | Not started | planned 71, 76 | | n/a until Phase 2 (attendance, leave, payroll); todo in acceptance-criteria.int.test.ts |
| AC-08 | Given a bulk import with errors, when the admin reviews the preview, then every failed row has a reason and no |  | Done | 41; planned 76 | apps/api/src/integration/phase1-acceptance.int.test.ts; apps/api/src/integration/bulk-import-export.int.test.ts | Spec 41/42: 300-employee acceptance run with 14 planted bad rows — every failed row has row, column and reason; all-or-nothing commit refused with 0 written; partial commit only after confirm; commit now a retried job (failed batch commits nothing, NT-24 to the uploader). Browser walkthrough recorded in context/phase-1-acceptance.md. |
| AC-09 | Given an anomaly warning, when the affected employee views their own data, then they can see the underlying re |  | Not started | | | n/a until Phase 3 (anomalies); todo in acceptance-criteria.int.test.ts |
| AC-10 | Given a locked payroll period, when an attendance or leave change affects it, then locked amounts do not chang |  | Not started | planned 56, 62, 76 | | n/a until Phase 2 (payroll); todo in acceptance-criteria.int.test.ts |

## Notifications (§16)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| NT-01 | Request submitted (leave, expense, regularization, resignation) | P0 | Done | 30 (type), 37; planned 60 | apps/api/src/integration/approvals.int.test.ts, apps/api/src/lib/notify/notification-types.test.ts | Raised by the engine whenever a step reaches its approver (on submit, after each approval, on reroute), with the requester's name, the type and a link — no payload figures. The PRD's request types (leave, expense, regularization, resignation) arrive with their modules |
| NT-02 | Approval pending past 50 and 90 percent of the SLA | P0 | Done | 30 (type), 38 | apps/api/src/integration/approval-delegation.int.test.ts, apps/api/src/lib/notify/notification-types.test.ts | Sent by the SLA scan to the approver and to anyone covering for them; each threshold once (recorded on the step in the transaction that sends it); a late scan sends only the latest; nothing after the step is acted on |
| NT-03 | SLA breached | P0 | Done | 30 (type), 38 | apps/api/src/integration/approval-delegation.int.test.ts, apps/api/src/lib/notify/notification-types.test.ts | Once per escalation, to the next approver (and their delegate) and to HR; the text names the approver who did not decide, nothing else |
| NT-04 | Decision made | P0 | Done | 30 (type), 37; planned 54, 60 | apps/api/src/integration/approvals.int.test.ts, apps/api/src/lib/notify/notification-types.test.ts | Raised by the engine on approve (final), reject and send back, with the comment as the reason on the last two; never on a withdrawal |
| NT-05 | Account created or password reset | P0 | Done | 30 (type), 31 | apps/api/src/modules/notifications/email-job.test.ts, apps/api/src/integration/auth-hardening.int.test.ts | Sent for invite, reset request, reset done, password changed and account locked. The link is derived when the email is composed and never stored with the notice |
| NT-06 | Role or permission changed | P0 | Done | 26 (hook), 30, 32 (MFA changes) | apps/api/src/integration/notifications.int.test.ts | Spec 30 fills spec 26's `notifyRoleChange`: the affected user(s) and the acting admin get a mandatory in-app notice and an email in the same transaction as the change; a refused change leaves none |
| NT-07 | Missing punch detected | P1 | Not started | planned 53 | |  |
| NT-08 | Regularization monthly cap close to limit | P2 | Not started | planned 54 | |  |
| NT-09 | Attendance lock approaching | P1 | Not started | planned 56 | |  |
| NT-10 | Leave starting tomorrow for a team member | P3 | Not started | | |  |
| NT-11 | Leave balance low or expiring | P2 | Not started | planned 59 | |  |
| NT-12 | Document expiring (ID, certificate, visa) | P1 | Done | 36 | apps/api/src/integration/documents.int.test.ts | Spec 36: to the employee (types they can see) and `document:manage` holders (field holders only for a sensitive type), in-app and email, at each lead time once |
| NT-13 | Policy published or revised, acknowledgement due | P1 | Not started | planned 65 | |  |
| NT-14 | Payroll cut-off approaching | P1 | Not started | | |  |
| NT-15 | Payroll ready for approval | P1 | Not started | | |  |
| NT-16 | Payslip published | P1 | Not started | | |  |
| NT-17 | Expense paid or rejected | P1 | Not started | | |  |
| NT-18 | Probation review due | P2 | Not started | | |  |
| NT-19 | Onboarding task assigned or overdue | P2 | Partial (spec 46 local, uncommitted) | 46 | apps/api/src/integration/onboarding.int.test.ts, apps/api/src/modules/onboarding/onboarding.test.ts, apps/api/src/lib/notify/notification-types.test.ts | Spec 46: NT-19 (assigned, normal), NT-19-DUE (reminder, low), NT-19-OVERDUE (owners + HR, low), NT-19-RETURNED (joiner, normal); each once per task (claimed columns). PRD priority is P2: building it now is a deviation awaiting owner approval (decision 46-9) |
| NT-20 | Interview scheduled or feedback overdue | P2 | Not started | | |  |
| NT-21 | Resignation submitted | P1 | Partial | 47 | apps/api/src/integration/resignation.int.test.ts | Manager/HR in-app and email through Notifications v2; first approver manager receives NT-01 only. |
| NT-22 | Clearance task assigned | P2 | Not started | | |  |
| NT-23 | Ticket created, updated or breaching SLA | P2 | Not started | | |  |
| NT-24 | Integration or import failure | P1 | Done | 30, 41, planned 74, 75 | apps/api/src/integration/notifications.int.test.ts; apps/api/src/integration/bulk-import-export.int.test.ts | Spec 30: email delivery out of retries → admins (settings:manage). Spec 41 (2026-12-01): an import commit job that fails terminally (last retry, timeout, stale worker via the new generic onDead hook) or on a business refusal marks the batch failed, commits nothing, and notifies the uploader in-app + email with a sanitized summary (no row values, no PAN). Later integrations (74, 75) reuse it. |
| NT-25 | Anomaly warning created | P3 | Not started | | |  |
| NT-26 | Birthday or work anniversary | P3 | Not started | | |  |

**Notification types outside the PRD's NT list (not counted in the totals):** `HOLIDAY-PICK-REVOKED` — spec 48, decision 48-11 (approved 2026-12-04). To the employee only, in-app and email through `notify()` and the existing SMTP `EmailProvider` (the email is a `notification.email` job, so delivery failures retry and dead-letter without touching the committed holiday change), when HR revokes a future optional-holiday pick or a transfer, eligibility publish or optional → mandatory change invalidates it. Tests: apps/api/src/integration/holidays.int.test.ts, apps/api/src/integration/notifications.int.test.ts, apps/api/src/lib/notify/notification-types.test.ts.

## Automations (§16)

| ID | Requirement | Pri | Status | Spec | Test | Notes |
|---|---|---|---|---|---|---|
| AU-01 | Attendance day processing | P1 | Not started | planned 53 | |  |
| AU-02 | Leave accrual | P1 | Not started | planned 59 | |  |
| AU-03 | Year-end carry-forward and expiry | P1 | Not started | planned 59 | |  |
| AU-04 | Approval escalation | P0 | Done | 38 (queue: 29) | apps/api/src/integration/approval-delegation.int.test.ts, apps/api/src/integration/jobs.int.test.ts | `approvals.sla-scan` runs on the spec 29 queue; every automatic reroute writes `approval.escalate` (actor `system`, source `job`) in the same transaction, and a step HR already holds is not escalated again |
| AU-05 | Document and certification expiry scan | P1 | Done | 36 | apps/api/src/integration/documents.int.test.ts | Spec 36: daily `documents.expiry-scan` per tenant at 00:15 tenant time; `DocumentReminder` (unique per document and lead time) makes it send once; only the latest clean document of a type reminds. Certifications arrive with Learning (LND-003) |
| AU-06 | Probation and confirmation reminders | P2 | Not started | | |  |
| AU-07 | Onboarding task bundle | P1 | Partial (spec 46 local, uncommitted) | 46 | apps/api/src/integration/onboarding.int.test.ts, apps/api/src/modules/onboarding/onboarding.test.ts | Spec 46: HR confirms a joining → one bundle (idempotent), owners resolved as of the joining date, due dates relative to joining, NT-19 to each owner; cancellation cancels every open task in one transaction, records an exit "did not join", disables the login. Overlaps ONB-003 (P2) — deviation awaiting owner approval (decision 46-8) |
| AU-08 | Exit clearance bundle | P2 | Not started | | |  |
| AU-09 | Access revocation | P2 | Not started | | |  |
| AU-10 | Payroll anomaly checks | P1 | Not started | | |  |
| AU-11 | Duplicate expense detection | P1 | Not started | | |  |
| AU-12 | Retention and anonymization | P1 | Not started | planned 52 (punch coordinates only) | |  |
| AU-13 | Report scheduling | P1 | Not started | planned 68 | |  |
| AU-14 | Integration retry and dead-letter | P1 | Done | 29 (+ 30, 41) | apps/api/src/integration/jobs.int.test.ts, apps/api/src/integration/acceptance-criteria.int.test.ts, apps/api/src/integration/notifications.int.test.ts | Database-backed queue with transactional enqueue and idempotency keys, jittered 1/5/25/125-minute retries, a dead-letter list at `/admin/jobs` with audited Replay and Discard, `/health/worker`, and an `onDead` hook. Outbound calls now go through it: notification email (spec 30; AC-06 proves an email provider outage leaves the change committed and the email retried until it is sent) and the import jobs (spec 41, NT-24 on terminal failure) |
| AU-15 | Workflow studio runs | P3 | Not started | | |  |
| AU-16 | Backup verification | P0 | Not started | | |  |

