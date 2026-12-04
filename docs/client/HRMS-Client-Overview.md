# HRMS Project Overview

**Status as of 2 December 2026.** The first release is built and has been tested. Formal acceptance is still pending.

**Status labels:** **Working** (built and verified) · **Partially Working** (usable, with parts not yet built or verified) · **Awaiting Verification** (built, not yet released or fully checked) · **Not Started** (planned, not built yet).

---

## 1. Project Overview

An HRMS (Human Resource Management System) keeps employee records, HR processes and approvals in one secure place. Organizations use it to replace spreadsheets and paper forms, control who sees which information, keep a record of every important change, and let employees handle routine requests themselves. This project delivers the first release of such a system.

---

## 2. Features Developed So Far

| Feature | What It Does | Current Status |
|---|---|---|
| Company Setup and Settings | Create a company and its first administrator; manage company details, features and policies | Working |
| Sign-In and Security | Password sign-in, a second step with an authenticator app for sensitive roles, password reset by email | Working |
| Users and Invitations | Invite users by email, activate accounts, disable access | Working |
| Roles and Permissions | Thirteen ready-made roles and custom roles that control what each person can see and do | Working |
| Organization Structure | Legal entities, branches, departments, job titles and cost centres | Working |
| Employee Records | Personal, contact, education, emergency contact and dependent details, with duplicate checks | Working |
| Employment History | Joins, transfers, promotions and manager changes, each with an effective date | Working |
| Approvals | Requests routed to the right approver, with delegation and deadline reminders | Working |
| Bulk Upload and Download | Upload many employees from a file with a preview and error report; download records | Awaiting Verification |
| Self-Service Requests | Employees submit requests such as profile changes; managers and HR decide them | Awaiting Verification |
| Documents | Store employee documents, with expiry dates and reminders | Partially Working |
| Notifications | In-app messages for key events, and email for each event type | Partially Working |
| Audit Log | A permanent record of who changed what and when | Working |
| Policy Settings | Company policies with version history and preview | Working |
| Background Tasks | Imports, emails and reminders run reliably; repeated failures are flagged for review | Working |
| Employee Home Page | The landing page for employees | Partially Working |
| Management Dashboard | An overview of the company for managers and HR | Not Started |
| Attendance, Leave, Payroll, Reports and other modules | Planned for the next release | Not Started |

---

## 3. How the System Works

**Company Setup → Administrator Account → HR Setup → Employee Registration → Daily HR Activities**

1. **The platform administrator creates the company** and its first administrator. *Working.*
2. **The administrator receives an invitation**, sets a password and signs in. *Working. Live email delivery has not yet been confirmed.*
3. **The administrator sets up the organization**: legal entities, branches, departments, job titles, cost centres and role access. *Working.*
4. **HR staff are invited and given roles.** *Working. A separate manual step in the settings.*
5. **HR adds employees**, one at a time or by file upload. *One-at-a-time entry is Working; bulk upload is Awaiting Verification.*
6. **Employees get their own sign-in.** Creating an employee record does not create a sign-in; HR invites each employee and links the account. *Working, but a separate manual step.*
7. **Each person sees what their role allows.** *Working. The employee home page is a basic page for now.*
8. **HR and managers handle daily work**: approvals, documents, reminders and audit checks. *Working.*

![Main HRMS workflow](HRMS-Main-Workflow.png)

The employee onboarding steps, including the decision points, are shown below.

![Employee onboarding workflow](HRMS-Employee-Onboarding.png)

---

## 4. User Roles and Responsibilities

| User Type | What They Can Do Today |
|---|---|
| Platform Administrator | Creates companies and their first administrator; monitors background tasks. Works outside any single company. |
| Super Admin | Full control of the company: users, roles, settings, policies, approval setup, audit log and all employee records. |
| Organization Admin | Manages company structure and employee records and assigns roles. Cannot change settings or what a role allows. |
| HR Admin | Manages employee records, imports, documents, employment history, policies and approval decisions. |
| HR Executive | Manages employee records and documents for one department, branch or legal entity. |
| Payroll Admin | Holds payroll access. Payroll itself is not built yet. |
| Finance Executive | Takes part in approvals company-wide. Finance features are not built yet. |
| Department Head | Views and approves requests for their own department. |
| Manager | Views their team and approves team requests. Cannot see company-wide data. |
| Team Lead | Views their team. Approves only when a manager delegates approval to them. |
| Recruiter | Holds recruitment access. Recruitment features are not built yet. |
| IT or Asset Manager | Holds asset access. Asset features are not built yet. |
| Employee | Views and updates their own record, uploads their own documents, and submits requests. |
| Auditor or Read-Only | Reads records and audit logs and exports reports. Cannot change anything; personal details are masked. |

A person can hold more than one role, and their access is the combination of those roles. Each company decides who holds which role.

![Roles and responsibilities](HRMS-Role-Hierarchy.png)

---

## 5. Key Features Explained

![Leave and approval workflow](HRMS-Approval-Workflow.png)

![Access and permissions workflow](HRMS-Permissions-Workflow.png)

**Company Setup and Settings.** *Purpose:* let each company be set up separately, with its own structure, users and rules. *How it works:* the platform administrator creates the company and its first administrator, who then sets up the structure and features. Each company's information stays separate from every other company. *Status:* Working.

**Sign-In, Security and Users.** *Purpose:* keep accounts secure without sharing passwords. *How it works:* administrators invite users by email and assign their roles. Passwords must meet strength rules, and sensitive roles also need a code from an authenticator app. Forgotten passwords are reset through a time-limited email link, and users can review and end their active sessions. *Status:* Working. Live email delivery has not yet been confirmed.

**Roles and Permissions.** *Purpose:* let each company control who can see and do what. *How it works:* the system includes thirteen ready-made roles, each limited to the whole company or to one entity, branch or department. Companies can copy and adjust roles and review access regularly. Changes apply the next time a person uses the system. *Status:* Working.

**Employee Records and History.** *Purpose:* keep one reliable record for each employee and a dated history of their career. *How it works:* HR creates the record and the system checks for likely duplicates, such as the same identity number, phone or email. Each employee has one primary manager. Joins, transfers, promotions and manager changes are recorded with the date they take effect, so the record shows the current position and any earlier one. Sensitive details are hidden from roles that are not allowed to see them. *Status:* Working.

**Organization Structure.** *Purpose:* describe how the company is organized. *How it works:* administrators set up legal entities, branches, departments, job titles and cost centres. Each employee belongs to one legal entity, and their branch, department and job title are recorded on their record. *Status:* Working.

**Bulk Upload and Download.** *Purpose:* add or export many employee records at once. *How it works:* HR uploads a file, and the system checks every row in the background and shows a preview. Rows with errors are listed with a reason, and the upload can be completed only when every row is valid. Records can be downloaded the same way. *Status:* Awaiting Verification. Tested, but not yet released to the main version, and two display fixes on the upload page still need a final check.

**Approvals.** *Purpose:* make sure requests reach the right person and are decided on time. *How it works:* each request type has an approval route, such as the employee's manager followed by HR. Nobody can approve their own request or one from someone in their reporting line. Approvers can hand their approvals to a substitute for a set period. Reminders are sent when half and then nine-tenths of the allowed time has passed, and the request moves on when the deadline passes. Every decision is kept in the history and cannot be changed afterwards. *Status:* Working. Approving several requests at once is Partially Working; a visual approval builder is Not Started.

**Self-Service Requests.** *Purpose:* let employees submit requests without paperwork. *How it works:* employees submit requests from their own page and can see who holds each one and when it is due. Changes to sensitive details, such as bank or identity information, go through approval before they take effect. *Status:* Awaiting Verification. Tested in the browser, but not yet released to the main version.

**Documents.** *Purpose:* keep employee documents in one place and track expiry. *How it works:* HR defines document types, marks which are mandatory, and sets expiry dates. Employees see their own documents and upload the ones HR has requested. Reminders go out before documents expire. *Status:* Partially Working. Storage in the live environment has not yet been checked.

**Notifications.** *Purpose:* keep people informed about what needs their attention. *How it works:* messages appear in each person's inbox, and important events also trigger an email. Users can choose how they receive most messages, except mandatory security notices. *Status:* Partially Working. Not every event has its own email yet; digest emails and text or WhatsApp messages are Not Started.

**Audit Log and Policy Settings.** *Purpose:* provide accountability and manage rules without losing their history. *How it works:* every sensitive change is recorded with the person, the time, and the old and new values. The log cannot be edited or deleted, and only authorized roles can view or export it. Policy changes are saved as new versions with an effective date, and a preview shows the effect before publishing. Changes never alter a period that has already closed. *Status:* Working.

---

## 6. Current Project Progress

**Developed:** every feature in section 2 marked Working, Partially Working or Awaiting Verification.

**Tested:**
- Automated checks on the current code pass: about 1,500 checks covering business logic and screens.
- The last full run of the data-level checks passed. It was not re-run for this document.
- Browser walkthroughs on a test copy covered sign-in with the second step, approvals, self-service requests, and bulk upload with validation.

**Being verified:** bulk upload and self-service requests (not yet in the main version); two upload-page display fixes; some access decisions for auditor and finance roles, waiting for the project owner's approval.

**Still pending:**
- The automatic quality checks have not yet run on the hosted build system.
- A backup and restore test of the live data has not yet been carried out.
- Speed under heavy use (around 100 people at once) is below target. Lighter use is within target.
- Live email delivery and live file storage have not yet been confirmed.
- Phone-sized screens have been checked only for sign-in and the upload page.
- Formal acceptance of the first release has not been given.

**Readiness:**
- **Internal testing:** Ready, with test data.
- **Client demonstrations and guided testing:** Ready, with test data.
- **Live use with real employee data:** Not yet ready. Wait until the items above are closed and the first release is formally accepted.

---

## 7. Next Steps

1. **Close the pending decisions**, including how long rejected upload files are kept and the access rules for the auditor and finance roles.
2. **Release the remaining first-release features**, self-service requests and bulk upload, and complete their final checks.
3. **Complete the hosted checks**: the automatic quality checks on the hosted build system, and a backup and restore test.
4. **Improve speed under heavy use** and measure again.
5. **Confirm live services**: email delivery and file storage.
6. **Plan the next release.** Detailed plans exist for attendance (including biometric devices), leave, payroll, statutory compliance, expenses, performance, onboarding and exit, reports and recruitment. They depend on company policy documents from the pilot client, and no build work has started yet.
