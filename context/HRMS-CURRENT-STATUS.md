# HRMS — Current Status

**Date:** 1 Dec 2026 · **Branch:** `feature/40-self-service-requests` (Spec 40–42 work is uncommitted)

**Evidence legend:** **[Run now]** = executed in this review. **[Reported]** = from earlier docs (`spec-42-progress.md`), not re-run here. Code claims were checked against the source files named in each section.

---

## 1. Overall progress

| Area | Status |
|---|---|
| Specs 01–15, 21–39 | Merged to `main` |
| Spec 40 (self-service requests), 41 (bulk import/export) | Code done, **not committed** |
| Spec 42 (Phase 1 gate) | Locally verified, **formal acceptance pending** |
| Spec 43 (OpenAPI / Swagger at `/api/docs`) | Built; 144 paths described [Reported] |
| Specs 16–20 (biometric receiver → dashboard) | **Paused** (decision PRD-1), folded into Phase 2 |

**Fully implemented:** auth + MFA, platform tenants, org structure, employees + history, 13 role templates, role admin, audit log, approval chains + delegation + SLA, notifications, documents, background jobs, bulk import/export, self-service requests, OpenAPI docs.

**Partially implemented:**
- Dashboard `/dashboard`: only a heading and "No widgets yet". Employees are refused there.
- Employee page `/ess`: a placeholder with a requests card and a "View my profile" link. The "My workspace" nav item is still marked not built.
- Salary and bank data (AC-01/02) wait for payroll (Phase 2).
- Performance: read p95 is about 1 s at 100 sessions against a 500 ms target. Missed; plan in `perf-baseline.md`.

**Not built:** attendance, leave, payroll, reports, recruitment. The code for these does not exist.

**Still pending before formal Phase 1 acceptance:** owner sign-offs (see §6), GitHub CI run, Neon integration run and backup/restore rehearsal, gitleaks history scan, commit of Spec 40–42 work.

**Phase 2:** specs 44–76 are written under `context/features/phase-2/`. **No Phase 2 code exists.** Building starts only after spec 44 is corrected and the Phase 1 gate is green.

---

## 2. Roles and who creates whom

```
Platform Admin (platform_admin, outside the tenant model)
   └─ creates Company (tenant) + first admin
        └─ Super Admin (super_admin)           ← invites everyone
             ├─ Organization Admin             ← assigns roles, manages org
             ├─ HR Admin / HR Executive        ← creates & maintains employees
             ├─ Manager → Team Lead / Dept Head
             ├─ Auditor (read-only, masked personal data)
             └─ Employee (sees own record only)
```

This is the creation chain. Real access comes from `UserRole` rows (a user can hold several roles), resolved on every request. The rules are in `apps/api/src/lib/access/role-templates.ts`. [Run now: read and checked]

| Role | Can create | Can manage | Key permissions | Can invite | Cannot access |
|---|---|---|---|---|---|
| **Platform Admin** | Companies (`POST /api/tenants`), first admin | Tenant list/detail, module on/off, devices, jobs | `/admin/*` only (`withPlatformAdmin`) | Only the first admin of a new company | Tenant HR screens and records (tenant routes are guarded separately) |
| **Super Admin** | Users (invite), roles | Company settings, users, MFA reset, security policy, roles, approval chains, audit, all employees | `settings:manage`, `role:manage`, `role:assign`, all employee and audit keys | Any role (`settings:manage`) | Nothing in the tenant. Cannot change own role; last Super Admin cannot be demoted |
| **Organization Admin** | Employees, org units | Employees, legal entities, branches, departments | `employee:read/write/import/export`, `org:manage`, `role:assign`, audit read, reports | **No** (lacks `settings:manage`) | Settings, role definitions, company settings, salary/bank by default |
| **HR Admin** | Employees, imports, history events | Employees, documents, policies, approval decisions | `employee:read/write/import/export`, `read-personal`, `attendance:correct`, `approval:act`, `policy:configure`, document manage | **No** | Settings, role admin, audit log, salary/bank by default (ad-hoc grant only) |
| **Manager** | Self-service requests only | Approves requests from their team | `employee:read` (team), `approval:act` (team), `leave:approve` (team), reports (team) | **No** | Team member's personal profile, editing employees, all-company data, settings |
| **Employee** | Self-service requests (Spec 40), own documents | Own record only | `employee:read` / `read-personal` (self), document view/upload (self) | **No** | Others' records, `/dashboard` (refused), import, settings |
| **Auditor** | Nothing | Nothing (read only) | `employee:read` (all), personal data masked, `audit:read/export`, reports | **No** | Any write; unmasked personal data |

Notes: Manager's grants are "team" scope; Employee's are "self". Role admin (`/settings` → Roles) is Super Admin only, and Organization Admin can assign roles but not change what a role grants. [Run now: role-templates.ts, settings/routes.ts guards]

---

## 3. Company creation process

| # | Step | Status | Evidence |
|---|---|---|---|
| 1 | Platform Admin creates a company | **Implemented** | `POST /api/tenants` via `withPlatformAdmin`; `/admin/tenants` UI |
| 2 | Tenant ID generated | **Implemented** | Prisma creates `tenant.id` inside the transaction; slug and admin email must be unique |
| 3 | Company records created | **Implemented** | One transaction: tenant, modules, default legal entity, first admin employee, join history, job schedules, document types, the 13 role templates |
| 4 | Company Super Admin created and invited | **Implemented** | Admin user status `Invited`, invite link emailed via the queue. A failed email is logged, not thrown |
| 5 | Admin configures departments, roles, permissions | **Implemented** | Core HR → Organization (departments, designations); Settings → Roles (clone, edit, assign) |
| 6 | HR account created and invited | **Implemented** | Settings → Users → invite (`settings:manage`), with role and optional employee link |
| 7 | HR creates employees | **Implemented** | Core HR → Employees add/edit; bulk import (Spec 41) |
| 8 | Employee accounts invited | **Partial** | Invite is manual (Settings → Users, role `employee`, linked to the employee). Creating an employee does not create a login |
| 9 | Employee logs in and reaches their workspace | **Partial** | Login works [Reported: browser]. Employee lands on `/ess`, a placeholder, not a real dashboard |

**Tested:** Steps 1–8 have unit tests (`tenants/service.test.ts`, `settings/user-service.test.ts`, `core-hr/employee-service.test.ts`) and integration coverage [Reported; the integration suite was not re-run]. Step 9 was checked in the browser only [Reported].

---

## 4. Completed features

| Feature | Created | Working | Tested | Who uses it |
|---|---|---|---|---|
| Tenant management | Yes | Yes | Unit + integration [Reported] | Platform Admin |
| Company administration (settings, modules) | Yes | Yes | `company-service.test.ts` | Super Admin |
| Authentication and MFA | Yes | Yes (browser MFA 7/7) | `mfa`, `auth-hardening`, `sessions` int tests [Reported] | Everyone |
| User management (invite, disable, resend, MFA reset) | Yes | Yes | `user-service.test.ts` | Super Admin |
| Roles and permissions (13 templates, clone, assign, access review) | Yes | Yes | `prd-matrix-gate`, role-template matrix 125/125 [Reported] | Super Admin, Org Admin |
| Employee management | Yes | Yes | `employee-service.test.ts`, employee-record int [Reported] | HR Admin, Org Admin |
| Departments and designations | Yes | Yes | `org-service`, `org-structure-service` tests | Org Admin, HR Admin |
| Employee history | Yes | Yes | `employment-timeline.test.ts`, employment-history int [Reported] | HR Admin |
| Document management | Yes | Implemented; S3 production config not checked | `documents.int.test.ts` [Reported] | HR, employees (own) |
| Notifications | Yes | Yes in-app; email is SMTP in production, logged in dev | delivery and inbox tests | Everyone |
| Audit logging | Yes | Yes | `audit-completeness` 23/23, route registry 5/5 [Reported] | Auditor, Super Admin |
| Approval chains | Yes | Yes (browser 7/7) | `approval-chains.int.test.ts` [Reported] | Super Admin |
| Approval delegation and SLA | Yes | Yes | `approval-delegation.int.test.ts` [Reported] | Approvers |
| Self-service requests (Spec 40, uncommitted) | Yes | Yes (browser 8/8) | `profile-change` int [Reported] | Employee, Manager |
| Bulk import/export (Spec 41, uncommitted) | Yes | Yes (browser 5/5) | `bulk-import-export` 9/9 [Reported] | HR Admin |
| Swagger / OpenAPI (Spec 43) | Yes | Yes at `/api/docs`; off in production | `docs-router.test.ts`, openapi tests [Run now: in unit run] | Developers |
| Background workers | Yes | Yes (retries, dead-letter at `/admin/jobs`) | `jobs.int.test.ts`, AU-14 [Reported] | System |

---

## 5. Testing results

| Check | Source | Result |
|---|---|---|
| API unit tests | **[Run now]** `npm run test` | 94 files, **1,383 passed**, exit 0 |
| Frontend (web) unit tests | **[Run now]** same run | 13 files, **133 passed**, exit 0 |
| Traceability | **[Run now]** `scripts/verify-traceability.mjs` | 225 rows: 39 Done, 15 Partial, 171 Not started. OK |
| PostgreSQL integration | [Reported] 1 Dec, fresh embedded PG 18 | 33 files, 1,306 passed, 33 todo, exit 0. One run crashed on Windows (`0xC0000409`), a known environment risk |
| Database migrations | [Reported] | 31 applied to a fresh DB; schema diff clean. Not run on Neon |
| Browser testing | [Reported] | 44/47 walkthrough (3 script errors, then passed); MFA 7/7; Spec 39 7/7; Spec 40 8/8; Spec 41 5/5. Not covered: dark theme, screen reader |
| Production build | [Reported] | `npm run build` exit 0. Lint exit 0 |
| Security | [Reported] | `npm audit --omit=dev`: 0 vulnerabilities; dev-only: 7 moderate. Gitleaks history scan **not run**; a pattern scan found only test fixtures |

Not re-run in this review: integration suite, migrations, build, lint, browser, audit. Skipped to avoid touching databases or build output.

---

## 6. Pending work

- **Owner approvals** (`phase-1-owner-decisions.md`): D1 import staging retention (**blocks acceptance**; code uses 30 days for abandoned batches and 7 for skipped rows of committed ones), D2 refresh-token audit, D2b six audit exemptions, D3a Auditor personal data, A-1 cloned Auditor roles, D3b/FIN-2 Finance approval reach, D5 dependency versions, `deploy.yml`. Plus PRD open questions (Q-3, Q-8, D-2).
- **GitHub CI:** never run remotely. The three negative checks (failing test, vulnerable dependency, planted secret) are not done.
- **Neon:** integration run on the test branch, and a backup/restore rehearsal.
- **Performance:** 100-session read target (500 ms) missed; remediation plan recorded.
- **Git:** Spec 40–42 changes are uncommitted on `feature/40-self-service-requests`. Commit and merge only with your permission.
- **Phase 2:** not started; specs 44–76 need the pilot's policy documents first.

**Doc drift found:** `phase-1-owner-decisions.md` (D1 section) says no staging-purge job exists. The code has one: `core-hr.import.staging-purge` in `import-retention.ts`, scheduled per tenant at creation. That doc needs updating.

---

## 7. Final summary

- **Completed:** Specs 01–39 merged; 40–43 built (40–41 uncommitted).
- **Works locally:** Yes for the features above. Confirmed by unit tests in this review, and by earlier integration and browser runs.
- **Still needs verification:** GitHub CI, Neon, gitleaks history scan, owner sign-offs, performance target, dark theme and screen-reader checks.
- **Phase 1 locally complete?** Yes, per the gate doc, with the exceptions above. Strictly, D1 and the performance target are still open.
- **Phase 1 formally accepted?** **No.**
- **Phase 2 started?** **No.** Only the specs are written.
