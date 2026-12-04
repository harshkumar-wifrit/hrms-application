# HRMS PRD-to-Codebase Traceability Matrix

Authoritative PRD: "HRMS Product Requirements Document & Functional Specification" (Oct 12, 2026, @ADITYA), supplied in chat.
Repository: branch `harsh`, working tree as found (uncommitted `packages/shared/src/approvals.ts` left untouched).
Status key: COMPLETE | PARTIAL | MISSING | CONFLICT | UNVERIFIED.

Scope notes:
- Requirement IDs are preserved exactly as printed in the PRD (PLT-001 ... WFP-001, UF-A ... UFO, NT-01 ... NT-26, AU01 ... AU-16, AC-01 ... AC-10, RPT-A1 ... RPT-O6).
- Sections with no IDs in the PRD get a reference label `§n-k` assigned by this review (k = row order within the section). These labels are not PRD IDs.
- Risks (R-01..R-13), decisions (D-1..D-12), questions (Q-1..Q-8), assumptions (A-1..A-6) are listed at the end and are NOT counted as requirements.
- Module-level Given/When/Then acceptance criteria (section 6) have no IDs; they are mapped to their module rows rather than counted separately.
- Evidence references are file paths verified during the codebase investigation. "Tests" means test files exist; integration suites were NOT executed in this review.

Columns: ID | Requirement (short) | Pri | Status | Evidence (FE / BE / DB / tests) | Missing work

## 1. Objectives (section 2)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| OBJ-1 | Remove manual re-entry between modules | - | PARTIAL | Employee record shared by core-hr (employee-service.ts, employment-history-service.ts); DB Employee, EmploymentEvent | Attendance, leave, payroll, exit do not read the record; no candidate-to-employee conversion |
| OBJ-2 | Policy configurable, not hardcoded | - | PARTIAL | settings/policies UI with versions and preview; lib/policy/*; PolicyVersion | Approval chains not configurable (Spec 39 unbuilt); no leave/attendance rules |
| OBJ-3 | Payroll that closes with few corrections | - | MISSING | none | Payroll module absent; PeriodLock(kind payroll) unused |
| OBJ-4 | Approvals that never stall (owner, deadline, escalation) | - | PARTIAL | Engine: SLA scan, escalation, delegation (lib/approvals, modules/approvals) | No production submitters; no approval UI; escalation fallback adds Super Admin beyond HR |
| OBJ-5 | Explainable operations (flags show inputs and correctors) | - | PARTIAL | Audit tab, AuditLog with diff/reason; sensitive.read rows | No flags/alerts module; no explanation screens for attendance or payroll |
| OBJ-6 | Secure by default | - | PARTIAL | RBAC, MFA, RLS, field protection, audit (see section 10) | Secrets via env files only; scanner missing in production; seed has no production guard |

## 2. Module PLT - Platform foundation (section 6.1)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| PLT-001 | Org setup: legal entities, branches, departments, designations, cost centres; each employee in exactly one legal entity | P0 | PARTIAL | org-service.ts, org-structure-service.ts, org/ page; Employee.legalEntityId NOT NULL | Employee.departmentId, designationId, branchId are nullable (schema.prisma), so "exactly one ... at any date" is not enforced (see CONFLICT in section 7) |
| PLT-002 | Login, strong password, optional TOTP/OTP MFA, MFA mandatory for Super Admin and Payroll Admin | P0 | COMPLETE | 12-char min (packages/shared/src/auth.ts:7); breach check (lib/auth/password-check.ts); TOTP (lib/mfa/totp.ts); MANDATORY_MFA_ROLE_CODES (packages/shared/src/mfa.ts:19); auth/mfa routes; tests | OTP (non-TOTP) factor not built; confirm whether PRD "OTP" means a second method |
| PLT-003 | Idle timeout (default 30 min), list and revoke sessions | P0 | COMPLETE | Tenant.idleTimeoutMinutes default 30; auth/routes.ts 124-135 (sessions list/revoke); /settings security | - |
| PLT-004 | RBAC with role templates and scopes (all, entity, branch, department, reporting chain, self) | P0 | COMPLETE | lib/access/rbac.ts SCOPES; role-templates.ts (13 templates); scope.ts; settings/roles UI | Cell-level check of templates against PRD section 7 not yet done (fixture compares set only) |
| PLT-005 | Field-level protection: salary, bank, identity numbers masked unless field permission | P0 | PARTIAL | lib/field-protection/*; groups bank, statutory_id, medical, disciplinary; employee-record-service.ts masking | Salary has no data model (no compensation record) so the salary group protects nothing |
| PLT-006 | Append-only audit log (actor, action, object, old/new, time, source IP); no role may edit or delete | P0 | COMPLETE | AuditLog (ip, userAgent, source, diff); migrations 20261021090000_audit_v2 (REVOKE UPDATE/DELETE/TRUNCATE + trigger); rls.int.test.ts 349-359 | Owner can disable trigger (documented); TRUNCATE by owner not blocked |
| PLT-007 | Versioned, effective-dated policy configuration; change never alters a closed period | P0 | PARTIAL | policy_versions migration (exclusion constraint, immutability trigger); lib/policy/resolve.ts; PeriodLock model | No attendance or payroll consumer, so closed-period protection is not enforced anywhere |
| PLT-008 | Account recovery by single-use, time-limited link; user and HR notified | P0 | PARTIAL | PasswordResetToken (hashed, single use); lib/auth/auth-links.ts; NT-05 | HR notification on recovery not evidenced |
| PLT-009 | Bulk import and export with validation preview and downloadable error file | P1 | PARTIAL | Audit export (settings/audit-export.ts, 50k cap, streamed) | No employee/org bulk import, no validation preview, no error file (Spec 41 unbuilt); no employee export |
| PLT-010 | SSO through SAML or OIDC | P2 | MISSING | none | No SAML/OIDC, no IdP config |

## 3. Module R - Approval and workflow engine (section 6.2)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| APR-001 | Approval chains by request type; steps from manager, dept head, role, amount or location [Config] | P0 | PARTIAL | lib/approvals/chains.ts, routing.ts (manager, dept head, role, user); conditions.ts; ApprovalChain model | No chain configuration API/UI (Spec 39); amount/location steps not evidenced in routing |
| APR-002 | Block self-approval and approval by anyone in requester's subordinate line | P0 | PARTIAL | routing.ts 180-200 (requester, reporting line, taken steps) | Not exercised by any production request type |
| APR-003 | Delegation for a date range; delegated actions marked in history | P0 | PARTIAL | lib/approvals/delegation.ts; delegatedFromUserId on ApprovalStep; engine.ts 535-556; integration approval-delegation.int.test.ts | No delegation UI; permission-kind delegation refused (validated only) |
| APR-004 | SLA timers per step with reminders (50/90%) and automatic escalation [Config] | P0 | PARTIAL | sla-scan.ts, sla-rules.ts, engine.ts 764-769 (escalate to manager, else HR) | Thresholds are constants, not per-chain [Config]; no production steps to time |
| APR-005 | Approve, reject, send back; mandatory comment on reject | P0 | PARTIAL | engine.ts decideApproval, sendBack; DB CHECK requires reject comment (migration 20261031100000) | No UI; no production callers |
| APR-006 | Full approval history, immutable once closed | P0 | PARTIAL | DB triggers approval_request_guard, approval_step_guard (migration 20261031100000 lines 228-278) | History not displayed anywhere; no UI |
| APR-007 | Bulk approval for low-risk request types | P1 | MISSING | none | Bulk action API and UI; low-risk type flag |
| APR-008 | Visual workflow builder (triggers, conditions, actions, delays, test mode) | P3 | MISSING | none | Whole builder (also UF-B, AUT-001) |

## 4. Module S - Notification service (section 6.3)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| NTF-001 | In-app inbox and email for every notification type; each type has a template [Config] | P0 | PARTIAL | notify.ts, notification-types.ts (8 types: NT-01,02,03,04,05,06,12,24); template override model; inbox UI | 18 of 26 PRD types absent (see NT-07..NT-26) |
| NTF-002 | Preferences per channel, except mandatory categories (security, payroll, policy acknowledgement) | P0 | COMPLETE | preference-service.ts 89-107; categories security/payroll/policy mandatory | - |
| NTF-003 | Digest mode grouping low-priority notices per day | P1 | MISSING | quiet-hours fields stored but nothing reads them (schema comment) | Digest job and UI |
| NTF-004 | Optional WhatsApp or SMS channel with opt-in consent | P2 | MISSING | none | Provider adapter, consent record |
| NTF-005 | Delivery log with status and retry; failures visible to admins | P1 | COMPLETE | notifications/delivery-service.ts, email-job.ts (retry, dead); settings delivery-log tab; NT-24 failure notice; tests | - |

## 5. Module T - Document management (section 6.4)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| DOC-001 | Encrypted storage, per-document access rules, short-lived download links | P0 | PARTIAL | storage-provider.ts (S3 AES256, presigned GET 60s); document-access.ts; document-service.ts 392-423 | Production: no virus scanner (virus-scanner.ts refuses production), so no production download; S3 bucket policy/encryption exist only in docs (coding-standards.md:144) |
| DOC-002 | Document types with mandatory flags, expiry dates, reminders [Config] | P1 | COMPLETE | DocumentType (isMandatory, requiresExpiry, reminderLeadDays); document-type-defaults.ts; document-expiry.ts; DocumentReminder unique per lead time; document-rules.test.ts | - |
| DOC-003 | Letter templates with merge fields (offer, appointment, confirmation, increment, relieving, experience) and versioning | P1 | MISSING | none | Template model, merge engine, PDF snapshot, letters UI (also ONB-010) |
| DOC-004 | Employee-visible document list; employee uploads requested documents against a checklist | P1 | PARTIAL | DocumentType.employeeCanView / employeeCanUpload; documents routes | No checklist of requested documents; no employee-facing list screen verified (ESS is a placeholder) |
| DOC-005 | Policy acknowledgement tracking with version and timestamp | P1 | MISSING | PolicyVersion exists; no acknowledgement model | Acknowledgement table, endpoints, UI (also NT-13, UF-I) |
| DOC-006 | E-signature integration or typed acceptance with audit proof | P2 | MISSING | none | Provider integration or typed-acceptance flow; legal review |

## 6. Module A - Employee information management (section 6.5)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| EMP-001 | Employee profile: personal, contact, education, employment, statutory, bank sections; unique employee ID format [Config] | P0 | COMPLETE | employee-record-service.ts; EmployeeEducation, BankAccount, StatutoryIdentifier; employee-code.ts + employee_id_format policy | - |
| EMP-002 | Employment history: joins, transfers, promotions, designation and manager changes, effective-dated | P0 | COMPLETE | EmploymentEvent; employment-history-service.ts; timeline.ts; employment-history.int.test.ts | Future-dated events applied by daily job (verified in code) |
| EMP-003 | Employee directory with search and filters; visible fields depend on role | P0 | COMPLETE | core-hr/employees list; employee-service.ts assertDirectoryAccess; employees-query.test.ts | As-of listing loads all employees into memory (no paging) |
| EMP-004 | Self-service profile edits routed through approval for sensitive fields (bank, name, statutory IDs) | P1 | MISSING | none (ESS placeholder) | Self-service edit endpoints; approval routing for sensitive fields; ApprovalRequest source type (spec 40 unbuilt) |
| EMP-005 | Emergency contacts and dependents | P1 | COMPLETE | DependentContact (kind emergency/dependent); core-hr routes emergency-contacts, dependents; medical field group | - |
| EMP-006 | Duplicate detection on identity numbers, phone and email at creation | P1 | PARTIAL | employee-duplicates.ts (phone and email matching, 409 DUPLICATE_SUSPECTED); statutory HMAC uniqueness (migration) | Create-time check covers email only, not phone or identity number |
| EMP-007 | Reporting hierarchy: single primary manager, optional dotted-line managers | P0 | COMPLETE | ReportingLine (primary/dotted); DB overlap and loop constraints (employment_history migration); dotted-lines routes | - |
| EMP-008 | Link to asset allocation and access records (module M) | P2 | MISSING | none | Module M (see AST rows) |
| EMP-009 | Complete employee timeline combining profile, leave, performance and exit events | P2 | PARTIAL | Employment timeline (employment-timeline.ts) | Leave, performance and exit events not merged |

## 7. Module D - Attendance and workforce management (section 6.6)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| ATT-001 | Web and mobile clock-in/out with server-side timestamps; device time never trusted | P1 | MISSING | PunchLog, AttendanceDay tables only; no punch routes | Punch API, UI, server timestamping |
| ATT-002 | Attendance policy engine: grace, late marks, half/full-day hours, weekly offs, rounding [Config] | P1 | MISSING | PolicyVersion is generic; no attendance policy type | Policy type, evaluator |
| ATT-003 | Shift master (fixed, rotating, flexible) and roster with bulk assignment | P1 | MISSING | Shift table holds one default shift; no roster | Shift master, roster, bulk assign |
| ATT-004 | Geofencing by branch with radius; out-of-fence punches flagged | P1 | MISSING | Branch has address only | Branch geo fields, geofence check |
| ATT-005 | Selfie capture with liveness check; retention; visibility | P2 | MISSING | none | Capture, storage, retention |
| ATT-006 | Break tracking and net working hours | P1 | MISSING | none | Break model and calculation |
| ATT-007 | Detect missing punches, late arrival, early exit, short hours via daily job | P1 | MISSING | none (AU01 unbuilt) | Processing job |
| ATT-008 | Regularization with reason, evidence, approval through engine, monthly cap [Config] | P1 | MISSING | none | Request type, cap config, UI |
| ATT-009 | Overtime by rule with approval before payroll [Config] | P2 | MISSING | none | Rules, approval, payroll link |
| ATT-010 | Remote/field attendance with periodic location only for field role | P2 | MISSING | none | Location capture, role flag |
| ATT-011 | Biometric device integration via connector with idempotent import | P2 | MISSING | apps/api/src/iclock/ empty (.gitkeep); Device, DeviceUserMap, PunchLog tables and platform device registry exist | Entire /iclock receiver (spec 16 paused) |
| ATT-012 | Live dashboard: present, absent, late, on leave, not yet punched | P1 | MISSING | Dashboard page is a placeholder | Attendance data and widgets |
| ATT-013 | Anomaly warnings (repeated missing punches, identical locations) advisory only | P3 | MISSING | none | Detectors (also UF-C) |
| ATT-014 | Attendance lock per payroll period; locked days change only with logged HR override | P1 | MISSING | PeriodLock (kind attendance) table exists, no logic | Lock/override enforcement |

## 8. Module E - Leave and holiday management (section 6.7)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| LVE-001 | Leave types with category, paid/unpaid, document rule, eligibility [Config] | P1 | MISSING | none | Leave type model, config |
| LVE-002 | Accrual rules: yearly, monthly, pro-rata for joiners, probation limits [Config] | P1 | MISSING | none | Accrual rules and job (AU02) |
| LVE-003 | Carry-forward cap, expiry, encashment [Config] | P1 | MISSING | none | Rules and year-end job (AU03) |
| LVE-004 | Apply, edit, cancel, withdraw; full, half and hourly | P1 | MISSING | LeaveRequest table only (no routes) | Workflow, API, UI |
| LVE-005 | Real-time balance and ledger showing every credit and debit | P1 | CONFLICT | LeaveBalance stores entitled and used (schema.prisma) | PRD says balances are never stored and are computed from a ledger; no ledger table exists |
| LVE-006 | Team leave calendar and conflict warning [Config] | P1 | MISSING | none | Calendar, conflict rule |
| LVE-007 | Holiday calendars per location; optional and floating holidays | P1 | MISSING | none | Holiday model (also section 11 holiday_calendar) |
| LVE-008 | Sandwich-leave rule (optional policy) [Config] | P2 | MISSING | none | Rule, legal review |
| LVE-009 | Leave without pay generated from absences or insufficient balance to payroll | P1 | MISSING | none | Depends on LVE and PAY |
| LVE-010 | Policy simulation: run proposed policy on current data without saving | P2 | MISSING | Policy preview exists for config only (settings/policies/:type/preview); no balance simulation | Simulation over ledger and balances |
| LVE-011 | Compensatory off from approved overtime or holiday work | P2 | MISSING | none | Comp-off accrual |

## 9. Module PAY - Payroll and compensation (section 6.8)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| PAY-001 | Salary structure templates (fixed, percentage, formula, variable) with taxable/statutory flags [Config] | P1 | MISSING | none | Whole payroll engine |
| PAY-002 | Compensation record with effective-dated revisions and history | P1 | MISSING | none | compensation_record model |
| PAY-003 | Pay periods and pay groups per legal entity; payroll calendar with cut-offs | P1 | MISSING | PeriodLock(kind payroll) only | Pay period, pay group, calendar |
| PAY-004 | Draft payroll run reading locked attendance, leave, LOP, overtime, expenses, loans, bonuses, arrears | P1 | MISSING | none | Run engine (depends on ATT, LVE, EXP) |
| PAY-005 | Pre-lock variance report (joiners, exits, salary change, MoM change, negative/zero pay) | P1 | MISSING | none | Variance engine and UI |
| PAY-006 | Segregation of duties: preparer cannot approve; maker-checker configurable | P1 | MISSING | sod.ts exists for roles and approvals; no payroll run | Maker-checker on payroll run (AC-05) |
| PAY-007 | Payroll lock; post-lock changes only as adjustments or logged approved reopen | P1 | MISSING | PeriodLock table exists, no payroll logic | Lock, adjustment queue, reopen |
| PAY-008 | Payslip PDF with itemized breakdown, published to portal on set date | P1 | MISSING | none | Payslip generation and publish |
| PAY-009 | Bank transfer file per bank format and payroll register export | P1 | MISSING | none | Bank formats (Q-4), file generation |
| PAY-010 | Bonuses, incentives, arrears, one-time payments with tax flags | P1 | MISSING | none | Payroll item types |
| PAY-011 | Full and final settlement (notice, encashment, gratuity, recoveries, reimbursements) | P1 | MISSING | exit event exists; no settlement | Settlement engine (ONB-009) |
| PAY-012 | Payroll reconciliation against prior period and bank file | P2 | MISSING | none | Reconciliation |
| PAY-013 | Accounting export (journal entries) | P2 | MISSING | none | Export adapter (section 12) |
| PAY-014 | Multi-entity payroll with registration numbers and consolidated reports | P2 | MISSING | LegalEntity exists; no payroll | Payroll per entity |
| PAY-015 | Salary revision cycles with budget tracking and approval | P2 | MISSING | none | Revision cycle, budget |

## 10. Module U - Statutory compliance, India (section 6.9)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| STA-001 | Rule-set registry: rule, jurisdiction, effective-from/to, source reference, approver | P1 | MISSING | PolicyVersion is generic and not a statutory rule-set registry | Rule-set model and registry (see CONFLICT note on reuse) |
| STA-002 | Provident fund contributions, wage ceiling, reports, return file | P1 | MISSING | none | Rules and file generation |
| STA-003 | ESI eligibility, contribution, return file | P1 | MISSING | none | Rules and file generation |
| STA-004 | Professional tax by state, state slabs and months | P1 | MISSING | none | State rule sets |
| STA-005 | Income tax deduction at source: regime, declarations, projection, TDS, certificates | P1 | MISSING | none | Tax engine (verify current provisions) |
| STA-006 | Labour welfare fund by state | P2 | MISSING | none | Rule sets |
| STA-007 | Gratuity eligibility, calculation, full and final | P1 | MISSING | none | Gratuity engine |
| STA-008 | Bonus and minimum-wage checks with warnings | P2 | MISSING | none | Checks |
| STA-009 | Statutory report pack with lineage to payslip lines | P1 | MISSING | none | Depends on PAY |
| STA-010 | Alert when rule set due for review or changes before effective date | P2 | MISSING | none | Alerts |

## 11. Module EXP - Expense, reimbursement and loans (section 6.10)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| EXP-001 | Expense categories with limits per grade, location, period [Config] | P1 | MISSING | none | Category model and limits |
| EXP-002 | Claim with itemized lines, date, amount, currency, receipt, reason | P1 | MISSING | none | Claim model, uploads (DocumentType can host receipts) |
| EXP-003 | Policy checks at submission (over limit, receipt, late, weekend) with warn vs block | P1 | MISSING | none | Check engine |
| EXP-004 | Duplicate detection by amount, date, vendor, receipt hash | P1 | MISSING | none | Receipt hash, matching (AU-11) |
| EXP-005 | Multi-level approval through engine; finance verification | P1 | MISSING | Engine exists; no expense source type | Expense source type and chain |
| EXP-006 | Payment status tracking; inclusion in payroll or separate payout | P1 | MISSING | none | Depends on PAY |
| EXP-007 | Travel request and claim linkage | P2 | MISSING | none | Travel model |
| EXP-008 | Salary advances and loans with eligibility, interest, schedule, payroll deduction | P1 | MISSING | none | Loan model, schedule |
| EXP-009 | Loan closure on exit with recovery in full and final settlement | P1 | MISSING | none | Depends on PAY-011 |

## 12. Module B - Recruitment and ATS (section 6.11)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| REC-001 | Requisition with headcount, budget, justification, approval route | P2 | MISSING | none | Requisition model, approval source type |
| REC-002 | Job posting to career page and optional job boards | P2 | MISSING | none | Posting, career page |
| REC-003 | Candidate database with duplicate detection and resume parsing (editable, flagged) | P2 | MISSING | none | Candidate model, parser (decision D-7) |
| REC-004 | Pipeline stages per job with stage-change history | P2 | MISSING | none | Pipeline |
| REC-005 | Interview scheduling with availability and calendar invites | P2 | MISSING | none | Scheduling, calendar integration |
| REC-006 | Structured evaluation forms; feedback visible after each submits | P2 | MISSING | none | Scorecards |
| REC-007 | Offer letter from template with approval and expiry | P2 | MISSING | none | Offer, letters (DOC-003) |
| REC-008 | Offer acceptance and conversion to employee with prefilled profile and checklist | P2 | MISSING | Employee create and invite exist (not prefilled from candidate) | Conversion flow |
| REC-009 | Employee referrals with status tracking and bonus eligibility [Config] | P2 | MISSING | none | Referral model |
| REC-010 | Recruitment analytics (funnel, source, time to fill, offer acceptance) | P2 | MISSING | none | Analytics (RPT-R1..R3) |

## 13. Module C - Onboarding and offboarding (section 6.12)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| ONB-001 | Digital joining form with document checklist and verification status | P1 | MISSING | none | Joining form, checklist |
| ONB-002 | Onboarding templates by department or role with owners and relative due dates [Config] | P1 | MISSING | none | Task templates |
| ONB-003 | Automatic tasks for IT, finance, admin and manager on joining confirmation | P2 | MISSING | none | Task engine (no task model) |
| ONB-004 | Policy acknowledgement and mandatory training assignment | P2 | MISSING | none | Depends on DOC-005, LND |
| ONB-005 | Probation tracking with reminders and confirm/extend/terminate | P2 | MISSING | ProbationDue not modelled; employment event types include confirmation | Probation model, reminders (NT-18, AU06) |
| ONB-006 | Resignation submission with approval, acceptance, notice calculation [Config] | P1 | MISSING | exit employment event exists; no resignation workflow | Resignation request type, notice rules |
| ONB-007 | Exit checklist with department clearances | P2 | MISSING | none | Clearance tasks (AU08) |
| ONB-008 | Exit interview form and exit reasons feeding attrition | P2 | MISSING | none | Form, exit reason |
| ONB-009 | Final settlement trigger to payroll when clearances reach state | P1 | MISSING | none | Depends on PAY-011 |
| ONB-010 | Relieving and experience letters after clearance or override | P2 | MISSING | none | Letters (DOC-003) |
| ONB-011 | Revoke access and deactivate user on last working day, with log | P2 | MISSING | User disable exists (manual); no scheduled revocation | Scheduled job (AU-09) |

## 14. Module M - Asset and IT access (section 6.13)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| AST-001 | Asset register with type, serial, purchase data, condition, status | P2 | MISSING | none | Asset model and UI |
| AST-002 | Assignment, transfer, return, repair, write-off history with acknowledgement | P2 | MISSING | none | Assignment model (one open per asset) |
| AST-003 | Assignment requests and automatic tasks from onboarding templates | P2 | MISSING | none | Depends on ONB |
| AST-004 | Software licence and account allocation, never storing passwords | P2 | MISSING | none | Licence model |
| AST-005 | Access provisioning and revocation checklist per role, optional IdP integration | P3 | MISSING | none | Checklist, IdP (PLT-010) |
| AST-006 | Lost, damaged, unreturned asset tracking with recovery proposal to payroll | P2 | MISSING | none | Depends on PAY |
| AST-007 | Warranty and licence expiry reminders | P3 | MISSING | none | Reminders |

## 15. Module G - Performance management (section 6.14)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| PRF-001 | Goals and KPIs with owner, weight, target, method, period; company to individual | P2 | MISSING | none | Goal model |
| PRF-002 | OKR support with key results linked upward | P3 | MISSING | none | OKR model |
| PRF-003 | Review cycles with configurable forms, rating scales, timelines [Config] | P2 | MISSING | ReviewCycle not modelled | Cycle model and forms |
| PRF-004 | Self-assessment, manager assessment, optional 360 with peer anonymity | P2 | MISSING | none | Review responses |
| PRF-005 | Calibration view with distribution; changes logged with reasons | P3 | MISSING | none | Calibration |
| PRF-006 | Performance improvement plan with check-ins and closure | P2 | MISSING | none | PIP model |
| PRF-007 | Recognition and achievements feed | P2 | MISSING | none | Feed |
| PRF-008 | Employee-visible metrics and data-correction request | P2 | MISSING | none | Correction requests (UF-O) |
| PRF-009 | Increment and promotion recommendations as proposals, never automatic | P3 | MISSING | none | Proposal flow into EMP-002 |
| PRF-010 | Historical performance comparisons per employee | P2 | MISSING | none | Depends on PRF data |

## 16. Module H - Task and work management (section 6.15)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| TSK-001 | Create and assign tasks with description, priority, due date, attachments, watchers | P2 | MISSING | none | Task model (no task table) |
| TSK-002 | Subtasks, dependencies, recurring tasks | P2 | MISSING | none | Dependency engine |
| TSK-003 | Progress updates with completion evidence and manager review | P2 | MISSING | none | Updates, review |
| TSK-004 | Overdue reminders and escalation rules [Config] | P2 | MISSING | none | Reminder job |
| TSK-005 | Department dashboards and workload per person | P2 | MISSING | none | Workload views |
| TSK-006 | Tasks generated by other modules appear in same list | P1 | MISSING | none | Task source integration (depends on ONB, AST, DOC) |

## 17. Module V - HR service desk and composite experiences (sections 6.16, 6.17)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| SVC-001 | Ticket categories (HR, payroll, IT, admin) with routing rules [Config] | P2 | MISSING | none | Ticket model, routing |
| SVC-002 | Priority and SLA per category with breach alerts and escalation | P2 | MISSING | none | Ticket SLA (reuse approval SLA pattern) |
| SVC-003 | Knowledge-base suggestions while typing | P2 | MISSING | none | Knowledge base (UF-I) |
| SVC-004 | Restricted HR cases visible only to named handlers | P2 | MISSING | none | Restricted case model |
| SVC-005 | Satisfaction rating on closure and reopen window | P3 | MISSING | none | Rating |
| SSP-001 | Employee home: attendance, leave balances, requests, payslips, documents, announcements, tasks | P1 | MISSING | /ess is a placeholder page ("not built yet") | Employee home and each widget's data |
| SSP-002 | Every request shows holder and when it will escalate | P1 | PARTIAL | approvals routes /mine and /:id return holder and waiting time | No UI; escalation time not displayed |
| SSP-003 | All screens usable on 360 px phone with same functions | P1 | UNVERIFIED | Tailwind responsive classes used; no responsive or device test evidence | Mobile test suite; AC-07 |
| MGR-001 | Manager inbox of pending approvals with context | P1 | PARTIAL | approvals /inbox API exists | No inbox UI |
| MGR-002 | Team view: in, out, on leave, probation and confirmation dates, team goals | P1 | MISSING | none | Team view (depends on ATT, LVE, PRF) |
| MGR-003 | Data scope limited to reporting chain; no salary unless granted | P0 | COMPLETE | rbac.ts scopes; team scope on live reporting lines; field-protection; employee-service.ts directory access | - |

## 18. Module HRO - Organization administration (section 6.18)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| HRO-001 | Organization structure editor with effective-dated changes | P1 | PARTIAL | org CRUD UI (core-hr/org); legal entities, branches, departments, designations | Org changes not effective-dated (employee changes are) |
| HRO-002 | Policy configuration screens with version history and preview | P1 | COMPLETE | settings/policies UI, policy-version-sheet.tsx with preview; policy-service versions | - |
| HRO-003 | Approval workflow builder (basic form P1; visual studio P3) | P1/P3 | MISSING | none | Spec 39 (validation only, uncommitted) |
| HRO-004 | Announcements with audience targeting and read tracking | P1 | MISSING | none | Announcement model (also ENG-001) |
| HRO-005 | Bulk operations (import, status change, letter generation) with preview and undo | P1 | MISSING | none | Bulk framework (PLT-009) |
| HRO-006 | HR case tracking with restricted access | P2 | MISSING | none | Restricted cases (SVC-004) |

## 19. Modules N, O, P, W - Learning, engagement, reports, intelligence (section 6.18)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| LND-001 | Course catalogue with mandatory assignments, due dates, completion records | P3 | MISSING | none | Learning module |
| LND-002 | Skill profiles, competency matrix, skill-gap report | P3 | MISSING | none | Skills model |
| LND-003 | Certification records with expiry reminders (shares DOC-002) | P3 | MISSING | DOC-002 reminders exist for document types | Certification model |
| LND-004 | Links to external learning platforms with completion callbacks | P3 | MISSING | none | Integration (section 12) |
| ENG-001 | Announcements, polls, surveys with audience targeting | P2 | MISSING | none | Depends on HRO-004 |
| ENG-002 | Anonymous surveys with minimum group size before results [Config] | P3 | MISSING | none | Survey, group-size rule |
| ENG-003 | Birthday and anniversary notices, opt-in | P3 | MISSING | none | Notice (NT-26) |
| ENG-004 | Recognition and rewards | P3 | MISSING | none | Recognition model |
| RPT-001 | Standard report library with filters, scheduled delivery, export | P1 | MISSING | Audit export only | Report library (section 15) |
| RPT-002 | Custom report builder over approved datasets, honouring scope and field permission | P2 | MISSING | none | Report builder |
| RPT-003 | Each report states definition, source, last refresh | P1 | MISSING | none | Report metadata UI |
| AUT-001 | Workflow studio with triggers, conditions, actions, delays, test mode, run history | P3 | MISSING | none | Studio (UF-B) |
| AI-001 | Policy and HR assistant limited to approved documents, source links, permission checks | P3 | MISSING | none | Retrieval index, LLM adapter (PRD section 14 "AI retrieval" decision; not numbered in the PRD) |
| AI-002 | Natural-language report requests run under user's own permissions | P3 | MISSING | none | Depends on RPT and AI-001 |
| WFP-001 | Headcount and cost planning with attrition history and open requisitions | P3 | MISSING | none | Depends on PAY, REC, EMP history |

## 20. Cross-cutting acceptance criteria (section 6, AC IDs)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| AC-01 | Out-of-scope data: response contains none of it; attempt logged for sensitive objects | - | PARTIAL | Sections omitted from responses (employee-record-service.ts); sensitive.denied audit row (342-351) | Holds only for implemented modules; PAY, ATT and others absent |
| AC-02 | Change to salary, bank, statutory IDs, roles or policies audited with old/new, immutable | - | PARTIAL | AuditLog diff for bank, statutory, roles, policies; immutability triggers | No salary change path exists |
| AC-03 | Future-dated policy: calculation for earlier date uses earlier version | - | PARTIAL | lib/policy/resolve.ts as-of resolution; resolve.test.ts | No calculation consumer (payroll, attendance) |
| AC-04 | Pending request on leave or left approver routes to delegate or next approver automatically | - | PARTIAL | Delegation, SLA escalation, reroute on exit (engine, employment-history-service.ts:25) | No production requests to exercise it |
| AC-05 | Payroll run preparer cannot approve it; refusal names reason | - | MISSING | sod.ts pattern exists; no payroll run | Payroll run approval |
| AC-06 | Integration outage: core HR succeeds; dependent step shows pending with retry | - | PARTIAL | Core HR does not depend on queues; jobs retry with backoff | No integration with an external outage to test |
| AC-07 | 360 px phone: punch, leave application, payslip complete without horizontal scroll | - | UNVERIFIED | none | Punch, leave and payslip do not exist; no responsive tests |
| AC-08 | Bulk import with errors: every failed row has a reason; nothing committed until confirm | - | MISSING | none | Import (PLT-009) |
| AC-09 | Anomaly warning: employee sees records and adds context; no automatic penalty | - | MISSING | none | Anomaly module |
| AC-10 | Locked payroll period: locked amounts unchanged; adjustment queued | - | MISSING | PeriodLock table only | Payroll lock and adjustment queue |

## 21. Role and permission matrix (section 7)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| ROLE-SA | Super Admin row (V E All; g salary; V attendance; configuration G all) | - | PARTIAL | role-templates.ts code super_admin; PLATFORM admin separate | Cell check pending; attendance and payroll cells have no data |
| ROLE-OA | Organization Admin row (V C E; role assignment G) | - | UNVERIFIED | role-templates.ts organization_admin | Cell check vs fixture (fixture uses repo PRD copy) |
| ROLE-HRA | HR Admin row (V C E D All; approve; configuration G HR policies) | - | PARTIAL | hr_admin template; employee CRUD; approvals A | Payroll cell and attendance cells absent |
| ROLE-HRE | HR Executive row (Dept or Loc scope, non-payroll fields) | - | UNVERIFIED | hr_executive template | Loc scope (branch) enforcement not verified |
| ROLE-PA | Payroll Admin row (C E payroll run; approve payment; X export) | - | MISSING | payroll_admin template exists; no payroll run | Payroll module |
| ROLE-FE | Finance Executive row (approve expenses; export finance) | - | MISSING | finance_executive template exists; no expenses | Expense module |
| ROLE-DH | Department Head row (Dept scope; approve) | - | PARTIAL | department_head template; dept head routing (routing.ts) | Dept budget view, requisition approval |
| ROLE-MG | Manager row (T scope; approve team) | - | PARTIAL | manager template; team scope; approvals inbox API | No manager UI |
| ROLE-TL | Team Lead row (team view, feedback inputs) | - | UNVERIFIED | team_lead template | No team view screens |
| ROLE-RC | Recruiter row (requisitions, candidates) | - | MISSING | recruiter template exists; no recruitment | Recruitment module |
| ROLE-IT | IT or Asset Manager row (assets CEDA) | - | MISSING | it_asset_manager template exists; no assets | Asset module |
| ROLE-EE | Employee row (self-service, own records, requests) | - | PARTIAL | employee template; own record view; ESS placeholder | ESS and requests |
| ROLE-AU | Auditor row (read-only, masked unless granted) | - | UNVERIFIED | auditor template; audit read permission | Cell check; masked-field check |
| RULE-1 | Field-level protection for salary, bank, identity, medical, disciplinary | - | PARTIAL | field groups enforced; salary absent | Salary data (PLT-005) |
| RULE-2 | Segregation of duties (payroll preparer, bank change, self-approval) | - | PARTIAL | lib/access/sod.ts; role-guards; self-approval blocked | Payroll and bank-change SoD |
| RULE-3 | Reporting-relationship access follows live hierarchy, no cached lists | - | COMPLETE | scope.ts resolves team per request; reporting lines live | - |
| RULE-4 | Delegation of permission or approval for date range, default max 30 days, logged reason; non-delegable items | - | PARTIAL | Approval delegation complete; maxDelegationDays default 30; non-delegable.ts | Permission delegation refused (not built) |
| RULE-5 | Clone template; changes breaking rule 2 refused at save naming conflicting pair | - | COMPLETE | role-service.ts clone, grants; sod.ts refusals; role-service.test.ts | - |
| RULE-6 | Permission-change audit (who, when, old/new, reason) and notify affected user | - | COMPLETE | role-service audit with reason; NT-06 via notify-role-change.ts | - |
| RULE-7 | Quarterly access review report to admins | - | PARTIAL | settings/access-review page and service (confirm/revoke) | No quarterly schedule or report; reminder handler not registered |
| RULE-8 | Multi-role union; segregation evaluated across all roles | - | PARTIAL | buildAccess union (rbac.ts); SoD across roles UNVERIFIED | Cross-role SoD evidence |
| ROLE-AUDIT | Audit log readable by Super Admin, Org Admin and Auditor; editable by none | - | UNVERIFIED | audit:read permission; immutability complete | Which templates hold audit:read not verified |

## 22. End-to-end workflows (section 8)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| W-1 | Leave request (balance, approval, ledger, cancel, SLA escalation) | - | MISSING | none | Leave module |
| W-2 | Attendance regularization | - | MISSING | none | Attendance module |
| W-3 | Expense claim | - | MISSING | none | Expense module |
| W-4 | Requisition to joining | - | PARTIAL | Employee create and invite; approval engine | No requisition, candidate, offer, pre-boarding |
| W-5 | Resignation to exit | - | PARTIAL | Exit event; reroute approvals on exit | No resignation, clearance, settlement, letters |
| W-6 | Payroll month-end with variance, second approver, lock | - | MISSING | none | Payroll module |
| LIFECYCLE | Hire-to-exit lifecycle figure (10 steps, one record) | - | PARTIAL | Steps 3 (hire via create), probation-free employment events, exit event | Requisition, pre-boarding, probation, reviews, promotion UI, settlement |

## 23. Conceptual data model and constraints (section 11)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| §11-1 | Organization domain: tenant, legal entity, branch, department, designation, reporting line | - | COMPLETE | Tenant, LegalEntity, Branch, Department, Designation, ReportingLine | - |
| §11-2 | Identity and access domain: user account, role, permission, role assignment, audit event | - | COMPLETE | User, RoleDefinition, RoleGrant, UserRole, AuditLog | Names differ from PRD (acceptable mapping) |
| §11-3 | Employee core: employee, employment event, employee document, bank account, statutory identifier, dependent contact | - | COMPLETE | Employee, EmploymentEvent, Document, BankAccount, StatutoryIdentifier, DependentContact | - |
| §11-4 | Time and leave: shift roster, attendance punch, attendance day, regularization, leave ledger, holiday calendar | - | PARTIAL | PunchLog, AttendanceDay, Shift, LeaveRequest, LeaveBalance | No roster, regularization, ledger or holiday calendar |
| §11-5 | Pay: salary structure, compensation record, payroll run, payslip line, statutory rule set, expense claim | - | MISSING | none | Pay domain |
| §11-6 | Talent: job requisition, candidate, application, offer, review cycle, performance review | - | MISSING | none | Talent domain |
| §11-7 | Work and assets: task, asset assignment, support ticket, policy document, policy acknowledgement, training record | - | PARTIAL | PolicyVersion (policy document) only | Others absent |
| §11-8 | Automation: workflow definition, workflow run, approval request, approval step, notification, webhook endpoint | - | PARTIAL | ApprovalRequest, ApprovalStep, Notification exist | Workflow and webhook models absent |
| §11-9 | Every table carries tenant_id and audit fields | - | COMPLETE | tenantId on all tenant tables; RLS | - |
| §11-10 | Employee belongs to exactly one legal entity, department, designation and branch at any date | - | CONFLICT | Employee.legalEntityId required; departmentId, designationId, branchId nullable | Enforce or change PRD-approved rule (log decision) |
| §11-11 | Reporting lines effective-dated; only one primary line active at a time | - | COMPLETE | ReportingLine; DB overlap constraints (employment_history migration) | - |
| §11-12 | User account links to zero or one employee | - | COMPLETE | User.employeeId optional and unique | Tenant service comment contradicts this (doc drift) |
| §11-13 | Leave balances not stored; balance = sum of ledger entries | - | CONFLICT | LeaveBalance stores entitled and used | Replace with ledger-derived balance before leave build |
| §11-14 | Payroll run belongs to pay period and pay group; points to statutory rule-set versions | - | MISSING | none | Payroll model |
| §11-15 | Approval request points to source object and has many steps | - | COMPLETE | ApprovalRequest.sourceType/sourceId; ApprovalStep | Only test source types registered |
| §11-16 | Candidate has many applications; accepted application linked to employee | - | MISSING | none | Recruitment |
| §11-17 | Asset has many assignments, at most one open | - | MISSING | none | Asset module |
| §11-18 | Unique: employee code and official email per tenant | - | PARTIAL | Employee code unique per tenant (@@unique tenantId+code); email not unique per tenant | Official email uniqueness |
| §11-19 | Unique: one attendance day per employee per date | - | COMPLETE | AttendanceDay @@unique(tenantId, employeeId, date) | Table only, no writer |
| §11-20 | Unique: leave ledger postings carry idempotency key | - | MISSING | none | Ledger |
| §11-21 | Unique: one payslip line per run, employee and component | - | MISSING | none | Payroll |
| §11-22 | Reporting lines for one employee cannot overlap in time | - | COMPLETE | DB constraint (employment_history migration) | - |
| §11-23 | One open asset assignment per asset | - | MISSING | none | Asset module |
| §11-24 | Keyed hash of each statutory identifier unique within tenant | - | COMPLETE | StatutoryIdentifier @@unique(tenantId, type, valueHash) | - |
| §11-25 | Indexes: attendance punches by employee and time | - | COMPLETE | PunchLog @@index(tenantId, deviceUserId, punchedAt) | Index for employee not by deviceUserId (minor) |
| §11-26 | Indexes: approval inbox by approver, status, age | - | COMPLETE | ApprovalStep @@index(tenantId, resolvedApproverUserId, status, createdAt) | - |
| §11-27 | Indexes: leave ledger by employee, type, posting date | - | MISSING | none | Ledger |
| §11-28 | Indexes: audit events by object and actor, time-ordered | - | COMPLETE | AuditLog indexes | - |
| §11-29 | Indexes: notifications by user and unread state | - | COMPLETE | Notification @@index(tenantId, userId, readAt, createdAt) | - |
| §11-30 | Indexes: employment events by employee and effective date | - | COMPLETE | EmploymentEvent @@index(tenantId, employeeId, effectiveDate) | - |
| §11-31 | Sensitive: salary, compensation, payslip lines encrypted, masked in reports | - | MISSING | none | Salary model |
| §11-32 | Sensitive: bank account shows only last four digits; encrypted | - | COMPLETE | BankAccount accountLast4, encrypted number and IFSC | - |
| §11-33 | Sensitive: government IDs encrypted; never logged; keyed hash for duplicate checks | - | COMPLETE | StatutoryIdentifier value encrypted, valueHash keyed HMAC | - |
| §11-34 | Sensitive: date of birth, address, phone role-based | - | COMPLETE | Employee personal section gated by employee:read-personal | - |
| §11-35 | Sensitive: medical, disability, dependents HR-only, excluded from manager views and exports | - | COMPLETE | DependentContact medical field group; exports are audit-only | - |
| §11-36 | Sensitive: selfie images and punch coordinates, HR and employee only, 90-day retention | - | MISSING | none | Attendance |
| §11-37 | Sensitive: grievance and disciplinary records, named handlers only | - | MISSING | disciplinary group exists; no grievance cases | Case module (SVC-004) |
| §11-38 | Sensitive: candidate data and resumes, consent, anonymise after 12 months | - | MISSING | none | Recruitment |
| §11-39 | Sensitive: Aadhaar not collected unless legal review | - | COMPLETE | Aadhaar absent from StatutoryIdType (comment cites PRD 11) | - |
| §11-40 | Multi-tenancy: data layer enforces isolation | - | COMPLETE | RLS, tenant scoping extension | Integration tests not executed in this review |
| §11-41 | Deletion: operational records deactivated or anonymised, audit append-only | - | PARTIAL | Deactivation for org units and users; audit append-only | No anonymisation job (AU-12) |

## 24. Integration and API requirements (section 12)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| §12-1 | Email delivery (required, phase 1): retry with backoff, in-app notice remains, admin sees failures | 1 | PARTIAL | email-provider.ts (SMTP via SMTP_URL); email-job.ts retry and dead; delivery log | Production SMTP configuration not evidenced in repo |
| §12-2 | Object storage for documents (required, phase 1): encrypted, signed links, failed scans quarantine | 1 | PARTIAL | storage-provider.ts S3; scan quarantine logic | Production scanner missing (blocker) |
| §12-3 | Identity provider SAML or OIDC (optional, phase 2) | 2 | MISSING | none | PLT-010 |
| §12-4 | Biometric attendance devices (optional, phase 2) | 2 | MISSING | iclock empty | ATT-011 |
| §12-5 | Bank payment files (required for payroll, phase 3) | 3 | MISSING | none | PAY-009 |
| §12-6 | Accounting software (optional, phase 3) | 3 | MISSING | none | PAY-013 |
| §12-7 | Statutory portals (required for payroll, phase 3) | 3 | MISSING | none | STA rows |
| §12-8 | SMS and WhatsApp provider (optional, phase 4) | 4 | MISSING | none | NTF-004 |
| §12-9 | Job boards and career page (optional, phase 4) | 4 | MISSING | none | REC-002 |
| §12-10 | Calendar (Google, Microsoft) (optional, phase 4) | 4 | MISSING | none | REC-005 |
| §12-11 | E-signature provider (optional, phase 4) | 4 | MISSING | none | DOC-006 |
| §12-12 | Background verification (optional, phase 4) | 4 | MISSING | none | Provider adapter |
| §12-13 | LLM provider for assistant (optional, phase 5) | 5 | MISSING | none | AI-001 |
| §12-14 | Learning platforms (optional, phase 5) | 5 | MISSING | none | LND-004 |
| §12-15 | Collaboration apps Slack and Teams (optional, phase 5) | 5 | MISSING | none | Approval quick actions |
| §12-16 | Public API principle: versioned REST under path version, 6-month overlap | 6 | PARTIAL | OpenAPI description at /api/docs (spec 43); routes are unversioned (/api/...) | Path version prefix |
| §12-17 | Public API: same permissions as UI; API tokens with scopes | 6 | MISSING | Session-only auth; no API tokens | Token model |
| §12-18 | Idempotency keys on every write that moves money or balances | 3 | MISSING | Job idempotency keys exist; no money or balance writes | Payment and ledger writes |
| §12-19 | Pagination, filtering, sorting on every list; no unbounded reads | - | PARTIAL | Cursor paging on notifications; as-of employee listing unpaged | Audit of all list endpoints |
| §12-20 | Rate limits per token and per tenant with headers and retry guidance | 6 | PARTIAL | express-rate-limit per IP and per email, in-memory per instance | Per tenant and per token; shared store |
| §12-21 | Webhooks for key events, signed, retried, with delivery log | 6 | MISSING | none | Webhook model and delivery |
| §12-22 | Consistent errors with machine code, human message, correlation ID | - | COMPLETE | error-handler.ts envelope; correlationId; rate-limit handler | - |
| §12-23 | Documentation and sandbox tenant before partners integrate | 6 | PARTIAL | /api/docs OpenAPI; no sandbox tenant | Sandbox tenant with sample data |
| §12-24 | Every integration job records attempts, last error, next retry; dead-letter list with one-click replay | - | COMPLETE | jobs/queue.ts, runner.ts; /admin/jobs replay and discard | No outbound integration yet to exercise it |
| §12-25 | Integration outage never blocks core HR; file-dependent payroll steps never complete by default | - | PARTIAL | Core HR independent of queue | Payroll absent |
| §12-26 | Credentials rotated on schedule; stored in secrets manager; never shown after entry | - | PARTIAL | Secrets in .env / env vars; no secrets manager or rotation process | Secrets manager, rotation |

## 25. Security, privacy and compliance (section 13)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| §13-SEC-1 | Authentication: 12-char passwords, breached list, MFA for privileged, credential-stuffing protection | P0 | COMPLETE | password-check.ts; MFA; per-IP and per-email login limits | MFA optional for all roles not offered (PRD says optional) |
| §13-SEC-2 | Session management: short access tokens, refresh rotation, idle timeout, revocation on role change or deactivation | P0 | COMPLETE | 15 min access token; refresh rotation; idle timeout; role read per request | - |
| §13-SEC-3 | Access control: deny by default, server-side per request and per field | P0 | COMPLETE | withTenant gates; field protection; omitted sections | - |
| §13-SEC-4 | Encryption in transit TLS 1.2+ everywhere, including internal calls | P0 | UNVERIFIED | Cookie secure flag in production; no TLS configuration or hosting in repo | Deployment config |
| §13-SEC-5 | Encryption at rest: DB and object storage; field-level keys in managed key service, rotated | P0 | PARTIAL | S3 SSE AES256; field encryption with versioned keys; keys in env (no managed KMS) | Managed KMS, rotation schedule, DB encryption evidence |
| §13-SEC-6 | Secrets: none in code or logs; central secrets manager with access audit | P0 | PARTIAL | No secrets in source (verified during review); .env is gitignored | Secrets manager and access audit |
| §13-SEC-7 | Documents: private storage, signed short-lived links, malware scan, access checked at download | P0 | PARTIAL | Private S3, signed links, scan job, access checked at download | Production scanner |
| §13-SEC-8 | Audit logging: append-only for sensitive reads and changes to pay, roles, bank, statutory IDs, policies; exportable; retained per policy | P0 | PARTIAL | AuditLog immutable; sensitive.read throttle; export | Pay changes absent; no retention policy job |
| §13-SEC-9 | API security: validation, output encoding, parameterized queries, rate limits, request-size limits, CORS allow-list, signed webhooks | P0 | PARTIAL | Zod validation; tagged-template SQL; CORS allow-list; helmet; rate limits | Explicit request-size limit not configured (express default); webhooks absent |
| §13-SEC-10 | Multi-tenant isolation enforced in data layer; automated cross-tenant read tests | P0 | COMPLETE | RLS migrations; tenant-scope.ts; rls.int.test.ts and isolation tests | Integration suites not executed in this review |
| §13-SEC-11 | Backup and recovery: encrypted backups, tested restores, targets in section 14 | P0 | UNVERIFIED | none in repo | Backup configuration and restore tests |
| §13-MON | Monitoring: alerts on failed-login spikes, privilege changes, mass exports, off-hours payroll | P1 | MISSING | Audit rows exist; no alerting | Alert rules |
| §13-DEV | Secure development: dependency scanning, static analysis, secret scanning, code review, threat model | P1 | MISSING | ESLint only; no CI, no scanners | CI pipeline and scanners |
| §13-PEN | Independent penetration test before first go-live and annually | P1 | MISSING | none | Engagement |
| §13-IR | Incident response plan with roles, severity, customer notice | P1 | MISSING | none in repo | Plan document |
| §13-PRV-1 | Notice and purpose: employees see what data is held and why | - | MISSING | none | Privacy notice screen |
| §13-PRV-2 | Consent where it is the basis (selfie, marketing, WhatsApp) recorded with time and wording | - | MISSING | none | Consent model |
| §13-PRV-3 | Data access and correction: view profile, download in standard format, correction via approval | - | MISSING | none | Download and correction flow |
| §13-PRV-4 | Minimisation: fields collected only when needed; optional marked | - | PARTIAL | Aadhaar not collected; optional fields in model | Field-level review |
| §13-PRV-5 | Retention and deletion by scheduled job with report | - | MISSING | Retention job not registered (schema comment only) | Retention job (AU-12) |
| §13-PRV-6 | Anonymous feedback results only when minimum group size met | - | MISSING | none | Survey module (ENG-002) |
| §13-PRV-7 | Bulk exports of sensitive fields need permission, logged, watermark or expiry | - | PARTIAL | Audit export permission-gated and logged; no sensitive-field export | Watermark, expiry |
| §13-PRV-8 | Third-party data processors listed, bound by agreement, reviewed yearly | - | UNVERIFIED | Process document not in repo | Register |
| §13-LEG-1 | Provident fund, ESI, PT, LWF, gratuity: effective-dated data, expert confirmation | - | MISSING | none | STA rows |
| §13-LEG-2 | Income tax deduction at source: regime, declarations, certificates | - | MISSING | none | STA-005 |
| §13-LEG-3 | India labour codes: wage definition, notice, hours, leave defaults reviewed before finalising | - | MISSING | none | Legal review; configuration |
| §13-LEG-4 | State shops and establishments: working hours, weekly offs, holidays configurable per branch | - | MISSING | none | Branch-level calendars |
| §13-LEG-5 | POSH: restricted case path and internal committee workflow | - | MISSING | none | SVC-004, HRO-006 |
| §13-LEG-6 | DPDP Act 2023 obligations (notice, consent, retention, deletion, breach notice, data principal rights) | - | MISSING | none | Privacy rows and breach process |
| §13-LEG-7 | Aadhaar: collect only where required; mask | - | COMPLETE | Aadhaar not collected | - |
| §13-LEG-8 | Cyber incident reporting process | - | MISSING | none | Incident plan (§13-IR) |
| §13-LEG-9 | Employee monitoring (selfie, location): legal review per customer | - | MISSING | none | Legal review (D-12) |
| §13-LEG-10 | Other countries out of scope for first release | - | COMPLETE | No other-country rules present | - |
| §13-CTRY | Country-specific behaviour in effective-dated rule sets naming jurisdiction, source, reviewer | - | MISSING | none | Rule-set registry (STA-001) |

## 26. Non-functional requirements and architecture (section 14)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| §14-ARCH-1 | Modular monolith with enforced module boundaries | - | PARTIAL | One deployable (apps/api); module folders; lint-boundaries.test.ts (30 tests) | Boundaries enforced for platformPrisma only; not per-module table access |
| §14-ARCH-2 | Backend language and framework: Node with TypeScript (decision D-1) | - | COMPLETE | Express 5 + TypeScript, Prisma 7 | - |
| §14-ARCH-3 | Frontend: React-based responsive web app, installable as PWA | - | PARTIAL | Next.js 16 responsive web app; no manifest or service worker | PWA manifest, service worker |
| §14-ARCH-4 | PostgreSQL primary store with RLS and JSON columns | - | COMPLETE | Prisma + PostgreSQL; RLS; Json columns | - |
| §14-ARCH-5 | Shared schema with tenant ID and row-level security | - | COMPLETE | tenantId + RLS | - |
| §14-ARCH-6 | REST with OpenAPI description | - | COMPLETE | describeRoute entries; /api/docs; openapi.test.ts | - |
| §14-ARCH-7 | Database-backed queue with idempotent jobs | - | COMPLETE | jobs/queue.ts with SKIP LOCKED; idempotency keys | - |
| §14-ARCH-8 | Reporting: read replica and materialised views first | - | MISSING | none | Reporting layer (RPT rows) |
| §14-ARCH-9 | Search: database full-text first | - | MISSING | none | Search over people, requests, documents, policies |
| §14-ARCH-10 | AI retrieval: permission-aware retrieval over approved documents behind an adapter | - | MISSING | none | Phase 5 |
| §14-PERF-1 | Read API p95 under 500 ms at nominal load | - | UNVERIFIED | No load tests | Load test |
| §14-PERF-2 | Write API p95 under 1.5 s at nominal load | - | UNVERIFIED | No load tests | Load test |
| §14-PERF-3 | Dashboard first meaningful content under 2 s | - | MISSING | Dashboard placeholder | Dashboard |
| §14-PERF-4 | Payroll draft for 500 employees within 5 minutes | - | MISSING | none | Payroll |
| §14-PERF-5 | Report export of 10,000 rows delivered asynchronously within 30 s | - | MISSING | Audit export streams; no async report export | Report export |
| §14-SCALE-1 | Design for 1,000 concurrent users per tenant group; load test to 3x | - | UNVERIFIED | none | Load test |
| §14-SCALE-2 | Absorb at least 10 punches per second at shift start | - | MISSING | none | Punch API |
| §14-AVAIL-1 | Core services monthly uptime 99.9 percent | - | UNVERIFIED | Health endpoints only; no hosting or monitoring config | Hosting, monitoring |
| §14-AVAIL-2 | Payroll cut-off days: no planned maintenance; elevated alerting | - | MISSING | none | Payroll |
| §14-REC-1 | Recovery point objective 15 minutes | - | UNVERIFIED | none | Backup configuration |
| §14-REC-2 | Recovery time objective 4 hours; restore tested quarterly | - | UNVERIFIED | none | Restore tests |
| §14-CONS-1 | Balance, ledger and payroll writes: ACID with idempotency keys; payroll lock atomic | - | PARTIAL | ACID via tenantTransaction; advisory locks; no ledger or payroll | Ledger and payroll |
| §14-CONS-2 | Reports and search eventually consistent, lag under 5 minutes, refresh time shown | - | MISSING | none | Reporting |
| §14-A11Y | WCAG 2.2 AA; usable from 360 px; full keyboard operation | - | UNVERIFIED | Shadcn/base-ui primitives; no axe or keyboard tests | Accessibility tests |
| §14-BROWSER | Latest two versions of major browsers and current mobile browsers | - | UNVERIFIED | none | Browser test matrix |
| §14-OBS-1 | Structured logs with correlation IDs | - | PARTIAL | correlation IDs in error envelope and audit; console.log logging, no structured logger | Logger |
| §14-OBS-2 | Metrics and traces for top ten user flows; alerts on error budget | - | MISSING | none | Metrics and tracing |
| §14-TEST-1 | Automated test pyramid: unit, integration and contract on every merge | - | PARTIAL | 82 API unit files; 22 integration files; openapi contract test; no CI | Run on every merge |
| §14-TEST-2 | Payroll and leave covered by fixed-input expected-output tests reviewed by domain expert | - | MISSING | none | Payroll and leave modules |
| §14-CICD-1 | Automated pipeline, staged environments, automated rollback, feature flags | - | MISSING | No CI, no environments, no flags | Pipeline |
| §14-MIG-1 | Expand-then-contract migrations, rehearsed on production-shaped data, tested rollback | - | UNVERIFIED | Migrations are additive in history; no rehearsal evidence; no migrate-deploy script | Process and tooling |

## 27. Reporting and analytics catalogue (section 15)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| RPT-A1 | Headcount and workforce movement | P1 | MISSING | Employment events exist; no report | Report |
| RPT-A2 | Attendance summary | P1 | MISSING | none | Depends on ATT |
| RPT-A3 | Absenteeism | P1 | MISSING | none | Depends on ATT, LVE |
| RPT-A4 | Late arrivals and regularizations | P2 | MISSING | none | Depends on ATT |
| RPT-L1 | Leave utilization | P1 | MISSING | none | Depends on LVE |
| RPT-P1 | Payroll register and cost | P1 | MISSING | none | Depends on PAY |
| RPT-P2 | Payroll variance | P1 | MISSING | none | Depends on PAY |
| RPT-P3 | Statutory returns pack | P1 | MISSING | none | Depends on STA |
| RPT-P4 | Salary distribution (suppressed below group size) | P2 | MISSING | none | Depends on PAY; D-9 |
| RPT-P5 | Expense summary and exceptions | P1 | MISSING | none | Depends on EXP |
| RPT-R1 | Recruitment funnel | P2 | MISSING | none | Depends on REC |
| RPT-R2 | Time to fill and time in stage | P2 | MISSING | none | Depends on REC |
| RPT-R3 | Source effectiveness | P3 | MISSING | none | Depends on REC |
| RPT-H1 | Attrition and retention | P2 | MISSING | EmploymentEvent exists | Report |
| RPT-H2 | Performance distribution | P3 | MISSING | none | Depends on PRF |
| RPT-H3 | Training and certification status | P3 | MISSING | none | Depends on LND |
| RPT-H4 | Department cost and composition | P2 | MISSING | none | Depends on PAY |
| RPT-O1 | Pending approvals and SLA | P1 | PARTIAL | Approvals inbox API and SLA data exist | Report and UI |
| RPT-O2 | Compliance and document due dates | P1 | PARTIAL | Document expiry job and DocumentReminder exist | Report and UI |
| RPT-O3 | Service desk performance | P2 | MISSING | none | Depends on SVC |
| RPT-O4 | Asset status | P2 | MISSING | none | Depends on AST |
| RPT-O5 | Automation impact | P3 | MISSING | none | Depends on AUT |
| RPT-O6 | Data quality (missing docs, stale details, duplicates, hierarchy gaps) | P2 | MISSING | none | Report |
| §15-RULE-1 | Each report states definition, source and last refresh; honours scope and field permission; exports as displayed | - | MISSING | none | Report framework |
| §15-RULE-2 | Aggregates about salary, ratings or surveys suppressed below five (configurable, D-9) | - | MISSING | none | Suppression rule |
| §15-DEL-1 | Scheduled reports sent as secure sign-in links, not attachments, for sensitive data | - | MISSING | none | Scheduling and secure links (AU-13) |
| §15-DEL-2 | Exports logged; large sensitive exports need export permission | - | PARTIAL | Audit export logged and permission-gated | Other exports |
| §15-DEL-3 | Saved filter or view private by default; shareable with role | - | MISSING | none | Saved views |
| §15-DEF-1 | Standing definition: fiscal year start configured per legal entity | - | COMPLETE | LegalEntity.fiscalYearStartMonth | - |
| §15-DEF-2 | Standing definition: headcount includes or excludes contractors and notice employees (D-10) | - | MISSING | Decision open | Decision D-10 |
| §15-DEF-3 | Standing definition: attrition denominator average of opening and closing headcount | - | MISSING | none | Report |
| §15-DEF-4 | Standing definition: working days from shift and holiday calendar | - | MISSING | none | Shift and holiday calendar |

## 28. Notifications (section 16)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| NT-01 | Request submitted (leave, expense, regularization, resignation) to current approver | P0 | PARTIAL | notification type exists; engine.ts sends on submit | No production submitters (leave, expense, regularization, resignation absent) |
| NT-02 | Approval pending past 50 and 90 percent of SLA | P0 | PARTIAL | sla-scan.ts; NT-02 marks reminded50At and reminded90At | No production steps |
| NT-03 | SLA breached: next approver and HR | P0 | PARTIAL | engine.ts 695-723 (NT-03) | No production steps |
| NT-04 | Decision made to requester, with reason on rejection | P0 | PARTIAL | engine.ts 557 (NT-04 with on-behalf-of) | No production steps |
| NT-05 | Account created or password reset to user (email, link expires) | P0 | COMPLETE | lib/auth/auth-notices.ts; invite and reset flows | - |
| NT-06 | Role or permission changed: user and admin who changed it (mandatory) | P0 | COMPLETE | notify-role-change.ts called from role-service and user-service | - |
| NT-07 | Missing punch detected to employee next morning (IN, MSG) | P1 | MISSING | none | Attendance |
| NT-08 | Regularization monthly cap close to limit | P2 | MISSING | none | Attendance |
| NT-09 | Attendance lock approaching (three days, one day before) | P1 | MISSING | none | Attendance lock |
| NT-10 | Leave starting tomorrow for team member (optional, off) | P3 | MISSING | none | Leave |
| NT-11 | Leave balance low or expiring | P2 | MISSING | none | Leave |
| NT-12 | Document expiring to employee and HR at lead times | P1 | PARTIAL | document-expiry.ts sends NT-12; DocumentReminder once per lead time | Recipient set and template not fully verified |
| NT-13 | Policy published or revised, acknowledgement due | P1 | MISSING | none | DOC-005 |
| NT-14 | Payroll cut-off approaching | P1 | MISSING | none | Payroll |
| NT-15 | Payroll ready for approval | P1 | MISSING | none | Payroll |
| NT-16 | Payslip published, no amounts in email | P1 | MISSING | none | Payroll |
| NT-17 | Expense paid or rejected | P1 | MISSING | none | Expenses |
| NT-18 | Probation review due 30 and 7 days before end | P2 | MISSING | none | Probation |
| NT-19 | Onboarding task assigned or overdue | P2 | MISSING | none | Tasks |
| NT-20 | Interview scheduled or feedback overdue (candidate and interviewer) | P2 | MISSING | none | Recruitment |
| NT-21 | Resignation submitted to manager and HR | P1 | MISSING | none | Resignation |
| NT-22 | Clearance task assigned | P2 | MISSING | none | Exit |
| NT-23 | Ticket created, updated or breaching SLA | P2 | MISSING | none | Service desk |
| NT-24 | Integration or import failure to admin | P1 | PARTIAL | NT-24 sent on email job final failure | Import and integration failure paths absent |
| NT-25 | Anomaly warning batched daily, never sent as accusation | P3 | MISSING | none | Anomaly module |
| NT-26 | Birthday or work anniversary, opt-in | P3 | MISSING | none | Engagement |
| AU01 | Attendance day processing nightly and on demand | P1 | MISSING | none | Attendance |
| AU02 | Leave accrual per policy schedule with idempotency key | P1 | MISSING | none | Leave |
| AU03 | Year-end carry-forward and expiry with simulation | P1 | MISSING | none | Leave |
| AU04 | Approval escalation, continuous, with audit entry per reroute | P0 | PARTIAL | sla-scan job and reroute audit (approval.escalate) | No production steps |
| AU05 | Document and certification expiry scan, reminder once per lead time | P1 | COMPLETE | documents.expiry-scan job; DocumentReminder unique per lead time | Certification part depends on LND |
| AU06 | Probation and confirmation reminders, daily | P2 | MISSING | none | Probation |
| AU07 | Onboarding task bundle on joining confirmation, cancels with offer | P1 | MISSING | none | Tasks |
| AU08 | Exit clearance bundle on resignation acceptance | P2 | MISSING | none | Exit |
| AU-09 | Access revocation on last working day with confirmation list | P2 | MISSING | none | Scheduled revocation (ONB-011) |
| AU-10 | Payroll anomaly checks at draft run | P1 | MISSING | none | Payroll |
| AU-11 | Duplicate expense detection on submission; never auto-rejects | P1 | MISSING | none | Expenses |
| AU-12 | Retention and anonymisation weekly with dry-run first | P1 | MISSING | Retention job named in schema comment only, not registered | Retention job |
| AU-13 | Report scheduling sends secure links; skips recipients who lost access | P1 | MISSING | none | Reports |
| AU14 | Integration retry and dead-letter with replay | P1 | COMPLETE | jobs queue, retry, dead letter, replay at /admin/jobs | No outbound integrations yet |
| AU-15 | Workflow studio runs with loop limit and action cap | P3 | MISSING | none | Studio |
| AU-16 | Backup verification weekly with alert | P0 | MISSING | none | Backup verification job |

## 29. Unique features and recommended additions (sections 9, 10 notes, 16 UF)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| UF-A | Intelligent HR operations assistant | P3 | MISSING | none | AI-001, AI-002, §12-13 |
| UF-B | HR workflow automation studio | P3 (basic P1) | MISSING | none | AUT-001, APR-008 |
| UF-C | Proactive risk and anomaly detection | P2 basic, P3 advanced | MISSING | none | ATT-013, NT-25, AU-10, AU-11 |
| UF-D | Employee experience scorecard | P3 | MISSING | none | Indicators, definitions, data correction |
| UF-E | Employee lifecycle automation (state model, transitions, dry run) | P2 | MISSING | none | State model, cascades |
| UF-F | HR service desk | P2 | MISSING | none | SVC rows |
| UF-G | Workforce planning and attrition insights | P3 (defer) | MISSING | none | Defer until 12 months data |
| UF-H | Smart approval management (chains, delegation, SLA, self-approval block, complete history, preview) | P0/P1 | PARTIAL | Engine: chains, routing, delegation, SLA, history | Preview of path before publish; production use; UI |
| UF-I | Employee knowledge and policy hub (versioned policies, acknowledgement, search) | P1 basic | PARTIAL | policy versions with effective dates and history | Acknowledgement tracking; keyword search; superseded banner |
| UF-J | HR productivity and cost optimisation metrics | P3 | MISSING | none | Workflow instrumentation |
| UFK | Compliance calendar: statutory due dates, document expiries, probation ends | P1 | PARTIAL | Document expiry and reminders | Statutory due dates, probation, calendar view |
| UF-L | Policy simulation on real data before publishing | P2 | PARTIAL | Policy preview endpoint exists (config only) | Effect on real data |
| UFM | Payslip explainer without AI (line to formula and inputs) | P1 | MISSING | none | Payroll |
| UFN | HR data-quality score checklist | P2 | MISSING | none | Score (RPT-O6) |
| UFO | Employee data-correction path from any figure | P2 | MISSING | none | Correction flow (PRF-008, §13-PRV-3) |

## 30. Screens, dashboards and navigation (section 10)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| §10-RULE-1 | Inbox first: each role's home shows pending actions with age, owner, one-tap action | - | MISSING | Dashboard placeholder; ESS placeholder | Home screens per role |
| §10-RULE-2 | Three taps for frequent actions: punch, apply leave, approve, view payslip | - | MISSING | none | Punch, leave, payslip |
| §10-RULE-3 | One status vocabulary: draft, pending, approved, rejected, escalated, locked; never colour alone | - | UNVERIFIED | Status badge component exists; vocabulary not audited | Audit of statuses |
| §10-RULE-4 | Global search for people, requests, documents, policies, filtered by permission | - | MISSING | none | Search |
| §10-RULE-5 | Tables adapt to cards on phone | - | UNVERIFIED | none verified | Responsive tables |
| §10-RULE-6 | Forms explain: inline validation with reason and rule | - | PARTIAL | Zod validation with field errors (api-client, forms) | Rule-level explanations (policy lines) |
| §10-RULE-7 | Accessible by default: keyboard, focus, WCAG 2.2 AA, labels | - | UNVERIFIED | Labels present in forms; no accessibility audit | Accessibility review |
| §10-RULE-8 | Honest states: empty states explain next step; loading, success, failure with retry | - | PARTIAL | components/states (Loading, Error, Empty, Forbidden, ModuleLocked) | Empty-state copy per list; retry on all actions |
| §10-SCR-1 | Employee dashboard (home, attendance, leave, payslips, documents, requests, profile, team directory) | P1 | MISSING | ESS placeholder | Most screens |
| §10-SCR-2 | Manager dashboard (approvals inbox, team today, calendar, goals, probation) | P1 | MISSING | none | Team screens |
| §10-SCR-3 | HR operations (employee list and profile, org, policies, letters, bulk actions, document tracker, announcements, case list) | P1 | PARTIAL | Employee list and profile, org, policies, documents; no letters, bulk, announcements, cases | Missing screens |
| §10-SCR-4 | Payroll (calendar, run workspace, variance, approvals, payslip publishing, returns, reconciliation) | P1 | MISSING | none | Payroll |
| §10-SCR-5 | Recruitment (requisitions, jobs, pipeline, candidate, interviews, offers) | P2 | MISSING | none | Recruitment |
| §10-SCR-6 | Organisation administration (roles, entities, branches, policy config, workflow builder, integrations, audit, data import) | P0/P1 | PARTIAL | Roles, entities, branches, policies, audit log present; no workflow builder, integrations, import | Missing screens |
| §10-SCR-7 | Reports and analytics (library, builder, scheduled, saved views) | P1 basic | MISSING | none | Reports |
| §10-SCR-8 | Workflow automation (gallery, canvas, test runs, history, error log) | P3 | MISSING | none | Studio |
| §10-SCR-9 | Self-service on mobile (punch, apply, approve, payslip, ticket) | P1 | MISSING | none | Mobile-first screens |
| §10-JRN-1 | Journey: employee applies for leave under 30 seconds on a phone | - | MISSING | none | Leave |
| §10-JRN-2 | Journey: manager clears inbox, median under 10 seconds per item | - | MISSING | Inbox API only | Inbox UI |
| §10-JRN-3 | Journey: HR onboards joiner under 10 minutes without re-entry | - | MISSING | Employee create and invite exist | Candidate conversion, checklist |
| §10-JRN-4 | Journey: payroll admin closes month in one screen | - | MISSING | none | Payroll |
| §10-JRN-5 | Journey: employee asks policy question, answered with source section | - | MISSING | none | Policy search and assistant |
| §10-NAV-1 | Left sidebar on desktop and bottom bar on mobile, showing only modules the role can use | - | PARTIAL | Sidebar and visibility by permission (nav-config.ts); no bottom bar | Mobile bottom bar; dead links for attendance |
| §10-NAV-2 | Settings and administration under separate entry for admins | - | COMPLETE | Settings and /admin separated by layout | - |
| §10-NAV-3 | Persistent "Requests" entry showing submitted and waiting items | - | MISSING | none | Requests screen |
| §10-WF-1 | Wireframe: employee home (mobile) with punch card, leave chips, waiting on others, payslip, bottom bar | - | MISSING | none | Screen |
| §10-WF-2 | Wireframe: manager approvals inbox two-pane with team calendar and bulk select | - | MISSING | none | Screen |
| §10-WF-3 | Wireframe: payroll run workspace with steps, table, formula trail | - | MISSING | none | Payroll |
| §10-WF-4 | Wireframe: workflow builder canvas with test drawer | - | MISSING | none | Studio |
| §10-WF-5 | Wireframe: HR dashboard with four counters and charts | - | MISSING | none | HR dashboard |

## 31. Testing strategy (section 17)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| §17-LVL-1 | Unit tests on every commit | - | COMPLETE | 82 API test files, 12 web test files (run in this review: 1,301 API tests, 126 web tests) | - |
| §17-LVL-2 | Integration tests on every merge | - | PARTIAL | 22 integration files exist; not run in this review; no CI | CI |
| §17-LVL-3 | Contract tests on every merge | - | PARTIAL | openapi.test.ts coverage | CI |
| §17-LVL-4 | End-to-end tests on top journeys through real UI | - | MISSING | No e2e framework | E2E framework and suites |
| §17-LVL-5 | Domain verification of payroll, statutory, leave, attendance against expert outputs | - | MISSING | none | Modules and expert sign-off |
| §17-LVL-6 | Security: scanning, authorization tests, penetration test | - | PARTIAL | Authorization tests (route-cases, rls tests); no scanners; no pentest | Scanners, pentest |
| §17-LVL-7 | Performance: load, burst and soak against section 14 targets | - | MISSING | none | Load suite |
| §17-LVL-8 | Accessibility: automated and manual review each release | - | MISSING | none | Accessibility suite |
| §17-LVL-9 | User acceptance in pilot tenant | - | MISSING | none | Pilot |
| §17-HR-1 | Payroll and statutory fixed-input library; parallel run for two cycles | - | MISSING | none | Payroll |
| §17-HR-2 | Leave ledger property tests (balance equals ledger; idempotent accruals; rollover) | - | MISSING | none | Ledger |
| §17-HR-3 | Authorization matrix tests generated from section 7 for each role, object and action | - | PARTIAL | route-cases.ts permission matrix; prd-role-matrix.fixture.ts (set comparison only) | Cell-level generated tests (spec 42) |
| §17-HR-4 | Tenant isolation: tenant A attempts every read and write against tenant B identifiers | - | PARTIAL | rls.int.test.ts and isolation tests (42 tables, cross-tenant update/delete) | Not run here; MFA/reset/policy-only tables not behaviourally tested (per investigation) |
| §17-HR-5 | Attendance edge cases (midnight shifts, time zones, duplicate punches, offline sync, geofence) | - | MISSING | none | Attendance |
| §17-HR-6 | Workflow engine: delegation chains, timers, concurrent approvals, retries, loop detection | - | PARTIAL | approvals int tests (25 and 27 cases); loop detection test | Concurrency and cross-module flows |
| §17-HR-7 | Data import: invalid rows, duplicates, encoding; reconciliation reports | - | MISSING | none | Import (PLT-009) |
| §17-DATA | Test data: synthetic only; anonymised migration rehearsal with reviewed script | - | PARTIAL | Seed uses synthetic Acme data | Anonymisation script; seed has hard-coded demo password |
| §17-GATE-1 | All P0 and P1 acceptance criteria pass for the phase | - | PARTIAL | Phase 1 partly built | P1 items absent |
| §17-GATE-2 | No open critical or high security finding | - | UNVERIFIED | No scan evidence | Scanners |
| §17-GATE-3 | Domain verification signed off for payroll, statutory, leave, attendance | - | MISSING | none | Modules |
| §17-GATE-4 | Performance targets met on production-like environment | - | UNVERIFIED | none | Environment, load tests |
| §17-GATE-5 | Restore from backup rehearsed within last quarter | - | UNVERIFIED | none | Backup process |
| §17-GATE-6 | Rollback plan written and tested for migrations | - | UNVERIFIED | none | Plan |
| §17-TRACE | Each section 6 requirement ID maps to at least one automated test | - | PARTIAL | prd-traceability file exists in repo (other PRD copy); tests named by ID only in part | Map to this PRD's IDs |

## 32. Phases and gates (section 18)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| PH-1 | Phase 1 Foundation: org setup, auth with MFA, RBAC with field permissions, audit, employee records and history, document store, approval engine v1, notifications, bulk import, policy framework | - | PARTIAL | All present except bulk import; approval engine has no production callers | Bulk import, production callers, scanner, SMTP config |
| PH-1-GATE | Phase 1 completion: employees imported with history; roles enforced by tests; audit complete; performance baseline | - | PARTIAL | History and tests exist | Import, performance baseline |
| PH-2 | Phase 2 Attendance, leave, self-service: shifts, geofence, regularization, leave ledger, holidays, portal, manager inbox, reports, biometric import | - | MISSING | none | Entire phase |
| PH-2-GATE | Pilot customer runs a full month without spreadsheets; attendance lock works | - | MISSING | none | Phase 2 |
| PH-3 | Phase 3 Payroll, documents, expenses, statutory: salary, engine, variance, maker-checker, payslips, bank files, India statutory, FnF, expenses, loans, letters, tax declarations | - | MISSING | Document store partly ready | Entire phase |
| PH-3-GATE | Two parallel payroll cycles match; statutory files accepted; pen test closed | - | MISSING | none | Phase 3 |
| PH-4 | Phase 4 Recruitment, onboarding, performance, assets, service desk, engagement basics | - | MISSING | none | Entire phase |
| PH-4-GATE | Hire flows from requisition to first payroll with no re-entry; exit clearance gates FnF | - | MISSING | none | Phase 4 and 3 |
| PH-5 | Phase 5 Automation, analytics, assistant, planning | - | MISSING | none | Entire phase |
| PH-5-GATE | Assistant meets agreed accuracy; no red-team leak; customer runs self-built workflow | - | MISSING | none | Phase 5 |
| PH-6 | Phase 6 SaaS readiness, integrations, mobile, expansion | - | MISSING | Tenant provisioning exists (partial); no billing, public API, mobile | Phase 6 |
| PH-6-GATE | New tenant onboarded without engineering help; DR drill; second market rule sets reviewed | - | MISSING | none | Phase 6 |

## 33. Key performance and business metrics (section 21)

| ID | Requirement | Pri | Status | Evidence | Missing work |
|---|---|---|---|---|---|
| KPI-ADOPT-1 | Active employee share (signed in or punched weekly) | - | MISSING | No event instrumentation | Metric definition and instrumentation |
| KPI-ADOPT-2 | Mobile punch share | - | MISSING | No punches | Punch module |
| KPI-EFF-1 | Approval turnaround median under 24 hours | - | UNVERIFIED | Engine timestamps (submittedAt, decidedAt) exist | Metric query and production approvals |
| KPI-EFF-2 | Escalation rate under 10 percent | - | UNVERIFIED | Escalation rows exist | Production approvals |
| KPI-EFF-3 | HR time per payroll cycle 50 percent lower | - | MISSING | none | Payroll |
| KPI-QUAL-1 | Post-lock payroll corrections below 1 percent | - | MISSING | none | Payroll |
| KPI-QUAL-2 | Payroll variance resolved before lock 100 percent | - | MISSING | none | Payroll |
| KPI-QUAL-3 | Data completeness 95 percent | - | MISSING | none | Data-quality score (UFN) |
| KPI-SVC-1 | Tickets resolved within SLA 90 percent | - | MISSING | none | Service desk |
| KPI-SVC-2 | Assistant answer accuracy | - | MISSING | none | AI module |
| KPI-ENG-1 | Policy acknowledgement completion 95 percent | - | MISSING | none | DOC-005 |
| KPI-HIRE-1 | Time to fill | - | MISSING | none | Recruitment |
| KPI-REL-1 | Uptime 99.9 percent; restore tested quarterly | - | UNVERIFIED | none | Hosting, restores |
| KPI-SEC-1 | Confirmed unauthorised access events: zero | - | UNVERIFIED | No incident data; no alerting | Monitoring |
| KPI-BUS-1 | Pilot-to-paid conversion and retention | - | MISSING | Not a product feature | Business metric |
| KPI-BUS-2 | Customer-reported value (method stated) | - | MISSING | Not a product feature | Business metric |

## 34. Risks, decisions, questions, assumptions (not counted as requirements)

| ID | Item | Status | Note |
|---|---|---|---|
| R-01..R-13 | Risk register entries (payroll correctness, scope creep, etc.) | n/a | Tracked for planning, not requirements |
| D-1 | Backend language and framework | COMPLETE | Node with TypeScript, Express 5, Prisma 7 chosen |
| D-2 | Pilot customer and segment | UNVERIFIED | No evidence in repo |
| D-3 | Multi-tenancy model | COMPLETE | Shared schema with RLS |
| D-4 | Proration method for joiners, leavers, loss of pay | MISSING | Payroll not built |
| D-5 | Payroll approval model (maker-checker on by default) | MISSING | Payroll not built |
| D-6 | Retention periods per record type | MISSING | No counsel-confirmed table |
| D-7 | Recruitment: build or integrate ATS | MISSING | Recruitment not built |
| D-8 | Performance and scale targets validated with pilot | MISSING | No load data |
| D-9 | Minimum group size for aggregates (default 5) | MISSING | No aggregate reports |
| D-10 | Headcount definition (contractors, notice employees) | MISSING | Not decided |
| D-11 | Team size and phase timing | n/a | Planning |
| D-12 | Employee monitoring features (selfie, location) | MISSING | Not decided |
| Q-1..Q-8 | Open questions (devices, personas, price, banks, multi-entity, languages, e-signature, data residency) | n/a | Customer input required |
| A-1..A-6 | Assumptions (India first, SaaS, web-first, compliance professional, performance data not ratings) | n/a | Assumptions; A-6 is reflected in design (no automatic ratings) |

Module-level Given/When/Then acceptance criteria (section 6, about 40 scenarios) are not separately numbered. Each is covered by the module rows above; none is verifiable end to end today except the MGR/HRO/employee-profile scenarios that rely on implemented screens.
