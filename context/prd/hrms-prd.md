# HRMS Product Requirements Document & Functional Specification

Oct 12, 2026 · @ADITYA

## 1. Executive Summary

We will build a configurable, India-first HRMS that covers the employee lifecycle from hiring to exit, and wins on workflow automation and explainable operations rather than on feature count. The first commercial release (MVP) targets companies with 50 to 500 employees that outgrow spreadsheets and attendance-only tools.

**Core positioning.** Most HRMS products already cover attendance, leave and payroll. The gap worth attacking is the glue between them: policies that are configurable instead of hardcoded, approvals that route themselves, and one employee record that flows through every module without re-entry.

**Key decisions this PRD recommends** (each is listed again in section 20 for sign-off):

- Build a **modular monolith** with multi-tenant-ready data design from day one, and defer microservices until a module's load or team ownership justifies splitting it.

- Launch **India payroll and statutory compliance** first, behind a country-rule abstraction so other jurisdictions can be added without rewriting the payroll engine.

- Make **policy configuration and the approval engine** foundation features (P0), because attendance, leave, expenses and exits all depend on them.

- Use **rules and workflows first, AI second**. The AI assistant is retrieval-based, permission-aware and read-mostly, and ships in Phase 5.

- Treat every algorithmic flag as a **warning for human review**, never an automatic penalty.

**Delivery.** Six phases, P0 to P3 priorities. A usable core (employees, permissions, attendance, leave, approvals) lands in Phases 1 and 2. Payroll follows in Phase 3, since it needs trustworthy attendance and leave data. Full detail is in section 18.

**Assumptions.** Where the brief was silent, this document states an assumption and flags it in section 20 instead of blocking on questions. Competitor facts in section 4 come from public vendor pages and are dated; anything not verifiable is marked as such.

## 2. Product Vision and Objectives

**Vision.** One trustworthy employee record, and workflows around it that run themselves, so HR teams spend their time on people instead of chasing approvals and reconciling spreadsheets.

### Objectives

|ID|Objective|How we will know|
|---|---|---|
|OBJ-1|Remove manual re-entry between modules|An employee's data is entered once; hire-to-exit needs no duplicate forms|
|OBJ-2|Make policy configurable, not hardcoded|A new attendance, leave or approval rule is changed by an admin without a code release|
|OBJ-3|Payroll that closes with few corrections|Payroll variance reviewed before lock; post-lock corrections trend toward zero|
|OBJ-4|Approvals that never stall|Every approval has an owner, a deadline and an escalation path|
|OBJ-5|Explainable operations|Every flag, score and automated action shows its inputs and who can correct them|
|OBJ-6|Secure by default|Least-privilege access, field-level protection of salary and ID data, full audit trail|

### Non-goals for the first release

- Replacing accounting software, an LMS or a full applicant-tracking suite. We integrate first and build native versions later.

- Employee monitoring such as screen capture, keystroke logging or productivity scoring.

- Payroll for countries other than India (the design must allow it; the content ships later). Predictive judgments about individual employees.

### Guiding principles

1. **Configure, don't hardcode.** Companies differ; the product encodes mechanisms, not one company's policy.

2. **Human in the loop.** Algorithms advise; people decide. A flag is a warning, not a violation.

3. **Transparency to the employee.** Employees see the data used about them and can dispute it.

4. **Auditability.** Sensitive changes record who, what, when, from-value and to-value.

5. **Simple before clever.** Use a rule or a workflow before reaching for AI.

## 3. Target Customers and User Personas

**Primary segment (assumption A-1):** Indian companies with 50 to 500 employees in services, education, IT, travel, healthcare and light manufacturing, currently using spreadsheets, a biometric export and a separate payroll tool. **Secondary segment:** companies of 500 to 2,000 employees with several branches. Enterprises above that size and non-Indian markets are out of scope until Phase 6.

|Segment|Typical pain|What they need first|
|---|---|---|
|50 to 150 employees, one or two locations|HR is one or two people; payroll done in spreadsheets; attendance disputes every month|Attendance, leave, payroll with statutory reports, self-service|
|150 to 500, several branches|Policies differ by branch; approvals stall; documents scattered|Location-wise policies, approval engine, document vault, reports|
|500 to 2,000, multiple entities|Several legal entities, manual consolidation, audit pressure|Multi-entity payroll, role segregation, audit trail, integrations|

### Personas

|Persona|Goal|Main frustrations today|Success looks like|
|---|---|---|---|
|**Employee** (Priya, 27, desk or field)|Punch in, apply for leave, see payslip without asking HR|Does not know leave balance; payslip by email; attendance corrected by phone call|Everything self-service on a phone in under three taps|
|**Manager** (Arjun, leads 12)|Approve quickly, know who is out, give feedback|Approvals buried in chat; no view of team workload|One inbox of pending items with context|
|**HR executive** (Meera)|Run daily operations without errors|Chasing documents, answering the same policy questions, manual letters|Checklists complete themselves; letters generate in one click|
|**Payroll admin**|Close payroll on time and correctly|Late attendance data, last-minute changes, reconciling by hand|A reviewed, variance-checked payroll with a clear lock|
|**Business owner** **or HR head**|Control cost and compliance|No single view of headcount cost and pending risks|Dashboard of headcount, cost, attrition and overdue items|
|**IT or asset** **manager**|Issue and recover assets, grant and revoke access|Exit clearance by email; forgotten laptops and accounts|Asset and access tasks created automatically at joining and exit|
|**Auditor**|Verify controls and history|Missing trail of who changed salary or leave|Read-only access with a complete, exportable audit log|

Personas are working hypotheses. Validate them with five to eight customer interviews before Phase 2 design is frozen (open question Q-2 in section 20).

## 4. Competitive Analysis

Every major competitor already covers core HR, attendance, leave and workflow basics, so those are table stakes. The openings are in configurability at the entry tier, payroll that is not sold separately, and operations that explain themselves. Information below is as of 12 October 2026, taken from vendor pages where possible; third-party figures are labelled.

|Product|Target segment|Payroll|Automation and AI (vendor-stated)|Published pricing|
|---|---|---|---|---|
|Keka|Growing Indian mid-size firms, also GCC and US|Native India payroll with PF, ESI, LWF, TDS reports, loans, expenses, gratuity|Workflow automation, custom reports and headcount planning sit in the top HRMS tier (Growth); Keka AI; Helpdesk and API/webhooks are add-ons|Plan prices not shown on the pricing page; free trial or demo|
|greytHR|Small to large Indian businesses|Included in paid plans with PF, ESI, PT, TDS|Biometric attendance and shifts in Growth; geo-attendance and face recognition in Premium; Recruit ATS is a separate per-recruiter fee|Vendor says from INR 30 per employee; first 50 employees covered by a standard monthly price, then per-employee-per-month (calculator); Premium is quoted|
|Zoho People|SMBs, strongest inside the Zoho ecosystem|Separate product (Zoho Payroll); not part of any People tier|Not verified from the vendor in this research|Third-party sources cite INR 48 to 192 per user per month with a five-user minimum and a free tier up to five users; the vendor's own page could not be opened, so treat as unverified|
|Darwinbox|Mid-market and enterprise, multi-country|Native payroll as part of the HCM suite|Sense AI, low-code Studio with 300+ connectors, an MCP server; Cortex,an AI-native platform, announced 5 Aug 2026 with design partners|No list pricing; quotes by headcount and modules|
|BambooHR|SMBs, US-centric|Add-on, US employees only; time and attendance is also an add-on|Workflows and approvals in all plans; AI assistant that deepens by tier; 150+ integrations|Core USD 10.25, Pro 17.50, Elite 25 per employee per month above 25 employees; flat monthly rates at or below 25|

### What is industry standard (we must match)

- Employee records, documents, org structure and self-service with a mobile app. Leave and attendance with geofencing and selfie punch (Keka's mid tier, greytHR's top tier).

- India statutory payroll for PF, ESI, PT and TDS where the product targets India. Goals, 360 reviews and calibration (Keka Growth, BambooHR Pro).

- An AI assistant for HR questions: BambooHR, Keka and Darwinbox all market one, so a chatbot alone will not differentiate us.

### Gaps worth investigating (not claims about the market)

1. **Workflow automation at the entry tier.** Keka places it in its top HRMS tier. Validate with buyers whether including it in the base product wins deals.

2. **Payroll bundled with HR.** Zoho and BambooHR sell payroll separately. We bundle India payroll from the start.

3. **Explainable flags with a dispute path.** None of the sources reviewed describe an employee-visible correction process for algorithmic flags. This needs product research before we call it unique.

4. **Policy simulation.** Previewing the effect of a leave or attendance policy before it goes live was not found in the pages reviewed.

5. **Transparent pricing.** Darwinbox quotes privately and BambooHR needs a quote form for final prices. Published pricing is a low-cost positioning choice.

**Limits of this research.** Vendor pages describe marketing claims, not verified behaviour. Feature depth, implementation effort and real uptime need hands-on trials and customer interviews before positioning is final. Customer counts quoted by vendors (for example Keka's 12,500 and greytHR's 27,000 companies) are their own claims.

### Sources

<u>Keka pricing and plan features, opened 12 Oct 2026</u>

- <u>greytHR pricing, plan comparison</u> and price calculator <u>BambooHR pricing, opened 12 Oct 2026</u>

- <u>Darwinbox Cortex announcement (Bernama)</u> and ERP Research profile <u>Zoho People pricing, third-party summary (HROne)</u> and Capterra India listing

## 5. Complete Module Inventory

The brief lists 16 modules (A to P). Four more are added because the others cannot work without them: platform foundation, a shared approval and workflow engine, document management, and statutory compliance. Complexity is S (small), M, L or XL, and priority follows section 18.

|ID|Module|Primary users|Priority|Complexity|Phase|
|---|---|---|---|---|---|
|Q|**Platform foundation:** tenants, organizations, authentication, RBAC, audit log, configuration|Admin, all|P0|L|1|
|R|**Approval and workflow** **engine:**routing, delegation, escalation, history|All|P0|L|1, extended in 5|
|S|**Notification service:**in-app, email, optional WhatsApp or SMS, preferences|All|P0|M|1|
|T|**Document management:** secure storage, templates, letters, e-sign hooks|HR, Employee|P0|M|1, extended in 3|
|A|Employee information management|HR, Employee|P0|L|1|
|D|Attendance and workforce management|Employee, Manager, HR|P1|XL|2|
|E|Leave and holiday management|Employee, Manager, HR|P1|L|2|
|I|Employee self-service portal|Employee|P1|M|2|
|J|Manager portal|Manager|P1|M|2|
|K|HR operations and administration|HR|P1|L|1 to 2|
|F|Payroll and compensation|Payroll, Finance|P1|XL|3|
|U|Statutory compliance (India): PF, ESI, PT, TDS, LWF, gratuity, returns|Payroll|P1|XL|3|
|L|Expense, reimbursement and loans|Employee, Finance|P1|L|3|
|P|Reports, analytics and dashboards|All|P1 basic, P2 advanced|L|2 onward|
|B|Recruitment and ATS|Recruiter, HR|P2|L|4|
|C|Onboarding and offboarding|HR, IT, Manager|P2 (basic checklist P1)|L|4|
|G|Performance management and KPIs|Manager, Employee|P2|L|4|
|H|Task and work management|Manager, Employee|P2|M|4|
|M|Asset and IT access management|IT, HR|P2|M|4|
|V|HR service desk|Employee, HR|P2|M|4|
|N|Learning and development|Employee, HR|P3|L|5|
|O|Engagement and communication|Employee, HR|P2 (announcements) / P3 (surveys)|M|4 to 5|
|W|Automation studio, AI assistant, workforce planning|HR, Management|P3|XL|5|
|X|Integrations, public API, mobile apps, multi-tenant SaaS operations|Admin, partners|P2 to P3|XL|6|

### Dependencies that shape the order

- Every module needs Q (identity, roles, audit) and R (approvals), which is why both are P0.

- Payroll (F) needs trusted attendance (D) and leave (E) data, so it follows them.

- Onboarding (C), assets (M) and exit clearance share one task engine, so build that once in R and reuse it.

- Reports (P) improve with each module, so ship a small reporting layer early and extend it per phase.

### Added or changed relative to the brief

The module list in the brief is kept. Letter-generation and document templates move into T so HR, onboarding and exit all use one service. "Employee Experience Scorecard" and "Smart Approval Management" from the brief's unique-features list are delivered inside G and R respectively, not as separate modules.

## 6. Detailed Functional Requirements

Each module below states purpose, users, stories, numbered requirements, rules, workflow, permissions, notifications, exceptions, acceptance criteria, dependencies, priority and complexity. Requirement IDs use a module prefix (PLT, APR, NTF, DOC, EMP and so on); the priority column uses P0 to P3 from section 18. Requirements marked **[Config]** must be admin-configurable, never hardcoded. "Sign-off needed" marks business decisions listed in section 20.

### 6.1 Platform foundation (module Q)

**Purpose and value.** A secure, configurable base that every other module reuses, so security and auditability are built once. **Primary users:** admins, all users. **Priority and complexity:** P0, L. **Dependencies:** none.

#### **User stories.**

- As an organization admin, I invite users and assign a role template so each person sees only what their job needs.

- As an auditor, I see who changed any salary, role or leave balance, with old and new values.

- As a super admin, I set up legal entities, branches and the fiscal year once and reuse them everywhere.

|ID|Requirement|Priority|
|---|---|---|
|PLT-001|Organization setup with legal entities, branches, departments, designations and cost centres; each employee belongs to exactly one legal entity|P0|
|PLT-002|Email and password login with strong-password policy; optional TOTP or OTP multi-factor; MFA mandatory for Super Admin and Payroll Admin|P0|
|PLT-003|Session management: configurable idle timeout (default 30 minutes), list and revoke active sessions|P0|
|PLT-004|Role-based access control with role templates and data scopes (all, entity, branch, department, reporting chain, self)|P0|
|PLT-005|Field-level protection: salary, bank, identity numbers masked unless the role holds the field permission|P0|
|PLT-006|Append-only audit log recording actor, action, object, old value, new value, time and source IP; no role may edit or delete entries|P0|
|PLT-007|Versioned, effective-dated policy configuration; a change never alters a closed period**[Config]**|P0|
|PLT-008|Account recovery by single-use, time-limited link; the user and HR are notified|P0|
|PLT-009|Bulk import and export with a validation preview and a downloadable error file|P1|
|PLT-010|SSO through SAML or OIDC|P2|

**Business rules.** Users are deactivated, never deleted. Nobody can raise their own permissions. Five failed logins lock the account for a configurable period and notify the user. A role change takes effect on the next request, not the next login.

**Main workflow.** Create organization, define entities and branches, import employees, assign role templates, configure policies, go live.

**Permissions.** Super Admin and Organization Admin configure; HR Admin manages users within scope; Auditor reads the audit log only.

**Notifications.** Invitation, password reset, MFA change, role change (to the user and to the admin who made it).

**Exceptions.** A partially failed import commits nothing unless the admin chooses partial import; every skipped row is listed with a reason. Loss of the only Super Admin is recoverable through a documented vendor-assisted procedure.

**Acceptance criteria.**

- Given a user without the payroll permission, when they call a salary endpoint, then the response is 403 and an audit entry exists.

- Given a policy change effective 1 November, when October payroll is recalculated, then the previous policy version applies.

### 6.2 Approval and workflow engine (module R)

**Purpose and value.** One routing engine for every approval, so leave, expense, regularization, resignation and requisition behave consistently. **Primary users:** all. **Priority and complexity:** P0, L. **Dependencies:** PLT-004, NTF.

#### **User stories.**

- As an employee, I see who holds my request and how long it has waited.

- As a manager going on leave, I delegate approvals to a colleague for a date range.

- As an HR admin, I define that expense claims above a threshold need finance approval after the manager.

|ID|Requirement|Priority|
|---|---|---|
|APR-001|Approval chains defined by request type, with steps resolved from reporting manager, department head, role, amount or location**[Config]**|P0|
|APR-002|Block self-approval and approval by anyone in the requester's own subordinate line|P0|
|APR-003|Delegation to a substitute for a date range; delegated actions are marked in history|P0|
|APR-004|SLA timers per step with reminders and automatic escalation to the next approver**[Config]**|P0|
|APR-005|Approve, reject, send back for changes, with mandatory comment on reject|P0|
|APR-006|Full approval history, immutable once closed|P0|
|APR-007|Bulk approval for low-risk request types|P1|
|APR-008|Visual workflow builder with triggers, conditions, actions, delays and test mode (Automation Studio)|P3|

**Business rules.** If a step has no eligible approver, the request escalates to HR and an alert is raised. Withdrawn requests cancel all pending steps. A change to the chain does not affect requests already in flight.

**Main workflow.** Request submitted, chain resolved, step 1 notified, action recorded, next step or final status, downstream module updated (balance, payroll item, ticket).

**Permissions.** Approvers act only on requests inside their data scope; HR can reassign a stuck request with an audit entry.

**Notifications.** New task, reminder at 50 and 90 percent of the SLA, escalation, outcome to the requester.

**Exceptions.** Approver leaves the company mid-flight: pending items reroute to the manager's manager. Circular delegation is rejected at configuration time.

#### **Acceptance criteria.**

- Given an expense of INR 60,000 and a rule requiring finance above INR 50,000, when the manager approves, then the claim moves to finance and not to payment.

- Given a request pending beyond its SLA, when the timer expires, then the next approver is notified and the history shows the escalation.

### 6.3 Notification service (module S)

**Purpose and value.** Timely, non-noisy alerts so nobody has to check the system to find work. **Primary users:** all. **Priority and complexity:** P0, M. **Dependencies:** PLT.

|ID|Requirement|Priority|
|---|---|---|
|NTF-001|In-app inbox and email for every notification type; each type has a template**[Config]**|P0|
|NTF-002|User preferences per channel, except mandatory categories (security, payroll, policy acknowledgement)|P0|
|NTF-003|Digest mode that groups low-priority notices per day|P1|
|NTF-004|Optional WhatsApp or SMS channel through a provider, with opt-in consent recorded|P2|
|NTF-005|Delivery log with status and retry; failures visible to admins|P1|

**Business rules.** No salary figures in email bodies, only a link to the secure portal. Quiet hours respected for non-urgent items.

**Exceptions.** Provider outage queues messages and retries with backoff; after the final retry an in-app notice remains. **Acceptance:** given an approval pending, when the manager has disabled email, then the in-app item still appears.

### 6.4 Document management and letters (module T)

**Purpose and value.** One secure place for employee documents and generated letters. **Primary users:** HR, employees. **Priority and complexity:** P0 foundation, P1 letters, M. **Dependencies:** PLT, EMP.

|ID|Requirement|Priority|
|---|---|---|
|DOC-001|Encrypted storage with per-document access rules and short-lived download links|P0|
|DOC-002|Document types with mandatory flags, expiry dates and reminders**[Config]**|P1|
|DOC-003|Letter templates with merge fields (offer, appointment, confirmation, increment, relieving, experience) and versioning|P1|
|DOC-004|Employee-visible document list; employees upload requested documents against a checklist|P1|
|DOC-005|Policy acknowledgement tracking with version and timestamp|P1|
|DOC-006|E-signature through an integration, or typed acceptance with audit proof where legally acceptable (legal review needed)|P2|

**Business rules.** A generated letter is stored as a read-only PDF snapshot of the data at issue time. Deleting a document marks it removed and keeps the audit record for the retention period.

**Exceptions.** Unsupported file type or size is rejected with the reason; virus scan failure quarantines the file. **Acceptance:** given a passport expiring in 60 days, when the reminder window is 60 days, then HR and the employee are notified once and the item shows on the expiry report.

### 6.5 Employee information management (module A)

**Purpose and value.** The single employee record every other module reads, so data is entered once. **Primary users:** HR, employees, managers. **Priority and complexity:** P0, L. **Dependencies:** PLT, DOC, APR.

#### **User stories.**

- As HR, I create an employee once and see their full history in one timeline.

- As an employee, I update my address and see its approval status.

- As a manager, I see my team's directory entries without seeing salary or ID numbers.

|ID|Requirement|Priority|
|---|---|---|
|EMP-001|Employee profile with personal, contact, education, employment, statutory and bank sections; unique employee ID format**[Config]**|P0|
|EMP-002|Employment history: joins, transfers, promotions, designation and manager changes, each effective-dated|P0|
|EMP-003|Employee directory with search and filters; visible fields depend on role|P0|
|EMP-004|Self-service profile edits routed through approval for sensitive fields (bank, name, statutory IDs)|P1|
|EMP-005|Emergency contacts and dependents|P1|
|EMP-006|Duplicate detection on identity numbers, phone and email at creation|P1|
|EMP-007|Reporting hierarchy with a single primary manager and optional dotted-line managers|P0|
|EMP-008|Link to asset allocation and access records (module M)|P2|
|EMP-009|Complete employee timeline combining profile, leave, performance and exit events|P2|

**Business rules.** Every change that affects pay or reporting is effective-dated and never overwrites history. Identity and bank numbers are stored encrypted and shown masked. Termination does not delete the record.

**Main workflow.** Create (or convert from candidate), verify documents, assign manager and policies, activate, maintain through changes, close on exit.

**Permissions.** HR Admin edits; HR Executive edits non-payroll fields; manager reads within reporting chain; employee reads own and edits through approval.

**Notifications.** Profile change approved or rejected, document expiry, probation due, work anniversary (opt-in).

**Exceptions.** Two records matching the same identity number raise a duplicate warning that HR must resolve. A transfer dated in a locked payroll period is rejected or applied from the next open period, per HR's choice.

#### **Acceptance criteria.**

- Given a bank detail edit by an employee, when submitted, then the old value stays active for payroll until HR approves.

- Given a promotion effective 1 April, when a report is run for March, then the old designation appears.

### 6.6 Attendance and workforce management (module D)

**Purpose and value.** Accurate daily time records driven by company-defined policy, which is the input payroll trusts most. **Primary users:** employees, managers, HR. **Priority and complexity:** P1, XL. **Dependencies:** EMP, APR, NTF, holiday calendar (module E).

#### **User stories.**

- As an employee, I punch in from my phone and see immediately whether I am marked present, late or needing regularization.

- As a manager, I see who is in, late or absent today, and approve corrections in one place.

- As an HR admin, I define a late-mark rule for one branch without a code change.

|ID|Requirement|Priority|
|---|---|---|
|ATT-001|Web and mobile clock-in and clock-out with server-side timestamps; device time is never trusted|P1|
|ATT-002|Attendance policy engine: grace minutes, late-mark thresholds, half-day and full-day hour limits, weekly offs, minimum hours, rounding**[Config]**per employee group, branch or shift|P1|
|ATT-003|Shift master with fixed, rotating and flexible shifts; employee-to-shift roster with bulk assignment|P1|
|ATT-004|Geofencing by branch with configurable radius; out-of-fence punches marked for review rather than rejected**[Config]**|P1|
|ATT-005|Optional selfie capture with liveness check; photos kept for a configurable period and visible only to HR and the employee|P2|
|ATT-006|Break tracking and net-working-hours calculation|P1|
|ATT-007|Detection of missing punches, late arrival, early exit and short hours with a daily processing job|P1|
|ATT-008|Regularization request with reason, evidence upload and approval through the engine; monthly cap**[Config]**|P1|
|ATT-009|Overtime calculation by rule (daily or weekly, multiplier) with approval before it reaches payroll **[Config]**|P2|
|ATT-010|Remote and field attendance with periodic location capture only when the employee's role is marked field|P2|
|ATT-011|Biometric device integration through a connector with idempotent import and duplicate suppression|P2|
|ATT-012|Live dashboard for HR and managers: present, absent, late, on leave, not yet punched|P1|
|ATT-013|Anomaly warnings such as repeated missing punches or identical punch locations; each shows its evidence and is advisory only|P3|
|ATT-014|Attendance lock per payroll period so locked days cannot change without a logged HR override|P1|

#### **Business rules.**

- Policies are effective-dated; recalculation uses the policy valid on each date.

- A day's status is derived from punches, leave, holiday and weekly off in a fixed precedence, documented for admins: approved leave over absent, holiday and weekly off over working-day rules.

- Overtime never accrues without an approved rule and approval.

- Location is captured at the moment of punch only, never continuously, except for roles marked field.

**Main workflow.** Punch, nightly or on-demand processing, status computed, exceptions flagged to employee, employee regularizes, manager approves, month closes, lock, payroll reads.

**Permissions.** Employee sees own records; manager sees team within reporting chain; HR sees scope-limited; Payroll Admin reads locked data; only HR can override a lock.

**Notifications.** Missing punch next morning, regularization decisions, approaching monthly cap, lock reminder to managers three days before month-end.

**Exceptions.** Clock drift or offline punches sync with the original device time marked for review. Two devices punching one employee within a minute are merged. A shift crossing midnight attributes hours to the shift start date.

#### **Acceptance criteria.**

- Given a shift starting 09:30 with 10 minutes' grace, when an employee punches at 09:42, then the day shows late with the rule and minutes late visible to the employee.

- Given a locked month, when a manager approves a regularization for a locked day, then the system refuses and tells them to request an HR override.

- Given an out-of-fence punch, when it is saved, then it is accepted with a review flag and appears in the manager's exceptions list.

### 6.7 Leave and holiday management (module E)

**Purpose and value.** Policy-driven leave balances that employees trust and payroll can consume. **Primary users:** employees, managers, HR. **Priority and complexity:** P1, L. **Dependencies:** EMP, APR, ATT, payroll (for loss of pay).

#### **User stories.**

- As an employee, I see my balance, apply for a half day, and cancel before approval. As a manager, I see who else is on leave before approving.

- As an HR admin, I simulate a new carry-forward rule and see its effect on balances before publishing.

|ID|Requirement|Priority|
|---|---|---|
|LVE-001|Leave types with category, paid or unpaid, document requirement, gender or tenure eligibility **[Config]**|P1|
|LVE-002|Accrual rules: yearly grant, monthly accrual, pro-rata for joiners, probation limits**[Config]**|P1|
|LVE-003|Carry-forward cap, expiry and encashment rules **[Config]**|P1|
|LVE-004|Apply, edit, cancel and withdraw; full day, half day and hourly options|P1|
|LVE-005|Real-time balance and ledger showing every credit and debit with the reason|P1|
|LVE-006|Team leave calendar and conflict warning when more than a configured share of a team is away **[Config]**|P1|
|LVE-007|Holiday calendars per location with optional holidays and floating holidays|P1|
|LVE-008|Sandwich-leave rule (weekends or holidays between leaves counted as leave) as an optional policy; legal review needed per jurisdiction **[Config]**|P2|
|LVE-009|Leave without pay generated automatically from absences or insufficient balance, sent to payroll|P1|
|LVE-010|Policy simulation: run a proposed policy on current data and show balance changes without saving|P2|
|LVE-011|Compensatory off from approved overtime or holiday work|P2|

#### **Business rules.**

- Balance cannot go negative unless the policy permits a defined overdraft.

- A leave overlapping a locked payroll period requires HR to reopen or process it as an adjustment.

- Cancelling an approved leave after it has started needs the approver's consent. All balance changes post to a ledger; balances are always computed from the ledger.

**Main workflow.** Apply, validate against balance and rules, route approvals, deduct on approval, reflect in attendance and calendar, cancel or amend, year-end carry-forward job.

**Permissions.** Employees apply for themselves; managers approve for their chain; HR adjusts balances with a reason that is logged.

**Notifications.** Application, decision, balance low, leave starting in the team tomorrow (optional), expiring balances.

**Exceptions.** Policy change mid-year applies from its effective date; the ledger records a transparent adjustment. A joiner mid-month receives pro-rata credit according to the configured rounding rule.

**Acceptance criteria.**

- Given 1.5 days of casual leave, when an employee applies for 2 days, then the system blocks it or converts the excess to unpaid, as the policy states, and shows which.

- Given a proposed policy, when HR runs a simulation, then no real balance changes and a per-employee impact list is downloadable.

### 6.8 Payroll and compensation (module F)

**Purpose and value.** Correct, reviewed and auditable monthly pay with a clear separation between the people who prepare payroll and the people who approve it. **Primary users:** payroll admin, finance, employees. **Priority and complexity:** P1, XL. **Dependencies:** EMP, ATT, LVE, EXP, STA, DOC.

**Design stance.** The payroll engine is country-neutral. It evaluates salary components, formulas and deductions from configuration. Country rules (tax slabs, statutory rates, wage ceilings, filing formats) live in module U as effective-dated rule sets, not in engine code. India is the first rule set.

#### **User stories.**

- As a payroll admin, I run a draft, see what changed from last month, fix causes, and submit for approval.

- As a finance approver, I approve or reject a payroll I did not prepare.

- As an employee, I open my payslip and see how each figure was calculated.

|ID|Requirement|Priority|
|---|---|---|
|PAY-001|Salary structure templates built from components (fixed, percentage of another component, formula, variable) with taxable and statutory flags**[Config]**|P1|
|PAY-002|Employee compensation record with effective-dated revisions and a revision history|P1|
|PAY-003|Pay periods and pay groups per legal entity; payroll calendar with cut-off dates|P1|
|PAY-004|Draft payroll run that reads locked attendance and leave, loss-of-pay days, overtime, expenses, loans, bonuses and arrears|P1|
|PAY-005|Pre-lock variance report: new joiners, exits, salary changes, month-on-month change above a configurable percentage, negative net pay, zero pay|P1|
|PAY-006|Segregation of duties: the user who prepared a run cannot approve it; two-step approval is configurable (maker-checker)|P1|
|PAY-007|Payroll lock; after lock, changes are made only as next-period adjustments or through a logged, approved reopen|P1|
|PAY-008|Payslip generation as PDF with an itemized breakdown, published to the employee portal on a set date|P1|
|PAY-009|Bank transfer file generation per bank format and payroll register export|P1|
|PAY-010|Bonuses, incentives, arrears and one-time payments with tax treatment flags|P1|
|PAY-011|Full and final settlement: notice shortfall or buyout, leave encashment, gratuity, recoveries, pending reimbursements|P1|
|PAY-012|Payroll reconciliation: totals by component against prior period and against the bank file|P2|
|PAY-013|Accounting export (journal entries) to external accounting software|P2|
|PAY-014|Multi-entity payroll with separate registration numbers and consolidated reports|P2|
|PAY-015|Salary revision cycles with budget tracking and approval|P2|

#### **Business rules.**

- Payroll for a period is reproducible: recalculating a locked month from stored inputs and the rule version used at the time gives the same result.

- Proration method for joiners, leavers and loss of pay (calendar days, working days or fixed 30) is a company setting that must be chosen before the first run (decision D-4). Net pay cannot be negative; deductions beyond available pay carry forward under a configured recovery rule.

- Payslip data is visible only to the employee, payroll roles and those holding the explicit field permission.

**Main workflow.** Attendance lock, inputs frozen, draft run, variance review, correction loop, submit, independent approval, lock, bank file, payslips published, statutory returns prepared.

**Permissions.** Payroll Admin prepares; Finance Executive or HR head approves; Auditor reads; HR Admin cannot see payroll unless granted.

**Notifications.** Cut-off reminders, run ready for approval, approval outcome, payslip published, bank file generated.

**Exceptions.** An attendance correction after lock becomes an adjustment in the next run with a visible reference. A failed bank file generation does not unlock the payroll. An approver absent on pay day triggers delegation or escalation.

#### **Acceptance criteria.**

- Given a run prepared by user A, when A tries to approve it, then the system refuses and shows who may.

- Given 12 loss-of-pay days and a configured proration method, when the run is calculated, then the payslip shows the days, the daily rate and the deduction.

- Given a locked payroll, when the attendance of a locked day changes, then payroll amounts stay unchanged and an adjustment is queued.

### 6.9 Statutory compliance, India (module U)

**Purpose and value.** Keep India payroll compliant without engineering changes when rules move. **Primary users:** payroll admin, finance. **Priority and complexity:** P1, XL. **Dependencies:** PAY, EMP.

**Important.** Rates, wage ceilings, slabs, forms and filing dates are stored as effectivedated rule data with the jurisdiction named. Nothing in this document hardcodes a threshold. **Every statutory behaviour below needs confirmation by a payroll compliance professional before release**, and India's labour codes are being brought into force in stages, so current applicability must be checked at build time.

|ID|Requirement|Priority|
|---|---|---|
|STA-001|Rule-set registry: rule, jurisdiction, effective-from, effective-to, source reference, approver|P1|
|STA-002|Provident fund: employee and employer contributions, wage-ceiling handling, contribution reports and return file generation|P1|
|STA-003|Employees' State Insurance: eligibility test per period, contribution calculation, return file|P1|
|STA-004|Professional tax by state with state-specific slabs and months|P1|
|STA-005|Income tax deduction at source: regime choice by employee, declarations and proofs, projected annual tax, monthly TDS, year-end certificates and quarterly return data|P1|
|STA-006|Labour welfare fund by state|P2|
|STA-007|Gratuity: eligibility, calculation and payout in full and final|P1|
|STA-008|Bonus and minimum-wage checks with warnings, not silent changes|P2|
|STA-009|Statutory report pack with data lineage to payslip lines|P1|
|STA-010|Alert when a rule set is due for review or a rule changes before the effective date|P2|

**Business rules.** A rule can be edited only by creating a new version with an effective date. Closed periods keep the rule version used. Reports show which rule version produced each number.

**Exceptions.** An employee joining with a prior employer's tax and provident fund details is handled by a declaration and carried-forward amounts the payroll admin can review. Missing statutory identifiers block the related deduction filing and show on a pre-lock checklist.

**Acceptance criteria.**

- Given a new rule version effective 1 April, when payroll for March and April is calculated, then March uses the older version and April the new one.

- Given an employee with no statutory identifier, when the pre-lock checklist runs, then the employee is listed with the missing item and the affected return.

### 6.10 Expense, reimbursement and loans (module L)

**Purpose and value.** Fast, policy-checked claims and advances that flow into payroll without re-entry. **Primary users:** employees, managers, finance. **Priority and complexity:** P1, L. **Dependencies:** APR, PAY, DOC.

|ID|Requirement|Priority|
|---|---|---|
|EXP-001|Expense categories with limits per grade, location and period**[Config]**|P1|
|EXP-002|Claim with itemized lines, date, amount, currency, receipt upload and business reason|P1|
|EXP-003|Policy checks at submission: over limit, missing receipt, late submission, weekend spending, with warnings and blocking rules marked separately **[Config]**|P1|
|EXP-004|Duplicate detection by amount, date, vendor and receipt hash; a match warns the approver and shows the earlier claim|P1|
|EXP-005|Multi-level approval through the engine; finance verification step|P1|
|EXP-006|Payment status tracking and inclusion in payroll or separate payout|P1|
|EXP-007|Travel request and claim linkage|P2|
|EXP-008|Salary advances and loans with eligibility, interest option, installment schedule and payroll deduction|P1|
|EXP-009|Loan closure on exit with recovery in full and final settlement|P1|

**Business rules.** A rejected line does not reject the whole claim. A loan schedule changes only through an approved reschedule that preserves history. Foreign-currency claims store the rate used and its date.

**Exceptions.** Receipt unreadable: finance can request a replacement without rejecting. Payment failure returns the claim to payable with the bank reason. **Acceptance criteria.**

- Given two claims with the same vendor, date and amount, when the second is submitted, then it is saved with a duplicate warning shown to the approver. Given a loan of 12 installments, when payroll runs, then the current installment is deducted and the balance shown on the payslip.

### 6.11 Recruitment and applicant tracking (module B)

**Purpose and value.** Move a hire from approved vacancy to employee record without rekeying anything. **Primary users:** recruiters, hiring managers, HR. **Priority and complexity:** P2, L. **Dependencies:** EMP, APR, DOC, onboarding. A native ATS is optional; an integration with an existing ATS satisfies the same data contract (decision D-7).

#### **User stories.**

- As a hiring manager, I raise a requisition and see it approved or queried within the SLA. As a recruiter, I move candidates across stages and schedule interviews without leaving the system.

- As HR, I convert an accepted candidate into an employee with all collected data prefilled.

|ID|Requirement|Priority|
|---|---|---|
|REC-001|Requisition with headcount, budget, justification and approval route; link to the approved position|P2|
|REC-002|Job posting to a career page and optional job-board integrations|P2|
|REC-003|Candidate database with duplicate detection and resume parsing; parsed fields are editable and flagged as machine-extracted|P2|
|REC-004|Configurable pipeline stages per job with stage-change history|P2|
|REC-005|Interview scheduling with interviewer availability and calendar invites|P2|
|REC-006|Structured evaluation forms and consolidated feedback visible only after each interviewer submits|P2|
|REC-007|Offer letter generation from template with approval and expiry date|P2|
|REC-008|Offer acceptance and conversion to employee with prefilled profile and onboarding checklist|P2|
|REC-009|Employee referrals with status tracking and referral bonus eligibility**[Config]**|P2|
|REC-010|Recruitment analytics: funnel, source effectiveness, time to fill, time in stage, offer acceptance rate|P2|

**Business rules.** Candidate personal data has a retention period and a consent record; rejected candidates are anonymized or deleted at its end. Evaluators cannot see peers' scores before submitting. Automated ranking, where used, is a sort aid and never autorejects.

**Exceptions.** Offer withdrawn after acceptance: onboarding tasks cancel and the candidate record keeps the reason. Interviewer unavailable: reassign with notification to the candidate only if the time changes.

#### **Acceptance criteria.**

- Given an accepted offer, when HR converts the candidate, then name, contact, documents and compensation are copied once and the new employee shows an onboarding checklist.

- Given a retention period of 12 months, when it ends for a rejected candidate, then personal data is anonymized and the aggregate funnel counts remain.

### 6.12 Onboarding and offboarding (module C)

**Purpose and value.** Make the first and last weeks run themselves and leave an audit trail. **Primary users:** HR, IT, managers, employees. **Priority and complexity:** P2 (basic checklist in P1), L. **Dependencies:** EMP, DOC, APR, assets (module M), payroll (final settlement).

#### **User stories.**

- As a new joiner, I complete forms and upload documents before day one.

- As IT, I receive a task to prepare a laptop and accounts when a joining date is confirmed.

- As HR, on resignation I see a clearance checklist with owners and due dates, and the last working day calculated.

|ID|Requirement|Priority|
|---|---|---|
|ONB-001|Digital joining form with document checklist and verification status|P1|
|ONB-002|Onboarding templates by department or role with owners, due dates relative to joining date, and reminders**[Config]**|P1|
|ONB-003|Automatic tasks for IT, finance, admin and the manager on joining confirmation|P2|
|ONB-004|Policy acknowledgement and mandatory training assignment|P2|
|ONB-005|Probation tracking with review reminders and a confirm, extend or terminate decision|P2|
|ONB-006|Resignation submission with approval, acceptance and notice calculation from policy and contract **[Config]**|P1|
|ONB-007|Exit checklist with department clearances (assets, access, finance, library, knowledge handover)|P2|
|ONB-008|Exit interview form and exit-reason capture feeding attrition reports|P2|
|ONB-009|Final settlement trigger to payroll when clearances reach their configured state|P1|
|ONB-010|Relieving and experience letters from templates, released only after clearance or an approved override|P2|
|ONB-011|Revoke access and deactivate the user on the last working day automatically, with a log|P2|

**Business rules.** The last working day follows policy and agreement: the system proposes it; HR can adjust with a reason. Notice buyout or waiver needs approval and flows into the final settlement. Access is revoked at end of the last working day unless an exception is approved.

**Main workflow (exit).** Resignation, manager approval, HR acceptance, last working day set, clearance tasks created, handover, exit interview, final settlement, letters, deactivation.

**Exceptions.** Employee withdraws resignation before acceptance: tasks cancel. Absconding or termination follows a separate configurable path that requires HR and legal sign-off.

#### **Acceptance criteria.**

- Given a 60-day notice policy and resignation on 1 March, when HR accepts it, then the proposed last working day is 30 April (shown with the policy used) and tasks are created for each clearance owner.

- Given an unreturned laptop, when the settlement is prepared, then a recovery line is proposed for HR to confirm.

### 6.13 Asset and IT access management (module M)

**Purpose and value.** Know what the company has lent and who can access what. **Primary users:** IT or asset manager, HR, employees. **Priority and complexity:** P2, M. **Dependencies:** EMP, ONB.

|ID|Requirement|Priority|
|---|---|---|
|AST-001|Asset register with type, serial number, purchase data, condition and status|P2|
|AST-002|Assignment, transfer, return, repair and write-off history with employee acknowledgement|P2|
|AST-003|Assignment requests and automatic tasks from onboarding templates|P2|
|AST-004|Software license and account allocation tracking, never storing passwords or secrets|P2|
|AST-005|Access provisioning and revocation checklist per role, with optional integration to the identity provider|P3|
|AST-006|Lost, damaged and unreturned asset tracking with recovery proposal to payroll|P2|
|AST-007|Warranty and license expiry reminders|P3|

**Business rules.** An asset has exactly one holder at a time. Credentials are never stored; the record shows only whether access was granted, by whom and when. **Exceptions.** Employee leaves with an asset outstanding: exit clearance stays open and finance is notified. **Acceptance:** given an exit with three assigned assets, when the clearance is opened, then three return tasks exist and each shows the holder's acknowledgement status.

### 6.14 Performance management and KPIs (module G)

**Purpose and value.** Fair, evidence-based reviews built on goals people can see and dispute. **Primary users:** managers, employees, HR. **Priority and complexity:** P2, L. **Dependencies:** EMP, APR, TSK, ATT (optional inputs).

**User stories.**

- As an employee, I set goals with my manager, update progress, and see the evidence used in my review.

- As a manager, I run a review cycle for my team with a self-assessment, my assessment and a calibration step.

- As HR, I configure a rating scale and cycle per department without engineering help.

|ID|Requirement|Priority|
|---|---|---|
|PRF-001|Goals and KPIs with owner, weight, target, measurement method and period; company, department, team and individual levels|P2|
|PRF-002|OKR support with key results linked upward|P3|
|PRF-003|Review cycles (monthly, quarterly, annual, probation) with configurable forms, rating scales and timelines**[Config]**|P2|
|PRF-004|Self-assessment, manager assessment and optional 360 feedback with anonymity rules for peer raters|P2|
|PRF-005|Calibration view for HR and department heads to compare ratings with a distribution chart; changes are logged with reasons|P3|
|PRF-006|Performance improvement plan with objectives, check-ins, outcome and closure|P2|
|PRF-007|Recognition and achievements feed|P2|
|PRF-008|Employee-visible metrics and a data-correction request when an input looks wrong|P2|
|PRF-009|Increment and promotion recommendations as proposals into payroll and employee history, never automatic changes|P3|
|PRF-010|Historical performance comparisons per employee|P2|

**Business rules.** Attendance, task and training data may be shown as context in a review, but a metric never produces a rating automatically. Employees can see every data point attached to their review before it is finalized. Rating changes after publication need HR approval and a note.

**Exceptions.** Manager changes mid-cycle: both the previous and current manager can contribute, with the share set by HR. Reviewer absent: HR reassigns and the log records it.

#### **Acceptance criteria.**

- Given a task completion rate shown in a review, when the employee disputes the figure, then a correction request goes to the data owner and the review shows it as disputed until resolved.

- Given a calibration change, when saved, then the old rating, new rating, actor and reason appear in the audit log.

### 6.15 Task and work management (module H)

**Purpose and value.** Lightweight assignment and follow-up of work between people, not a replacement for a project tool. **Primary users:** managers, employees. **Priority and complexity:** P2, M. **Dependencies:** EMP, NTF.

|ID|Requirement|Priority|
|---|---|---|
|TSK-001|Create and assign tasks with description, priority, due date, attachments and watchers|P2|
|TSK-002|Subtasks, dependencies and recurring tasks|P2|
|TSK-003|Progress updates with completion evidence and manager review|P2|
|TSK-004|Overdue reminders and escalation rules**[Config]**|P2|
|TSK-005|Department dashboards and workload view per person with capacity assumptions|P2|
|TSK-006|Tasks generated by other modules (onboarding, exit, document requests) appear in the same list|P1|

**Business rules.** Task counts and completion are shown as workload and delivery information. They are not displayed as a productivity score and do not feed ratings without a manager's explicit selection.

**Exceptions.** Assignee leaves: open tasks go to the manager for reassignment. **Acceptance:** given a task with a dependency not done, when the assignee tries to complete it, then the system blocks completion and names the blocker.

### 6.16 HR service desk (module V)

**Purpose and value.** One place for employee questions and requests with tracked resolution. **Primary users:** employees, HR, payroll, IT. **Priority and complexity:** P2, M. **Dependencies:** EMP, NTF, policy hub.

|ID|Requirement|Priority|
|---|---|---|
|SVC-001|Ticket categories (HR, payroll, IT, admin) with routing rules to queues**[Config]**|P2|
|SVC-002|Priority and SLA per category with breach alerts and escalation|P2|
|SVC-003|Knowledge-base suggestions while the employee types a request|P2|
|SVC-004|Restricted HR cases (grievances, harassment) visible only to named case handlers|P2|
|SVC-005|Satisfaction rating on closure and reopen option within a set window|P3|

**Business rules.** Restricted cases are excluded from general queue reports. Anonymous grievance submission is allowed where the organization enables it; handlers see no identifying data unless the submitter consents. **Acceptance:** given a payroll query ticket, when it is created, then it routes to the payroll queue with the SLA clock started.

### 6.17 Self-service, manager portal and HR operations (modules I, J, K)

These three are composite experiences built from the modules above, so their requirements describe presentation and shared behaviours rather than new data.

|ID|Requirement|Priority|
|---|---|---|
|SSP-001|Employee home: today's attendance, leave balances, pending requests with status, payslips, documents, announcements, tasks|P1|
|SSP-002|Every request shows who holds it and when it will escalate|P1|
|SSP-003|All screens usable on a 360 px wide phone with the same functions as the desktop|P1|
|MGR-001|Manager inbox of pending approvals with enough context to decide without opening other screens|P1|
|MGR-002|Team view: who is in, out or on leave, upcoming probation and confirmation dates, team goals|P1|
|MGR-003|Data scope strictly limited to the reporting chain and assigned responsibilities; no salary unless explicitly granted|P0|
|HRO-001|Organization structure editor with effective-dated changes|P1|
|HRO-002|Policy configuration screens with version history and preview|P1|
|HRO-003|Approval workflow builder (basic form in P1, visual studio in P3)|P1 / P3|
|HRO-004|Announcements with audience targeting and read tracking|P1|
|HRO-005|Bulk operations (import, status change, letter generation) with a preview and an undo window where technically possible|P1|
|HRO-006|HR case tracking with restricted access (shared with SVC-004)|P2|

**Acceptance.** Given a manager with no salary permission, when they open a team member's profile, then salary and bank sections are absent, not merely hidden by styling.

### 6.18 Learning, engagement, reporting and intelligence (modules N, O, P, W)

|ID|Module|Requirement|Priority|
|---|---|---|---|
|LND-001|N|Course catalogue with mandatory assignments, due dates and completion records|P3|
|LND-002|N|Skill profiles, competency matrix and skill-gap report by team|P3|
|LND-003|N|Certification records with expiry reminders (shares DOC-002)|P3|
|LND-004|N|Links to external learning platforms with completion callbacks|P3|
|ENG-001|O|Announcements, polls and surveys with audience targeting|P2|
|ENG-002|O|Anonymous surveys with a minimum response group size before any result is shown**[Config]**|P3|
|ENG-003|O|Birthday and anniversary notices, opt-in|P3|
|ENG-004|O|Recognition and rewards|P3|
|RPT-001|P|Standard report library (section 15) with filters, scheduled delivery and export|P1|
|RPT-002|P|Custom report builder over approved datasets, honoring data scope and field permissions|P2|
|RPT-003|P|Each report states its definition, source and last refresh|P1|
|AUT-001|W|Workflow studio with triggers, conditions, actions, delays, templates, test mode, run history and retry|P3|
|AI-001|W|Policy and HR assistant limited to approved documents, with source links and permission checks|P3|
|AI-002|W|Natural-language report requests that run existing reports under the user's own permissions|P3|
|WFP-001|W|Headcount and cost planning with attrition history and open requisitions|P3|

Acceptance criteria for these modules are in section 17 under the matching test areas.

## 7. Role and Permission Matrix

Permissions are granted to roles, roles are scoped to data, and sensitive fields have their own permission. The matrix shows the default role templates; an organization can remove roles it does not need and adjust templates within the limits listed below the matrix.

**Legend.** V view · C create · E edit · D deactivate or delete (where deletion is permitted at all) · A approve · X export · G configure · g grantable on request with a logged reason · dash means no access. Scope in brackets: (S) self, (T) own reporting chain, (Dept) department, (Loc) location or branch, (All) whole organization.

|Role|Profile|Salary and bank|Attendance and leave|Payroll run|Expenses and loans|Recruitment|Performance|Assets|Reports|Configuration|
|---|---|---|---|---|---|---|---|---|---|---|
|Super Admin|V E (All)|g|V (All)|-|-|V|V|V|V X|G (All, roles included)|
|Organization Admin|V C E (All)|g|V E (All)|-|-|V|V|V|V X|G (org setup, role assignment)|
|HR Admin|V C E D (All)|g|V E A (All)|-|V|V A|V G|V|V X|G (HR policies)|
|HR Executive|V C E (Dept or Loc, non-payroll fields)|-|V E (Dept or Loc)|-|-|V E|V|V|V (Dept or Loc)|-|
|Payroll Admin|V (limited fields, All)|V E (All)|V (locked data only)|C E (prepare)|V E (payment)|-|-|-|V X (payroll)|G (payroll settings)|
|Finance Executive|-|g (totals by default)|-|V A|V A X|-|-|-|V X (finance)|-|
|Department Head|V (Dept, limited)|g (Dept budget view)|V A (Dept)|-|A (Dept)|V A (requisitions)|V A (Dept)|V (Dept)|V (Dept)|-|
|Manager|V (T, limited)|-|V A (T)|-|A (T)|V E (own openings, feedback)|V E A (T)|V (T)|V (T)|-|
|Team Lead|V (team, limited)|-|V (team), A if delegated|-|-|Feedback only|V E (feedback inputs)|-|V (team)|-|
|Recruiter|-|-|-|-|-|V C E X (assigned)|-|-|V (recruitment)|-|
|IT or Asset Manager|V (name, ID, department only)|-|-|-|-|-|-|V C E D A|V (assets)|G (asset types)|
|Employee|V E via approval (S)|V (own payslip)|V C (S)|-|V C (S)|V (referrals, internal jobs)|V E (S)|V (S, acknowledge)|V (S)|-|
|Auditor or Read-Only|V (masked unless granted)|V (masked unless granted)|V|V|V|V|V|V|V X|V (read only)|

The audit log is readable by Super Admin, Organization Admin and Auditor, and editable by no role.

### Rules that apply across roles

1. **Field-level protection.** Salary, bank, identity numbers, medical and disciplinary notes need their own field permission; roles with a general profile permission do not receive them.

2. **Segregation of duties.** The person who prepares payroll cannot approve it; the person who creates a vendor-style bank detail change cannot approve it; nobody approves their own request, expense, leave or role change.

3. **Reporting-relationship access.** Manager and Team Lead access follows the live reporting hierarchy and updates when it changes, with no cached lists.

4. **Temporary delegation.** A permission or approval can be delegated for a date range, up to a configurable maximum (default 30 days), with a logged reason. Role administration, payroll approval by the preparer and audit-log access cannot be delegated.

5. **Role templates and customization.** Admins can clone a template and change view and action permissions. Changes that would break rule 2 are refused at save time with the conflicting pair named.

6. **Permission-change audit.** Every grant, revoke and template edit records who, when, old and new state, and the reason, and notifies the affected user.

7. **Periodic access review.** Admins receive a quarterly report of users holding sensitive permissions to confirm or revoke.

8. **Multi-role users.** A user's effective access is the union of their roles, except that segregation rules are evaluated across all of them.

Permissions for each requirement are repeated in the module sections in section 6; this matrix is the master reference if they differ.

## 8. End-to-End Business Workflows

Six workflows cover most daily HR operations. The lifecycle and the payroll cycle are drawn because they branch or loop; the others are straight runs written as numbered steps. Every approval step uses the engine in section 6.2, so delegation, escalation and history behave the same everywhere.

**Figure: Hire to exit runs on one employee record with no re-entry.** One employee record, written once and read by every step. Each step updates the same record.

1. Requisition — approval engine
2. Hiring — recruitment
3. Pre-boarding — documents
4. Onboarding — tasks, assets
5. Probation — confirmation
6. Reviews — goals, ratings
7. Promotion — transfer, pay
8. Resignation — notice period
9. Clearance — assets, access
10. Settlement — pay, letters

*Steps 1–5 are the top row of the figure (left to right); steps 6–10 are the lower row, read back from right to left.*

<details><summary>Figure text as extracted from the PDF</summary>

    Hire to exit runs on one employee record with no re-entry
    One employee record, written once and read by every step
    Requisition Hiring Pre-boarding Onboarding Probation
    approval engine recruitment documents tasks, assets confirmation
    Each step updates the same record
    Settlement Clearance Resignation Promotion Reviews
    pay, letters assets, access notice period transfer, pay goals, ratings

</details>

hire-to-exit lifecycle · 10 steps

The lifecycle runs left to right, then back along the lower row. Each step updates the same employee record, and the final settlement closes the record without deleting it.

### W-1 Leave request

1. Employee applies; the system checks balance, eligibility, notice period and team conflicts.

2. The manager sees the request next to the team calendar and approves, rejects or sends it back.

3. On approval the ledger is debited, attendance shows leave for those days and the calendar updates.

4. If the manager misses the SLA, the request escalates to the next approver and the delay is recorded.

5. Cancelling an approved leave reverses the ledger entry; once the leave has started, the approver must consent.

**Exceptions.** Insufficient balance converts the excess to unpaid leave only if the policy allows and the employee confirms. A request touching a locked payroll period goes to HR.

### W-2 Attendance regularization

1. A missing punch or short day is flagged the next morning and the employee is notified.

2. The employee requests regularization with a reason and optional evidence, within the monthly cap.

3. The manager approves or rejects; a rejection needs a comment.

4. Approved days are recomputed, subject to the attendance lock date.

5. Frequent requests appear as an advisory note on the manager's dashboard, never as an automatic penalty.

### W-3 Expense claim

1. The employee submits lines with receipts; policy and duplicate checks run on submission.

2. The manager approves, then finance approves when the amount or category requires it.

3. Finance verifies receipts and tax treatment.

4. Payment goes into the next payroll or a separate payout, and the status is visible to the employee.

5. Rejected lines return with a reason; the employee can correct and resubmit them.

### W-4 Requisition to joining

1. The hiring manager raises a requisition; approval follows budget and position rules.

2. The recruiter posts the job, screens candidates and schedules interviews; interviewers submit scorecards.

3. HR drafts the offer from a template and the offer goes through approval.

4. The candidate accepts and HR converts them into an employee with their data prefilled.

5. Pre-boarding tasks run: documents, background verification where used, IT and asset preparation.

6. On day one the employee is activated and probation review dates are set.

**Exceptions.** A declined or withdrawn offer cancels pre-boarding tasks and reopens the vacancy.

### W-5 Resignation to exit

1. The employee submits a resignation; the manager and HR are notified.

2. HR accepts it and the system proposes a last working day from policy and agreement.

3. Clearance tasks go to the manager (handover), IT (assets and access), finance (dues) and admin.

4. The exit interview is scheduled and recorded.

5. Payroll prepares the final settlement from attendance, leave encashment, recoveries and gratuity.

6. Relieving and experience letters are released after clearance; access ends on the last working day.

### W-6 Payroll month-end

**Figure: Payroll locks only after a variance check and a second approver.**

1. Lock inputs — attendance, leave
2. Draft run — calculate pay
3. ◆ Variance clean?
   - **no** → fix inputs, back to the draft run
   - **yes** → continue
4. Submit — to approver
5. Second approval — rejects go back
6. Lock payroll — no silent edits
7. Bank file — files and payslips
8. Returns — statutory

*Steps 1–4 are the top row of the figure (left to right); steps 5–8 are the lower row, read back from right to left.*

<details><summary>Figure text as extracted from the PDF</summary>

    Payroll locks only after a variance check and a second approver
    Lock inputs Draft run Variance yes Submit
    attendance, leave calculate pay clean? to approver
    no, fix inputs
    Returns Bank file Lock payroll Second approval
    statutory files and payslips nosilent edits rejects go back

</details>

payroll month-end flow · 8 steps, 1 decision

A run that fails the variance check returns to the draft with the flagged items listed; rejection by the second approver returns it to the preparer. After lock, any change becomes an adjustment in the next period.

## 9. Unique Features and Differentiation Strategy

We recommend building eight of the ten ideas from the brief, sequenced behind the foundation, and deferring two until there is data to justify them. No feature below is claimed to be unique to the market; section 4 shows that several competitors already market AI assistants and workflow automation. Our case is that we do these **more safely, more transparently and earlier in the product**, and each claim is marked for validation with buyers.

|ID|Feature|Priority|Complexity|Phase|Recommendation|
|---|---|---|---|---|---|
|UF-A|Intelligent HR operations assistant|P3|L|5|Build, read-only first|
|UF-B|HR workflow automation studio|P3 (basic builder P1)|XL|5|Build; strongest differentiation candidate|
|UF-C|Proactive risk and anomaly detection|P2 basic, P3 advanced|M to L|2 to 5|Build rule-based first|
|UF-D|Employee experience scorecard|P3|M|5|Build with explainability limits|
|UF-E|Employee lifecycle automation|P2|L|4|Build; the product's spine|
|UF-F|HR service desk|P2|M|4|Build|
|UF-G|Workforce planning and attrition insights|P3|L|5 or later|Defer until at least 12 months of data|
|UF-H|Smart approval management|P0 / P1|L|1 to 2|Build; foundation|
|UF-I|Knowledge and policy hub|P1 basic, P3 AI search|M|2, 5|Build|
|UF-J|HR productivity and cost optimization|P3|S to M|5|Build as automation metrics|

### UF-A Intelligent HR operations assistant

- **Problem solved.** HR answers the same policy and balance questions daily; employees wait for replies.

- **How it works.** Retrieval over approved, versioned policy documents plus read-only calls to the product's own APIs under the asking user's permissions. Every answer shows its source section. Numbers (balances, payroll components) come from the product's engines, never from model arithmetic. If no source supports an answer, it says so and offers to raise a ticket. Drafting help (job descriptions, announcements, letters) produces drafts that a person reviews and sends.

- **Target users.** Employees for their own data, HR for operations, managers for team summaries.

- **Data and integrations.** Policy hub documents, read APIs for leave, attendance and approvals, an LLM provider under a no-training agreement. **Complexity.** Large.

- **Risks and safeguards.** Wrong payroll or policy answers: restrict to sourced or computed answers and run an accuracy test set before each release. Data leakage: enforce permissions at the data layer, never only in the prompt. Prompt injection

through uploaded documents: treat documents as data and sandbox tool calls. Keep a query log with a kill switch per organization.

- **Business value.** Fewer repetitive tickets. Measure deflection rate and answer accuracy before launch and monthly after.

- **Differentiation.** BambooHR, Keka and Darwinbox already market AI assistants, so our edge is verified correctness, source links and permission enforcement, not the presence of a chatbot.

### UF-B HR workflow automation studio

- **Problem solved.** Companies need variations of standard flows (an exit chain, a probation reminder) and cannot wait for a developer.

- **How it works.** Admins compose triggers (event, schedule, field change), conditions, actions (create task, send notice, request approval, update a field, call a webhook), delays and escalations. Templates cover common flows. A test mode runs a workflow against sample data with side effects switched off. Each run records inputs, steps, errors and retries.

- **Target users.** HR admins and organization admins.

- **Data and integrations.** An internal event stream from every module; outbound webhooks.

- **Complexity.** Extra large: execution engine, idempotent steps, versioning, retry and dead-letter handling.

- **Risks and safeguards.** Runaway loops: loop detection and an action cap per run. Unauthorized effects: a workflow runs with a defined service role and can never exceed its author's rights. Payroll integrity: workflows may create proposals for payroll, never change pay data directly. Publishing requires approval and a passing test run.

- **Business value.** HR hours saved per workflow and time to configure a new flow.

- **Differentiation.** Keka places workflow automation in its top HRMS tier and Darwinbox offers a low-code studio. We would test whether including a safe, tested builder in the base product wins deals.

### UF-C Proactive risk and anomaly detection

- **Problem solved.** Errors surface after payroll or an audit instead of before.

- **How it works.** Scheduled rule-based detectors: repeated missing punches, identical punch locations across employees, payroll variance beyond a threshold, duplicate expense signatures, expiring documents, approvals past SLA, unusual exits

concentrated in one team. Each alert has severity, evidence, owner and a status of new, reviewed, dismissed or confirmed.

- **Target users.** HR, payroll, finance; managers see only their team's operational alerts. **Data and integrations.** Attendance, payroll, expenses, documents, approvals.

- **Complexity.** Medium for rules; large if statistical baselines are added later.

- **Risks and safeguards.** False positives harming employees: an alert is a warning, never blocks or penalizes anything by itself, shows its evidence, and the affected employee can see items about their own data and add context. Thresholds are configurable and precision is tracked per detector.

- **Business value.** Fewer post-lock corrections and earlier detection of duplicate or fraudulent claims.

- **Differentiation.** Not verified as unique. The employee-visible context path is a hypothesis to test (gap 3 in section 4).

### UF-D Employee experience scorecard

- **Problem solved.** Employees do not know what is recorded about them and managers rely on impressions.

- **How it works.** A dashboard of role-specific indicators: attendance reliability, on-time task delivery, goal progress, training completion, feedback and recognition. Each indicator shows its definition, source and period. Employees see their own; managers see their team. There is no composite score and no cross-employee ranking by default.

- **Target users.** Employees and managers.

- **Data and integrations.** Attendance, tasks, goals, learning.

- **Complexity.** Medium.

- **Risks and safeguards.** Surveillance and gaming: no activity monitoring such as keystrokes or screenshots; HR selects which indicators apply to which roles; every figure has a data-correction request; legal review of employee-monitoring rules before launch.

- **Business value.** Fewer disputes and better review conversations.

- **Differentiation.** Transparency posture; to be validated in customer interviews.

### UF-E Employee lifecycle automation

- **Problem solved.** Handoffs between hiring, onboarding, probation, review and exit rely on emails and memory.

- **How it works.** An employee state model (candidate, pre-joining, active on probation, active confirmed, on notice, exited) with configurable transitions that fire task bundles, notifications and data updates. Irreversible steps need confirmation and a dry-run preview.

- **Target users.** HR, managers, IT, finance.

- **Data and integrations.** Every core module.

- **Complexity.** Large.

- **Risks and safeguards.** A wrong transition cascading into many tasks: preview, confirmation and the audit log; every cascade can be cancelled as a group.

- **Business value.** Time to complete onboarding and exit clearance, and the share of checklists completed on time.

- **Differentiation.** Competitors also position on the lifecycle, so we compete on configurability and on never re-keying data, not on existence.

### UF-F HR service desk

- **Problem solved.** Employee questions arrive by chat and email with no tracking, ownership or time limit.

- **How it works.** Categories (HR, payroll, IT, administration) route tickets to queues with priority and SLA clocks. Knowledge-base suggestions appear while the employee types. Restricted cases such as grievances are visible only to named handlers. Closure asks for a rating.

- **Target users.** Employees, HR, payroll and IT teams.

- **Data and integrations.** Policy hub, employee profile for context, optional email-toticket.

- **Complexity.** Medium.

- **Risks and safeguards.** Confidential cases leaking into reports: restricted cases are excluded from shared dashboards. Anonymous grievances reveal no identity unless the submitter consents.

- **Business value.** Time to first response and resolution within SLA.

- **Differentiation.** Keka offers a helpdesk as an add-on; including it in the base product is a pricing choice to test.

### UF-G Workforce planning and attrition insights

- **Problem solved.** Leaders plan hiring and budgets with spreadsheets.

- **How it works.** Headcount and cost by department, open requisitions, historical attrition by tenure, team and reason, and scenario views (what if we hire N people in Q3). Outputs are aggregates; individual-level risk scores are not produced.

- **Target users.** Business owners, HR heads, finance.

- **Data and integrations.** Employee history, payroll cost, recruitment, exit reasons. **Complexity.** Large.

- **Risks and safeguards.** Misuse of predictions about individuals: only aggregated, explainable views with minimum group sizes; outputs are advisory.

- **Business value.** Hiring plans tied to cost; earlier view of attrition hotspots.

- **Recommendation.** Defer until a customer has at least 12 months of clean history; before that, ship the descriptive reports in section 15.

### UF-H Smart approval management

- **Problem solved.** Approvals stall, route to the wrong person, or are self-approved. **How it works.** Module R (section 6.2): chains resolved from hierarchy, amount, department and policy; delegation; SLA escalation; self-approval blocked; complete history.

- **Target users.** All.

- **Data and integrations.** Organization structure, reporting hierarchy, calendar of leaves for substitute suggestions.

- **Complexity.** Large.

- **Risks and safeguards.** Misconfigured chains: preview which path a sample request would take before publishing; alert when a step has no eligible approver.

- **Business value.** Median approval time and count of escalated approvals.

- **Differentiation.** Table stakes in quality; differentiation comes from the preview and misconfiguration checks.

### UF-I Employee knowledge and policy hub

- **Problem solved.** Policies live in shared folders with unclear versions, and nobody can prove who read what.

- **How it works.** Version-controlled policies and templates with effective dates, revision history and acknowledgement tracking. Search is keyword first; AI-assisted search with links to source sections follows in Phase 5 and shares the retrieval index with UFA.

- **Target users.** Employees, HR.

- **Data and integrations.** Document store, acknowledgements.

- **Complexity.** Medium.

- **Risks and safeguards.** Outdated copies in circulation: only the current version is downloadable; superseded versions stay viewable with a banner.

- **Business value.** Acknowledgement completion rate and fewer policy tickets.

- **Differentiation.** Standard in the market; value comes from being the single approved source the assistant reads.

### UF-J HR productivity and cost optimization

- **Problem solved.** Nobody measures whether the system actually reduces manual work. **How it works.** Instrument each workflow for turnaround time, touches per case, error and rework rate, and automation share; show baseline versus current per organization. Time saved is estimated from stated assumptions, never presented as measured unless it is.

- **Target users.** HR heads, business owners, our customer success team.

- **Data and integrations.** Workflow run history, approval timings, ticket data. **Complexity.** Small to medium.

- **Risks and safeguards.** Inflated savings claims: show the formula and inputs behind every figure.

- **Business value.** Evidence for renewals and for our own product decisions. **Differentiation.** Not verified; useful regardless.

### Additional opportunities recommended

|ID|Idea|Why it is worth testing|Priority|
|---|---|---|---|
|UF-K|**Compliance calendar:**due dates for statutory returns, document expiries and probation ends, in one list with owners|Missed due dates are costly and calendar-driven work is easy to automate|P1|
|UF-L|**Policy simulation:**preview the effect of a leave, attendance or approval rule change on real data before publishing|Prevents policy mistakes that surface as payroll errors|P2|
|UF-M|**Payslip explainer without AI:**every payslip line links to the formula and inputs that produced it|Cuts payroll tickets and builds trust; deterministic, so no hallucination risk|P1|
|UF-N|**HR data-quality score:**missing documents, stale bank details, duplicate records, inconsistent hierarchy, shown as a checklist|Clean data is the precondition for every other feature|P2|
|UF-O|**Employee data-correction path:** any figure shown about an employee can be disputed from the screen|Supports the transparency principle and reduces review disputes|P2|

## 10. UI/UX and Screen Inventory

The interface is organized around **what needs my attention now** for each role, with navigation by module second. Employees and managers work mostly on a phone; HR and payroll work mostly on a desktop, so both layouts are first-class.

### Design rules

1. **Inbox first.** Every role's home shows pending actions with age, owner and a one-tap action.

2. **Three taps for frequent actions.** Punch, apply for leave, approve a request, view a payslip.

3. **One status vocabulary.** Draft, pending, approved, rejected, escalated, locked, with the same color and icon in every module and never color alone.

4. **Search everywhere.** A global search for people, requests, documents and policies, filtered by what the user may see.

5. **Tables that adapt.** On a phone a table becomes a stack of cards with the two most important fields visible.

6. **Forms that explain.** Inline validation with the reason and the rule that caused it, for example the leave policy line that blocks a request.

7. **Accessible by default.** Keyboard operation, visible focus, contrast that meets WCAG 2.2 AA, labels on every field, no information in color alone.

8. **Honest states.** Every list has an empty state that explains what will appear and how to start; every action shows loading, success and failure with a way to retry.

### Screen inventory

|Area|Key screens|Dashboard widgets|Priority|
|---|---|---|---|
|Employee dashboard|Home, my attendance, my leave, my payslips, my documents, my requests, my profile, my team directory|Today's punch status, leave balances, pending requests with holders, latest payslip, announcements, tasks due|P1|
|Manager dashboard|Approvals inbox, team today, team calendar, team goals, probation and confirmation due|Who is in or out, pending approvals by age, upcoming leaves, overdue tasks, reviews due|P1|
|HR operations|Employee list and profile, org structure, policies, letters, bulk actions, document tracker, announcements, case list|Joiners and leavers this month, incomplete profiles, expiring documents, open requests by SLA, probations ending|P1|
|Payroll|Payroll calendar, run workspace, variance review, approvals, payslip publishing, statutory returns, reconciliation|Cut-off countdown, run status, variance count, pending approvals, returns due|P1|
|Recruitment|Requisitions, jobs, pipeline board, candidate profile, interview schedule, offers|Open positions, funnel by stage, interviews today, offers pending, time to fill|P2|
|Organization administration|Roles and permissions, entities and branches, policy configuration, workflow builder, integrations, audit log, data import|Users with sensitive permissions, policy versions pending, failed integrations, import errors|P0 / P1|
|Reports and analytics|Report library, report builder, scheduled reports, saved views|Headcount, attrition, absenteeism, payroll cost trend|P1 basic, P2 advanced|
|Workflow|Template gallery, builder|Active workflows, failed|P3|
|automation|canvas, test runs, run history, error log|runs, hours saved estimate||
|Self-service on mobile|Punch, apply, approve, payslip, ticket|Same as the employee dashboard in a single column|P1|

### Key user journeys

|Journey|Steps|Success measure|
|---|---|---|
|Employee applies for leave|Home, apply, choose dates and type, see balance impact and team conflicts, submit|Under 30 seconds on a phone|
|Manager clears the inbox|Open inbox, see request with team calendar, approve or reject with reason|Median under 10 seconds per item|
|HR onboards a joiner|Convert candidate, review prefilled profile, confirm checklist, send welcome|Under 10 minutes of HR time, no re-entry|
|Payroll admin closes a month|Lock inputs, run draft, clear variance list, submit, lock, publish|Variance items resolved in one screen|
|Employee asks a policy question|Search or assistant, answer with source section, escalate to ticket if unsure|Answered without HR in most cases (target set after pilot)|

### Wireframe descriptions

**Employee home (mobile, single column).** A top bar with the company name, search and a bell. Below it a large punch card showing today's status and a primary button that changes between Punch in and Punch out. Next, a row of three leave balance chips that open the ledger. Then "Waiting on others" listing the employee's requests with the name of the current approver and the age. Then the latest payslip and announcements. A bottom bar has Home, Leave, Requests, Profile.

**Manager approvals inbox (desktop).** A two-pane layout. The left pane lists pending items sorted by age with a colored age marker and type icons. The right pane shows the selected request with requester, dates or amount, policy checks passed or failed, the team calendar strip for leave requests, and Approve, Reject and Send back buttons. A bulk-select mode allows approving several low-risk items together.

**Payroll run workspace (desktop).** A left rail with the steps Inputs, Draft, Variance, Approval, Lock, Publish and a status check on each. The center is a table of employees with columns for gross, deductions, net and a variance badge; clicking a row opens a side panel with the formula trail for each component. The header shows totals, change from last month and a clear Submit button that is disabled with an explanation until blocking items are cleared.

**Workflow builder (desktop).** A canvas with a trigger at the top and steps below, each a card with its condition and action. A right panel edits the selected step. A bottom drawer shows test run results step by step. The Publish button requires a passing test and, if the organization requires it, a second admin's approval.

**HR dashboard (desktop).** A row of four counters (joiners, leavers, open requests past SLA, expiring documents) that each open a pre-filtered list. Below it, two charts (headcount trend and absenteeism by department) and a table of today's exceptions with owner and next action.

### Navigation model

A left sidebar on desktop and a bottom bar on mobile, showing only the modules the user's role can use. Settings and administration live under a separate entry visible to admins. A persistent "Requests" entry is the same for everyone and shows what the user has submitted and what is waiting on them.

## 11. Conceptual Database and Entity Relationships

The model is deliberately conceptual: the business rules in section 6 decide the final columns. What is fixed now is the set of entities, how they relate, which fields are sensitive, and the constraints that protect data integrity.

**Figure: Eight data domains share one employee core and one audit trail.** Every table carries `tenant_id` and audit fields; most reference `employee_id`.

| Domain | Entities |
|---|---|
| Organization | `tenant`, `legal_entity`, `branch`, `department`, `designation`, `reporting_line` |
| Identity and access | `user_account`, `role`, `permission`, `role_assignment`, `delegation`, `audit_event` |
| Employee core | `employee`, `employment_event`, `employee_document`, `bank_account`, `statutory_identifier`, `dependent_contact` |
| Time and leave | `shift_roster`, `attendance_punch`, `attendance_day`, `regularization`, `leave_ledger`, `holiday_calendar` |
| Pay | `salary_structure`, `compensation_record`, `payroll_run`, `payslip_line`, `statutory_rule_set`, `expense_claim` |
| Talent | `job_requisition`, `candidate`, `application`, `offer`, `review_cycle`, `performance_review` |
| Work and assets | `task`, `asset_assignment`, `support_ticket`, `policy_document`, `policy_ack`, `training_record` |
| Automation | `workflow_definition`, `workflow_run`, `approval_request`, `approval_step`, `notification`, `webhook_endpoint` |

<details><summary>Figure text as extracted from the PDF</summary>

    Eight data domains share one employee core and one audit trail
    Organization Identity and access Employee core Time and leave
    tenant user_account employee shift_roster
    legal_entity role employment_event attendance_punch
    branch permission employee_document attendance_day
    department role_assignment bank_account regularization
    designation delegation statutory_identifier leave_ledger
    reporting_line audit_event dependent_contact holiday_calendar
    Pay Talent Work and assets Automation
    salary_structure job_requisition task workflow_definition
    compensation_record candidate asset_assignment workflow_run
    payroll_run application support_ticket approval_request
    payslip_line offer policy_document approval_step
    statutory_rule_set review_cycle policy_ack notification
    expense_claim performance_review training_record webhook_endpoint
    Every table carries tenant_id and audit fields; most reference employee_id

</details>

conceptual data domains · 8 domains, 48 entities

The employee core is the hub: attendance, leave, pay, talent, tasks and assets all point to it. Identity and access, organization and automation are shared services used by every domain.

### Key relationships

- A **tenant** has many **legal entities**; a legal entity has many branches and departments. An employee belongs to exactly one legal entity, one department, one designation and one branch at any date.

- **Reporting lines** are effective-dated links from an employee to a manager, so history and "who was the manager on that date" are both answerable. Only one primary line may be active per employee at a time.

- An employee has many **employment events** (join, transfer, promotion, confirmation, exit), each with an effective date, which is the source for the timeline and for datebased reports.

- A **user account** links to zero or one employee (auditors and external recruiters may have no employee record).

- **Leave balances** are not stored: the balance is the sum of that employee's leave ledger entries for the leave type.

- A **payroll run** belongs to one pay period and pay group, has many payslip lines per employee, and points to the statutory rule-set versions it used.

- An **approval request** points to its source object (leave, expense, requisition, resignation) and has many approval steps with the actor, decision and time.

- A **candidate** has many applications; an accepted application is linked to the employee created from it.

- An **asset** has many assignments but at most one open assignment at a time.

### Sensitive fields and handling

Retention periods are working assumptions that counsel must confirm (decision D-6); retention rules for payroll and personnel records differ by law and by employer.

|Field group|Entity|Protection|Retention assumption|
|---|---|---|---|
|Salary, compensation, payslip lines|compensation_record, payslip_line|Field permission, encrypted at rest, masked in reports unless authorized|Statutory period after exit|
|Bank account and IFSC|bank_account|Field-level encryption, only last four digits shown|Until exit plus statutory period|
|Government identifiers (PAN, UAN, passport)|statutory_identifier|Field-level encryption, never written to logs, duplicate checks use a keyed hash|Statutory period after exit|
|Aadhaar number, if collected at all|statutory_identifier|Collect only where required; legal review before storing; always masked|To be set by legal review|
|Date of birth, address, phone|employee|Role-based visibility|Employment plus statutory period|
|Medical, disability, dependents|dependent_contact and attached documents|HR Admin only; excluded from manager views and exports|Employment plus statutory period|
|Selfie images and punch coordinates|attendance_punch|HR and the employee only|90 days by default, configurable|
|Grievance and disciplinary records|support_ticket (restricted)|Named case handlers only|Per HR policy and legal advice|
|Candidate data and resumes|candidate, application|Consent recorded; anonymized at expiry|12 months after decision by default|

### Constraints and indexes

#### **Uniqueness.**

- Employee code and official email are unique within a tenant.

- One attendance day per employee per date.

- Leave ledger postings carry an idempotency key so a retried job cannot post twice. One payslip line per run, employee and component.

- Reporting lines for one employee cannot overlap in time.

- One open asset assignment per asset.

- A keyed hash of each statutory identifier is unique within a tenant, to detect duplicate employee records.

#### **Indexes for the common reads.**

- Attendance punches by employee and time.

- Approval requests by current approver, status and age (the inbox query).

- Leave ledger by employee, leave type and posting date.

- Audit events by object and by actor, each ordered by time.

- Notifications by user and unread state.

- Employment events by employee and effective date.

**Multi-tenancy.** Every table carries a tenant identifier and the data layer enforces isolation, not only the application code (decision D-3). **Deletion.** Operational records are deactivated or anonymized rather than hard-deleted; audit events are append-only.

## 12. API and Integration Requirements

Integrations are built behind adapters so a provider can be replaced without changing module logic, and every outbound call is idempotent, retried with backoff and visible to admins. Required integrations ship in the phase that needs them; optional ones follow customer demand.

### Integration catalogue

|Integration|Required or optional|Data exchanged|Authentication|Sync mode|Failure handling|Phase|
|---|---|---|---|---|---|---|
|Email delivery|Required|Notification emails, delivery status|Provider API key held in a secrets store|Real-time queue|Retry with backoff; in-app notice remains; admin sees failures|1|
|Object storage for documents|Required|Encrypted files, signed download links|Service credentials, short-lived signed URLs|Real-time|Upload retries; failed scans quarantine the file|1|
|Identity provider (SAML or OIDC)|Optional|Login assertions, group claims|SAML or OIDC trust, certificate rotation|Real-time|Fall back to local login for admins if configured|2|
|Biometric attendance devices|Optional|Punch logs per device and employee code|Device or gateway credentials, IP allowlist|Scheduled pull every few minutes or device push|Idempotent import by device log ID; devices offline flagged|2|
|Bank payment files|Required for payroll|Salary credit file in the bank's format|None to the bank; file download and upload by an authorized user|Batch|Validation before download; checksum on totals|3|
|Accounting software|Optional|Payroll journal entries, expense postings|OAuth 2.0|Batch after lock|Re-send from the run page; mapping errors listed|3|
|Statutory portals (provident fund, ESI, tax)|Required for payroll|Return files, challan data|File export for upload; direct filing integrations only after legal review|Batch|Validation report before export|3|
|SMS and WhatsApp provider|Optional|OTP and alerts, delivery status|API key, approved templates, recorded consent|Real-time queue|Fallback to email; consent checks before sending|4|
|Job boards and career page|Optional|Postings, applications|OAuth or API key per board|Scheduled pull and push|Duplicate suppression; error list per board|4|
|Calendar (Google, Microsoft)|Optional|Interview and leave events|OAuth 2.0, least-privilege scopes|Real-time webhooks plus daily reconcile|Re-sync job; user can disconnect|4|
|E-signature provider|Optional|Documents for signing, signed copies|OAuth or API key|Real-time with callback|Callback retry; manual upload as fallback|4|
|Background verification|Optional|Candidate consent, verification status|API key, signed webhooks|Real-time callbacks|Pending state with reminder|4|
|LLM provider for assistant features|Optional|Retrieved policy passages and the user's question|API key, no-training agreement|Real-time|Assistant degrades to keyword search|5|
|Learning platforms|Optional|Course assignments, completions|OAuth or API key|Scheduled|Reconcile nightly|5|
|Collaboration apps (Slack, Teams)|Optional|Approval notifications and quick actions|OAuth, signed requests|Real-time|Retry; fall back to email|5|

### Public API principles (Phase 6, internal API from Phase 1)

1. **Versioned REST** under a path version; breaking changes only in a new version, with at least six months' overlap.

2. **Same permissions as the UI.** API tokens act as a user or a service account with explicit scopes and the same data scoping and field protection.

3. **Idempotency keys** on every write that moves money or balances.

4. **Pagination, filtering and sorting** on every list; no unbounded reads.

5. **Rate limits** per token and per tenant, with clear headers and retry guidance.

6. **Webhooks** for key events (employee created, leave approved, payroll locked), signed, retried, with a delivery log.

7. **Consistent errors** with a machine code, a human message and a correlation ID for support.

8. **Documentation and a sandbox tenant** with sample data before any partner integrates.

### Failure handling rules

- Every integration job records attempts, last error and next retry; after the final retry the item moves to a visible dead-letter list with a one-click replay.

- An integration outage never blocks core HR work. Payroll steps that depend on a file (bank, statutory) stay incomplete and are marked as such; they cannot be marked complete by default.

Credentials are rotated on a schedule, stored only in a secrets manager and never shown in the UI after entry.

## 13. Security, Privacy, and Compliance

HR systems hold salary, identity and bank data, so security is a P0 foundation rather than a later phase. This section separates what is **a legal requirement we know exists**, what is **recommended practice**, and what **needs legal or compliance review** before it is built. This document is not legal advice; section 20 lists the review decisions.

### Legal and compliance classification (India first)

|Area|Status|What it means for the product|
|---|---|---|
|Provident fund, ESI, professional tax, labour welfare fund, gratuity|Existing statutory regimes|Contribution, return and settlement support in module U; every rate, ceiling and slab is effective-dated data, not code. Confirm with a payroll compliance professional|
|Income tax deduction at source|Existing statutory requirement|Regime choice, declarations, projection, certificates; confirm current provisions and form numbers for each year before release|
|India's labour codes|In transition|Applicability and rules are being phased in; review wage definition, notice, working hours and leave provisions before finalizing payroll and attendance defaults|
|State shops and establishments rules|Vary by state|Working hours, weekly offs and holiday lists must be configurable per branch **[Config]**|
|Prevention of sexual harassment at the workplace|Existing statute|Grievance module must support a restricted case path and an internal committee workflow; confirm requirements with counsel|
|Digital Personal Data Protection Act, 2023 and its rules|Law enacted; obligations phase in|Notice and consent, purpose limitation, retention and deletion, breach notification and data-principal rights; confirm commencement dates and employer-specific exceptions with counsel|
|Aadhaar and similar identifiers|Restricted use|Collect only where legally required; legal review before storing; always mask|
|Cyber incident reporting direction|Applicability to be confirmed|Define an incident process able to report within the required window if it applies|
|Employee monitoring (selfie, location)|Needs legal review|Purpose, proportionality, notice and retention must be agreed with counsel per customer|
|Retention periods for personnel and payroll records|Vary by law and record type|Defaults in section 11 are placeholders until counsel confirms|
|Other countries|Out of scope for the first release|Rule sets, data residency and local privacy law are added per market in Phase 6|

### Security requirements

|Area|Requirement|Priority|
|---|---|---|
|Authentication|Passwords of at least 12 characters checked against known-breached lists; MFA for privileged roles and optional for all; protection against credential stuffing|P0|
|Session management|Short-lived access tokens, rotation of refresh tokens, idle timeout, revocation on role change or deactivation|P0|
|Access control|Least privilege; deny by default; authorization checked on the server for every request and every field; no reliance on hidden UI|P0|
|Encryption in transit|TLS 1.2 or higher everywhere, including internal service calls|P0|
|Encryption at rest|Database and object storage encrypted; field-level encryption for bank and identity numbers with keys in a managed key service, rotated on schedule|P0|
|Secrets|No secrets in code or logs; central secrets manager with access audit|P0|
|Documents|Private storage, signed short-lived links, malware scan on upload, access checked at download time|P0|
|Audit logging|Append-only log for sensitive reads and all changes to pay, roles, bank details, statutory identifiers and policies; exportable; retained per policy|P0|
|API security|Input validation, output encoding, parameterized queries, rate limiting, request-size limits, CORS allowlist, signed webhooks|P0|
|Multi-tenant isolation|Tenant identifier enforced in the data layer; automated tests that attempt cross-tenant reads|P0|
|Backup and recovery|Encrypted backups, tested restores, targets in section 14|P0|
|Monitoring|Alerts on failed-login spikes, privilege changes, mass exports, off-hours payroll access|P1|
|Secure development|Dependency scanning, static analysis, secret scanning, code review, and a threat model reviewed per phase|P1|
|Third-party review|Independent penetration test before the first customer go-live and annually|P1|
|Incident response|Documented plan with roles, severity levels, customer notice steps and post-incident review|P1|

### Privacy requirements

1. **Notice and purpose.** Employees see what categories of data are held and why, in the portal, in plain language.

2. **Consent where it is the basis.** Optional processing such as selfie capture, marketing messages or WhatsApp opt-in records consent with time and wording; mandatory HR processing is documented as such, not hidden behind a checkbox.

3. **Data access and correction.** Employees can view their profile, download their data in a standard format and request corrections through approval.

4. **Minimization.** Fields are collected only when a module or law needs them; optional fields are marked optional.

5. **Retention and deletion.** Each data class has a retention rule; expired data is anonymized or deleted by a scheduled job with a report.

6. **Anonymous feedback.** Results show only when a minimum group size is met, so individuals cannot be inferred.

7. **Exports.** Bulk exports of sensitive fields need a specific permission, are logged and can be restricted by watermarking or expiry.

8. **Third-party data.** Providers that process personal data are listed, bound by agreements and reviewed yearly.

### Country-specific compliance design

Every jurisdiction-dependent behavior (tax slabs, statutory contributions, notice rules, leave entitlements, holiday lists, working-hour limits, record retention) lives in effectivedated rule sets that name their jurisdiction, source and reviewer. The core product holds no legal threshold in code. Adding a country means adding rule sets, forms, statutory reports and a compliance review, not changing the engines.

## 14. Non-Functional Requirements and Architecture

We recommend a modular monolith on a relational database for the first commercial release. The brief's rule against choosing technology for popularity is applied by naming the criteria and the point at which each choice should be revisited.

**Figure: One deployable with clear module boundaries keeps the first release simple.**

- **Clients**
  - Web app — employees, managers, HR
  - Mobile app — punch, approve, payslip
  - Partner API — versioned REST, webhooks
- **Edge** — TLS, authentication, rate limits, request validation
- **Modular monolith** — one deployable, one module per domain
  - Identity and access — roles, audit, policy
  - Employee core — records, documents
  - Time and leave — attendance, ledger
  - Payroll and statutory — rule sets, runs
  - Talent and work — hiring, goals, tasks
  - Workflow and approvals — engine, notifications
- **Stores and workers**
  - PostgreSQL — system of record
  - Object storage — documents, files
  - Search index — people, policies
  - Queue, cache — jobs, sessions
  - Workers — jobs, schedules
- **External services** — email, bank files, biometric devices, identity provider, LLM

<details><summary>Figure text as extracted from the PDF</summary>

    One deployable with clear module boundaries keeps the first release simple
    Web app Mobile app. Partner API
    employees, managers, HR punch, approve, payslip versioned REST, webhooks
    Edge: TLS, authentication, rate limits, request validation
    Modular monolith: one deployable, one module per domain
    Identity and access Employee core Time and leave
    roles, audit, policy records, documents attendance, ledger
    Payroll and statutory Talent and work Workflow and approvals
    rule sets, runs hiring, goals, tasks engine, notifications
    PostgreSQL Object storage Search index Queue, cache Workers
    system of record documents, files people, policies jobs, sessions jobs, schedules
    External services: email, bank files, biometric devices, identity provider, LLM

</details>

recommended architecture · modular monolith, 6 modules, 5 stores

Requests enter through the edge, then reach one deployable application whose modules own their data and talk to each other through defined interfaces. Slow or scheduled work goes to workers through the queue, and only workers call external services.

### Architecture decisions and trade-offs

|Decision|Options considered|Recommendation|Why|Revisit when|
|---|---|---|---|---|
|Application style|Modular monolith, microservices|Modular monolith with enforced module boundaries|Attendance, leave and payroll need transactional consistency; a small team gains little from distributed systems|A module needs independent scaling (payroll batch, notifications) or separate teams own it|
|Backend language and framework|Node with TypeScript, Python, Java or Kotlin, .NET|Decide by team skills and hiring market (decision D-1) within three non-negotiables: exact decimal arithmetic for money, mature migration tooling, strong automated-testing support|Payroll correctness matters more than framework fashion|Never without an equally strong reason|
|Frontend|React-based web app, server-rendered pages, native-first|Responsive web app in a React-based framework, installable as a PWA; reuse the framework the team already ships|Phone punch and approvals work in a browser; one codebase|Background geofencing or device biometrics that browsers cannot provide|
|Primary database|PostgreSQL, MySQL, document database|PostgreSQL|Strong constraints, transactions and row-level security; JSON columns cover custom fields|Data volume or access pattern outgrows one primary|
|Multi-tenancy|Shared schema with tenant ID and row-level security, schema per tenant, database per tenant|Shared schema with row-level security; dedicated database offered to large customers|Cheapest to run and migrate for SMB customers|A customer demands physical isolation or regional residency|
|API style|REST with versioning, GraphQL|REST with an OpenAPI description|Simple, cacheable, easy for partners|Clients need highly variable query shapes|
|Background work|Database-backed queue, message broker|Database-backed queue with idempotent jobs first|Fewer moving parts; transactional enqueue|Throughput or fan-out needs exceed the queue|
|Reporting|Read replica with views, data warehouse|Read replica and materialized views first; warehouse later|Report definitions are still changing|Report load affects transactional performance|
|Search|Database full-text search, dedicated search engine|Database full-text first; dedicated engine in Phase 5 with the assistant|Enough for people, policy and ticket search at MVP scale|Relevance or volume needs exceed it|
|AI retrieval|Vector extension in the main database, managed vector service|Permission-aware retrieval over approved documents behind an adapter|Keeps data inside our controls and lets us change the model|Document volume or latency demands|

### Measurable non-functional requirements

Figures are targets for design and testing, marked as assumptions until validated with real load (decision D-8).

|Area|Requirement|Target|
|---|---|---|
|Performance|Read API response time at nominal load|95th percentile under 500 ms|
|Performance|Write API response time at nominal load|95th percentile under 1.5 s|
|Performance|Dashboard first meaningful content|Under 2 s on a typical office connection|
|Performance|Payroll draft for 500 employees|Completes within 5 minutes|
|Performance|Report export of 10,000 rows|Delivered asynchronously within 30 s|
|Scale|Concurrent users per tenant group in year one|Design for 1,000; load-test to 3 times that|
|Scale|Attendance burst at shift start|Absorb at least 10 punches per second sustained without loss|
|Availability|Core services monthly uptime|99.9 percent (about 43 minutes of downtime a month)|
|Availability|Payroll cut-off days|No planned maintenance; elevated alerting|
|Recovery|Recovery point objective|15 minutes|
|Recovery|Recovery time objective|4 hours; restore tested every quarter|
|Consistency|Balance, ledger and payroll writes|ACID transactions with idempotency keys; payroll lock is atomic|
|Consistency|Reports and search|Eventually consistent, lag under 5 minutes, with the refresh time shown|
|Accessibility|Web interface|WCAG 2.2 AA; usable from 360 px width; full keyboard operation|
|Browser support|Web app|Latest two versions of major browsers and current mobile browsers|
|Observability|Logging, metrics, tracing|Structured logs with correlation IDs; metrics and traces for the top ten user flows; alerts on error budget burn|
|Testing|Automated test pyramid|Unit, integration and contract tests on every merge; payroll and leave calculations covered by fixed-input expected-output tests reviewed by a domain expert|
|CI/CD|Release process|Automated pipeline, staged environments, automated rollback, feature flags for risky changes|
|Migrations|Database changes|Backward-compatible expand-then-contract steps, rehearsed on production-shaped data, with a tested rollback plan; no destructive change in the release that stops using a column|
|Multi-tenant isolation|Cross-tenant access|Automated tests attempt cross-tenant reads on every release; per-tenant rate limits prevent noisy neighbours|
|Maintainability|Module boundaries|Enforced by static checks; no module reads another module's tables directly|

## 15. Reporting and Analytics Catalogue

Every report states its definition, data source and last refresh time on screen, honors the viewer's data scope and field permissions, and exports in the same form it displays. Aggregates about salary, ratings or surveys are suppressed when the group has fewer than five people so individuals cannot be inferred (the threshold is configurable, decision D-9).

|ID|Report|Data source|Calculation logic|Access|Refresh|Priority|
|---|---|---|---|---|---|---|
|RPT-A1|Headcount and workforce movement|employee, employment_event|Active employees at a date; joiners, leavers and transfers in the period|HR, Department Head (Dept), Manager (T)|Live|P1|
|RPT-A2|Attendance summary|attendance_day|Present, absent, late, half-day and on-leave days per employee and period, using the policy version valid on each date|HR, Manager (T), Payroll (locked months)|Live|P1|
|RPT-A3|Absenteeism|attendance_day, leave_ledger|Unapproved absent days divided by scheduled working days, by team and period|HR, Department Head|Daily|P1|
|RPT-A4|Late arrivals and regularizations|attendance_day, regularization|Count and share of late days and regularization requests per team; advisory, not a performance measure|HR, Manager (T)|Daily|P2|
|RPT-L1|Leave utilization|leave_ledger, leave policy|Days taken divided by days credited per leave type; balances and expiring balances|HR, Manager (T)|Daily|P1|
|RPT-P1|Payroll register and cost|payroll_run, payslip_line|Gross, deductions, net and employer cost by entity, department and month|Payroll, Finance|On lock|P1|
|RPT-P2|Payroll variance|payroll_run|Per-employee and per-component change against the previous period, flagged above the configured percentage|Payroll|Per run|P1|
|RPT-P3|Statutory returns pack|payroll_run, statutory_rule_set|Contribution and deduction totals with the rule version that produced each line|Payroll, Finance|On lock|P1|
|RPT-P4|Salary distribution|compensation_record|Median, range and percentile by grade and department; suppressed below group size|HR Admin, Finance|Monthly|P2|
|RPT-P5|Expense summary and exceptions|expense_claim|Spend by category, department and period; policy exceptions and duplicate warnings|Finance, Department Head (Dept)|Daily|P1|
|RPT-R1|Recruitment funnel|application|Candidates at each stage and stage-to-stage conversion by job and source|Recruiter, HR|Hourly|P2|
|RPT-R2|Time to fill and time in stage|job_requisition, application|Days from requisition approval to accepted offer and to joining; median days per stage|HR, Hiring Manager|Daily|P2|
|RPT-R3|Source effectiveness|application, employee|Hires and 6-month retention by source|HR|Monthly|P3|
|RPT-H1|Attrition and retention|employment_event|Leavers in the last 12 months divided by average headcount; voluntary and involuntary split; retention by joining cohort|HR, Finance|Monthly|P2|
|RPT-H2|Performance distribution|performance_review|Ratings by department and cycle with calibration changes|HR, Department Head (Dept)|On cycle close|P3|
|RPT-H3|Training and certification status|training_record, employee_document|Completion against assignment and expiry within a window|HR, Manager (T)|Daily|P3|
|RPT-H4|Department cost and composition|payroll_run, employee|Cost, headcount, tenure and grade mix by department|HR, Finance|Monthly|P2|
|RPT-O1|Pending approvals and SLA|approval_request|Open items by type and age bucket; breaches and escalations|HR, Manager (T)|Live|P1|
|RPT-O2|Compliance and document due dates|statutory_rule_set, employee_document|Returns due, documents expiring and probations ending, by owner|HR, Payroll|Daily|P1|
|RPT-O3|Service desk performance|support_ticket|Time to first response and resolution against SLA; reopen rate|HR, IT|Hourly|P2|
|RPT-O4|Asset status|asset_assignment|Assigned, available, in repair, unreturned|IT, HR|Live|P2|
|RPT-O5|Automation impact|workflow_run, approval_request|Runs, failures, median turnaround before and after automation, with stated time-saved assumptions|HR head, Organization Admin|Daily|P3|
|RPT-O6|Data quality|employee, employee_document|Missing documents, stale details, duplicates and hierarchy gaps|HR|Daily|P2|

### Standing definitions to fix before build

- **Headcount:** whether contractors and employees on notice are included (decision D- 10).

- **Attrition denominator:** average of opening and closing headcount, unless the customer chooses otherwise.

- **Working days:** from the employee's shift and holiday calendar, not a fixed 30. **Fiscal year start:** configured per legal entity.

### Delivery rules

1. Scheduled reports are sent as secure links that require sign-in, not as attachments, for any report containing salary, bank or identity data.

2. Exports are logged; large exports of sensitive fields need the export permission.

3. A saved filter or view is private by default and can be shared with a role.

## 16. Notification and Automation Catalogue

Notifications are triggered by events and delivered by the service in section 6.3. Every type has an owner, a template, a default channel and a rule for when it must not be sent. Automations are scheduled or event-driven jobs that run without a person and always write to the audit log. Channels: **IN** in-app, **EM** email, **MSG** optional WhatsApp or SMS.

### Notifications

|ID|Trigger|Recipient|Channels|Timing and rule|Priority|
|---|---|---|---|---|---|
|NT-01|Request submitted (leave, expense, regularization, resignation)|Current approver|IN, EM|Immediately; includes link, no salary figures|P0|
|NT-02|Approval pending past 50 and 90 percent of the SLA|Current approver|IN, EM|At each threshold; stops when acted on|P0|
|NT-03|SLA breached|Next approver and HR|IN, EM|Once per escalation|P0|
|NT-04|Decision made|Requester|IN, EM|Immediately, with the reason on a rejection|P0|
|NT-05|Account created or password reset|User|EM|Immediately; link expires|P0|
|NT-06|Role or permission changed|User and the admin who changed it|IN, EM|Immediately; mandatory category|P0|
|NT-07|Missing punch detected|Employee|IN, MSG|Next morning at a set time|P1|
|NT-08|Regularization monthly cap close to limit|Employee|IN|At the second last allowed request|P2|
|NT-09|Attendance lock approaching|Managers with open items|IN, EM|Three days and one day before the lock|P1|
|NT-10|Leave starting tomorrow for a team member|Manager|IN|Optional, off by default|P3|
|NT-11|Leave balance low or expiring|Employee|IN|Per policy window; once per period|P2|
|NT-12|Document expiring (ID, certificate, visa)|Employee and HR|IN, EM|At the configured lead times, for example 60 and 15 days|P1|
|NT-13|Policy published or revised, acknowledgement due|Targeted employees|IN, EM|At publish; reminder at 3 and 7 days|P1|
|NT-14|Payroll cut-off approaching|Payroll admin and managers with open items|IN, EM|Per payroll calendar|P1|
|NT-15|Payroll ready for approval|Approver|IN, EM|When submitted|P1|
|NT-16|Payslip published|Employee|IN, EM|At the publish time; email has no amounts|P1|
|NT-17|Expense paid or rejected|Employee|IN, EM|On status change|P1|
|NT-18|Probation review due|Manager and HR|IN, EM|30 and 7 days before the end date|P2|
|NT-19|Onboarding task assigned or overdue|Task owner and HR|IN, EM|At assignment and when overdue|P2|
|NT-20|Interview scheduled or feedback overdue|Candidate (invite), interviewer|EM, IN|At scheduling; reminder 24 hours after the interview|P2|
|NT-21|Resignation submitted|Manager and HR|IN, EM|Immediately|P1|
|NT-22|Clearance task assigned|Task owner|IN, EM|Immediately; reminder at the due date|P2|
|NT-23|Ticket created, updated or breaching SLA|Employee, handler|IN, EM|At each event|P2|
|NT-24|Integration or import failure|Admin|IN, EM|Immediately with the error summary|P1|
|NT-25|Anomaly warning created|Owner of the detector|IN|Batched daily; never sent to the affected employee as an accusation|P3|
|NT-26|Birthday or work anniversary|Team or company|IN|Opt-in by employee|P3|

### Scheduled jobs and automations

|ID|Automation|Schedule or trigger|Effect|Safeguard|Priority|
|---|---|---|---|---|---|
|AU-01|Attendance day processing|Nightly, and on demand for a day|Computes status from punches, shifts, leave and holidays|Idempotent; recomputation shows what changed|P1|
|AU-02|Leave accrual|Per policy schedule|Posts ledger credits|Idempotency key per employee, type and period|P1|
|AU-03|Year-end carry-forward and expiry|Fiscal year end|Posts carry-forward and expiry entries|Simulation report before running; admin confirms|P1|
|AU-04|Approval escalation|Continuous|Reroutes overdue approvals|Audit entry for every reroute|P0|
|AU-05|Document and certification expiry scan|Daily|Creates reminders and the compliance calendar|Reminder sent once per lead time|P1|
|AU-06|Probation and confirmation reminders|Daily|Creates tasks for the manager and HR|Stops when a decision is recorded|P2|
|AU-07|Onboarding task bundle|On joining confirmation|Creates tasks for HR, IT, finance and the manager|Cancels cleanly if the offer is withdrawn|P1|
|AU-08|Exit clearance bundle|On resignation acceptance|Creates clearance tasks with due dates|Visible as a group; can be cancelled together|P2|
|AU-09|Access revocation|Last working day|Deactivates the user; creates revocation tasks for external accounts|Confirmation list for HR; exception requires approval|P2|
|AU-10|Payroll anomaly checks|At draft run|Produces the variance and blocking-item list|Advisory except for hard blockers such as negative net pay|P1|
|AU-11|Duplicate expense detection|On submission|Warns the approver|Never auto-rejects|P1|
|AU-12|Retention and anonymization|Weekly|Anonymizes or deletes expired data per policy|Dry-run report to an admin first time; log of counts|P1|
|AU-13|Report scheduling|Per schedule|Sends secure links|Skips recipients who lost access|P1|
|AU-14|Integration retry and dead-letter|Continuous|Retries failed outbound calls|Visible dead-letter list with replay|P1|
|AU-15|Workflow studio runs|Per workflow trigger|Executes admin-defined steps|Loop limit, action cap, service role not above author's rights|P3|
|AU-16|Backup verification|Weekly|Restores a backup to a test environment and checks integrity|Alert on failure|P0|

## 17. Testing Strategy and Acceptance Criteria

Testing effort follows risk: money, access control and tenant isolation get the deepest coverage, and a defect there blocks release. Each requirement ID in section 6 maps to at least one automated test, and each module's acceptance criteria are the minimum scenarios for that mapping.

### Test levels

|Level|Scope|Who owns it|When it runs|
|---|---|---|---|
|Unit|Calculation functions, policy rules, permission checks, validators|Developers|Every commit|
|Integration|Module interfaces, database constraints, queue jobs, integration adapters against sandboxes|Developers|Every merge|
|Contract|API schemas and webhook payloads against the published description|Developers|Every merge|
|End-to-end|Top user journeys (section 10) through the real UI|QA|Every merge to the main branch; nightly full run|
|Domain verification|Payroll, statutory, leave and attendance results against expected outputs prepared independently|Domain expert with QA|Before each release that touches those rules|
|Security|Dependency and secret scanning, static analysis, authorization tests, penetration test|Security lead|Continuously; annual external test and before first go-live|
|Performance|Load, burst and soak tests against the targets in section 14|Platform engineers|Before each phase release|
|Accessibility|Automated checks plus manual keyboard and screen-reader review|QA and design|Every release|
|User acceptance|Customer-led scenarios on real policies in a pilot tenant|Product with the customer|End of each phase|

### High-risk test areas

1. **Payroll and statutory.** A library of fixed-input cases (new joiner mid-month, leaver, loss of pay, bonus, arrears, loan, minimum-wage edge, rule change on an effective date) with expected results verified by a domain expert. Any change to calculation code must pass the full library. A parallel run against the customer's existing payroll for at least two cycles precedes go-live.

2. **Leave ledger and accruals.** Property tests that balance equals the sum of the ledger, that accrual jobs are idempotent, and that year-end rollover matches a simulation.

3. **Authorization matrix.** Automated tests generated from the matrix in section 7: for each role, object and action, assert allowed or denied, including field-level and scope rules and the segregation-of-duties conflicts.

4. **Tenant isolation.** Tests that sign in as tenant A and attempt every read and write against tenant B identifiers must all fail.

5. **Attendance edge cases.** Shift crossing midnight, daylight or time-zone differences between branches, duplicate device punches, offline sync, geofence boundaries.

6. **Workflow engine.** Delegation chains, escalation timers, concurrent approvals, retries after partial failure, loop detection.

7. **Data migration and import.** Import files with invalid rows, duplicates and encoding problems; reconciliation reports comparing source and loaded data.

### Test data

Synthetic employees and organizations that cover multiple legal entities, branches, shifts and policies. No production personal data in lower environments; where a productionshaped data set is needed for migration rehearsal, it is anonymized with a reviewed script.

### Release gates

- All P0 and P1 acceptance criteria for the phase pass.

No open critical or high security finding.

- Domain verification signed off for any release touching payroll, statutory, leave or attendance rules.

- Performance targets met on a production-like environment. Restore from backup rehearsed within the last quarter.

- Rollback plan written and tested for the release's migrations.

### Cross-cutting acceptance criteria

Module-specific criteria are in section 6. These apply to the whole product.

|ID|Criterion|
|---|---|
|AC-01|Given any user, when they request data outside their role, data scope or field permission, then the response contains none of it (not merely hidden fields) and the attempt is logged where it concerns sensitive objects|
|AC-02|Given any change to salary, bank details, statutory identifiers, roles or policies, when it is saved, then an audit event records actor, time, old value and new value and cannot be edited afterwards|
|AC-03|Given a policy with an effective date in the future, when a calculation runs for an earlier date, then the earlier policy version is used|
|AC-04|Given a request pending approval, when the approver is on leave or has left, then the request routes to the delegate or next approver without manual intervention|
|AC-05|Given a payroll run prepared by one user, when the same user attempts to approve it, then the action is refused with the reason|
|AC-06|Given an integration outage, when core HR actions are performed, then they succeed and the dependent step shows as pending with a retry|
|AC-07|Given a phone with a 360 px wide screen, when an employee performs punch, leave application and payslip view, then each completes without horizontal scrolling|
|AC-08|Given a bulk import with errors, when the admin reviews the preview, then every failed row has a reason and nothing is committed until the admin confirms|
|AC-09|Given an anomaly warning, when the affected employee views their own data, then they can see the underlying records and add context, and no penalty is applied automatically|
|AC-10|Given a locked payroll period, when an attendance or leave change affects it, then locked amounts do not change and an adjustment is queued for the next period|

## 18. Implementation Roadmap and Priorities

The roadmap follows data dependencies: identity and approvals first, then time and leave, then payroll, which needs trustworthy attendance and leave data. Phase boundaries are gates with named criteria, not calendar dates, because duration depends on team size and the pilot customer's availability (decision D-11).

**Figure: Payroll is the riskiest gate, so it follows trusted attendance and leave.** Phases run in numbered order, not to scale. Each phase ends at a gate (◆) that must pass before the next phase starts.

| Phase | Scope | ◆ Gate |
|---|---|---|
| 1 — Foundation | Auth, roles, audit log · Org setup, employee records · Approval engine, notifications | Access and audit tests pass |
| 2 — Time and leave | Attendance, shifts, geofence · Leave, holidays, self-service · Manager inbox, basic reports | Pilot runs full month |
| 3 — Payroll | Salary structures, runs · India statutory returns · Expenses, loans, payslips | Two parallel cycles match |
| 4 — Talent and ops | Hiring, onboarding, exit · Performance, tasks, assets · HR service desk | Hire-to-exit flow verified |
| 5 — Intelligence | Workflow studio, anomalies · Assistant, policy search · Planning, advanced analytics | Assistant accuracy target met |
| 6 — Scale | Multi-tenant SaaS operations · Public API, native mobile · Integrations, new markets | New-market rules reviewed |

<details><summary>Figure text as extracted from the PDF</summary>

    Payroll is the riskiest gate, so it follows trusted attendance and leave
    Phase 1- Foundation Phase 2 - Time and leave Phase 3 - Payroll
    Auth, roles, audit log Attendance, shifts, geofence Salary structures, runs
    Org setup, employee records Leave, holidays, self-service India statutory returns
    Approval engine, notifications Manager inbox, basic reports Expenses, loans, payslips
    Access and audit tests pass Pilot runs full month ©} Two parallel cycles match
    Phase 6 - Scale Phase 5- Intelligence Phase 4 - Talent and ops
    Multi-tenant SaaS operations Workflow studio, anomalies Hiring, onboarding, exit
    Public API, native mobile Assistant, policy search Performance, tasks, assets
    Integrations, new markets Planning, advanced analytics HR service desk
    New-market rules reviewed Assistant accuracy target met Hire-to-exit flow verified
    Phases run in numbered order, not to scale. Diamonds mark the gate that must pass before the next phase starts.

</details>

implementation roadmap · 6 phases, 6 gates

### Priority definitions

|Level|Meaning|Examples|
|---|---|---|
|P0 Foundation|Without it the product is insecure, inconsistent or unusable|Authentication, RBAC, audit log, approval engine, policy versioning, tenant isolation|
|P1 MVP|Needed for the first commercially usable release|Attendance, leave, self-service, payroll with India statutory, expenses and loans, basic reports|
|P2 Advanced|Improves efficiency and competitiveness once the core runs|Recruitment, onboarding and exit workflows, performance, assets, service desk, advanced reports|
|P3 Innovation|Differentiating automation and intelligence|Workflow studio, assistant, anomaly detection beyond basics, scorecard, workforce planning|

The phase order above is adjusted from the brief in one way: the first basic onboarding checklist and the resignation workflow move into Phase 1 and 2 because payroll needs joiners and leavers to be handled correctly before Phase 3.

### Phase 1: Foundation

- **Deliverables.** Organization setup, authentication with MFA, RBAC with field permissions, audit log, employee records and history, document store, approval engine v1, notifications, bulk import, policy configuration framework.

- **Dependencies.** Decisions D-1 and D-3, environments, CI/CD pipeline, design system.

- **Testing.** Authorization matrix tests, tenant-isolation tests, import validation, security scanning.

- **Risks.** Over-building the workflow engine; an employee model that cannot express effective-dated change.

- **Completion criteria.** Employees imported with history, roles enforced by tests, audit log complete for the sensitive actions in section 13, performance baseline recorded.

### Phase 2: Attendance, leave, self-service

- **Deliverables.** Attendance with shifts, geofencing and regularization; leave policies and ledger; holiday calendars; employee portal and manager inbox; basic reports; optional biometric import.

- **Dependencies.** Phase 1; real policy documents from the pilot customer.

- **Testing.** Attendance edge cases, leave ledger property tests, accessibility review, mobile usability tests.

- **Risks.** Variety of customer policies; device integration differences; geofence accuracy indoors.

- **Completion criteria.** The pilot customer runs a full month without spreadsheets and the attendance lock works.

### Phase 3: Payroll, documents, expenses, statutory

- **Deliverables.** Salary structures, payroll engine, variance review, maker-checker approval, payslips, bank files, India statutory modules, full and final settlement, expenses, loans, letters, tax declarations.

- **Dependencies.** Phase 2 data quality; a payroll compliance professional; bank file formats; decisions D-4 and D-6.

- **Testing.** The fixed-input case library, two parallel payroll cycles against the customer's current process, external penetration test before go-live.

- **Risks.** Statutory errors, rule changes during the build, migration of year-to-date figures, loss of trust from a single payroll mistake.

- **Completion criteria.** Two parallel cycles produce results that match the existing process with every difference explained; statutory files accepted by the relevant portals; penetration test findings closed.

### Phase 4: Recruitment, onboarding, performance, assets, service desk

- **Deliverables.** Requisition to offer, onboarding and exit workflows, performance cycles, tasks, assets and access, HR service desk, engagement basics.

- **Dependencies.** Phases 1 to 3; decision D-7 on native ATS versus integration.

- **Testing.** End-to-end lifecycle tests, workflow tests, role-based access tests for performance data.

- **Risks.** A shallow ATS that competes poorly with specialist tools; feature sprawl.

- **Completion criteria.** A hire flows from requisition to first payroll with no re-entry; exit clearance gates final settlement.

### Phase 5: Automation, analytics, assistant, planning

- **Deliverables.** Workflow studio, anomaly detection, policy hub with AI search, assistant, experience scorecard, workforce planning views, advanced reports, automation impact reporting.

- **Dependencies.** Event stream from all modules; a populated policy hub; at least six months of operational data for anomaly baselines.

- **Testing.** Assistant accuracy set, red-team tests for permission leaks and prompt injection, workflow test mode, detector precision tracking.

- **Risks.** Incorrect assistant answers; privacy objections to the scorecard; studio complexity.

- **Completion criteria.** Assistant meets the accuracy target agreed at phase start; no cross-permission leak in the red-team tests; a customer runs a self-built workflow in production.

### Phase 6: SaaS readiness, integrations, mobile, expansion

- **Deliverables.** Tenant provisioning and billing, public API and webhooks, connectors, native mobile apps if the web app cannot meet needs, rule sets for a second market. **Dependencies.** Customer demand; legal review for each new market.

- **Testing.** Scale and isolation tests, disaster recovery drill, partner sandbox tests.

- **Risks.** Support load growth; compliance obligations in new countries.

- **Completion criteria.** A new tenant is onboarded without engineering help; a disaster recovery drill meets the recovery targets; the second market's rule sets are reviewed by a local professional.

## 19. Risks, Dependencies, and Mitigation Plans

The highest risks are payroll correctness, policy variety across customers and scope growth. Likelihood and impact are rated H (high), M or L.

|ID|Risk|Likelihood|Impact|Mitigation|Owner|
|---|---|---|---|---|---|
|R-01|Payroll or statutory miscalculation damages trust|M|H|Fixed-input case library, expert review, two parallel cycles, variance checks, maker-checker, rule sets as reviewed data|Product and payroll expert|
|R-02|Statutory rules or labour-code applicability change during the build|H|M|Effective-dated rule sets, compliance review per release, alert for pending changes|Compliance lead|
|R-03|Customer policies vary more than the policy engine supports|H|M|Collect real policies from the pilot early, extend the engine by configuration before code, keep an exceptions list|Product|
|R-04|Scope creep from the breadth of the brief|H|H|Strict P0 to P3 gating, one phase in flight, written change control|Product manager|
|R-05|Security breach exposing salary or identity data|L|H|Controls in section 13, field-level encryption, penetration tests, incident plan, minimal data collection|Security lead|
|R-06|Weak data quality on migration (history, year-to-date pay)|H|M|Import validation, reconciliation reports, data-quality report, parallel run|Implementation lead|
|R-07|Biometric and device integrations vary and delay delivery|M|M|Adapter pattern, start with file or gateway import, support a short list of devices|Engineering|
|R-08|Assistant gives wrong or leaked answers|M|H|Sourced answers only, numbers from engines, permission checks in the data layer, red-team tests, kill switch|AI lead|
|R-09|Employees see monitoring features as surveillance|M|M|Explicit non-goals, transparency of data and definitions, optional features opt-in where legal, customer communication kit|Product and legal|
|R-10|Workflow studio complexity delays Phase 5|M|M|Ship a templated, limited builder first, defer the visual canvas|Engineering|
|R-11|Team capacity lower than planned|M|H|Gate-based phases, drop P3 items first, consider integrating instead of building (ATS, learning)|Management|
|R-12|Competitors close the gap on automation or AI|H|L|Compete on correctness, transparency and configurability, review section 4 every quarter|Product|
|R-13|Data protection obligations change or are interpreted differently by customers|M|M|Configurable retention and consent, counsel review per customer segment|Legal|

### Key dependencies

- A pilot customer willing to share real policies and run parallel payroll cycles.

- A payroll compliance professional and legal counsel available at defined review points.

- Design system and component library before Phase 2 screens.

- Stable bank file formats and sandbox access to chosen providers.

- Decisions in section 20 closed before the phase that needs them.

## 20. Open Questions, Decisions Required, and Assumptions

The brief did not state these, so this document assumed an answer. Each decision names the phase that needs it closed.

### Assumptions

|ID|Assumption|
|---|---|
|A-1|First customers are Indian companies with 50 to 500 employees; enterprises and other countries come later|
|A-2|The product is built for sale to several organizations (SaaS), starting with one pilot customer|
|A-3|India is the first payroll jurisdiction; other countries are configuration plus review, not a rewrite|
|A-4|Web and installable mobile web first; native apps only if browsers cannot meet a need|
|A-5|A compliance professional and counsel are available for review at set points|
|A-6|Performance and attendance data are inputs to conversations, never automatic ratings or penalties|

### Decisions required

|ID|Decision|Options|Recommended|Needed by|
|---|---|---|---|---|
|D-1|Backend language and framework|Several (section 14)|Pick by team skills within the three non-negotiables|Before Phase 1|
|D-2|Pilot customer and segment|One of the segments in section 3|A 100 to 300 employee company with two branches|Before Phase 2 design|
|D-3|Multi-tenancy model|Shared schema, schema per tenant, database per tenant|Shared schema with row-level security|Before Phase 1|
|D-4|Proration method for joiners, leavers and loss of pay|Calendar days, working days, fixed 30|Customer-selectable, no default hardcoded|Before Phase 3|
|D-5|Payroll approval model|Single approver, two-step maker-checker|Maker-checker on by default|Before Phase 3|
|D-6|Retention periods and which records may be kept|Per record type|Counsel-confirmed table replacing section 11 defaults|Before Phase 3|
|D-7|Recruitment: build native ATS or integrate|Build, integrate, both|Integrate first, build a light native ATS in Phase 4 if demand is clear|Before Phase 4|
|D-8|Performance and scale targets|Section 14 figures|Validate with the pilot's real volume|Before Phase 2 release|
|D-9|Minimum group size for aggregates|3, 5, 10|5, configurable|Before Phase 2 reports|
|D-10|Headcount definition|Include or exclude contractors and notice-period employees|Report both with a clear label|Before Phase 2 reports|
|D-11|Team size and phase timing|Depends on capacity|Set gates now, dates after the first phase|After Phase 1 planning|
|D-12|Employee monitoring features (selfie, location)|Offer, offer opt-in only, omit|Offer as configurable, with legal review per customer|Before Phase 2|

### Open questions

|ID|Question|Why it matters|
|---|---|---|
|Q-1|Which attendance devices do target customers already own?|Sets the biometric integration list|
|Q-2|Do the personas in section 3 match what five to eight real customers describe?|Screens and defaults depend on it|
|Q-3|What price point and packaging fit the segment (per employee, tiers, add-ons)?|Affects what is core versus an add-on|
|Q-4|Which payroll banks and statutory portals must be supported first?|Determines file formats to build|
|Q-5|Do customers need multiple legal entities and branches from day one?|Affects Phase 1 data model scope|
|Q-6|Which languages must the interface and payslips support?|Affects text handling and templates from the start|
|Q-7|Do customers expect e-signature to be legally binding for offer and appointment letters?|Sets the signing approach|
|Q-8|Is there a requirement for customer data to stay in India?|Affects hosting choices|

## 21. Product Success Metrics and KPIs

Targets below are proposals to be set with the pilot customer; each metric has a defined formula so it can be measured from the product itself.

|Area|Metric|Definition|Proposed target|
|---|---|---|---|
|Adoption|Active employee share|Employees who sign in or punch at least once a week divided by active employees|85 percent after three months|
|Adoption|Mobile punch share|Punches made in the app or mobile web divided by all punches|Tracked; no target until baseline|
|Efficiency|Approval turnaround|Median hours from submission to final decision|Under 24 hours|
|Efficiency|Escalation rate|Approvals escalated divided by approvals submitted|Under 10 percent|
|Efficiency|HR time per payroll cycle|Hours spent by payroll staff from cut-off to publish|At least 50 percent lower than baseline|
|Quality|Post-lock payroll corrections|Adjustments in the next run divided by employees paid|Falling each quarter; below 1 percent|
|Quality|Payroll variance resolved before lock|Flagged items closed before approval divided by flagged items|100 percent|
|Quality|Data completeness|Employees with all mandatory fields and documents divided by active employees|95 percent|
|Service|Tickets resolved within SLA|Resolved in time divided by tickets closed|90 percent|
|Service|Assistant answer accuracy|Correct, sourced answers divided by answers on the test set|Target agreed at start of Phase 5|
|Engagement|Policy acknowledgement completion|Acknowledged divided by assigned within the due period|95 percent|
|Hiring|Time to fill|Median days from approved requisition to accepted offer|Tracked against customer baseline|
|Reliability|Uptime and recovery|Monthly uptime; restore test result|99.9 percent; restore tested quarterly|
|Security|Access incidents|Confirmed unauthorized access events|Zero|
|Business|Pilot-to-paid conversion and retention|Pilot customers continuing after the pilot; customers retained after twelve months|To be set with commercial plan|
|Business|Customer-reported value|Hours saved per month reported by customers, with the method stated|Reported with method, never extrapolated|

**Review cadence.** Product reviews these monthly during pilots and quarterly afterwards; any metric used in marketing needs its formula and data source available on request.
