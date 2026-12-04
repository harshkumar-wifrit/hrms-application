# HRMS SaaS — Project Specifications

🏢 **Multi-tenant HRMS for any organization** — the full HR lifecycle defined by the PRD (`context/prd/hrms-prd.md`), built in six gated phases: foundation (org, people, roles, audit, approvals) first, then time and leave, payroll, talent, intelligence and scale — sold module by module.

---

## 📖 How to use this document

Summary of **what** we are building, **for whom**, and **how** — under the PRD, which governs scope, requirement IDs, priorities and phases (where they conflict, the PRD wins unless `decisions-made.md` logs a signed-off deviation). Read it first in any new session — for you, for a new developer, and for AI assistants working on the codebase.

| Need | Section |
|---|---|
| Why this exists | §1 Problem |
| Roles & permissions | §2 Users |
| Scope in / out | §3 Features |
| Tables & schema | §4 Data |
| Stack & versions | §5 Tech |
| Pricing | §6 Monetization |
| Screen rules | §7 UI/UX |
| How it fits together | §8 Architecture |
| What to build next | §9 Roadmap |
| Decisions already made | §10 Decision Log |
| Rules never to break | §11 Guardrails |

**When sources disagree, this wins:**

| Topic | Source of truth |
|---|---|
| Scope, requirements, priorities, phases | `context/prd/hrms-prd.md` (status per ID: `context/prd-traceability.md`) |
| Decisions, conventions | This document + `context/decisions-made.md` |
| Screen layout, copy, states | `/context/references/ui-prototype/*.html` (top comment of each file) |
| Permissions | `apps/api/src/lib/access/rbac.ts` + `role-templates.ts` + `sod.ts` (§2 is a summary) |
| Database shape | `prisma/schema.prisma` + `prisma/migrations/` (§4 lists only the invariants) |

---

## 1. 📌 Problem

> *Original framing (Oct 2026), kept for context.* It describes the attendance problem that started the project. Under the PRD the product is a full HRMS and attendance is **Phase 2** (decision PRD-1); the device-first edge below now applies to the optional biometric connector (ATT-011). The audit-trail and modular-pricing points still hold for every module.

Most organizations — **factories, corporate offices, institutes, clinics, retail chains** — already own biometric attendance machines. The data stays trapped in the device.

Today's reality:

- Attendance is exported to Excel and reconciled against registers by hand
- Leave lives on chits, email threads and a separate sheet that drifts out of sync
- Disputes have **no audit trail** — nobody can show who changed what, when, or why
- "Which department has the worst punctuality?" takes a day of spreadsheet work
- Existing HRMS products are enterprise-priced, assume every employee has a smartphone, and bundle modules a smaller organization will never use

➡️ **We ingest punches straight from the devices an organization already owns, turn them into a correct and auditable attendance record, and let each tenant subscribe only to the modules it needs.**

**Our edge:**

| | |
|---|---|
| 📟 **Device-first, not phone-first** | Works for shop floors where nobody carries a phone, and for offices that simply prefer a reader at the door. No app install, ever. |
| 🔒 **Audit trail everywhere** | Raw punches immutable; every correction carries a reason. |
| 🧩 **Modular pricing** | Need only attendance? Don't pay for reporting. |
| 🏢 **Industry-agnostic by design** | Nothing in the data model assumes a factory. Shifts, departments and designations describe any org. |
| 🇮🇳 **Priced for the Indian SME** | ₹ and IST defaults, realistic seat counts. Timezone is per-tenant, so geography isn't hardcoded. |

---

## 2. 🧑‍💻 Users

> **Rewritten at the Phase 1 gate (spec 42 §7).** Roles are **data**, not code: the PRD §7 role templates (decision PRD-3, spec 25) replaced the five fixed roles of the original design (D9, superseded). The code wins over this section — `apps/api/src/lib/access/rbac.ts` (vocabulary, scopes, union), `apps/api/src/lib/access/role-templates.ts` (the only place a default grant is written), `apps/api/src/lib/access/sod.ts` (segregation of duties) and `prisma/schema.prisma` (`RoleDefinition`, `RoleGrant`, `UserRole`, `FieldGrant`).

### 2.1 Roles

**Two worlds that never mix:**

| Who | Where they live | Guard | Sees |
|---|---|---|---|
| `platform_admin` — **us**, the vendor | `User.role = platform_admin`, no tenant, **outside the role model** (no `UserRole` rows, no templates) | `withPlatformAdmin()` → `/admin/*`, not tenant-scoped | Tenants, modules, device registry, invoices, jobs dead-letter list. **Never tenant HR data.** |
| Everyone in a tenant | `UserRole` rows → the tenant's own `RoleDefinition` + `RoleGrant` rows | `withTenant(handler, { module, permission })` (or `withTenantSession` where the engine decides authority per record, e.g. approvals) | What the union of their roles grants, within each grant's scope |

**The 13 PRD role templates** (PRD §7) are copied into every tenant as `RoleDefinition`/`RoleGrant` rows when the tenant is created (and by the `role_model` migration for older tenants). After that the tenant's rows are the truth: a tenant can clone a template, edit grants, deactivate a role, and assign roles (spec 26). Codes are from `ROLE_TEMPLATE_CODES`:

| Code | PRD name | Default reach (summary — `role-templates.ts` wins) |
|---|---|---|
| `super_admin` | Super Admin | **Tenant-side** top role: whole organization, configuration and role administration (`role:manage`, `role:assign`), audit log. *Not* our vendor `platform_admin` (decision PRD-2, spec 21). |
| `organization_admin` | Organization Admin | Org setup, employee records, role **assignment** (`role:assign`), audit log |
| `hr_admin` | HR Admin | HR records, policies, approvals and chain configuration, documents; identity numbers and medical fields |
| `hr_executive` | HR Executive | Records and attendance within an assigned department/branch (targeted scope), non-payroll fields |
| `payroll_admin` | Payroll Admin | `payroll:prepare`; the PRD's real default holder of salary and bank fields |
| `finance_executive` | Finance Executive | Finance reports, approvals; salary/bank only "on request" |
| `department_head` | Department Head | Department scope: limited profile, leave/approval actions |
| `manager` | Manager | `team` scope (live reporting chain): limited profile, approvals |
| `team_lead` | Team Lead | `team` scope, view only; approves only if delegated |
| `recruiter` | Recruiter | Self-service only until recruitment (Phase 4) exists |
| `it_asset_manager` | IT or Asset Manager | Self-service only until assets (Phase 4) exist |
| `employee` | Employee | `self`: own record (bank and identity numbers masked to the last four), own documents, self-service requests |
| `auditor` | Auditor or Read-Only | Read everything, audit log; protected fields at `masked` scope |

A template may hold few grants until its module exists — adding keys for unbuilt modules is how templates drift. Keys reserved for a sensitive pair whose feature is not built yet (`payroll:approve`, `bank_change:create|approve`, `field:disciplinary:write`) are listed in `RESERVED_PERMISSIONS`. Spec 42 encodes the PRD §7 table as a fixture (`apps/api/src/test-support/fixtures/prd-role-matrix.fixture.ts`) and `apps/api/src/lib/access/prd-matrix-gate.test.ts` fails when a template drifts from it; intentional deviations are named exceptions there.

**`User.role` is only the primary role label.** It keeps four tenant values (`tenant_admin`, `hr`, `manager`, `employee`) plus `platform_admin`; for tenant users it lands and labels them and rides in the token, and **grants nothing**. Each primary value maps to one template (`PRIMARY_ROLE_TEMPLATE`: `tenant_admin` → `super_admin`, `hr` → `hr_admin`, `manager` → `manager`, `employee` → `employee`); changing the primary role swaps that template assignment (`swapPrimaryRole`).

### 2.2 Permissions, scopes and how access is resolved

> **The old 4-role permission matrix is gone** (it was the spec 05 summary; the pre-spec-25 grants are kept only as a test fixture, `legacy-role-matrix.fixture.ts`). Read the keys in `PERMISSION_KEYS` (`packages/shared/src/roles.ts`) and the defaults in `role-templates.ts`.

- **Permission keys** are `resource:action` (`employee:read`, `org:manage`, `role:assign`, `approval:act`, `policy:configure`, `document:upload` …). PRD letters map to suffixes: V `:read`, C/E `:write`, D `:deactivate`, A `:approve`/`approval:act`, X `:export`, G `:configure`/`:manage`.
- **Scopes** (`SCOPES` in `rbac.ts`): `all` · `entity` · `branch` · `department` · `team` · `self` · `masked` · `none`.
  - `entity` / `branch` / `department` are **targeted**: they reach only the target chosen when the role was assigned (`UserRole.scopeEntityId` / `scopeBranchId` / `scopeDepartmentId`); a targeted grant on an untargeted assignment gives nothing.
  - `team` follows the **live** `managerId` chain (direct + indirect reports) — never a cached list (PRD §7 rule 3). Dotted-line managers grant no data access (spec 35).
  - `masked` exists only for protected fields: the value shows masked (last four), never in full.
- **Field-level protection** (spec 27, PRD §7 rule 1): `salary`, `bank`, `statutory_id`, `medical`, `disciplinary` each need `field:<group>:read` / `field:<group>:write`; a general profile permission never includes them. The PRD's "g" (grantable on request) means **no** default grant — only an ad-hoc `FieldGrant` row with a required reason.
- **Multi-role union** (PRD §7 rule 8): a user's access is the union of every active role they hold — per permission the widest scope plus every target that contributed — resolved **from the database on every request** (`resolveAccess` → `can(access, permission)`). A role change applies on the next request; nothing is cached in the token.
- **Segregation of duties** (PRD §7 rule 2, `sod.ts`): `payroll:prepare` + `payroll:approve`, and `bank_change:create` + `bank_change:approve`, may never meet in one person's **union** of roles. Checked when a role's grants are edited and when a role is assigned; refused with 409 naming the pair. "Nobody approves their own request" is a separate, per-request rule enforced by the approval engine (spec 37).
- **Non-delegable** (PRD §7 rule 4, `non-delegable.ts`): `role:manage`, `role:assign`, `payroll:approve`, every `audit:*` key.
- **Role administration** (spec 26): `role:manage` edits, clones, deactivates roles and runs the quarterly access review; `role:assign` assigns and revokes (with a reason, audited, the user notified). Only a `role:manage` holder may give or take a role that itself holds `role:manage`.
- **MFA** (spec 32): mandatory for the tenant-side `super_admin` and `payroll_admin` templates, any role cloned from them, any tenant-flagged role, and `platform_admin` — derived live from roles, not stored on the user.

### 2.3 Post-login routing

Session carries `{ userId, tenantId, role }` — `role` is the primary role, used for the label and the platform check only. It grants nothing: authority is the union of the user's `UserRole` grants, read from the database on every request. Landing (`apps/web/src/lib/landing.ts`):

| Who | Lands on |
|---|---|
| `platform_admin` | `/admin/tenants` |
| holds any permission wider than `self` | `/dashboard` |
| everyone else (self-only access) | `/ess` |

---

## 3. ✨ Core Features

> **Scope is the PRD's** (`context/prd/hrms-prd.md` §5, §18). The product is a full HRMS built in six gated phases, not an attendance product; the device-first attendance framing of the original draft (§1, §3 C) is now **PRD Phase 2** material and the biometric receiver is optional there (ATT-011, P2).

### A) Modules

Subscribed per tenant. Codes match `modules.code` and `data-module` in the prototype (the `ModuleCode` enum still has these four; later phases add modules).

| Code | Name | Contains |
|---|---|---|
| `core_hr` | Core HR | Employee records (v2: personal, statutory, bank, dependents), employment history, organization structure (legal entities, branches, cost centres, departments & designations), documents, bulk import/export |
| `attendance` | Attendance & Leave | *PRD Phase 2* — register, leave, devices & mapping, shifts & policies |
| `ess` | Employee Self-Service | Employee's own workspace; profile change requests (spec 40) |
| `reports` | Reports | *PRD Phase 2+* — charts + CSV exports |

The platform console (Tenants · Devices · Invoices · Jobs) is **not** a module — `platform_admin` only, always available. Cross-cutting services that every module uses — approvals, notifications, policy versions, audit, jobs — are not modules either.

**Phase 1 (Foundation) delivers** (specs 21–41, gate 42, plus 43): row-level security, legal entities/branches/cost centres, the 13 role templates with scopes, role administration and access review, web permission gating, field protection and encryption, audit log v2, background jobs, notifications v1, auth hardening and TOTP MFA, policy versioning, employee record v2, effective-dated employment history and reporting lines, document store, approval engine with delegation/SLA/escalation and chain configuration, self-service profile change requests, bulk import/export with reconciliation, and the OpenAPI description.

### B) Screen Map

Each prototype file's top comment holds that screen's route, data source and business rules. **Read it before building the screen.** *The "Roles" column predates spec 25: it names the old primary roles. Who actually sees a screen is decided by permissions (spec 26a gates the web by the session's `permissions`, the API re-checks).*

| Prototype file | Route | Module | Roles |
|---|---|---|---|
| `login.html` | `(auth)/login` | — | all |
| `dashboard.html` | `(dashboard)/dashboard` | per widget | tenant_admin, hr, manager |
| `core-hr-employees.html` | `(dashboard)/core-hr/employees` | `core_hr` | + manager read-only, team |
| `core-hr-employee-detail.html` | `(dashboard)/core-hr/employees/[id]` | `core_hr` | same |
| `core-hr-org.html` | `(dashboard)/core-hr/org` | `core_hr` | tenant_admin, hr |
| `core-hr-import.html` | `(dashboard)/core-hr/import` | `core_hr` | tenant_admin, hr |
| `attendance.html` | `(dashboard)/attendance` | `attendance` | + manager team, no corrections |
| `leave.html` | `(dashboard)/leave` | `attendance` | tenant_admin, hr, manager |
| `attendance-devices.html` | `(dashboard)/attendance/devices` | `attendance` | tenant_admin, hr |
| `attendance-settings.html` | `(dashboard)/attendance/policies` | `attendance` | tenant_admin, hr |
| `reports.html` | `(dashboard)/reports` | `reports` | + manager team scope |
| `ess.html` | `(dashboard)/ess` | `ess` | all tenant roles, own data |
| `settings.html` | `(dashboard)/settings` | — | tenant_admin |
| `admin-tenants.html` | `admin/tenants` | platform | platform_admin |
| `admin-tenant-detail.html` | `admin/tenants/[id]` | platform | platform_admin |
| `admin-devices.html` | `admin/devices` | platform | platform_admin |
| `admin-invoices.html` | `admin/invoices` | platform | platform_admin |
| `states.html` | — | — | component & state reference |

### C) Attendance Rules (PRD Phase 2 — not built)

> These rules were "the core of the product" in the original draft. Under the PRD they belong to Phase 2 (specs 44–76); the biometric receiver (specs 16–20) is **paused** (decision PRD-1) and returns, optionally, as specs 73–74 (ATT-011). The device registry (spec 15) is built. The rules still hold when that work starts.

- Only **pre-registered serial numbers** are accepted by `/iclock/*` — the SN resolves the tenant
- Unknown serials → rejected + rate-limited, listed in the platform "Unknown SN" tab
- Tenants **cannot** register SNs. Only `platform_admin` can.
- A `deviceUserId` with no `device_user_map` row becomes an **unmapped user** — surfaced to HR, never silently dropped
- `punch_logs` is **never edited** — corrections write to `attendance_days`, require a reason, write `audit_logs`
- Changing a shift rule offers "apply from date" + optional reprocess of past days (possible because raw punches are kept)
- CSV upload exists as fallback for devices that cannot push
- UI promise: punches appear within **10 minutes** of upload

### D) Out of scope

Out of scope **for Phase 1** — each item is scheduled by the PRD (§18), not dropped:

| PRD phase | Not in Phase 1 |
|---|---|
| **2 — Time and leave** (specs 44–76) | Attendance, shifts, roster, geofencing, regularization, attendance lock · leave types, ledger, accrual, approvals · holiday calendars · employee home and manager team view · announcements, policy hub · basic reports and HR dashboard · PWA/accessibility · onboarding checklist and resignation (moved forward by the PRD) · *optional:* biometric connector (ATT-011, replaces paused specs 16–20), SSO (PLT-010) |
| **3 — Payroll** | Salary structures and runs, India statutory returns, payslips, expenses and loans (the reserved `payroll:*` / `bank_change:*` keys wait for this) |
| **4 — Talent and ops** | Recruitment/ATS, full onboarding and exit, performance and KPIs, tasks, assets, HR service desk |
| **5 — Intelligence** | Workflow studio, anomaly detection, assistant and policy search, workforce planning, advanced analytics |
| **6 — Scale** | Public API, native mobile apps, integrations marketplace, new markets |

Also not planned: Razorpay automated billing (D8 — not yet placed in a PRD phase), the PRD's non-goals (replacing accounting/LMS/full ATS, employee monitoring, non-India payroll content in the first release).

> ⚠️ KPI scores and leaderboards from the **legacy** HRMS (§10.2) are not carried over; PRD performance management (Phase 4) is designed fresh.

---

## 4. 🗄️ Data Model

### 4.1 Multi-tenancy

**Single database · shared schema · `tenantId` on every tenant-scoped table.**

Simplest model that scales to thousands of tenants. Database-per-tenant buys isolation at an operational cost not justified at our stage.

> 🚨 **The one rule that matters:** every tenant-scoped query filters by `tenantId` **resolved from the session** — never from a URL, body or header. One missed filter is a cross-tenant leak, the most serious bug this product can have. It is enforced **twice**, centrally: the scoped Prisma client (`tenantPrisma` / `tenantTransaction`, `apps/api/src/lib/tenant-scope.ts`) rewrites every query, and — since spec 23 (decision PRD-4, PRD D-3) — Postgres row-level security filters every statement again: tenant requests connect as `hrms_app` (no `BYPASSRLS`), and each statement runs in a transaction that first sets `app.tenant_id` (no setting = no rows).

### 4.2 Schema — `prisma/schema.prisma` is the source of truth

> The long design-time Prisma draft that lived here (spec 02, Increment 1) was removed at the Phase 1 gate: it had drifted (it still showed five roles and no org, role, approval, policy, document or import tables). **Read `prisma/schema.prisma`** — its `///` comments explain each model — and the migrations under `prisma/migrations/` (the RLS policies, grants and triggers live only there).

Models by area (as of the Phase 1 gate): **platform** `Tenant`, `Module`, `TenantModule`, `Device`, `UnknownSnHandshake`, `Invoice`, `Job`, `JobSchedule`, `WorkerHeartbeat` · **identity & access** `User`, `RoleDefinition`, `RoleGrant`, `UserRole`, `FieldGrant`, `RefreshToken`, `MfaFactor`, `MfaRecoveryCode`, `MfaChallenge`, `PasswordResetToken` · **organization** `LegalEntity`, `Branch`, `CostCentre`, `Department`, `Designation` · **people** `Employee`, `EmployeeEducation`, `BankAccount`, `StatutoryIdentifier`, `DependentContact`, `EmployeeCodeCounter`, `EmploymentEvent`, `ReportingLine`, `ProfileChange` · **documents** `DocumentType`, `Document`, `DocumentReminder` · **workflow** `ApprovalChain`, `ApprovalRequest`, `ApprovalStep`, `Delegation`, `PolicyVersion`, `PeriodLock` · **import** `ImportBatch`, `ImportRow` · **notifications** `Notification`, `NotificationPreference`, `NotificationDelivery`, `NotificationTemplateOverride` · **audit** `AuditLog` · **Phase 2 placeholders** `DeviceUserMap`, `PunchLog`, `AttendanceDay`, `Shift`, `LeaveRequest`, `LeaveBalance`.

App-level values not in the schema: `Tenant.status` is a free string constrained in `packages/shared` as `TenantStatus` (`active` · `trial` · `suspended` · `offboarding`); `SubStatus` is stored, but the *effective* module status — adding the derived-only `grace` — comes from `deriveModuleStatus()` in `packages/shared` (suspended → expired → grace → expiring → active).

### 4.3 Invariants

1. **`tenantId` on every tenant-scoped table**, registered in `TENANT_SCOPED_MODELS` (`lib/tenant-scope.ts`). Lookups match id **and** session `tenantId`; another tenant's valid id returns **404**, not 403.
2. **RLS is forced on every tenant table.** Each has `ENABLE` + `FORCE ROW LEVEL SECURITY` and a `tenant_isolation` policy on `"tenantId"` for `hrms_app`. Two runtime roles: `hrms_app` (tenant requests, no `BYPASSRLS`) and `hrms_platform` (`BYPASSRLS` — login, `/admin/*`, `/iclock/*`, workers, seed only); the schema owner runs migrations only. Grants are explicit, per table. `rls.int.test.ts` fails on a tenant table without RLS, force or policy.
3. **Append-only ledgers, enforced by the database.** `AuditLog` and `PunchLog`: neither runtime role holds `UPDATE`/`DELETE`/`TRUNCATE`, and a trigger (`forbid_ledger_change`) refuses row changes from every role, owner included (spec 28).
4. **Every audited mutation writes `AuditLog` in the same transaction** (`writeAudit(tx, …)`). Naming: `noun.verb` — `employee.update`, `role.clone`, `session.revoke` (catalogue: `lib/audit-actions.ts`). Rows carry actor, before/after diff, reason where required, ip, user agent, correlation id and source.
5. **Effective-dated history, never overwritten.** Employment changes are `EmploymentEvent` rows with an `effectiveDate`; a trigger (`employment_event_guard`) refuses edits and deletes, so a mistake is fixed by a correcting event. Reporting lines (`ReportingLine`) carry `effectiveFrom`/`effectiveTo` (inclusive last day) and a trigger refuses loops; "as of" questions are answered from history (spec 35). **Policy versions** (`PolicyVersion`) are effective-dated: a draft is published once and a published or superseded version is never edited or deleted (trigger `policy_version_guard`) — a change is a new version, and the service refuses one that would reach into a locked period (spec 33).
6. **Protected fields are encrypted at rest** (spec 27): bank account numbers, IFSC, statutory identifiers, MFA secrets and similar are `EncryptedField` JSON (AES-256-GCM, bound to table, column and tenant). Where uniqueness or duplicate detection is needed a **keyed HMAC** is stored beside it (e.g. `StatutoryIdentifier.valueHash`, unique per tenant + type), plus only a masked display value (last four). Protected values never reach a log, an audit diff or an email.
7. **Approvals are immutable once decided.** Database triggers (`approval_request_guard`, `approval_step_guard`, `approval_chain_guard`, `delegation_guard`) refuse changes to closed requests and decided steps; chains are versioned and copied into each request, so publishing a new chain never changes an in-flight request (specs 37–39).
8. **Import staging is encrypted and transient** (spec 41): `ImportRow.encryptedData` holds staged values encrypted; raw payloads are erased after commit or cancel, while batch metadata (`ImportBatch`, file hash, counts) stays for audit. A batch commits all valid rows or none.
9. **Secrets are stored only as hashes**: refresh tokens, one-time links (`PasswordResetToken`), MFA recovery codes.
10. **UTC stored, tenant timezone displayed.** Shifts crossing midnight show `+1`.

---

## 5. 🧱 Tech Stack

> Versions as resolved in `package-lock.json` at the Phase 1 gate (Dec 2026). The `package.json` files are the truth; a caret range there means the lockfile pins it.

| Category | Choice | Version |
|---|---|---|
| Language | TypeScript (strict) | **7.0.2** in `apps/api` and `packages/shared` · **5.9.3** in `apps/web` (`^5`) |
| Framework (web) | **Next.js** (App Router) | **16.4.6** |
| UI runtime | React | **19.3.0** |
| CSS | **Tailwind CSS** (+ `@tailwindcss/postcss`) | **4.3.3** |
| Components | **shadcn/ui** (CLI `shadcn`) | **4.23.1** |
| Validation | Zod | **4.6.7** |
| Tables | TanStack Table (`@tanstack/react-table`, spec 12) | **9.2.8** |
| Charts | Recharts | *not installed yet* (planned for dashboards/reports, PRD Phase 2) |
| Icons | lucide-react | **1.48.0** |
| Backend | **Node.js + Express** | **5.3.0** |
| **Auth** | **Custom JWT** (`jsonwebtoken` 9.0.3) — httpOnly cookies, `bcrypt` 6.0.0, revocable refresh tokens; TOTP MFA via `otplib` 13.4.1 *(§5.1)* | — |
| ORM | Prisma (`prisma` / `@prisma/client` 7.10.1, driver adapter `@prisma/adapter-pg` 7.10.0) | **7.10.x** |
| Database | **Neon PostgreSQL** in production · **embedded Postgres 18** (`embedded-postgres` 18.4.0-beta.17) for local development (`npm run db:local`, `.dev-db/`, port 54328) and for the integration suite (`.test-db/`, port 54329) | Postgres 18 |
| Background jobs | Own Postgres-backed queue + worker (`apps/api/src/jobs/`, `npm run worker`, spec 29) | — |
| Email | `nodemailer` (SMTP in production, redacted log elsewhere) behind `EmailProvider` | **10.2.1** |
| File storage | S3 (presigned upload/download) via `@aws-sdk/client-s3` + `s3-request-presigner`; local disk provider for dev/tests | **3.1152.0** |
| Tests | Vitest · `tsx` 4.23.15 for scripts | **5.0.3** |
| Device protocol | ADMS push → `/iclock/*` | *PRD Phase 2, paused (PRD-1)* |
| Deployment | Vercel (web) · Railway/Render (api + worker) | — |

Scaffold with `npx create-next-app@latest` + `npx shadcn@latest init`, then **pin exact versions** in `package.json`.

> **Tailwind v4 note:** no `tailwind.config.js`. Theme config is CSS-first — tokens live in `globals.css` under `@theme`. This matches the prototype's tokens in `ui-prototype/assets/styles.css` (same names), so they carry over directly. `--success`, `--warning`, `--info` (+ `-soft`) are our additions to the stock shadcn set.

### Why these choices

- **Express, not NestJS** — owner's decision. Guards are plain middleware: `withTenant()` (which includes the module check) and `withPlatformAdmin()`.
- **Postgres, not MongoDB** — subscriptions, balances, invoices and audit need relations and real transactions. The legacy HRMS used Mongo; this one does not.
- **Neon** — managed Postgres with branching, so each feature branch gets its own DB. Useful for testing tenant isolation safely. Production runs on it, with the API deployed in Neon's region (`ap-southeast-1`), where a round trip is ~1–2 ms.
- **Development on a local Postgres, not Neon** (fix 06) — from a laptop each round trip to Neon is ~80 ms and a tenant query is four of them, so pages took seconds. `npm run db:local -- start` (also run by `npm run dev`) runs Postgres 18 from the `embedded-postgres` package — the same build the integration suite uses — in `apps/api/.dev-db/` on `127.0.0.1:54328`, with the same roles, migrations and RLS as production. The integration suite has its own server (`.test-db/`, port 54329); `test:integration:neon` still runs against a Neon test branch.
- **Custom JWT, not NextAuth/Clerk** — NextAuth assumes Next.js *is* the backend; with a separate Express API the session would have to be kept in sync across two runtimes for no gain. Clerk/WorkOS solve multi-*organization* identity, but here one user belongs to exactly one tenant, so that value doesn't apply — and a per-user monthly fee is wrong for a price-sensitive SME product. The cost we accept: we build password reset, invites, lockout and revocation ourselves.

### 5.1 Auth design

```
app.example.com   →  Next.js on Vercel      ┐
                                             ├─ same parent domain → Domain=.example.com
api.example.com   →  Express on Railway     ┘
```

| Item | Decision |
|---|---|
| **Access token** | JWT, ~15 min. `httpOnly` · `Secure` · `SameSite=Lax` · `Domain=.example.com` |
| **Refresh token** | ~30 days. `httpOnly`, `Path=/api/auth` (spec 31; it was `/api/auth/refresh`), stored **hashed** in `RefreshToken`, rotated on every use; reuse of a rotated token revokes the whole family |
| **Payload** | `{ userId, tenantId, role }` — nothing else, and never anything the client can influence. `role` is the primary role and **carries no authority**; permissions are always read from the database (spec 25) |
| **Passwords** | bcrypt, cost 12. 12-character minimum, 72-byte maximum, not the person's own email or name or a common password, and not in a known breach (HIBP range API, checked when a password is SET, never at sign-in). `User.status = invited` until the invite link is used. Five consecutive failures lock the account for the tenant's lock period (default 15 min); the idle timeout is the tenant's (default 30 min). Recovery and invites use single-use hashed links (reset 1 h, invite 7 d) derived when the email is composed and never stored. |
| **Device endpoint** | `/iclock/*` does **not** use cookies or user sessions — devices authenticate by registered serial number. Entirely separate path. |

> 🚨 **Why httpOnly is non-negotiable here:** `withTenant()` reads `tenantId` from the verified token — so **token integrity *is* the tenant boundary.** If JS can read the token (localStorage), one XSS becomes a cross-tenant breach. The legacy HRMS made exactly this mistake: access token in a cookie, but the refresh token in `localStorage` and sent in a request body — which cancels out the benefit. Do not repeat it.

**Hosting both apps under one parent domain is an auth decision, not just an infra one.** It is what allows `SameSite=Lax`. Unrelated domains (`*.vercel.app` + `*.onrender.com`) force `SameSite=None`, which requires separate CSRF defence and is increasingly blocked by browser privacy settings.

### Project layout

```
apps/
  web/                      Next.js
    src/app/
      (auth)/               login
      (dashboard)/          tenant app — layout builds menu from tenant_modules + session permissions
      admin/                platform console (platform_admin only)
  api/                      Express
    src/lib/access/         rbac (keys, scopes, union) · role-templates (13 PRD defaults) · sod · non-delegable · access (per-request resolution)
    src/lib/tenant-scope.ts central tenantId-scoping Prisma extension
    src/lib/audit.ts        writeAudit(tx, …)
    src/lib/notify/         notify(tx, …) · notification types · email provider
    src/lib/field-protection/  protected-field registry · encryption · grants
    src/lib/approvals/      approval engine · chains · routing · delegation · SLA rules
    src/lib/policy/         effective-dated policy versions
    src/jobs/               enqueue · registry · runner · scheduler (worker: src/worker.ts)
    src/openapi/            describeRoute registry → /api/docs, /api/openapi.json
    src/middleware/         withTenant (session → tenant → module → permission) · withPlatformAdmin
    src/modules/            auth · tenants · platform-admins · devices · core-hr · documents · approvals · self-service · notifications · settings · jobs
    src/iclock/             ADMS device receiver (PRD Phase 2, paused)
    src/integration/        real-Postgres integration suite (*.int.test.ts)
    src/test-support/       harness, factories, route-cases, audit-route-registry, fixtures
packages/
  shared/                   types shared by web + api
prisma/
  schema.prisma             source of truth for the data model
  migrations/               incl. RLS policies, grants and immutability triggers
```

---

## 6. 💰 Monetization

**Per employee · per month · per module.** *(Resolves open decision D1.)*

Each module carries its own seat limit, price and validity window — exactly the shape `TenantModule` holds and the prototype's Subscription tab displays:

| Module | Status | Valid until | Seats |
|---|---|---|---|
| Core HR | Active | 31 Mar 2027 | 248 / 300 |
| Attendance & Leave | Active | 31 Mar 2027 | 248 / 300 |
| Employee Self-Service | Active | 31 Mar 2027 | 198 / 300 |
| Reports | Expires in 14 days | 9 Oct 2026 | — |

**Why per-seat:** revenue scales with customer size, entry price stays low enough for a 50-person team, and it's the model Indian SME buyers already recognise.

**Billing operations:**

| Phase | Approach |
|---|---|
| **MVP (now)** | **Manual invoices.** Platform Admin creates the row, sends it, marks it paid. Status changes audited. Deliberate — first customers are hand-onboarded anyway. |
| **Phase 2** | **Razorpay** replaces manual invoicing. `Invoice` + `TenantModule` are already shaped for it; a webhook updates entitlements. |

> `billingBasis` stays a stored field. **Never hardcode pricing arithmetic into the gating path** — gating asks only *"is this module active for this tenant"*, never *"what does it cost"*.

**Internal use:** Study Palace Hub is simply tenant #1 on an internal zero-price plan. There is no separate internal build.

---

## 7. 🎨 UI / UX

> *This is the section `ui-prototype/README.md` refers to as "project-overview §7".*

### Principles

- **Dense business UI** — tables, forms, dashboards. Not a marketing site.
- **One primary button per view.**
- **The prototype is a design reference, not code.** Read the matching `ui-prototype/*.html` for layout, copy, states and role rules — then build with real shadcn/ui components. **Never copy its HTML or CSS classes.**

### Required states

Every list and dashboard implements all five (`states.html` is the reference):

`loading` · `empty` · `error` · `module-locked` · `403`

> Module-locked and 403 are what `withTenant()` denial looks like. **The client check is cosmetic — the server always enforces.** Role-aware hiding is convenience, never a security boundary.

### Status colours — fixed, not per-screen decisions

| Meaning | Token |
|---|---|
| Present | `success` |
| Late / half day | `warning` |
| Absent | `destructive` |
| Leave | `info` |

Subscription and device statuses follow the same scheme.

### Interaction rules

- **Dialog** for short forms (≤4 fields) and confirmations · **Sheet** (from right) for long create/edit forms
- **Destructive actions** → confirm AlertDialog, and a reason wherever the record is audited
- **Every successful change shows a toast.** Audited actions say so.
- **Times in tenant timezone**, `+1` for midnight-crossing shifts
- **ESS is mobile-first** — one column, max 560px, large check-in button. Every ESS query scoped to `session.userId`, never a URL id.
- **Raw punches are read-only in the UI**
- **Platform Admin never sees tenant HR data** — platform console shows counts, modules, devices, invoices only
- **Themes:** light + dark, keyboard focus rings, `prefers-reduced-motion` respected
- **GSAP** only on landing page, onboarding, and dashboard entry (KPI cards, `useGSAP`, reduced-motion aware). Nowhere else.

### Charts

shadcn Charts (`ChartContainer` + Recharts), series colours from `--chart-1..5`.

Bars cap at 24px with rounded tops · stacked segments keep a 2px gap · gridlines are solid hairlines with round-number ticks · only the latest point is direct-labelled · every chart has hover/focus tooltip + arrow-key navigation.

> Chart colours were validated against a colour-blindness palette — read the comment above `--chart-1..4` in `ui-prototype/assets/styles.css` before changing them.

### Component mapping

| Prototype | Real implementation |
|---|---|
| `.card` `.btn` `.badge` `.table` | `Card` · `Button` · `Badge` · `Table` / DataTable (TanStack) |
| `<dialog>` `.sheet` `.tabs-list` `.toast` | `Dialog` / `AlertDialog` · `Sheet` · `Tabs` · `Sonner` |
| `data-chart` SVG | shadcn Charts (Recharts) |
| `<i data-lucide="calendar-check">` | `lucide-react` → `CalendarCheck` |
| CSS tokens in `assets/styles.css` | shadcn tokens in `globals.css` — names match |
| `NAV` in `assets/app.js` | Menu in `(dashboard)/layout.tsx`, built **on the server** from `tenant_modules` + role. Disabled modules never appear. |

---

## 8. 🏗️ Architecture

### System

```mermaid
graph TD
  Devices[📟 Biometric devices<br/>ADMS push] -->|/iclock/*| API
  Browser[🖥️ Next.js 16 · Vercel] <-->|REST| API[⚙️ Express API<br/>Railway / Render]
  API --> DB[(🐘 Neon PostgreSQL<br/>via Prisma)]
  API --> S3[(📁 S3<br/>employee documents)]
```

### Request guard flow

Every tenant request passes the same four gates. This is the heart of the multi-tenant design.

```mermaid
flowchart TD
  Req[Incoming request] --> S{Valid session?}
  S -->|No| E401[401]
  S -->|Yes| P{Platform route?}

  P -->|Yes| SA{role = platform_admin?}
  SA -->|No| E403a[403]
  SA -->|Yes| H

  P -->|No| T[1 · Resolve tenantId<br/>FROM SESSION ONLY]
  T --> M{2 · Module active<br/>in tenant_modules?}
  M -->|No| Locked[403 · module-locked]
  M -->|Yes| RB{3 · Union of the user's roles<br/>grants the permission?}
  RB -->|No| E403b[403]
  RB -->|Yes| H[4 · Handler runs<br/>scoped client + RLS filter by tenantId]
```

The API describes itself: every route has an OpenAPI 3.1 entry (`apps/api/src/openapi/`, one `openapi.ts` per module), served at `/api/docs` (Swagger UI) and `/api/openapi.json`, gated by `API_DOCS` (`off` · `admin` = platform admins only · `open` = development only). A test fails when a route and its entry disagree, including on the guard.

Step 3 reads the user's `UserRole` → `RoleGrant` rows from the database on every request (`resolveAccess`); the token's `role` is not consulted. Step 4 runs inside `tenantTransaction`, which sets `app.tenant_id` so Postgres RLS filters every statement as `hrms_app`. Accounts that require MFA but have not enrolled are refused at every gate with `403 MFA_ENROLLMENT_REQUIRED` except the MFA set-up routes.

### Attendance pipeline (PRD Phase 2 — paused, PRD-1)

> Design kept for when the biometric connector (ATT-011, specs 73–74) is built; nothing below runs today.

```mermaid
flowchart LR
  D[📟 Device] -->|push| I[/iclock receiver/]
  I --> SN{SN registered?}
  SN -->|No| R[❌ Reject + rate-limit<br/>log Unknown SN]
  SN -->|Yes| PL[(punch_logs<br/>IMMUTABLE)]
  PL --> M{device_user_map<br/>exists?}
  M -->|No| U[⚠️ Unmapped user<br/>surfaced to HR]
  M -->|Yes| SR[Shift rules]
  SR --> AD[(attendance_days<br/>FINAL)]
  AD -->|correction + reason| AL[(audit_logs)]
```

---

## 9. 🧭 Roadmap

> **The roadmap is the PRD's** (`context/prd/hrms-prd.md` §18): six phases, each ending at a gate with named criteria — not dates (PRD D-11). The ordered spec list is `context/features/README.md` (Phase 1) and `context/features/phase-2/README.md` (Phase 2); the active spec is `context/current-feature.md`; per-requirement status is `context/prd-traceability.md`.

| PRD phase | Scope | ◆ Gate | Our specs | Status |
|---|---|---|---|---|
| *(pre-PRD)* Increment 1 | Monorepo, schema, design system, auth, tenant middleware, audit, shell, platform console, Core HR, tenant settings, device registry | — | 01–15 | ✅ merged |
| *(pre-PRD)* Attendance pipeline | `/iclock/*` receiver → mapping → processing → register → dashboard | — | 16–20 | ⏸️ **paused** (decision PRD-1); replaced by Phase 2 specs 53–56, 70 and optional 73–74 |
| **1 — Foundation** | Auth (+MFA), roles, audit log · org setup, employee records and history, documents · approval engine, notifications · bulk import · policy framework | Employees imported with history, roles enforced by tests, audit log complete for the §13 sensitive actions, performance baseline recorded | 21–41, gate **42**, plus **43** (OpenAPI, outside the gate) | 🟡 **Gate in progress — not accepted.** Specs 21–41 and 43 are built; spec 42 (matrix tests, audit ledger, perf baseline, CI, threat model, acceptance run, docs reconciliation) is open. Phase 2 does not start until 42 is green. |
| **2 — Time and leave** | Attendance, shifts, geofence · leave, holidays, self-service · manager inbox, basic reports | Pilot runs a full month without spreadsheets; attendance lock works | 44–76 (44 kickoff against the pilot's real policies; 73–75 optional; 76 gate) | Specs written, not started |
| **3 — Payroll** | Salary structures and runs · India statutory returns · expenses, loans, payslips | Two parallel cycles match | specs written after the Phase 2 gate (needs PRD D-4/D-6) | Not started |
| **4 — Talent and ops** | Hiring, onboarding, exit · performance, tasks, assets · service desk | Hire-to-exit flow verified | — | Not started |
| **5 — Intelligence** | Workflow studio, anomalies · assistant, policy search · planning, analytics | Assistant accuracy target met | — | Not started |
| **6 — Scale** | Multi-tenant SaaS operations · public API, native mobile · integrations, new markets | New-market rules reviewed | — | Not started |

**Phase 1 specs:** 21 rename `platform_admin` · 22 integration harness · 23 RLS · 24 org structure · 25 role model · 26 role administration · 26a web permission gating · 27 field protection · 28 audit v2 · 29 jobs · 30 notifications v1 · 31 auth hardening · 32 MFA · 33 policy versioning · 34 employee record v2 · 35 employment history · 36 document store · 37 approval engine · 38 delegation/SLA · 39 chain configuration · 40 self-service requests · 41 bulk import/export · **42 Phase 1 gate** · 43 OpenAPI docs.

**Phase 2 specs** (from `features/phase-2/README.md`): 44 kickoff · 45 notifications v2 · 46 onboarding checklist · 47 resignation · 48 holiday calendars · 49 shifts & roster · 50 attendance rules · 51 web/mobile punch · 52 geofencing · 53 attendance processing · 54 regularization · 55 attendance register · 56 attendance lock · 57 leave types & policy · 58 leave ledger · 59 accrual & year-end · 60 leave apply & approval · 61 team leave calendar · 62 LOP & period inputs · 63 absence routing for approvals · 64 announcements · 65 policy hub · 66 employee home · 67 report library · 68 time & leave reports · 69 manager team view · 70 HR dashboard · 71 mobile PWA & accessibility · 72 HR ops completion · 73 biometric connector *(optional)* · 74 device mapping & health *(optional)* · 75 SSO *(optional)* · 76 Phase 2 gate.

### Historical — Increment 1 (superseded by the PRD roadmap)

> Kept for history. The original plan was three internal "phases" (auth + platform console → Core HR → attendance) with a 5-role RBAC matrix and a definition of done centred on device punches. Its auth, platform and Core HR parts shipped as specs 01–15; its attendance part (16–20) is paused under PRD-1. Its isolation criteria live on in the integration suite (`isolation.int.test.ts`, `rls.int.test.ts`, `module-gating.int.test.ts`); the punch criteria move to Phase 2.

---

## 10. 🧠 Decision Log

Full detail, with the reasoning and the spec-by-spec judgement calls, is in **`context/decisions-made.md`**. This section is the index. Historical rows are kept and marked, never deleted.

### 10.1 Original decisions (D-series)

| # | Decision | Why |
|---|---|---|
| **D1** | **Pricing: per employee / month / module** | Scales with customer size; matches seat limits already in the design. *(Previously open; PRD Q-3 pricing still awaits sign-off.)* |
| **D2** | Build from scratch as a new product | Legacy HRMS is single-tenant and can't become SaaS without a rewrite |
| **D3** | Multi-tenant from day one | Retrofitting tenancy later is a far costlier refactor |
| **D4** | Shared DB · shared schema · `tenantId` column | Simplest model that scales to thousands of tenants. *(Extended by PRD-4: RLS is now the second, database-level layer.)* |
| **D5** | Node + Express, not NestJS | Owner's decision. Guards become middleware. *(Satisfies PRD D-1.)* |
| **D6** | PostgreSQL + Prisma, not MongoDB | Relational data + real transactions for subs, balances, audit |
| **D7** | ~~Attendance is biometric-device-first~~ | **Revised by PRD-1:** attendance is PRD Phase 2 (web/mobile punch, geofencing); biometric import is optional there (ATT-011, specs 73–74). The device registry (spec 15) stays. |
| **D8** | Manual invoicing for MVP, Razorpay later | First customers are hand-onboarded; a gateway adds no value yet. *("Phase 2" here meant our old internal phase — Razorpay is not yet placed in a PRD phase.)* |
| **D9** | ~~Fixed roles for MVP, custom RBAC later~~ | **Superseded by PRD-3 / spec 25–26:** 13 PRD role templates as per-tenant data, scopes, multi-role union, clone/edit, segregation of duties. |
| **D10** | Target: **any organization** — factory, corporate office, institute, clinic, retail. India-first (₹, IST defaults), 50–500 employees typical. | Industry-agnostic by design. *(Revised — was "Indian SME factories".)* |
| **D11** | **Auth: own JWT in httpOnly cookies**, bcrypt passwords, refresh tokens revocable in DB — not NextAuth, not Clerk | NextAuth assumes Next.js is the backend; Clerk's multi-org value doesn't apply when one user = one tenant. `tenantId` lives in the token, so it must be unreadable by JS. |
| **D12** | **Both apps under one parent domain** (`app.` + `api.`) | Enables `SameSite=Lax` cookies. Unrelated domains force `SameSite=None`, which needs separate CSRF defence and is increasingly blocked. |
| **D13** | **Module status is derived from dates, not stored-and-cron'd.** Order: suspended → expired → grace (`graceDays` after `endsAt`) → expiring (≤14 days) → active. `grace` is never stored. | One helper (`deriveModuleStatus`) keeps API gating, sidebar and badges in agreement. *(Spec 10)* |
| **D14** | **Every non-platform_admin `User` is backed by an `Employee`** (including the first admin created with a tenant). | Keeps one identity model. *(Spec 09)* |
| **D15** | **Fine-grained, per-feature permissions** (e.g. `org:manage`) rather than reusing `employee:write`. | Avoids silently widening access later. *(Spec 11; still the rule under the role model.)* |
| **BO-1** | Module toggle takes effect immediately (UI + API), audited; "off" is stored as `suspended`, no data deleted | No cache to invalidate, no delay to explain to a customer |

### 10.2 PRD integration decisions (Oct 2026, owner)

| # | Decision | Effect |
|---|---|---|
| **PRD-1** | Follow the PRD's priorities; biometric devices (ATT-011, P2) deferred; **specs 16–20 paused**. Spec 15 stays. | Phase 1 = PRD P0 foundation. Attendance returns in Phase 2. |
| **PRD-2** | Rename our vendor-side `super_admin` → **`platform_admin`**; the PRD's "Super Admin" is a tenant-side role. | Spec 21 (pure rename, no alias). |
| **PRD-3** | **All 13 PRD role templates ship in Phase 1.** | Replaces D9. Specs 25, 26, 26a. |
| **PRD-4** | **Postgres row-level security is mandatory**, in addition to the Prisma extension. | Spec 23: `hrms_app` / `hrms_platform` roles, `SET LOCAL app.tenant_id` per transaction. |
| **PRD-5** | **Multiple legal entities from day 1.** | Spec 24: `LegalEntity`, `Branch`, `CostCentre`; each employee in exactly one legal entity. |

### 10.3 Decisions taken while building specs 21–41 (summary)

One line per spec; the numbered rows are in `decisions-made.md` under each spec's heading.

| Spec | Key decisions |
|---|---|
| 21 | Pure rename, hand-written `ALTER TYPE … RENAME VALUE`, no compatibility alias |
| 22 | Native `fetch` against `createApp()`; test DB identified by host allow-list; tests named by PRD ID |
| 23 | Two runtime roles created `LOGIN` with no password (`db:provision-roles` sets them); `Tenant` and `RefreshToken` get policies too |
| 24 | Deactivate/reactivate are their own routes; active employees block deactivating an entity, branch or cost centre |
| 25 | `User.role` keeps four values as a label with no authority; `PRIMARY_ROLE_TEMPLATE` maps them; old roles kept their exact grants (PRD reconciliation deferred to 42) |
| 26 | `role:manage` vs `role:assign`; revoke is a `POST … /revoke` with a reason; only `role:manage` holders hand out `role:manage` |
| 27 | `masked` is a new scope; PRD "g" = no template grant, only a reasoned `FieldGrant`; no revoke column on `FieldGrant` |
| 28 | Immutability trigger blocks the owner too; ledger cleanup in tests only via `deleteLedgerRows()`; `ip`/`userAgent`/`correlationId`/`source` on every row |
| 29 | Idempotency key `<tenantId|platform>:<key>`; `enqueue` rejects unregistered types; scheduled payload `{}` |
| 30 | `withTenantSession` for inbox/preferences; preferences per type or category; mandatory categories ignore them |
| 31 | Breach check fails open by default; one-time links derived, never stored; lockout after 5 failures |
| 32 | MFA requirement derived live from roles; a restricted session is an ordinary session every gate refuses |
| 33 | `active`/`superseded`/`draft` semantics; one draft per (type, scope); changes refused into locked periods |
| 34 | HR Admin holds statutory ID + medical; `employee:read-personal`; own bank/ID masked to last four |
| 35 | Dotted-line managers grant no access; `effectiveTo` inclusive; primary lines derived from events |
| 36 | Disciplinary documents have no default holder; `awaiting_upload` status; scanner chosen later |
| 37 | Extra step statuses (`waiting`, `sent_back`, `cancelled`); approver must hold `approval:act` reaching the requester |
| 38 | Delegation does not move the step; "in force" judged by date, live |
| 39 | DEC-3: fallback is HR Admin only, else fail safely (409); HR Admin holds `approval:configure`; preview is read-only |
| 40–41 | 40: `profile_change` is the first registered approval source type (self-service profile change requests). 41: import rows staged encrypted and erased after commit/cancel, reconciliation before commit, commit runs as a job. *Their judgement calls are not yet in `decisions-made.md` (41 is in `context/spec-41-progress.md`) — add them there.* |
| Fixes 01–08 | `ON DELETE RESTRICT` for org lists; embedded Postgres for tests (fix 02) and dev (fix 06); `lib/` grouped into `access/`, `field-protection/`, `notify/` (fix 05) |

### 10.4 Relationship to the legacy HRMS

The repository at `../` — the `HRMS` project, "Study Palace Hub" — is a **different, older product**: single-tenant, MongoDB + Express + React (Vite). It is **not** the basis of this one and will not be migrated.

Useful only as reference for business logic that already survived production (e.g. how late / half-day status was derived). Its **geolocation check-in** and **KPI / leaderboard** code are not reused; PRD geofencing (ATT-004, Phase 2 spec 52) and performance management (Phase 4) are designed fresh.

---

## 11. 🛡️ Guardrails

Rules that hold in every piece of code written for this project. *(Numbers are stable — other documents cite them, e.g. "guardrail #19". New rules are appended.)*

**🔐 Security**
1. Never trust a tenant id from a URL, body or header — it comes from the session, always
2. Never let a tenant-scoped query run without a `tenantId` filter — enforce centrally (see #20 for the second layer)
3. Client-side role and module checks are cosmetic; the server always re-checks
4. Another tenant's record returns **404**, not 403
5. Only `platform_admin` registers device serial numbers; unknown SNs are rejected + rate-limited
6. **No token ever touches JS-readable storage** — no `localStorage`, no `sessionStorage`, no non-httpOnly cookie, not for access *or* refresh tokens
7. Store only the **hash** of a refresh token; rotate on every use and revoke the family on reuse
8. The JWT payload carries `{ userId, tenantId, role }` and nothing the client can influence — and `role` carries no authority: what a user may do is resolved from their `UserRole` rows on every request

**🗄️ Data**

9. Never update or delete a `PunchLog` row (the database refuses it too)
10. Every audited mutation writes its `AuditLog` in the same transaction
11. Store UTC, display tenant timezone
12. Multi-table operations (leave approval → request + balance + audit) run in one transaction

**🎨 UI**

13. Build from `ui-prototype/*.html` as reference; never copy its markup or CSS
14. Implement all five states for every list and dashboard
15. Status colours come from §7, not per-screen judgement
16. Build the nav menu on the server from `tenant_modules` + the session's permissions *(was "+ role" before spec 26a)*

**🔄 Process**

17. Read the screen's prototype top-comment before building it
18. Update §10 when a decision changes, and bump "Last updated"
19. If this document and the code disagree, fix one of them in the same session

**🧱 Platform rules (added at the Phase 1 gate)**

20. **Tenant isolation has two layers, and both stay.** The scoped Prisma client (`tenantPrisma` / `tenantTransaction`) and Postgres RLS (`hrms_app` without `BYPASSRLS`, `FORCE ROW LEVEL SECURITY`, `app.tenant_id` set per transaction). `platformPrisma` (`hrms_platform`) only for login, `/admin/*`, `/iclock/*`, workers and the seed — lint enforces it. Every new tenant table ships with its RLS policy and grants in the same migration.
21. **The JWT `role` is a label, never authority.** Never compare roles in a route; ask `can(access, permission)` from `withTenant`. Default grants are written only in `role-templates.ts`; segregation-of-duties pairs only in `sod.ts`.
22. **Background work only through the job queue**: `enqueue(tx, …)` inside the caller's transaction, a handler registered with `registerJob()` (idempotent, Zod payload). Never a bare `setTimeout` or floating promise after the response.
23. **Notifications only through `notify(tx, …)`** with a type from `lib/notify/notification-types.ts`; template variables are whitelisted per type and may never name pay, bank or statutory data. Email leaves only through the `EmailProvider`.
24. **Approvals only through the engine** (`submitApproval`, `registerApprovalOutcome`). No module writes an approval request, step or decision itself; nobody approves their own request or one from their subordinate line; nothing auto-approves.
25. **Every mutation route is in the audit ledger** — `apps/api/src/test-support/audit-route-registry.ts` classifies it AUDITED (service, action, record type and an integration test asserting the action) or EXPLICITLY_EXEMPT (with a reason). An unlisted route fails the suite.
26. **Every route is described**: a `describeRoute()` entry in its module's `openapi.ts`, with the guard it actually enforces; the coverage test fails on a missing, stale or mismatched entry. Every route is also in `route-cases.ts` for the cross-tenant isolation sweep.
27. **Protected fields** (`salary`, `bank`, `statutory_id`, `medical`, `disciplinary`) are encrypted at rest, shaped by `field:<group>:read|write`, and never written to logs, audit diffs or emails.

---

## 12. 📖 Glossary

| Term | Meaning |
|---|---|
| **Tenant** | A client company. Study Palace Hub is tenant #1. |
| **Platform** | Our own scope — Platform Admin's console. Not a tenant. |
| **Module** | A separately subscribable feature area: `core_hr` · `attendance` · `ess` · `reports` |
| **Entitlement** | Whether a tenant currently has a module active. Lives in `TenantModule`. |
| **ADMS** | Push protocol biometric devices use to upload punches, over `/iclock/*` |
| **SN** | Device serial number. Identifies which tenant a punch belongs to. |
| **Punch** | One raw device event (a finger scan). Stored in `PunchLog`. |
| **Attendance day** | The processed final record for one employee on one date |
| **Unmapped user** | A `deviceUserId` producing punches with no `DeviceUserMap` row |
| **ESS** | Employee Self-Service — the employee's own mobile-first workspace |
| **Seat** | One employee counted against a module's `seatLimit` |
| **Role template** | One of the 13 PRD §7 default roles (`role-templates.ts`), copied into each tenant as a `RoleDefinition` the tenant may clone or edit |
| **Primary role** | `User.role` — lands and labels a user, rides in the JWT, **grants nothing** |
| **Scope** | How far a grant reaches: `all` · `entity` · `branch` · `department` · `team` · `self` (+ `masked` for protected fields) |
| **Field group** | A protected set of fields (`salary`, `bank`, `statutory_id`, `medical`, `disciplinary`) needing its own `field:<group>:read` / `:write` |
| **Phase gate** | A PRD §18 phase's named completion criteria; the next phase starts only when it passes |

---

## 📌 Status

- **In build — PRD Phase 1 gate in progress, not accepted.** Specs 01–15 (Increment 1) and 21–41 + 43 are built; specs 16–20 are paused (PRD-1). Spec 42 (Phase 1 gate) is open: until its criteria are demonstrably met, Phase 1 is not complete and Phase 2 (specs 44–76) does not start. `ui-prototype/` remains the design reference.
- **Next up:** close spec 42 (see `context/features/42-phase-1-gate.md` and `context/current-feature.md`).
- **Last updated:** 1 December 2026 (spec 42 §7 docs reconciliation: §2, §3, §4, §5, §9, §10, §11 rewritten)

---

🏢 **HRMS SaaS — Punch In. Everything Else Is Automatic.**
